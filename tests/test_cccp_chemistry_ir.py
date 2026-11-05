"""ACP3 A-PR1 — Chemical IR codec and unknown-state contract tests.

Everything here is dependency-free (stdlib + the ``cccp`` package): no RDKit,
no ORCA, no network.  The fixtures under ``tests/fixtures/acp3/chemistry/`` are
the single source the B line reads by path.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from dataclasses import FrozenInstanceError
from pathlib import Path

import pytest

from cccp.analysis.research._common import SchemaViolationError
from cccp.chemistry.ir import codec
from cccp.chemistry.ir.molecular import MolecularIRError
from cccp.chemistry.ir.reaction import (
    AtomMappingEntry,
    BondChange,
    ExternalParticipant,
    Participant,
    ReactionChargeImbalanceError,
    ReactionIR,
    ReactionMappingError,
)
from cccp.chemistry.ir.unknown import (
    UNKNOWN_REASONS,
    Unknown,
    UnknownStateError,
    UnresolvedEntry,
    read_value,
)

REPO = Path(__file__).resolve().parents[1]
SRC = REPO / "src"
FIXTURES = REPO / "tests" / "fixtures" / "acp3" / "chemistry"
POSITIVE = FIXTURES / "positive"
NEGATIVE = FIXTURES / "negative"


def _text(kind: str) -> str:
    return (POSITIVE / f"{kind}.json").read_text(encoding="utf-8")


# ── canonical round-trip ──────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("kind", "decode", "encode"),
    [
        ("molecular-ir", codec.molecular_ir_from_json, codec.molecular_ir_to_json),
        ("reaction-ir", codec.reaction_ir_from_json, codec.reaction_ir_to_json),
        ("research-ir", codec.research_ir_from_json, codec.research_ir_to_json),
    ],
)
def test_encode_decode_encode_is_byte_identical(kind: str, decode, encode) -> None:
    text = _text(kind)
    assert encode(decode(text)) == text


@pytest.mark.parametrize(
    ("kind", "decode"),
    [
        ("molecular-ir", codec.molecular_ir_from_json),
        ("reaction-ir", codec.reaction_ir_from_json),
        ("research-ir", codec.research_ir_from_json),
    ],
)
def test_dict_and_json_paths_agree(kind: str, decode) -> None:
    text = _text(kind)
    payload = json.loads(text)
    ir = decode(text)
    encode_dict = {
        "molecular-ir": codec.molecular_ir_to_dict,
        "reaction-ir": codec.reaction_ir_to_dict,
        "research-ir": codec.research_ir_to_dict,
    }[kind]
    assert encode_dict(ir) == payload


# ── unknown states ────────────────────────────────────────────────────────────


def test_unknown_states_survive_round_trip() -> None:
    molecular = codec.molecular_ir_from_json(_text("molecular-ir"))
    assert isinstance(molecular.atoms[0].isotope, Unknown)
    assert molecular.atoms[0].isotope.reason == "not_specified"
    assert isinstance(molecular.atoms[0].radical_electrons, Unknown)
    assert molecular.atoms[0].radical_electrons.reason == "not_derived_from_bond_perception"

    reaction = codec.reaction_ir_from_json(_text("reaction-ir"))
    unknown_targets = [
        entry for entry in reaction.atom_mapping if isinstance(entry.product_uid, Unknown)
    ]
    assert len(unknown_targets) == 1
    assert unknown_targets[0].product_uid.reason == "unresolved_import"
    assert reaction.external_participants[1].charge.reason == "not_specified"

    research = codec.research_ir_from_json(_text("research-ir"))
    assert isinstance(research.electronic_state, Unknown)
    assert research.electronic_state.reason == "not_specified"

    assert '"unknown_reason": "unresolved_import"' in codec.reaction_ir_to_json(reaction)


def test_unknown_is_never_coerced_to_zero_or_singlet() -> None:
    unknown = Unknown("charge_required")
    with pytest.raises(UnknownStateError, match="never coerced"):
        read_value(unknown, "molecular_ir.charge")
    assert read_value(0, "molecular_ir.charge") == 0

    with pytest.raises(UnknownStateError):
        Unknown("made_up_reason")
    assert "made_up_reason" not in UNKNOWN_REASONS


def test_unknown_reason_closed_set_is_documented() -> None:
    assert UNKNOWN_REASONS == (
        "not_specified",
        "not_derived_from_bond_perception",
        "charge_required",
        "unresolved_import",
        "not_applicable",
    )
    with pytest.raises(UnknownStateError):
        UnresolvedEntry(where="electronic_state", reason="invented")


# ── atom_uid identity + index map ────────────────────────────────────────────


def test_atom_uid_is_unique_and_index_map_is_preserved() -> None:
    text = _text("molecular-ir")
    molecular = codec.molecular_ir_from_json(text)
    uids = [atom.atom_uid for atom in molecular.atoms]
    assert len(set(uids)) == len(uids)
    mapped = {entry.atom_uid: entry.source_index for entry in molecular.source.index_map}
    assert set(mapped) == set(uids)
    assert mapped["atom.ethene.C0"] == 0

    round_tripped = codec.molecular_ir_from_json(codec.molecular_ir_to_json(molecular))
    assert [(entry.atom_uid, entry.source_index) for entry in round_tripped.source.index_map] == [
        (entry.atom_uid, entry.source_index) for entry in molecular.source.index_map
    ]


def test_index_map_mismatch_and_absolute_paths_are_rejected() -> None:
    payload = json.loads(_text("molecular-ir"))
    payload["source"]["index_map"] = payload["source"]["index_map"][:-1]
    with pytest.raises(MolecularIRError, match="index_map"):
        codec.molecular_ir_from_dict(payload)

    payload = json.loads(_text("molecular-ir"))
    payload["source"]["relative_path"] = "C:/absolute/ethene.xyz"
    with pytest.raises(MolecularIRError, match="relative_path"):
        codec.molecular_ir_from_dict(payload)


# ── closed shape + negative corpus ───────────────────────────────────────────


def test_closed_shape_rejects_unknown_keys() -> None:
    payload = json.loads(_text("molecular-ir"))
    payload["revision_note"] = "kept around"
    with pytest.raises(SchemaViolationError, match="unknown field"):
        codec.molecular_ir_from_dict(payload)


def test_negative_fixtures_are_rejected_with_their_intended_error() -> None:
    cases = [
        ("stale-revision.molecular-ir.json", codec.molecular_ir_from_json, SchemaViolationError),
        (
            "unknown-multiplicity-as-singlet.molecular-ir.json",
            codec.molecular_ir_from_json,
            MolecularIRError,
        ),
        ("unknown-field.molecular-ir.json", codec.molecular_ir_from_json, SchemaViolationError),
        (
            "charge-imbalance.reaction-ir.json",
            codec.reaction_ir_from_json,
            ReactionChargeImbalanceError,
        ),
        (
            "missing-atom-mapping.reaction-ir.json",
            codec.reaction_ir_from_json,
            ReactionMappingError,
        ),
    ]
    for name, decode, expected in cases:
        text = (NEGATIVE / name).read_text(encoding="utf-8")
        with pytest.raises(expected):
            decode(text)


# ── internal consistency guards ──────────────────────────────────────────────


def test_frozen_specs_reject_mutation() -> None:
    ir = codec.molecular_ir_from_dict(json.loads(_text("molecular-ir")))
    with pytest.raises(FrozenInstanceError):
        ir.revision = 4  # type: ignore[misc]


def test_electron_parity_rejects_a_filled_singlet_radical() -> None:
    """A CH3 radical with multiplicity 1 is a coded guess, not a legal state."""
    payload = json.loads(_text("molecular-ir"))
    payload["atoms"] = [
        {
            "atom_uid": "atom.methyl.C0",
            "element": "C",
            "isotope": {"unknown_reason": "not_specified"},
            "formal_charge": 0,
            "radical_electrons": {"unknown_reason": "not_derived_from_bond_perception"},
        },
        *[
            {
                "atom_uid": f"atom.methyl.H{index}",
                "element": "H",
                "isotope": {"unknown_reason": "not_specified"},
                "formal_charge": 0,
                "radical_electrons": {"unknown_reason": "not_derived_from_bond_perception"},
            }
            for index in range(1, 4)
        ],
    ]
    payload["bonds"] = [
        {"a_uid": "atom.methyl.C0", "b_uid": f"atom.methyl.H{index}", "order": 1}
        for index in range(1, 4)
    ]
    payload["source"]["index_map"] = [
        {"atom_uid": atom["atom_uid"], "source_index": index}
        for index, atom in enumerate(payload["atoms"])
    ]
    payload["charge"] = 0
    payload["multiplicity"] = 1
    with pytest.raises(MolecularIRError, match="chemically impossible"):
        codec.molecular_ir_from_dict(payload)


def test_reaction_requires_open_system_partners_to_stay_separate() -> None:
    participant = Participant(
        species_ref="artifact.cccp.chemistry.ethene",
        role="reactant",
        stoichiometry=1,
        charge=0,
    )
    product = Participant(
        species_ref="artifact.cccp.chemistry.adduct",
        role="product",
        stoichiometry=1,
        charge=0,
    )
    with pytest.raises(SchemaViolationError):
        ReactionIR(
            participants=(participant, product),
            external_participants=(
                # Same species_ref as a participant: an open-system partner must
                # never be conflated with a reactant.
                ExternalParticipant(
                    species_ref="artifact.cccp.chemistry.ethene",
                    charge=1,
                    side="product",
                ),
            ),
        )

    with pytest.raises(ReactionMappingError):
        ReactionIR(
            participants=(participant, product),
            atom_mapping=(AtomMappingEntry(reactant_uid="atom.c", product_uid="atom.c"),),
            bond_changes=(
                # No mapping entry for atom.h: the mapping is incomplete.
                BondChange(a_uid="atom.c", b_uid="atom.h", change="formed", to_order=1),
            ),
        )


# ── isolation ────────────────────────────────────────────────────────────────


def test_importing_chemistry_does_not_import_acp() -> None:
    env = dict(os.environ)
    env["PYTHONPATH"] = str(SRC)
    probe = (
        "import json, sys\n"
        "import cccp.chemistry\n"
        "leaked = sorted(m for m in sys.modules if m == 'acp' or m.startswith('acp.'))\n"
        "print(json.dumps({'loaded': 'cccp.chemistry' in sys.modules, 'acp': leaked}))\n"
    )
    proc = subprocess.run(
        [sys.executable, "-c", probe],
        capture_output=True,
        text=True,
        env=env,
        cwd=str(REPO),
        timeout=180,
    )
    assert proc.returncode == 0, proc.stderr
    payload = json.loads(proc.stdout.strip().splitlines()[-1])
    assert payload["loaded"] is True
    assert payload["acp"] == [], f"cccp.chemistry imported acp modules: {payload['acp']}"


def test_chemistry_source_declares_no_acp_import() -> None:
    import ast

    violations: list[str] = []
    for path in sorted((SRC / "cccp" / "chemistry").rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                names = [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom):
                names = [node.module or ""] if node.level == 0 else []
            else:
                continue
            for name in names:
                if name == "acp" or name.startswith("acp."):
                    violations.append(f"{path.name}:{node.lineno}: {name}")
    assert not violations, violations


# ── fixture helper sanity (no writes) ───────────────────────────────────────


def test_fixture_corpus_helper_passes() -> None:
    env = dict(os.environ)
    env["PYTHONPATH"] = str(SRC)
    proc = subprocess.run(
        [sys.executable, str(FIXTURES / "_build_fixtures.py")],
        capture_output=True,
        text=True,
        env=env,
        cwd=str(REPO),
        timeout=180,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
