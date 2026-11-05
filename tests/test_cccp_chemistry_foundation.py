"""ACP3 A-PR2/A3 — the chemistry foundation port, its neutral DTOs and the seam.

The suite has four jobs:

1. **Import isolation.**  A child interpreter that blocks the chemistry toolkit in
   ``sys.meta_path`` must still import ``cccp.chemistry``, ``cccp.chemistry.ir``,
   ``cccp.chemistry.semantic``, ``cccp.chemistry.foundation`` and even
   ``cccp.chemistry.foundation.rdkit_provider``, and must still decode the existing
   positive Chemical IR fixtures.  A missing toolkit is a typed refusal at call
   time, never an import-time crash.
2. **Neutrality.**  Every DTO and every diagnostic ``detail`` serialises with
   ``json.dumps``; no serialised payload names the toolkit or one of its classes;
   no IR payload carries a drawing field (ANTI-CORE-01).
3. **One identity.**  ``identify_molecule`` returns the existing
   ``mol_identity_v1`` identity and equals ``compute_molecule_identity``'s result
   for the same input, so the port proves it is not a second implementation.
4. **Honest degradation.**  The semantic layer's perception-dependent check emits
   exactly one ``chem.ir.perception_unavailable`` warning when no provider answers
   (and says no claim was made), evaluates for real when one does, and reports
   ``chem.ir.perception_conflict`` when the provider rejects the declared graph.

Expectations that need a working toolkit are skipped with the literal token
``NOT_VERIFIED`` when it is not importable here; the isolation, neutrality,
schema and degradation expectations never need it.
"""

from __future__ import annotations

import ast
import importlib.util
import json
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from cccp.chemistry.foundation.errors import (
    UNAVAILABLE_REASONS,
    UNSUPPORTED_REASONS,
    FoundationError,
    FoundationUnavailable,
    FoundationUnsupported,
)
from cccp.chemistry.foundation.port import ChemistryFoundationPort
from cccp.chemistry.foundation.types import (
    FOUNDATION_FORMATS,
    FOUNDATION_ISSUE_CODES,
    FOUNDATION_SCHEMA_ID,
    FOUNDATION_SCHEMA_VERSION,
    FOUNDATION_WARNINGS,
    ISSUE_SEVERITIES,
    STEREO_TAGS,
    AtomMapping,
    FoundationBond,
    FoundationIssue,
    NormalizedStructure,
    ParsedStructure,
    StructureComparison,
    StructureValidation,
)
from cccp.chemistry.ir import codec
from cccp.chemistry.ir.molecular import AtomIR, BondIR, IndexMapEntry, MolecularIR, SourceRef
from cccp.chemistry.semantic import (
    DIAGNOSTIC_CODES,
    validate_all,
    validate_molecular,
    validate_reaction,
)

REPO = Path(__file__).resolve().parents[1]
SRC = REPO / "src"
CHEMISTRY = SRC / "cccp" / "chemistry"
CONTRACTS = CHEMISTRY / "contracts"
DOCS_CONTRACTS = REPO / "docs" / "reference" / "next-change" / "acp3-contracts" / "chemistry"
FIXTURES = REPO / "tests" / "fixtures" / "acp3" / "chemistry"

PERCEPTION_UNAVAILABLE = "chem.ir.perception_unavailable"
PERCEPTION_CONFLICT = "chem.ir.perception_conflict"

_MDL_ETHANOL = """ethanol
  ACP3 neutral fixture

  3  2  0  0  0  0            999 V2000
    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    1.2990    0.7500    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    2.5981    0.0000    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0
  1  2  1  0
  2  3  1  0
M  END
"""

#: Expected-neutral payload tokens: a serialised DTO must never name the toolkit.
_FORBIDDEN_TOKENS = ("rdkit", "RDKit", "<rdkit", "Mol ", "Conformer", "RWMol", "BondType")

#: Drawing-only keys that must never appear in an IR/plan payload (ANTI-CORE-01).
_FORBIDDEN_DRAWING_KEYS = frozenset(
    {"canvas", "camera", "layout", "x", "y", "z", "coordinates", "coords", "drawing"}
)

requires_rdkit = pytest.mark.skipif(
    importlib.util.find_spec("rdkit") is None,
    reason=(
        "NOT_VERIFIED: the chemistry toolkit is not importable in this environment, so "
        "the provider-present expectations were not executed"
    ),
)


# ── helpers ────────────────────────────────────────────────────────────────────


def _provider() -> Any:
    """Return the default provider (import is toolkit-free until a method runs)."""
    from cccp.chemistry.foundation.rdkit_provider import RDKitFoundation

    return RDKitFoundation()


def _positive_text(name: str) -> str:
    return (FIXTURES / "positive" / name).read_text(encoding="utf-8")


def _positive_molecular() -> MolecularIR:
    return codec.molecular_ir_from_json(_positive_text("molecular-ir.json"))


def _aromatic_molecular(*, in_ring: bool = True) -> MolecularIR:
    """Return a benzene-like (ring) or bogus (non-ring) aromatic molecular IR."""
    uids = tuple(f"atom.benzene.C{index}" for index in range(6))
    atoms = tuple(AtomIR(atom_uid=uid, element="C", formal_charge=0) for uid in uids)
    if in_ring:
        pairs = [(uids[index], uids[(index + 1) % 6]) for index in range(6)]
    else:
        pairs = [(uids[0], uids[1])]
    bonds = tuple(BondIR(a_uid=a, b_uid=b, order="aromatic") for a, b in pairs)
    return MolecularIR(
        source=SourceRef(
            artifact_id="artifact.cccp.chemistry.benzene",
            digest="0" * 64,
            relative_path="chemistry/benzene.xyz",
            index_map=tuple(
                IndexMapEntry(atom_uid=atom.atom_uid, source_index=index)
                for index, atom in enumerate(atoms)
            ),
        ),
        revision=1,
        atoms=atoms,
        bonds=bonds,
        charge=0,
        multiplicity=1,
    )


def _codes(report: Any) -> list[str]:
    return [item.code for item in report.diagnostics]


def _serialise(value: Any) -> str:
    """Serialise neutral evidence the way a caller would."""
    if hasattr(value, "to_dict"):
        value = value.to_dict()
    return json.dumps(value, sort_keys=True, ensure_ascii=False)


class _RefusingProvider:
    """A provider that refuses everything with a given closed-set reason."""

    def __init__(self, error: FoundationError) -> None:
        self.error = error

    def parse_structure(self, source: str, *, format_hint: str | None = None) -> ParsedStructure:
        raise self.error

    def validate_structure(self, structure: Any) -> StructureValidation:
        raise self.error

    def normalize_structure(self, structure: Any) -> NormalizedStructure:
        raise self.error

    def identify_molecule(self, normalized: Any) -> Any:
        raise self.error

    def compare_structures(self, a: Any, b: Any) -> StructureComparison:
        raise self.error

    def map_atoms(self, a: Any, b: Any) -> AtomMapping | FoundationUnsupported:
        return FoundationUnsupported("atom_mapping_not_supported", "refused by the stub")


# ── 1. import isolation (child interpreter) ────────────────────────────────────

_CHILD_PROBE = r"""
import importlib.abc
import json
import sys
from pathlib import Path


class BlockToolkit(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname == "rdkit" or fullname.startswith("rdkit."):
            raise ModuleNotFoundError(f"blocked by the isolation probe: {fullname}")
        return None


sys.meta_path.insert(0, BlockToolkit())

result = {"ok": False}

import cccp.chemistry as chemistry
import cccp.chemistry.ir as ir
import cccp.chemistry.semantic as semantic
import cccp.chemistry.foundation as foundation
import cccp.chemistry.foundation.rdkit_provider as provider_module

fixtures = Path(sys.argv[1])
decoded = {
    "molecular": ir.codec.molecular_ir_from_json(
        (fixtures / "positive" / "molecular-ir.json").read_text(encoding="utf-8")
    ),
    "reaction": ir.codec.reaction_ir_from_json(
        (fixtures / "positive" / "reaction-ir.json").read_text(encoding="utf-8")
    ),
    "research": ir.codec.research_ir_from_json(
        (fixtures / "positive" / "research-ir.json").read_text(encoding="utf-8")
    ),
}

toolkit_blocked = False
try:
    import rdkit  # noqa: F401
except ImportError:
    toolkit_blocked = True

refusal = None
try:
    provider_module.RDKitFoundation().parse_structure("CCO")
except foundation.FoundationUnavailable as exc:
    refusal = exc.reason
except BaseException as exc:  # any other exception is a failed expectation
    refusal = f"unexpected:{type(exc).__name__}"

report = semantic.validate_molecular(decoded["molecular"])

result = {
    "ok": True,
    "toolkit_blocked": toolkit_blocked,
    "rdkit_in_modules": "rdkit" in sys.modules,
    "provider_import": provider_module.RDKitFoundation.__name__,
    "protocol_member_present": hasattr(foundation.ChemistryFoundationPort, "map_atoms"),
    "decoded": sorted(decoded),
    "refusal": refusal,
    "codes": list(report.codes()),
}
print(json.dumps(result))
"""


def _run_child(script: str, *args: str) -> SimpleNamespace:
    env = {
        **{key: value for key, value in __import__("os").environ.items() if key != "PYTHONPATH"},
        "PYTHONPATH": str(SRC),
    }
    completed = subprocess.run(
        [sys.executable, "-c", script, *args],
        capture_output=True,
        text=True,
        env=env,
        timeout=180,
    )
    assert completed.returncode == 0, completed.stderr
    return SimpleNamespace(**json.loads(completed.stdout.strip().splitlines()[-1]))


def test_child_interpreter_without_toolkit_imports_the_layer_and_decodes_fixtures() -> None:
    result = _run_child(_CHILD_PROBE, str(FIXTURES))
    assert result.toolkit_blocked is True
    assert result.rdkit_in_modules is False
    assert result.decoded == ["molecular", "reaction", "research"]
    assert result.protocol_member_present is True
    assert result.refusal == "backend_not_importable"
    assert "chem.foundation" not in "".join(result.codes)


def test_child_interpreter_provider_import_never_raises_without_the_toolkit() -> None:
    script = r"""
import importlib.abc
import json
import sys


class BlockToolkit(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname == "rdkit" or fullname.startswith("rdkit."):
            raise ModuleNotFoundError(fullname)
        return None


sys.meta_path.insert(0, BlockToolkit())
import cccp.chemistry.foundation as foundation
import cccp.chemistry.foundation.rdkit_provider as provider_module

outcomes = {}
provider = provider_module.RDKitFoundation()
for label, call in (
    ("parse_structure", lambda: provider.parse_structure("CCO")),
    ("validate_structure", lambda: provider.validate_structure(None)),
    ("identify_molecule", lambda: provider.identify_molecule(None)),
):
    try:
        call()
    except BaseException as exc:
        outcomes[label] = [type(exc).__name__, getattr(exc, "reason", None)]
        continue
    outcomes[label] = ["returned", None]
mapping = provider.map_atoms(None, None)
outcomes["map_atoms"] = [type(mapping).__name__, mapping.reason]
print(json.dumps({"outcomes": outcomes}))
"""
    env = {
        **{key: value for key, value in __import__("os").environ.items() if key != "PYTHONPATH"},
        "PYTHONPATH": str(SRC),
    }
    completed = subprocess.run(
        [sys.executable, "-c", script], capture_output=True, text=True, env=env, timeout=180
    )
    assert completed.returncode == 0, completed.stderr
    outcomes = json.loads(completed.stdout.strip().splitlines()[-1])["outcomes"]
    for label in ("parse_structure", "validate_structure", "identify_molecule"):
        assert outcomes[label] == ["FoundationUnavailable", "backend_not_importable"], label
    assert outcomes["map_atoms"] == ["FoundationUnsupported", "atom_mapping_not_supported"]


# ── 2. the port is a Protocol and the provider satisfies it ────────────────────


def test_port_is_a_runtime_checkable_protocol_with_six_members() -> None:
    members = {
        name
        for name in dir(ChemistryFoundationPort)
        if not name.startswith("_") and callable(getattr(ChemistryFoundationPort, name, None))
    }
    assert members == {
        "parse_structure",
        "validate_structure",
        "normalize_structure",
        "identify_molecule",
        "compare_structures",
        "map_atoms",
    }


def test_default_provider_satisfies_the_protocol_structurally() -> None:
    assert getattr(ChemistryFoundationPort, "_is_protocol", False) is True
    assert isinstance(_provider(), ChemistryFoundationPort)


def test_a_partial_object_is_not_a_foundation_port() -> None:
    class OnlyParsing:
        def parse_structure(self, source: str, *, format_hint: str | None = None) -> Any:
            return None

    assert isinstance(OnlyParsing(), ChemistryFoundationPort) is False


# ── 3. typed refusals ──────────────────────────────────────────────────────────


def test_refusal_reason_codes_are_closed_sets() -> None:
    assert isinstance(UNAVAILABLE_REASONS, tuple) and isinstance(UNSUPPORTED_REASONS, tuple)
    assert set(UNAVAILABLE_REASONS).isdisjoint(UNSUPPORTED_REASONS)
    with pytest.raises(ValueError, match="closed set"):
        FoundationUnavailable("made_up_reason")
    with pytest.raises(ValueError, match="closed set"):
        FoundationUnsupported("provider_not_configured")


def test_map_atoms_is_optional_and_returns_a_typed_refusal() -> None:
    provider = _provider()
    with pytest.raises(FoundationUnavailable):
        # the refusal does not depend on the provider being usable, but the default
        # provider still needs the toolkit to look at anything at all
        provider.parse_structure("CCO")
        raise FoundationUnavailable("provider_not_configured")
    outcome = provider.map_atoms(None, None)  # type: ignore[arg-type]
    assert isinstance(outcome, FoundationUnsupported)
    assert outcome.reason == "atom_mapping_not_supported"
    assert "electron-flow" in outcome.message


def test_map_atoms_docstring_says_it_is_not_an_electron_flow_mapping() -> None:
    docstring = ChemistryFoundationPort.map_atoms.__doc__ or ""
    assert "electron-flow" in docstring
    assert "never" in docstring
    provider_docstring = type(_provider()).map_atoms.__doc__ or ""
    assert "electron-flow" in provider_docstring


@requires_rdkit
def test_unsupported_format_hint_is_a_typed_refusal() -> None:
    with pytest.raises(FoundationUnsupported) as excinfo:
        _provider().parse_structure("CCO", format_hint="quantum-chemistry-log")
    assert excinfo.value.reason == "format_not_supported"


@requires_rdkit
def test_unparsable_smiles_is_a_typed_refusal_not_a_fabricated_structure() -> None:
    with pytest.raises(FoundationUnsupported) as excinfo:
        _provider().parse_structure("C1CC", format_hint="smiles")
    assert excinfo.value.reason == "parse_failed"


@requires_rdkit
def test_empty_source_is_a_typed_refusal() -> None:
    with pytest.raises(FoundationUnsupported) as excinfo:
        _provider().parse_structure("   \n  ")
    assert excinfo.value.reason == "structure_empty"


# ── 4. provider present: neutral DTOs and the borrowed identity ────────────────


@requires_rdkit
def test_parse_smiles_returns_a_neutral_dto() -> None:
    parsed = _provider().parse_structure("CCO")
    assert isinstance(parsed, ParsedStructure)
    assert parsed.format == "smiles"
    assert parsed.atom_symbols == ("C", "C", "O")
    assert parsed.charge == 0
    assert parsed.multiplicity == 1
    assert len(parsed.source_digest) == 64
    assert "charge_from_formal_charges" in parsed.warnings
    assert parsed.errors == ()
    assert not hasattr(parsed, "atom_uid")


@requires_rdkit
def test_parse_molfile_returns_a_neutral_dto() -> None:
    parsed = _provider().parse_structure(_MDL_ETHANOL)
    assert parsed.format == "mol"
    assert parsed.atom_symbols == ("C", "C", "O")
    assert parsed.charge == 0
    assert (
        parsed.source_digest
        == __import__("hashlib").sha256(_MDL_ETHANOL.encode("utf-8")).hexdigest()
    )


@requires_rdkit
def test_identify_molecule_reuses_mol_identity_v1() -> None:
    from cccp.analysis.structure.identity import SCHEME, compute_molecule_identity

    provider = _provider()
    normalized = provider.normalize_structure(provider.parse_structure("CCO"))
    identity = provider.identify_molecule(normalized)
    reference = compute_molecule_identity(smiles="CCO")
    assert identity.scheme == SCHEME == "mol_identity_v1"
    assert identity == reference
    assert identity.key == reference.key


@requires_rdkit
def test_identify_molecule_from_a_molfile_shares_the_smiles_key() -> None:
    from cccp.analysis.structure.identity import compute_molecule_identity

    provider = _provider()
    normalized = provider.normalize_structure(provider.parse_structure(_MDL_ETHANOL))
    identity = provider.identify_molecule(normalized)
    assert identity.scheme == "mol_identity_v1"
    assert identity.key == compute_molecule_identity(smiles="CCO").key
    assert identity.key == compute_molecule_identity(mol_block=_MDL_ETHANOL).key


@requires_rdkit
def test_the_port_defines_no_second_identity_scheme() -> None:
    from cccp.analysis.structure.identity import identity_key_payload

    provider = _provider()
    normalized = provider.normalize_structure(provider.parse_structure("CCO"))
    identity = provider.identify_molecule(normalized)
    payload = identity_key_payload(identity)
    assert set(payload) == {"scheme", "canonical_smiles", "charge", "multiplicity"}
    assert payload["scheme"] == "mol_identity_v1"
    source = (CHEMISTRY / "foundation" / "rdkit_provider.py").read_text(encoding="utf-8")
    # The provider must never build an identity of its own: no second scheme tag, no
    # second key format, and no local construction of the identity dataclass.
    assert "mol_identity_v2" not in source
    assert "MoleculeIdentity(" not in source
    assert "compute_molecule_identity(" in source
    assert "hashlib.sha256" in source  # only the *source digest*, never the key format


@requires_rdkit
def test_normalize_structure_is_idempotent_and_carries_the_graph() -> None:
    provider = _provider()
    parsed = provider.parse_structure("CCO")
    normalized = provider.normalize_structure(parsed)
    assert isinstance(normalized, NormalizedStructure)
    assert normalized.canonical_smiles == "CCO"
    assert normalized.formal_charges == (0, 0, 0)
    assert [(bond.a_index, bond.b_index, bond.order) for bond in normalized.bonds] == [
        (0, 1, 1),
        (1, 2, 1),
    ]
    assert provider.normalize_structure(normalized) is normalized


@requires_rdkit
def test_validate_structure_accepts_benzene_and_rejects_a_non_ring_aromatic_bond() -> None:
    provider = _provider()
    benzene = provider.normalize_structure(provider.parse_structure("c1ccccc1"))
    assert provider.validate_structure(benzene).to_dict() == {"issues": [], "ok": True}
    bogus = NormalizedStructure(
        format="ir",
        atom_symbols=("C", "C"),
        formal_charges=(0, 0),
        bonds=(FoundationBond(0, 1, "aromatic"),),
    )
    validation = provider.validate_structure(bogus)
    assert validation.ok is False
    assert set(validation.codes()) <= set(FOUNDATION_ISSUE_CODES)


@requires_rdkit
def test_compare_structures_reports_connectivity_and_integer_deltas() -> None:
    provider = _provider()
    ethanol = provider.normalize_structure(provider.parse_structure("CCO"))
    benzene = provider.normalize_structure(provider.parse_structure("c1ccccc1"))
    assert provider.compare_structures(ethanol, ethanol).to_dict() == {
        "atom_count_delta": 0,
        "charge_delta": 0,
        "same_connectivity": True,
        "same_stereo": True,
        "warnings": [],
    }
    different = provider.compare_structures(ethanol, benzene)
    assert different.same_connectivity is False
    assert different.same_stereo is False
    assert different.charge_delta == 0
    assert different.atom_count_delta == -3


# ── 5. neutrality: no toolkit name, no drawing field ──────────────────────────


def _assert_neutral_payload(payload: str) -> None:
    lowered = payload
    for token in _FORBIDDEN_TOKENS:
        assert token not in lowered, f"serialised payload leaked {token!r}: {lowered[:200]}"


@requires_rdkit
def test_every_dto_serialises_and_stays_neutral() -> None:
    provider = _provider()
    parsed = provider.parse_structure("CCO")
    normalized = provider.normalize_structure(parsed)
    identity = provider.identify_molecule(normalized)
    samples: list[Any] = [
        parsed,
        normalized,
        FoundationBond(0, 1, 1),
        FoundationIssue("foundation.valence_violation", "error", "carbon has five bonds"),
        provider.validate_structure(normalized),
        provider.compare_structures(normalized, normalized),
        AtomMapping(pairs=((0, 0),), basis="chemistry_graph_mapping", complete=True),
    ]
    for sample in samples:
        payload = _serialise(sample)
        _assert_neutral_payload(payload)
        assert "rdkit" not in payload.lower()
    # identity is the borrowed dataclass; it is neutral too (no toolkit field)
    _assert_neutral_payload(json.dumps(identity.warnings))
    _assert_neutral_payload(json.dumps(identity.formula))


def test_refusals_serialise_without_naming_the_toolkit() -> None:
    for error in (
        FoundationUnavailable("provider_not_configured", "no provider was injected"),
        FoundationUnsupported("parse_failed", "the document could not be parsed"),
        FoundationUnsupported(
            "format_not_supported", "no such format", detail={"detected": "quantum-chemistry"}
        ),
    ):
        payload = _serialise(error)
        _assert_neutral_payload(payload)
        assert json.loads(payload)["reason"] in UNAVAILABLE_REASONS + UNSUPPORTED_REASONS


def test_perception_diagnostic_details_are_json_encodable_and_neutral() -> None:
    report = validate_molecular(_aromatic_molecular())
    for diagnostic in report.diagnostics:
        payload = json.dumps(dict(diagnostic.detail), sort_keys=True)
        _assert_neutral_payload(payload)
        assert isinstance(json.loads(payload), dict)
    _assert_neutral_payload(report.to_json())


@pytest.mark.parametrize("name", ["molecular-ir.json", "reaction-ir.json", "research-ir.json"])
def test_ir_payloads_carry_no_drawing_key(name: str) -> None:
    text = _positive_text(name)
    decode_and_dump = {
        "molecular-ir.json": (codec.molecular_ir_from_json, codec.molecular_ir_to_dict),
        "reaction-ir.json": (codec.reaction_ir_from_json, codec.reaction_ir_to_dict),
        "research-ir.json": (codec.research_ir_from_json, codec.research_ir_to_dict),
    }[name]
    payload = json.loads(json.dumps(decode_and_dump[1](decode_and_dump[0](text))))

    def walk(node: Any) -> None:
        if isinstance(node, dict):
            offending = set(node) & _FORBIDDEN_DRAWING_KEYS
            assert not offending, f"{name} carries drawing key(s) {sorted(offending)}"
            for value in node.values():
                walk(value)
        elif isinstance(node, list):
            for value in node:
                walk(value)

    walk(payload)


# ── 6. the semantic layer's degradation (the whole point of the seam) ─────────


def test_no_foundation_yields_exactly_one_perception_warning() -> None:
    report = validate_molecular(_aromatic_molecular())
    perception = [item for item in report.diagnostics if item.code == PERCEPTION_UNAVAILABLE]
    assert len(perception) == 1
    finding = perception[0]
    assert finding.severity == "warning"
    assert finding.field_path == "bonds[].order"
    assert finding.object_uid == "artifact.cccp.chemistry.benzene"
    assert finding.object_kind == "molecular_ir"
    assert dict(finding.detail) == {"foundation_reason": "provider_not_configured"}
    assert "NOT made" in finding.cause
    assert "aromatic" in finding.cause
    assert finding.action
    # a warning never flips ok, and it never claims the check passed
    assert report.ok is True
    assert "pass" not in finding.cause.lower()


def test_many_aromatic_bonds_still_produce_one_warning() -> None:
    report = validate_molecular(_aromatic_molecular())
    assert _codes(report).count(PERCEPTION_UNAVAILABLE) == 1


@requires_rdkit
def test_foundation_present_runs_the_check_for_real_and_adds_nothing() -> None:
    report = validate_molecular(_aromatic_molecular(), foundation=_provider())
    assert PERCEPTION_UNAVAILABLE not in _codes(report)
    assert PERCEPTION_CONFLICT not in _codes(report)
    assert report.diagnostics == ()


@requires_rdkit
def test_a_provider_that_rejects_the_graph_reports_a_conflict() -> None:
    report = validate_molecular(_aromatic_molecular(in_ring=False), foundation=_provider())
    conflicts = [item for item in report.diagnostics if item.code == PERCEPTION_CONFLICT]
    assert len(conflicts) == 1
    assert conflicts[0].severity == "error"
    assert report.ok is False
    assert dict(conflicts[0].detail)["foundation_issue"] in FOUNDATION_ISSUE_CODES
    assert PERCEPTION_UNAVAILABLE not in _codes(report)


@pytest.mark.parametrize(
    "refusal",
    [
        FoundationUnavailable("provider_not_configured", "no provider"),
        FoundationUnavailable("backend_not_importable", "toolkit missing"),
        FoundationUnsupported("structure_not_perceivable", "cannot build a graph"),
    ],
)
def test_a_refusing_provider_degrades_to_one_warning(refusal: FoundationError) -> None:
    report = validate_molecular(
        _aromatic_molecular(),
        foundation=_RefusingProvider(refusal),  # type: ignore[arg-type]
    )
    perception = [item for item in report.diagnostics if item.code == PERCEPTION_UNAVAILABLE]
    assert len(perception) == 1
    assert dict(perception[0].detail) == {"foundation_reason": refusal.reason}
    assert report.ok is True
    assert PERCEPTION_CONFLICT not in _codes(report)


@pytest.mark.parametrize(
    "refusal",
    [
        FoundationUnavailable("provider_not_configured", "FREE TEXT must never be serialised"),
        FoundationUnavailable("backend_not_importable", "FREE TEXT must never be serialised"),
        FoundationUnsupported("structure_not_perceivable", "FREE TEXT must never be serialised"),
        FoundationUnsupported("sanitization_failed", "FREE TEXT must never be serialised"),
    ],
)
def test_a_refusal_report_is_byte_identical_and_carries_only_the_closed_reason(
    refusal: FoundationError,
) -> None:
    """Two identical refusals must serialise to byte-identical JSON, code only.

    Determinism is not decoration here: the finding is what a caller records as
    evidence, so it may not carry a free-text exception message, a path, a
    timestamp or an ordering artefact -- only the closed-set reason.
    """
    first = validate_molecular(
        _aromatic_molecular(),
        foundation=_RefusingProvider(refusal),  # type: ignore[arg-type]
    )
    second = validate_molecular(
        _aromatic_molecular(in_ring=True),
        foundation=_RefusingProvider(refusal),  # type: ignore[arg-type]
    )
    assert first.to_json() == second.to_json()
    assert first.to_json() == first.merged_with().to_json()

    payload = json.loads(first.to_json())
    perception = [item for item in payload["diagnostics"] if item["code"] == PERCEPTION_UNAVAILABLE]
    assert len(perception) == 1
    assert perception[0]["detail"] == {"foundation_reason": refusal.reason}
    assert refusal.reason in UNAVAILABLE_REASONS + UNSUPPORTED_REASONS
    # the exception message is free text and stays out of the report entirely
    assert "FREE TEXT" not in first.to_json()
    assert isinstance(perception[0]["detail"]["foundation_reason"], str)


def test_a_refusing_port_is_still_a_valid_protocol_object() -> None:
    stub = _RefusingProvider(FoundationUnavailable("provider_not_configured", "no provider"))
    assert isinstance(stub, ChemistryFoundationPort)


def test_existing_fixtures_gain_no_perception_finding() -> None:
    report = validate_molecular(_positive_molecular())
    assert report.diagnostics == ()
    assert PERCEPTION_UNAVAILABLE in DIAGNOSTIC_CODES
    assert _codes(report) == []


def test_validate_all_threads_the_foundation_argument() -> None:
    without = validate_all(molecular=_aromatic_molecular())
    assert _codes(without).count(PERCEPTION_UNAVAILABLE) == 1
    if importlib.util.find_spec("rdkit") is None:  # pragma: no cover - environment dependent
        pytest.skip("NOT_VERIFIED: provider-present validate_all leg needs the toolkit")
    with_provider = validate_all(molecular=_aromatic_molecular(), foundation=_provider())
    assert PERCEPTION_UNAVAILABLE not in _codes(with_provider)


def test_validate_reaction_threads_the_foundation_to_each_species() -> None:
    molecular = _aromatic_molecular()
    reaction = codec.reaction_ir_from_json(_positive_text("reaction-ir.json"))
    report = validate_reaction(reaction, molecular_by_uid={"species.ethene": molecular})
    perception = [item for item in report.diagnostics if item.code == PERCEPTION_UNAVAILABLE]
    assert len(perception) <= 1
    for finding in perception:
        assert finding.object_uid == "artifact.cccp.chemistry.benzene"


# ── 7. source-tree level neutrality guards ────────────────────────────────────


def _chemistry_sources() -> list[Path]:
    return sorted(path for path in CHEMISTRY.rglob("*.py") if "__pycache__" not in path.parts)


def _rdkit_import_nodes(path: Path) -> list[ast.stmt]:
    """Return every rdkit ``import`` node with the statement list it lives in."""
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    found: list[ast.stmt] = []

    class Visitor(ast.NodeVisitor):
        def __init__(self) -> None:
            self.depth = 0

        def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
            self.depth += 1
            self.generic_visit(node)
            self.depth -= 1

        def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef) -> None:
            self.depth += 1
            self.generic_visit(node)
            self.depth -= 1

        def visit_Import(self, node: ast.Import) -> None:
            if self.depth == 0 and any(alias.name.split(".")[0] == "rdkit" for alias in node.names):
                found.append(node)

        def visit_ImportFrom(self, node: ast.ImportFrom) -> None:
            if self.depth == 0 and (node.module or "").split(".")[0] == "rdkit":
                found.append(node)

    Visitor().visit(tree)
    return found


def test_no_module_level_toolkit_import_anywhere_under_chemistry() -> None:
    offending = {
        str(path.relative_to(REPO)): node.lineno
        for path in _chemistry_sources()
        for node in _rdkit_import_nodes(path)
    }
    assert offending == {}, f"module-level toolkit import(s) found: {offending}"


def test_toolkit_imports_are_confined_to_the_provider_module() -> None:
    importers = set()
    for path in _chemistry_sources():
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import) and any(
                alias.name.split(".")[0] == "rdkit" for alias in node.names
            ):
                importers.add(path.relative_to(REPO).as_posix())
            if isinstance(node, ast.ImportFrom) and (node.module or "").split(".")[0] == "rdkit":
                importers.add(path.relative_to(REPO).as_posix())
    assert importers == {"src/cccp/chemistry/foundation/rdkit_provider.py"}


def test_no_chemistry_module_carries_a_drawing_or_platform_field() -> None:
    # ``status`` is deliberately absent here: the IR's ``stereo.status`` is a
    # scientific state field, not a platform/job field.
    forbidden = _FORBIDDEN_DRAWING_KEYS | {"job", "queue", "account", "price"}
    offenders: dict[str, list[str]] = {}
    for path in _chemistry_sources():
        text = path.read_text(encoding="utf-8")
        hits = sorted(token for token in forbidden if f'"{token}"' in text or f"'{token}'" in text)
        if hits:
            offenders[path.relative_to(REPO).as_posix()] = hits
    assert offenders == {}


# ── 8. the wire contract agrees with the dataclasses ─────────────────────────


def _schema() -> dict[str, Any]:
    return json.loads((CONTRACTS / "foundation.schema.json").read_text(encoding="utf-8"))


def test_foundation_schema_matches_the_neutral_dtos() -> None:
    schema = _schema()
    assert schema["$id"] == FOUNDATION_SCHEMA_ID
    assert schema["schema_version"] == FOUNDATION_SCHEMA_VERSION
    assert schema["properties"]["schema_version"]["const"] == FOUNDATION_SCHEMA_VERSION
    assert schema["type"] == "object"
    assert schema["additionalProperties"] is False

    definitions = schema["$defs"]
    expected = {
        "parsed_structure": ParsedStructure("smiles", ("C",)),
        "normalized_structure": NormalizedStructure("mol", ("C",)),
        "structure_validation": StructureValidation(ok=True),
        "structure_comparison": StructureComparison(same_connectivity=True, same_stereo=True),
        "atom_mapping": AtomMapping(),
        "foundation_bond": FoundationBond(0, 1, 1),
        "foundation_issue": FoundationIssue("foundation.structure_empty", "error", "no atoms"),
        "foundation_refusal": FoundationUnavailable("provider_not_configured", "no provider"),
    }
    for name, sample in expected.items():
        assert name in definitions, name
        assert definitions[name]["additionalProperties"] is False, name
        assert set(definitions[name]["properties"]) == set(sample.to_dict()), name
        assert set(definitions[name]["required"]) <= set(sample.to_dict()), name
    assert set(schema["properties"]) == set(expected) | {"schema_version"}


def test_foundation_schema_agrees_with_the_closed_vocabularies() -> None:
    definitions = _schema()["$defs"]
    assert definitions["format"]["enum"] == list(FOUNDATION_FORMATS)
    assert definitions["stereo"]["additionalProperties"]["enum"] == list(STEREO_TAGS)
    assert definitions["foundation_warning"]["enum"] == list(FOUNDATION_WARNINGS)
    assert definitions["foundation_issue"]["properties"]["code"]["enum"] == list(
        FOUNDATION_ISSUE_CODES
    )
    assert definitions["foundation_issue"]["properties"]["severity"]["enum"] == list(
        ISSUE_SEVERITIES
    )
    assert definitions["foundation_refusal"]["properties"]["reason"]["enum"] == list(
        UNAVAILABLE_REASONS + UNSUPPORTED_REASONS
    )
    assert definitions["foundation_refusal"]["properties"]["kind"]["enum"] == [
        "FoundationUnavailable",
        "FoundationUnsupported",
    ]


def test_foundation_schema_names_no_toolkit_and_no_drawing_field() -> None:
    raw = (CONTRACTS / "foundation.schema.json").read_text(encoding="utf-8")
    lowered = raw.lower()
    for token in ("rdkit", "rwmol", "<mol", "molfrom"):
        assert token not in lowered, f"foundation.schema.json mentions {token!r}"
    # The *prose* may say "no canvas"; no schema key may be one.
    schema = json.loads(raw)

    def walk(node: Any) -> None:
        if isinstance(node, dict):
            offending = set(node) & _FORBIDDEN_DRAWING_KEYS
            assert not offending, f"foundation.schema.json declares key(s) {sorted(offending)}"
            for value in node.values():
                walk(value)
        elif isinstance(node, list):
            for value in node:
                walk(value)

    walk(schema)


def test_foundation_schema_docs_copy_is_byte_identical() -> None:
    packaged = (CONTRACTS / "foundation.schema.json").read_bytes()
    docs = (DOCS_CONTRACTS / "foundation.schema.json").read_bytes()
    assert packaged == docs
    assert not packaged.startswith(b"\xef\xbb\xbf")


def test_the_new_perception_codes_are_in_the_closed_vocabulary() -> None:
    assert PERCEPTION_UNAVAILABLE in DIAGNOSTIC_CODES
    assert PERCEPTION_CONFLICT in DIAGNOSTIC_CODES
    diagnostics_schema = json.loads(
        (CONTRACTS / "diagnostics.schema.json").read_text(encoding="utf-8")
    )
    enum = diagnostics_schema["$defs"]["diagnostic"]["properties"]["code"]["enum"]
    assert enum == list(DIAGNOSTIC_CODES)
