"""ACP3 A-PR2 — Chemical IR semantic layer (``cccp.chemistry.semantic``) tests.

Everything here is dependency-free (stdlib + the ``cccp`` package): no RDKit, no
ORCA, no network, no platform.  The suite proves four things:

* the diagnostic vocabulary and the report are closed and deterministic;
* every closed code has an implemented check (registry) and a triggering case;
* an :class:`~cccp.chemistry.ir.unknown.Unknown` is never read as ``0``/``1`` --
  an unknown charge produces a *warning* and no parity claim, never an error;
* the conservation ledgers are integers, honour an open system's external
  participants, and refuse to answer when a species IR is missing.

Some checks are unreachable through the IR constructors, because ``__post_init__``
already rejects the shape (first error wins, by design).  Those cases build a
"tampered" object with :func:`_tampered`, which skips ``__post_init__`` exactly
the way a migration, an un-pickle or a future codec path would.  That is the
defense-in-depth path the reporting layer exists for.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import fields
from pathlib import Path

import pytest

from cccp.chemistry.ir import codec
from cccp.chemistry.ir.molecular import (
    AtomIR,
    BondIR,
    IndexMapEntry,
    MolecularIR,
    SourceRef,
    StereoDoubleBondIR,
    StereoSpec,
)
from cccp.chemistry.ir.reaction import (
    AtomMappingEntry,
    Participant,
    ReactionIR,
)
from cccp.chemistry.ir.research import ResearchIR
from cccp.chemistry.ir.unknown import Unknown, UnresolvedEntry
from cccp.chemistry.semantic import (
    ATOMIC_NUMBERS,
    DIAGNOSTIC_CODES,
    DIAGNOSTICS_SCHEMA_ID,
    DIAGNOSTICS_SCHEMA_VERSION,
    OBJECT_KINDS,
    SEMANTIC_CHECKS,
    SEVERITIES,
    ChargeLedger,
    Diagnostic,
    DiagnosticError,
    DiagnosticReport,
    LedgerIncompleteError,
    SemanticCheckError,
    charge_ledger,
    checks_for,
    combine_reports,
    element_deltas,
    missing_species_refs,
    reaction_ledger,
    registered_codes,
    unregistered_checks,
    unregistered_codes,
    validate_all,
    validate_molecular,
    validate_reaction,
    validate_research,
)

REPO = Path(__file__).resolve().parents[1]
FIXTURES = REPO / "tests" / "fixtures" / "acp3" / "chemistry"
POSITIVE = FIXTURES / "positive"
NEGATIVE = FIXTURES / "negative"
CONTRACTS = REPO / "src" / "cccp" / "chemistry" / "contracts"
DOCS_CONTRACTS = REPO / "docs" / "reference" / "next-change" / "acp3-contracts" / "chemistry"

OPEN_SYSTEM = "open-system-charge-balanced.reaction-ir"
OPEN_SYSTEM_FILE = f"{OPEN_SYSTEM}.json"


# ── helpers ───────────────────────────────────────────────────────────────────


def _text(kind: str) -> str:
    return (POSITIVE / f"{kind}.json").read_text(encoding="utf-8")


def _negative_text(name: str) -> str:
    return (NEGATIVE / name).read_text(encoding="utf-8")


def _positive_molecular() -> MolecularIR:
    return codec.molecular_ir_from_json(_text("molecular-ir"))


def _species(
    artifact_id: str,
    atoms: tuple[tuple[str, str], ...],
    *,
    charge: int = 0,
    multiplicity: int = 1,
) -> MolecularIR:
    """Build a minimal well-formed species IR for the reaction checks."""
    index_map = tuple(
        IndexMapEntry(atom_uid=uid, source_index=index) for index, (uid, _) in enumerate(atoms)
    )
    return MolecularIR(
        source=SourceRef(
            artifact_id=artifact_id,
            digest=hashlib.sha256(artifact_id.encode("utf-8")).hexdigest(),
            relative_path=f"chemistry/{artifact_id.rsplit('.', 1)[-1]}.xyz",
            index_map=index_map,
        ),
        revision=1,
        atoms=tuple(
            AtomIR(atom_uid=uid, element=element, formal_charge=0) for uid, element in atoms
        ),
        charge=charge,
        multiplicity=multiplicity,
    )


def _tampered(ir: object, **changes: object) -> object:
    """Return a copy of *ir* with fields replaced, skipping ``__post_init__``.

    This is how an object that bypassed construction-time validation (migration,
    un-pickle, a future codec) reaches the semantic layer; it is the only way to
    exercise the defense-in-depth checks.
    """
    clone = object.__new__(type(ir))
    for field in fields(ir):  # type: ignore[arg-type]
        value = changes[field.name] if field.name in changes else getattr(ir, field.name)
        object.__setattr__(clone, field.name, value)
    return clone


def _open_system_species() -> dict[str, MolecularIR]:
    """Species IRs for the open-system fixture (elements + charges balance)."""
    return {
        "artifact.cccp.chemistry.ammonium": _species(
            "artifact.cccp.chemistry.ammonium",
            (
                ("atom.ammonium.N0", "N"),
                ("atom.ammonium.H1", "H"),
                ("atom.ammonium.H2", "H"),
                ("atom.ammonium.H3", "H"),
                ("atom.ammonium.H4", "H"),
            ),
            charge=1,
        ),
        "artifact.cccp.chemistry.ammonia": _species(
            "artifact.cccp.chemistry.ammonia",
            (
                ("atom.ammonia.N0", "N"),
                ("atom.ammonia.H1", "H"),
                ("atom.ammonia.H2", "H"),
                ("atom.ammonia.H3", "H"),
            ),
        ),
        "external.cccp.chemistry.proton": _species(
            "external.cccp.chemistry.proton",
            (("atom.proton.H0", "H"),),
            charge=1,
        ),
        "external.cccp.chemistry.solvent.water": _species(
            "external.cccp.chemistry.solvent.water",
            (("atom.water.O0", "O"), ("atom.water.H1", "H"), ("atom.water.H2", "H")),
        ),
    }


def _unmapped_species() -> dict[str, MolecularIR]:
    """Species IRs for the incomplete-mapping fixture."""
    return {
        "artifact.cccp.chemistry.methyl": _species(
            "artifact.cccp.chemistry.methyl",
            (
                ("atom.methyl.C0", "C"),
                ("atom.methyl.H1", "H"),
                ("atom.methyl.H2", "H"),
                ("atom.methyl.H3", "H"),
            ),
            multiplicity=2,
        ),
        "artifact.cccp.chemistry.methanol": _species(
            "artifact.cccp.chemistry.methanol",
            (
                ("atom.methanol.C0", "C"),
                ("atom.methanol.H1", "H"),
                ("atom.methanol.H2", "H"),
                ("atom.methanol.H3", "H"),
                ("atom.methanol.H4", "H"),
                ("atom.methanol.O5", "O"),
            ),
        ),
    }


def _codes(report: DiagnosticReport) -> list[str]:
    return [item.code for item in report.diagnostics]


def _diagnostic(**overrides: object) -> Diagnostic:
    payload: dict[str, object] = {
        "code": "chem.ir.unknown_state",
        "severity": "warning",
        "object_kind": "molecular_ir",
        "object_uid": "artifact.cccp.chemistry.ethene",
        "field_path": "charge",
        "cause": "the total charge is explicitly unknown",
        "action": "record_the_total_charge",
    }
    payload.update(overrides)
    return Diagnostic(**payload)  # type: ignore[arg-type]


# ── diagnostics: closed vocabulary ────────────────────────────────────────────


def test_severity_vocabulary_is_not_the_capability_limitation_vocabulary() -> None:
    """``info|warning|error`` is a finding severity, not ``info|warning|hard_limit``."""
    assert SEVERITIES == ("info", "warning", "error")
    assert "hard_limit" not in SEVERITIES

    from cccp.calculation.capabilities.contracts import LimitationSeverity

    limitation_values = {member.value for member in LimitationSeverity}
    assert "hard_limit" in limitation_values
    assert set(SEVERITIES) != limitation_values


def test_diagnostic_codes_are_unique_and_prefixed() -> None:
    assert len(set(DIAGNOSTIC_CODES)) == len(DIAGNOSTIC_CODES)
    for code in DIAGNOSTIC_CODES:
        assert code.startswith(("chem.ir.", "chem.reaction.", "chem.research.")), code


def test_unregistered_code_is_rejected() -> None:
    with pytest.raises(DiagnosticError, match="closed vocabulary"):
        _diagnostic(code="chem.ir.invented")


def test_unregistered_severity_and_kind_are_rejected() -> None:
    with pytest.raises(DiagnosticError, match="severity"):
        _diagnostic(severity="fatal")
    with pytest.raises(DiagnosticError, match="object_kind"):
        _diagnostic(object_kind="job")


def test_retryable_true_is_rejected_not_invented() -> None:
    with pytest.raises(DiagnosticError, match="retryable"):
        _diagnostic(retryable=True)
    assert _diagnostic().retryable is False
    assert all(
        item.retryable is False for item in validate_molecular(_positive_molecular()).diagnostics
    )


def test_detail_rejects_floats_and_booleans() -> None:
    with pytest.raises(DiagnosticError, match="int or a str"):
        _diagnostic(detail={"mean_delta": 0.5})
    with pytest.raises(DiagnosticError, match="int or a str"):
        _diagnostic(detail={"flag": True})
    frozen = _diagnostic(detail={"delta": -1})
    assert dict(frozen.detail) == {"delta": -1}
    with pytest.raises(TypeError):
        frozen.detail["delta"] = 1  # type: ignore[index]


# ── diagnostics: deterministic report ─────────────────────────────────────────


def test_report_order_is_canonical() -> None:
    report = DiagnosticReport(
        diagnostics=(
            _diagnostic(code="chem.research.empty_hypotheses", severity="warning", object_uid="q1"),
            _diagnostic(code="chem.ir.element_unknown", severity="error", object_uid="atom.x"),
            _diagnostic(code="chem.ir.unknown_state", severity="warning", object_uid="q1"),
            _diagnostic(code="chem.ir.unknown_state", severity="warning", object_uid="atom.x"),
        )
    )
    assert [item.severity for item in report.diagnostics] == [
        "error",
        "warning",
        "warning",
        "warning",
    ]
    assert [item.object_uid for item in report.diagnostics] == ["atom.x", "atom.x", "q1", "q1"]
    assert [item.code for item in report.diagnostics] == [
        "chem.ir.element_unknown",
        "chem.ir.unknown_state",
        "chem.ir.unknown_state",
        "chem.research.empty_hypotheses",
    ]


def test_identical_diagnostics_collapse() -> None:
    single = _diagnostic()
    report = DiagnosticReport(diagnostics=(single, single, single))
    assert len(report.diagnostics) == 1
    assert report.counts == {"error": 0, "warning": 1, "info": 0}

    # Same code/uid but a different field path stays a separate finding.
    other = _diagnostic(field_path="multiplicity")
    assert len(DiagnosticReport(diagnostics=(single, other)).diagnostics) == 2


def test_counts_are_derived_and_ok_flips_on_error() -> None:
    warning_only = DiagnosticReport(diagnostics=(_diagnostic(),))
    assert warning_only.ok is True
    error = _diagnostic(code="chem.ir.duplicate_atom_uid", severity="error")
    mixed = warning_only.merged_with(DiagnosticReport(diagnostics=(error,)))
    assert mixed.ok is False
    assert mixed.counts == {"error": 1, "warning": 1, "info": 0}
    assert mixed.counts == {
        "error": sum(1 for item in mixed.diagnostics if item.severity == "error"),
        "warning": sum(1 for item in mixed.diagnostics if item.severity == "warning"),
        "info": sum(1 for item in mixed.diagnostics if item.severity == "info"),
    }
    assert list(mixed.counts) == ["error", "warning", "info"]


def test_combine_reports_is_order_independent_and_byte_identical() -> None:
    first = validate_molecular(_positive_molecular())
    reaction = codec.reaction_ir_from_json(_text("reaction-ir"))
    second = validate_reaction(reaction)

    forward = combine_reports(first, second).to_json()
    backward = combine_reports(second, first).to_json()
    assert forward == backward, "report serialisation must not depend on input order"
    assert (
        DiagnosticReport(
            diagnostics=tuple(reversed(combine_reports(first, second).diagnostics))
        ).to_json()
        == forward
    )
    assert forward == combine_reports(first, second).to_json(), (
        "repeated calls must be byte-identical"
    )


def test_report_to_dict_shape_and_json() -> None:
    report = DiagnosticReport(diagnostics=(_diagnostic(detail={"delta": 2}),))
    payload = report.to_dict()
    assert set(payload) == {"counts", "diagnostics", "schema_version"}
    assert payload["schema_version"] == DIAGNOSTICS_SCHEMA_VERSION
    assert set(payload["counts"]) == {"error", "info", "warning"}
    entry = payload["diagnostics"][0]
    assert set(entry) == {
        "action",
        "cause",
        "code",
        "detail",
        "field_path",
        "object_kind",
        "object_uid",
        "retryable",
        "severity",
    }
    assert json.loads(report.to_json()) == payload
    assert "null" not in report.to_json(), "an absent value is omitted, never nulled"
    assert "\\" not in report.to_json(), "a report carries no machine path"


def test_combine_reports_rejects_non_report() -> None:
    with pytest.raises(DiagnosticError, match="DiagnosticReport"):
        combine_reports("not a report")  # type: ignore[arg-type]


# ── contract schema ───────────────────────────────────────────────────────────


def test_diagnostics_schema_matches_the_wire_shape() -> None:
    schema = json.loads((CONTRACTS / "diagnostics.schema.json").read_text(encoding="utf-8"))
    assert schema["$id"] == DIAGNOSTICS_SCHEMA_ID
    assert schema["schema_version"] == DIAGNOSTICS_SCHEMA_VERSION
    assert schema["properties"]["schema_version"]["const"] == DIAGNOSTICS_SCHEMA_VERSION
    assert schema["type"] == "object"
    assert schema["additionalProperties"] is False

    report_keys = set(DiagnosticReport(diagnostics=(_diagnostic(),)).to_dict())
    assert set(schema["properties"]) == report_keys
    assert set(schema["required"]) <= report_keys

    diagnostic_schema = schema["$defs"]["diagnostic"]
    assert diagnostic_schema["additionalProperties"] is False
    assert set(diagnostic_schema["properties"]) == set(_diagnostic().to_dict())
    assert set(diagnostic_schema["required"]) == set(_diagnostic().to_dict())
    assert diagnostic_schema["properties"]["code"]["enum"] == list(DIAGNOSTIC_CODES)
    assert diagnostic_schema["properties"]["severity"]["enum"] == list(SEVERITIES)
    assert diagnostic_schema["properties"]["object_kind"]["enum"] == list(OBJECT_KINDS)
    assert diagnostic_schema["properties"]["retryable"]["const"] is False
    detail_types = diagnostic_schema["properties"]["detail"]["additionalProperties"]["type"]
    assert "number" not in detail_types, "a float detail would hide which side is off"


def test_diagnostics_schema_docs_copy_is_byte_identical() -> None:
    packaged = (CONTRACTS / "diagnostics.schema.json").read_bytes()
    docs = (DOCS_CONTRACTS / "diagnostics.schema.json").read_bytes()
    assert packaged == docs
    assert hashlib.sha256(packaged).hexdigest() == hashlib.sha256(docs).hexdigest()


# ── registry: closed on both sides ───────────────────────────────────────────


def test_registry_covers_the_closed_code_list_in_both_directions() -> None:
    assert unregistered_codes() == ()
    assert unregistered_checks() == ()
    assert registered_codes() == tuple(sorted(DIAGNOSTIC_CODES))


def test_registry_registers_each_code_exactly_once() -> None:
    codes = [spec.code for spec in SEMANTIC_CHECKS]
    assert len(codes) == len(set(codes))
    assert len({spec.check_id for spec in SEMANTIC_CHECKS}) == len(SEMANTIC_CHECKS)


def test_registry_specs_use_the_closed_vocabularies() -> None:
    for spec in SEMANTIC_CHECKS:
        assert spec.ir_kind in {"molecular_ir", "reaction_ir", "research_ir"}
        assert spec.severity in SEVERITIES
        assert spec.code in DIAGNOSTIC_CODES
        assert spec.description


def test_checks_for_partitions_the_registry_by_ir_kind() -> None:
    total = sum(len(checks_for(kind)) for kind in ("molecular_ir", "reaction_ir", "research_ir"))
    assert total == len(SEMANTIC_CHECKS)
    assert {spec.code for spec in checks_for("reaction_ir")} >= {
        "chem.reaction.charge_imbalance",
        "chem.reaction.element_imbalance",
    }


# ── molecular: parity and the Unknown gate ───────────────────────────────────


def test_positive_molecular_ir_has_no_findings() -> None:
    report = validate_molecular(_positive_molecular())
    assert report.diagnostics == ()
    assert report.ok is True
    assert report.counts == {"error": 0, "warning": 0, "info": 0}


def test_unknown_charge_never_produces_a_parity_error() -> None:
    """The core property: an unknown charge stays unknown and claims no parity."""
    molecular = codec.molecular_ir_from_json(
        _negative_text("unknown-charge.semantic.molecular-ir.json")
    )
    report = validate_molecular(molecular)
    assert report.ok is True, [item.cause for item in report.diagnostics]
    assert "chem.ir.charge_multiplicity_parity" not in _codes(report)
    unknown = [item for item in report.diagnostics if item.code == "chem.ir.unknown_state"]
    assert {item.field_path for item in unknown} == {"charge", "multiplicity"}
    assert all(item.severity == "warning" for item in unknown)
    # The hole is named with its closed-set reason, not with a fabricated number.
    assert "charge_required" in report.to_json()
    assert "electrons" not in report.to_json()


def test_unknown_multiplicity_alone_makes_no_claim() -> None:
    molecular = _tampered(_positive_molecular(), charge=0, multiplicity=Unknown("not_specified"))
    report = validate_molecular(molecular)  # type: ignore[arg-type]
    assert report.ok is True
    assert _codes(report) == ["chem.ir.unknown_state"]
    assert report.diagnostics[0].field_path == "multiplicity"


def test_impossible_multiplicity_is_a_parity_error() -> None:
    # C2H4 has 16 electrons; multiplicity 2 implies 1 unpaired -> 15 paired (odd).
    molecular = _tampered(_positive_molecular(), multiplicity=2)
    report = validate_molecular(molecular)  # type: ignore[arg-type]
    assert report.ok is False
    parity = [
        item for item in report.diagnostics if item.code == "chem.ir.charge_multiplicity_parity"
    ]
    assert len(parity) == 1
    assert parity[0].severity == "error"
    assert dict(parity[0].detail) == {
        "electrons": 16,
        "multiplicity": 2,
        "total_charge": 0,
        "unpaired_electrons": 1,
    }


def test_consistent_odd_electron_multiplicity_is_accepted() -> None:
    methyl = _species(
        "artifact.cccp.chemistry.methyl.check",
        (
            ("atom.methyl.C0", "C"),
            ("atom.methyl.H1", "H"),
            ("atom.methyl.H2", "H"),
            ("atom.methyl.H3", "H"),
        ),
        multiplicity=2,
    )
    assert validate_molecular(methyl).ok is True
    singlet = _tampered(methyl, multiplicity=1)
    report = validate_molecular(singlet)  # type: ignore[arg-type]
    assert report.ok is False
    assert _codes(report) == ["chem.ir.charge_multiplicity_parity"]


# ── molecular: isotopes and elements ─────────────────────────────────────────


def test_absent_isotope_is_not_a_finding() -> None:
    report = validate_molecular(_positive_molecular())
    assert isinstance(_positive_molecular().atoms[0].isotope, Unknown)
    assert "chem.ir.isotope_invalid" not in _codes(report)
    assert ATOMIC_NUMBERS["C"] == 6


@pytest.mark.parametrize("isotope", [0, -13, "13", 13.0, True])
def test_present_but_invalid_isotope_is_an_error(isotope: object) -> None:
    # AtomIR rejects these at construction, so tamper the atom to reach the
    # reporting path a migration/un-pickle would take.
    bad_atom = _tampered(_positive_molecular().atoms[0], isotope=isotope)
    molecular = _tampered(_positive_molecular(), atoms=(bad_atom, *_positive_molecular().atoms[1:]))
    report = validate_molecular(molecular)  # type: ignore[arg-type]
    assert report.ok is False
    findings = [item for item in report.diagnostics if item.code == "chem.ir.isotope_invalid"]
    assert len(findings) == 1
    assert findings[0].object_uid == "atom.ethene.C0"
    assert findings[0].object_kind == "atom"


def test_isotope_on_an_untabulated_element_is_an_error() -> None:
    bad_atom = _tampered(_positive_molecular().atoms[0], element="Xx", isotope=6)
    molecular = _tampered(_positive_molecular(), atoms=(bad_atom, *_positive_molecular().atoms[1:]))
    report = validate_molecular(molecular)  # type: ignore[arg-type]
    codes = _codes(report)
    assert "chem.ir.element_unknown" in codes
    assert "chem.ir.isotope_invalid" in codes
    assert "chem.ir.charge_multiplicity_parity" not in codes


def test_untabulated_element_skips_the_parity_claim() -> None:
    bad_atom = _tampered(_positive_molecular().atoms[0], element="Xx")
    molecular = _tampered(_positive_molecular(), atoms=(bad_atom, *_positive_molecular().atoms[1:]))
    report = validate_molecular(molecular)  # type: ignore[arg-type]
    assert report.ok is False
    assert _codes(report) == ["chem.ir.element_unknown"]


# ── molecular: atom_uid / bond integrity ─────────────────────────────────────


def test_duplicate_atom_uid_is_an_error() -> None:
    molecular = _positive_molecular()
    duplicated = _tampered(
        molecular,
        atoms=(*molecular.atoms, AtomIR(atom_uid="atom.ethene.C0", element="C")),
    )
    report = validate_molecular(duplicated)  # type: ignore[arg-type]
    findings = [item for item in report.diagnostics if item.code == "chem.ir.duplicate_atom_uid"]
    assert len(findings) == 1
    assert findings[0].object_uid == "atom.ethene.C0"
    assert dict(findings[0].detail) == {"first_index": 0, "second_index": 6}


def test_unknown_bond_endpoint_is_an_error() -> None:
    molecular = _positive_molecular()
    dangling = _tampered(
        molecular,
        bonds=(*molecular.bonds, BondIR(a_uid="atom.ethene.C0", b_uid="atom.ghost.X9", order=1)),
    )
    report = validate_molecular(dangling)  # type: ignore[arg-type]
    findings = [item for item in report.diagnostics if item.code == "chem.ir.unknown_bond_endpoint"]
    assert len(findings) == 1
    assert findings[0].object_kind == "bond"
    assert findings[0].object_uid == "atom.ethene.C0^atom.ghost.X9"


def test_self_bond_is_an_error() -> None:
    molecular = _positive_molecular()
    # BondIR itself rejects a self-bond, so tamper the endpoint to reach the
    # reporting path.
    selfish_bond = _tampered(
        BondIR(a_uid="atom.ethene.C0", b_uid="atom.ethene.H2"), b_uid="atom.ethene.C0"
    )
    selfish = _tampered(molecular, bonds=(*molecular.bonds, selfish_bond))
    report = validate_molecular(selfish)  # type: ignore[arg-type]
    assert _codes(report) == ["chem.ir.self_bond"]


def test_duplicate_bond_is_an_error() -> None:
    molecular = _positive_molecular()
    doubled = _tampered(
        molecular,
        bonds=(*molecular.bonds, BondIR(a_uid="atom.ethene.C1", b_uid="atom.ethene.C0", order=1)),
    )
    report = validate_molecular(doubled)  # type: ignore[arg-type]
    findings = [item for item in report.diagnostics if item.code == "chem.ir.duplicate_bond"]
    assert len(findings) == 1
    assert findings[0].object_uid == "atom.ethene.C0^atom.ethene.C1"


def test_valid_bonds_produce_no_integrity_finding() -> None:
    report = validate_molecular(_positive_molecular())
    assert not {
        "chem.ir.duplicate_atom_uid",
        "chem.ir.unknown_bond_endpoint",
        "chem.ir.self_bond",
        "chem.ir.duplicate_bond",
    } & set(_codes(report))


# ── molecular: stereo ────────────────────────────────────────────────────────


def test_stereo_center_must_be_a_declared_atom() -> None:
    molecular = _positive_molecular()
    tampered = _tampered(
        molecular,
        stereo=StereoSpec(status="assigned", centers=("atom.ghost.C0",)),
    )
    report = validate_molecular(tampered)  # type: ignore[arg-type]
    findings = [item for item in report.diagnostics if item.code == "chem.ir.stereo_center_unknown"]
    assert len(findings) == 1
    assert findings[0].object_uid == "atom.ghost.C0"


def test_stereo_double_bond_must_be_a_double_bond() -> None:
    molecular = _positive_molecular()
    # C0-H2 is a single bond; an E/Z assignment on it is unsupported.
    tampered = _tampered(
        molecular,
        stereo=StereoSpec(
            status="assigned",
            double_bonds=(StereoDoubleBondIR(a_uid="atom.ethene.C0", b_uid="atom.ethene.H2"),),
        ),
    )
    report = validate_molecular(tampered)  # type: ignore[arg-type]
    findings = [
        item for item in report.diagnostics if item.code == "chem.ir.stereo_double_bond_not_double"
    ]
    assert len(findings) == 1
    assert dict(findings[0].detail) == {"order": 1}


def test_stereo_double_bond_on_the_real_double_bond_passes() -> None:
    molecular = _positive_molecular()
    tampered = _tampered(
        molecular,
        stereo=StereoSpec(
            status="assigned",
            double_bonds=(StereoDoubleBondIR(a_uid="atom.ethene.C0", b_uid="atom.ethene.C1"),),
        ),
    )
    report = validate_molecular(tampered)  # type: ignore[arg-type]
    assert report.diagnostics == ()


def test_stereo_double_bond_with_unknown_order_is_a_warning_not_an_error() -> None:
    molecular = _positive_molecular()
    bonds = tuple(
        BondIR(
            a_uid=bond.a_uid, b_uid=bond.b_uid, order=Unknown("not_derived_from_bond_perception")
        )
        if index == 0
        else bond
        for index, bond in enumerate(molecular.bonds)
    )
    tampered = _tampered(
        molecular,
        bonds=bonds,
        stereo=StereoSpec(
            status="assigned",
            double_bonds=(StereoDoubleBondIR(a_uid="atom.ethene.C0", b_uid="atom.ethene.C1"),),
        ),
    )
    report = validate_molecular(tampered)  # type: ignore[arg-type]
    assert report.ok is True
    assert _codes(report) == ["chem.ir.unknown_state"]
    assert report.diagnostics[0].object_kind == "bond"


def test_stereo_double_bond_endpoint_must_exist() -> None:
    molecular = _positive_molecular()
    tampered = _tampered(
        molecular,
        stereo=StereoSpec(
            status="assigned",
            double_bonds=(StereoDoubleBondIR(a_uid="atom.ethene.C0", b_uid="atom.ghost.X1"),),
        ),
    )
    report = validate_molecular(tampered)  # type: ignore[arg-type]
    assert _codes(report) == ["chem.ir.unknown_bond_endpoint"]


# ── reaction: charge ledger ──────────────────────────────────────────────────


def test_charge_ledger_folds_externals_by_their_side() -> None:
    reaction = codec.reaction_ir_from_json(_text("reaction-ir"))
    ledger = charge_ledger(reaction)
    assert isinstance(ledger, ChargeLedger)
    # reactant +1 vs product 0 + external proton +1.
    assert ledger.to_dict() == {"reactants": 1, "products": 1, "spectators": None}
    assert ledger.complete is True
    assert ledger.balanced is True
    assert ledger.unknown_refs == ("external.cccp.chemistry.solvent.thf",)
    assert ledger.delta() == 0


def test_charge_ledger_never_reads_an_unknown_charge_as_zero() -> None:
    reaction = codec.reaction_ir_from_json(_text("reaction-ir"))
    with_unknown = _tampered(
        reaction,
        participants=(
            Participant(
                species_ref="artifact.cccp.chemistry.cation",
                role="reactant",
                stoichiometry=1,
                charge=Unknown("charge_required"),
            ),
            *reaction.participants[1:],
        ),
    )
    ledger = charge_ledger(with_unknown)  # type: ignore[arg-type]
    assert ledger.reactants is None
    assert ledger.complete is False
    assert ledger.balanced is False
    assert ledger.delta() is None
    assert "artifact.cccp.chemistry.cation" in ledger.unknown_refs


def test_open_system_without_its_external_proton_is_an_imbalance() -> None:
    reaction = codec.reaction_ir_from_json(_text(OPEN_SYSTEM))
    species = _open_system_species()
    balanced = validate_reaction(reaction, molecular_by_uid=species)
    assert balanced.diagnostics == (), [item.cause for item in balanced.diagnostics]

    closed = _tampered(reaction, external_participants=())
    report = validate_reaction(closed, molecular_by_uid=species)  # type: ignore[arg-type]
    assert report.ok is False
    charge = [item for item in report.diagnostics if item.code == "chem.reaction.charge_imbalance"]
    assert len(charge) == 1
    assert dict(charge[0].detail) == {"reactants": 1, "products": 0, "delta": -1}
    assert "chem.reaction.element_imbalance" in _codes(report)


def test_open_system_fixture_is_canonical_and_decodable() -> None:
    text = (POSITIVE / OPEN_SYSTEM_FILE).read_text(encoding="utf-8")
    assert codec.reaction_ir_to_json(codec.reaction_ir_from_json(text)) == text


def test_unknown_participant_charge_is_a_warning_and_blocks_the_claim() -> None:
    reaction = codec.reaction_ir_from_json(_text(OPEN_SYSTEM))
    with_unknown = _tampered(
        reaction,
        participants=(
            Participant(
                species_ref="artifact.cccp.chemistry.ammonium",
                role="reactant",
                stoichiometry=1,
                charge=Unknown("not_specified"),
            ),
            *reaction.participants[1:],
        ),
    )
    report = validate_reaction(with_unknown, molecular_by_uid=_open_system_species())  # type: ignore[arg-type]
    assert "chem.reaction.charge_imbalance" not in _codes(report)
    unknown = [item for item in report.diagnostics if item.code == "chem.ir.unknown_state"]
    assert len(unknown) == 1
    assert unknown[0].severity == "warning"
    assert unknown[0].object_kind == "participant"
    assert unknown[0].object_uid == "artifact.cccp.chemistry.ammonium"


# ── reaction: element ledger ─────────────────────────────────────────────────


def test_reaction_ledger_is_integers_and_sorted() -> None:
    reaction = codec.reaction_ir_from_json(_text(OPEN_SYSTEM))
    ledger = reaction_ledger(reaction, _open_system_species())
    assert list(ledger) == ["H", "N"]
    assert ledger["H"] == {"reactants": 4, "products": 4}
    assert ledger["N"] == {"reactants": 1, "products": 1}
    assert all(isinstance(value, int) for row in ledger.values() for value in row.values())
    assert element_deltas(reaction, _open_system_species()) == {"H": 0, "N": 0}


def test_reaction_ledger_refuses_to_answer_without_a_species_ir() -> None:
    reaction = codec.reaction_ir_from_json(_text(OPEN_SYSTEM))
    species = _open_system_species()
    species.pop("external.cccp.chemistry.proton")
    assert missing_species_refs(reaction, species) == ("external.cccp.chemistry.proton",)
    with pytest.raises(LedgerIncompleteError, match="missing"):
        reaction_ledger(reaction, species)


def test_missing_species_ir_is_a_warning_not_an_error() -> None:
    reaction = codec.reaction_ir_from_json(_text(OPEN_SYSTEM))
    report = validate_reaction(reaction)
    assert report.ok is True
    findings = [
        item for item in report.diagnostics if item.code == "chem.reaction.species_ir_missing"
    ]
    assert {item.object_uid for item in findings} == {
        "artifact.cccp.chemistry.ammonium",
        "artifact.cccp.chemistry.ammonia",
        "external.cccp.chemistry.proton",
        "external.cccp.chemistry.solvent.water",
    }
    assert all(item.object_kind == "participant" for item in findings)


def test_element_imbalance_is_reported_per_element_with_integer_deltas() -> None:
    reaction = codec.reaction_ir_from_json(_text("reaction-ir"))
    species = {
        "artifact.cccp.chemistry.cation": _species(
            "artifact.cccp.chemistry.cation",
            (("atom.cation.C0", "C"), ("atom.cation.H1", "H")),
            charge=1,
        ),
        "artifact.cccp.chemistry.adduct": _species(
            "artifact.cccp.chemistry.adduct",
            (("atom.adduct.C0", "C"), ("atom.adduct.H1", "H"), ("atom.adduct.H2", "H")),
        ),
        "external.cccp.chemistry.proton": _species(
            "external.cccp.chemistry.proton", (("atom.proton.H0", "H"),), charge=1
        ),
        "external.cccp.chemistry.solvent.thf": _species(
            "external.cccp.chemistry.solvent.thf", (("atom.thf.C0", "C"),)
        ),
    }
    report = validate_reaction(reaction, molecular_by_uid=species)
    elements = [
        item for item in report.diagnostics if item.code == "chem.reaction.element_imbalance"
    ]
    assert len(elements) == 1
    assert dict(elements[0].detail) == {
        "element": "H",
        "reactants": 1,
        "products": 3,
        "delta": 2,
    }
    assert elements[0].field_path == "ledger.H"
    assert all(item.severity == "error" for item in elements)


# ── reaction: mapping coverage ───────────────────────────────────────────────


def test_incomplete_mapping_is_an_error_and_a_ghost_declaration_warns() -> None:
    reaction = codec.reaction_ir_from_json(
        _negative_text("unmapped-atom.semantic.reaction-ir.json")
    )
    report = validate_reaction(reaction, molecular_by_uid=_unmapped_species())
    assert report.ok is False
    codes = _codes(report)
    # Two unmapped methyl atoms + four unmapped methanol atoms (3 H + O).
    assert codes.count("chem.reaction.mapping_missing") == 6
    ghost = [
        item for item in report.diagnostics if item.code == "chem.reaction.unresolved_unknown_uid"
    ]
    assert len(ghost) == 1
    assert ghost[0].severity == "warning"
    assert ghost[0].object_uid == "atom.ghost.H9"
    assert "chem.reaction.element_imbalance" in codes


def test_an_unresolved_declaration_suppresses_missing_mapping() -> None:
    reaction = codec.reaction_ir_from_json(
        _negative_text("unmapped-atom.semantic.reaction-ir.json")
    )
    declared = _tampered(
        reaction,
        unresolved=(
            *reaction.unresolved,
            UnresolvedEntry(where="atom_mapping.product_uid", reason="unresolved_import"),
        ),
    )
    product_side = validate_reaction(declared, molecular_by_uid=_unmapped_species())  # type: ignore[arg-type]
    # Only whole-field declarations can suppress a whole side; the methyl atoms
    # are still undeclared gaps and stay errors.
    assert _codes(product_side).count("chem.reaction.mapping_missing") == 2
    assert "chem.reaction.unresolved_unknown_uid" in _codes(product_side)

    both_sides = _tampered(
        reaction,
        unresolved=(
            *reaction.unresolved,
            UnresolvedEntry(where="atom_mapping.product_uid", reason="unresolved_import"),
            UnresolvedEntry(where="atom_mapping.reactant_uid", reason="unresolved_import"),
        ),
    )
    report = validate_reaction(both_sides, molecular_by_uid=_unmapped_species())  # type: ignore[arg-type]
    assert "chem.reaction.mapping_missing" not in _codes(report)
    assert "chem.reaction.unresolved_unknown_uid" in _codes(report)


def test_mapping_entry_with_an_unknown_uid_is_an_error() -> None:
    species = _unmapped_species()
    reaction = ReactionIR(
        participants=(
            Participant(
                species_ref="artifact.cccp.chemistry.methyl", role="reactant", stoichiometry=1
            ),
            Participant(
                species_ref="artifact.cccp.chemistry.methanol", role="product", stoichiometry=1
            ),
        ),
        atom_mapping=(
            AtomMappingEntry(reactant_uid="atom.ghost.C0", product_uid="atom.methanol.C0"),
        ),
    )
    report = validate_reaction(reaction, molecular_by_uid=species)
    findings = [
        item for item in report.diagnostics if item.code == "chem.reaction.mapping_unknown_uid"
    ]
    assert len(findings) == 1
    assert findings[0].severity == "error"
    assert findings[0].object_uid == "atom.ghost.C0"
    assert findings[0].object_kind == "mapping"


def test_mapping_is_not_claimed_when_the_species_irs_are_missing() -> None:
    reaction = codec.reaction_ir_from_json(
        _negative_text("unmapped-atom.semantic.reaction-ir.json")
    )
    report = validate_reaction(reaction)
    assert "chem.reaction.mapping_missing" not in _codes(report)
    assert "chem.reaction.species_ir_missing" in _codes(report)
    # A ghost declaration is still detectable without the species IRs.
    assert "chem.reaction.unresolved_unknown_uid" in _codes(report)


# ── research IR ──────────────────────────────────────────────────────────────


def test_positive_research_ir_has_no_findings() -> None:
    research = codec.research_ir_from_json(_text("research-ir"))
    assert isinstance(research, ResearchIR)
    report = validate_research(research)
    assert report.diagnostics == ()


def test_underdeclared_research_fixture_warns_without_erroring() -> None:
    research = codec.research_ir_from_json(
        _negative_text("underdeclared-research.semantic.research-ir.json")
    )
    report = validate_research(research)
    assert report.ok is True, [item.cause for item in report.diagnostics]
    assert set(_codes(report)) == {
        "chem.research.required_evidence_missing",
        "chem.research.hypothesis_without_disconfirming_evidence",
        "chem.research.unresolved_unknown_field",
    }
    assert report.counts == {"error": 0, "warning": 3, "info": 0}
    assert all(item.severity == "warning" for item in report.diagnostics)


def test_empty_hypotheses_warn() -> None:
    research = codec.research_ir_from_json(_text("research-ir"))
    empty = _tampered(research, competing_hypotheses=())
    report = validate_research(empty)  # type: ignore[arg-type]
    assert _codes(report) == ["chem.research.empty_hypotheses"]
    assert report.diagnostics[0].object_uid == research.question.question_id


def test_evidence_outside_the_question_contract_warns() -> None:
    research = codec.research_ir_from_json(_text("research-ir"))
    widened = _tampered(
        research,
        required_evidence_types=(*research.required_evidence_types, "thermochemistry"),
    )
    report = validate_research(widened)  # type: ignore[arg-type]
    assert _codes(report) == ["chem.research.evidence_not_in_question"]
    assert report.ok is True


def test_research_unresolved_field_that_resolves_is_not_reported() -> None:
    research = codec.research_ir_from_json(_text("research-ir"))
    # `electronic_state` and `question.required_evidence_types` both resolve.
    resolved = _tampered(
        research,
        unresolved=(
            UnresolvedEntry(where="electronic_state", reason="not_specified"),
            UnresolvedEntry(where="question.required_evidence_types", reason="not_specified"),
        ),
    )
    assert validate_research(resolved).diagnostics == ()  # type: ignore[arg-type]
    dangling = _tampered(
        research,
        unresolved=(UnresolvedEntry(where="question.nope.deep", reason="not_specified"),),
    )
    report = validate_research(dangling)  # type: ignore[arg-type]
    assert _codes(report) == ["chem.research.unresolved_unknown_field"]


# ── entry points ─────────────────────────────────────────────────────────────


def test_validate_all_combines_and_dedupes() -> None:
    molecular = _positive_molecular()
    reaction = codec.reaction_ir_from_json(_text(OPEN_SYSTEM))
    research = codec.research_ir_from_json(_text("research-ir"))
    species = {**_open_system_species(), molecular.source.artifact_id: molecular}
    combined = validate_all(
        molecular=molecular,
        reaction=reaction,
        research=research,
        molecular_by_uid=species,
    )
    assert combined.diagnostics == ()
    assert combined.to_dict()["counts"] == {"error": 0, "info": 0, "warning": 0}

    noisy = _tampered(molecular, charge=Unknown("charge_required"), multiplicity=Unknown())
    mixed = validate_all(molecular=noisy, reaction=reaction)  # type: ignore[arg-type]
    # Two unknown-state warnings from the molecule plus the missing species IRs
    # of the reaction (no ``molecular_by_uid`` here).
    unknown = [item for item in mixed.diagnostics if item.code == "chem.ir.unknown_state"]
    assert len(unknown) == 2
    assert mixed.counts["warning"] == len(mixed.diagnostics)
    assert mixed.ok is True
    once = DiagnosticReport(diagnostics=mixed.diagnostics)
    assert mixed.to_json() == once.to_json()


def test_validate_all_needs_an_object() -> None:
    with pytest.raises(SemanticCheckError, match="at least one"):
        validate_all()


@pytest.mark.parametrize(
    ("function", "payload"),
    [
        (validate_molecular, "reaction-ir"),
        (validate_reaction, "molecular-ir"),
        (validate_research, "molecular-ir"),
    ],
)
def test_wrong_ir_kind_is_rejected(function, payload: str) -> None:
    decoders = {
        "molecular-ir": codec.molecular_ir_from_json,
        "reaction-ir": codec.reaction_ir_from_json,
    }
    with pytest.raises(SemanticCheckError, match="expects a"):
        function(decoders[payload](_text(payload)))


def test_all_semantic_negatives_decode_but_are_not_silent() -> None:
    cases = [
        (
            "unknown-charge.semantic.molecular-ir.json",
            codec.molecular_ir_from_json,
            validate_molecular,
        ),
        (
            "unmapped-atom.semantic.reaction-ir.json",
            codec.reaction_ir_from_json,
            lambda ir: validate_reaction(ir, molecular_by_uid=_unmapped_species()),
        ),
        (
            "underdeclared-research.semantic.research-ir.json",
            codec.research_ir_from_json,
            validate_research,
        ),
    ]
    for name, decode, validate in cases:
        text = _negative_text(name)
        ir = decode(text)
        report = validate(ir)
        assert report.diagnostics, f"{name} decoded but produced no finding"
        assert report.to_json() == report.merged_with().to_json()
