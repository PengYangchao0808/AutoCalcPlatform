"""JSON <-> dataclass codec for the Chemical IR family (canonical v1).

One unknown-state convention is used everywhere (see ``unknown-states.md``):

* a concrete value is encoded as itself;
* an explicitly-unknown value is encoded as an object
  ``{"unknown_reason": "<closed-set code>"}``.

The codec never emits ``null`` for an unknown scientific value and never turns
an unknown into ``0``/``1`` while decoding.  Canonical text is produced with
:func:`cccp.analysis.research._common.canonical_json` (sorted keys, two-space
indent, trailing newline), so ``encode -> decode -> encode`` is byte-identical.

Payloads are closed shapes: unknown top-level or nested keys are rejected by
:func:`cccp.analysis.research._common.reject_unknown_keys`, and platform/model
fields are rejected by :func:`~cccp.analysis.research._common.reject_forbidden_keys`.

Author: QCcalc Team
"""

from __future__ import annotations

import json
import logging
from collections.abc import Mapping, Sequence
from typing import Any, Final

from cccp.analysis.research._common import (
    SchemaViolationError,
    canonical_json,
    read_schema_version,
    reject_forbidden_keys,
    reject_unknown_keys,
    require_int,
    require_keys,
    require_mapping,
    require_sequence,
    require_string,
)
from cccp.analysis.research.question import (
    ComparisonConditions,
    ElectronicStateRef,
    Question,
)
from cccp.chemistry.ir.molecular import (
    MOLECULAR_IR_SCHEMA_VERSION,
    AtomIR,
    BondIR,
    IndexMapEntry,
    MolecularIR,
    MolecularIRError,
    SourceRef,
    StereoDoubleBondIR,
    StereoSpec,
)
from cccp.chemistry.ir.reaction import (
    REACTION_IR_SCHEMA_VERSION,
    AtomMappingEntry,
    BondChange,
    ExternalParticipant,
    Participant,
    ReactionIR,
    ReactionIRError,
)
from cccp.chemistry.ir.research import (
    RESEARCH_IR_SCHEMA_VERSION,
    Hypothesis,
    ResearchIR,
    ResearchIRError,
    StoppingRule,
)
from cccp.chemistry.ir.unknown import Unknown, UnresolvedEntry

logger = logging.getLogger(__name__)

__all__ = [
    "MOLECULAR_IR_KEYS",
    "REACTION_IR_KEYS",
    "RESEARCH_IR_KEYS",
    "molecular_ir_from_dict",
    "molecular_ir_from_json",
    "molecular_ir_to_dict",
    "molecular_ir_to_json",
    "reaction_ir_from_dict",
    "reaction_ir_from_json",
    "reaction_ir_to_dict",
    "reaction_ir_to_json",
    "research_ir_from_dict",
    "research_ir_from_json",
    "research_ir_to_dict",
    "research_ir_to_json",
]

MOLECULAR_IR_KEYS: Final = frozenset(
    {
        "schema_version",
        "revision",
        "source",
        "charge",
        "multiplicity",
        "atoms",
        "bonds",
        "stereo",
    }
)
_SOURCE_KEYS: Final = frozenset({"artifact_id", "digest", "relative_path", "index_map"})
_INDEX_MAP_KEYS: Final = frozenset({"atom_uid", "source_index"})
_ATOM_KEYS: Final = frozenset(
    {"atom_uid", "element", "isotope", "formal_charge", "radical_electrons"}
)
_BOND_KEYS: Final = frozenset({"a_uid", "b_uid", "order"})
_STEREO_KEYS: Final = frozenset({"status", "centers", "double_bonds"})
_STEREO_BOND_KEYS: Final = frozenset({"a_uid", "b_uid"})

REACTION_IR_KEYS: Final = frozenset(
    {
        "schema_version",
        "revision",
        "participants",
        "atom_mapping",
        "bond_changes",
        "external_participants",
        "unresolved",
    }
)
_PARTICIPANT_KEYS: Final = frozenset({"species_ref", "role", "stoichiometry", "charge"})
_EXTERNAL_KEYS: Final = frozenset({"species_ref", "charge", "stoichiometry", "side"})
_ATOM_MAPPING_KEYS: Final = frozenset({"reactant_uid", "product_uid"})
_BOND_CHANGE_KEYS: Final = frozenset({"a_uid", "b_uid", "change", "from_order", "to_order"})
_UNRESOLVED_KEYS: Final = frozenset({"where", "reason"})

RESEARCH_IR_KEYS: Final = frozenset(
    {
        "schema_version",
        "revision",
        "question",
        "competing_hypotheses",
        "required_evidence_types",
        "comparison_conditions",
        "electronic_state",
        "stopping_rules",
        "unresolved",
    }
)
_HYPOTHESIS_KEYS: Final = frozenset({"hypothesis_id", "statement", "disconfirming_evidence_types"})
_STOPPING_RULE_KEYS: Final = frozenset({"rule_id", "condition", "action"})


# ── shared encode/decode helpers ────────────────────────────────────────────────


def _encode_unknownable(value: Any) -> Any:
    """Encode a concrete value or the :class:`Unknown` sentinel."""
    return value.to_dict() if isinstance(value, Unknown) else value


def _encode_unknownable_object(value: Any) -> Any:
    """Encode an :class:`Unknown` or a science-contract object with ``to_dict``."""
    return value.to_dict() if isinstance(value, (Unknown, ElectronicStateRef)) else value


def _decode_int_or_unknown(payload: Any, where: str) -> int | Unknown:
    if isinstance(payload, Mapping):
        return Unknown.from_dict(payload, where)
    return require_int(payload, where)


def _decode_order(payload: Any, where: str) -> int | str | Unknown:
    if isinstance(payload, Mapping):
        return Unknown.from_dict(payload, where)
    if isinstance(payload, str):
        return require_string(payload, where)
    return require_int(payload, where)


def _optional_int_or_unknown(data: Mapping[str, Any], key: str, where: str) -> int | Unknown:
    if key not in data:
        return Unknown()
    return _decode_int_or_unknown(data[key], f"{where}.{key}")


def _optional_order(data: Mapping[str, Any], key: str, where: str) -> int | str | Unknown:
    if key not in data:
        return Unknown("not_applicable")
    return _decode_order(data[key], f"{where}.{key}")


def _decode_json_text(text: str, where: str) -> dict[str, Any]:
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        raise SchemaViolationError(f"{where}: payload is not valid JSON: {exc}") from exc
    return require_mapping(payload, where)


def _mapping_items(payload: Any, where: str) -> list[Any]:
    return require_sequence(payload, where)


# ── molecular IR ───────────────────────────────────────────────────────────────


def _source_to_dict(source: SourceRef) -> dict[str, Any]:
    return {
        "artifact_id": source.artifact_id,
        "digest": source.digest,
        "relative_path": source.relative_path,
        "index_map": [
            {"atom_uid": entry.atom_uid, "source_index": entry.source_index}
            for entry in source.index_map
        ],
    }


def _source_from_dict(payload: Any, where: str) -> SourceRef:
    data = require_mapping(payload, where)
    reject_unknown_keys(data, _SOURCE_KEYS, where)
    require_keys(data, _SOURCE_KEYS, where)
    index_map = tuple(
        _index_map_entry_from_dict(item, f"{where}.index_map[{index}]")
        for index, item in enumerate(_mapping_items(data["index_map"], f"{where}.index_map"))
    )
    return SourceRef(
        artifact_id=require_string(data["artifact_id"], f"{where}.artifact_id"),
        digest=require_string(data["digest"], f"{where}.digest"),
        relative_path=require_string(data["relative_path"], f"{where}.relative_path"),
        index_map=index_map,
    )


def _index_map_entry_from_dict(payload: Any, where: str) -> IndexMapEntry:
    data = require_mapping(payload, where)
    reject_unknown_keys(data, _INDEX_MAP_KEYS, where)
    require_keys(data, _INDEX_MAP_KEYS, where)
    return IndexMapEntry(
        atom_uid=require_string(data["atom_uid"], f"{where}.atom_uid"),
        source_index=require_int(data["source_index"], f"{where}.source_index", minimum=0),
    )


def _atom_to_dict(atom: AtomIR) -> dict[str, Any]:
    return {
        "atom_uid": atom.atom_uid,
        "element": atom.element,
        "isotope": _encode_unknownable(atom.isotope),
        "formal_charge": _encode_unknownable(atom.formal_charge),
        "radical_electrons": _encode_unknownable(atom.radical_electrons),
    }


def _atom_from_dict(payload: Any, where: str) -> AtomIR:
    data = require_mapping(payload, where)
    reject_unknown_keys(data, _ATOM_KEYS, where)
    require_keys(data, _ATOM_KEYS, where)
    return AtomIR(
        atom_uid=require_string(data["atom_uid"], f"{where}.atom_uid"),
        element=require_string(data["element"], f"{where}.element"),
        isotope=_decode_int_or_unknown(data["isotope"], f"{where}.isotope"),
        formal_charge=_decode_int_or_unknown(data["formal_charge"], f"{where}.formal_charge"),
        radical_electrons=_decode_int_or_unknown(
            data["radical_electrons"], f"{where}.radical_electrons"
        ),
    )


def _bond_to_dict(bond: BondIR) -> dict[str, Any]:
    return {
        "a_uid": bond.a_uid,
        "b_uid": bond.b_uid,
        "order": _encode_unknownable(bond.order),
    }


def _bond_from_dict(payload: Any, where: str) -> BondIR:
    data = require_mapping(payload, where)
    reject_unknown_keys(data, _BOND_KEYS, where)
    require_keys(data, _BOND_KEYS, where)
    return BondIR(
        a_uid=require_string(data["a_uid"], f"{where}.a_uid"),
        b_uid=require_string(data["b_uid"], f"{where}.b_uid"),
        order=_decode_order(data["order"], f"{where}.order"),
    )


def _stereo_to_dict(stereo: StereoSpec) -> dict[str, Any]:
    return {
        "status": stereo.status,
        "centers": list(stereo.centers),
        "double_bonds": [
            {"a_uid": bond.a_uid, "b_uid": bond.b_uid} for bond in stereo.double_bonds
        ],
    }


def _stereo_from_dict(payload: Any, where: str) -> StereoSpec:
    data = require_mapping(payload, where)
    reject_unknown_keys(data, _STEREO_KEYS, where)
    require_keys(data, _STEREO_KEYS, where)
    double_bonds = tuple(
        _stereo_bond_from_dict(item, f"{where}.double_bonds[{index}]")
        for index, item in enumerate(_mapping_items(data["double_bonds"], f"{where}.double_bonds"))
    )
    centers = tuple(
        require_string(item, f"{where}.centers[{index}]")
        for index, item in enumerate(_mapping_items(data["centers"], f"{where}.centers"))
    )
    return StereoSpec(status=data["status"], centers=centers, double_bonds=double_bonds)


def _stereo_bond_from_dict(payload: Any, where: str) -> StereoDoubleBondIR:
    data = require_mapping(payload, where)
    reject_unknown_keys(data, _STEREO_BOND_KEYS, where)
    require_keys(data, _STEREO_BOND_KEYS, where)
    return StereoDoubleBondIR(
        a_uid=require_string(data["a_uid"], f"{where}.a_uid"),
        b_uid=require_string(data["b_uid"], f"{where}.b_uid"),
    )


def molecular_ir_to_dict(ir: MolecularIR) -> dict[str, Any]:
    """Return the canonical schema-shaped mapping for *ir*."""
    return {
        "schema_version": ir.schema_version,
        "revision": ir.revision,
        "source": _source_to_dict(ir.source),
        "charge": _encode_unknownable(ir.charge),
        "multiplicity": _encode_unknownable(ir.multiplicity),
        "atoms": [_atom_to_dict(atom) for atom in ir.atoms],
        "bonds": [_bond_to_dict(bond) for bond in ir.bonds],
        "stereo": _stereo_to_dict(ir.stereo),
    }


def molecular_ir_from_dict(payload: Mapping[str, Any]) -> MolecularIR:
    """Build a molecular IR from canonical v1 JSON, rejecting unknown majors."""
    data = require_mapping(payload, "molecular_ir")
    reject_forbidden_keys(data, "molecular_ir")
    version = read_schema_version(data, "molecular_ir")
    if version != MOLECULAR_IR_SCHEMA_VERSION:
        raise MolecularIRError(
            f"unsupported molecular IR schema_version {version!r}; only "
            f"{MOLECULAR_IR_SCHEMA_VERSION} is readable (unknown majors are never coerced)"
        )
    reject_unknown_keys(data, MOLECULAR_IR_KEYS, "molecular_ir")
    require_keys(data, MOLECULAR_IR_KEYS, "molecular_ir")
    atoms = tuple(
        _atom_from_dict(item, f"molecular_ir.atoms[{index}]")
        for index, item in enumerate(_mapping_items(data["atoms"], "molecular_ir.atoms"))
    )
    bonds = tuple(
        _bond_from_dict(item, f"molecular_ir.bonds[{index}]")
        for index, item in enumerate(_mapping_items(data["bonds"], "molecular_ir.bonds"))
    )
    return MolecularIR(
        source=_source_from_dict(data["source"], "molecular_ir.source"),
        revision=require_int(data["revision"], "molecular_ir.revision", minimum=1),
        atoms=atoms,
        bonds=bonds,
        stereo=_stereo_from_dict(data["stereo"], "molecular_ir.stereo"),
        charge=_decode_int_or_unknown(data["charge"], "molecular_ir.charge"),
        multiplicity=_decode_int_or_unknown(data["multiplicity"], "molecular_ir.multiplicity"),
        schema_version=version,
    )


def molecular_ir_to_json(ir: MolecularIR) -> str:
    """Return the canonical JSON text for *ir* (sorted keys, stable whitespace)."""
    return canonical_json(molecular_ir_to_dict(ir))


def molecular_ir_from_json(text: str) -> MolecularIR:
    """Parse canonical JSON text into a molecular IR (closed shape)."""
    return molecular_ir_from_dict(_decode_json_text(text, "molecular_ir"))


# ── reaction IR ────────────────────────────────────────────────────────────────


def _participant_to_dict(participant: Participant) -> dict[str, Any]:
    return {
        "species_ref": participant.species_ref,
        "role": participant.role,
        "stoichiometry": participant.stoichiometry,
        "charge": _encode_unknownable(participant.charge),
    }


def _participant_from_dict(payload: Any, where: str) -> Participant:
    data = require_mapping(payload, where)
    reject_unknown_keys(data, _PARTICIPANT_KEYS, where)
    require_keys(data, {"species_ref", "role", "stoichiometry"}, where)
    return Participant(
        species_ref=require_string(data["species_ref"], f"{where}.species_ref"),
        role=require_string(data["role"], f"{where}.role"),
        stoichiometry=require_int(data["stoichiometry"], f"{where}.stoichiometry", minimum=1),
        charge=_optional_int_or_unknown(data, "charge", where),
    )


def _external_to_dict(external: ExternalParticipant) -> dict[str, Any]:
    return {
        "species_ref": external.species_ref,
        "charge": _encode_unknownable(external.charge),
        "stoichiometry": external.stoichiometry,
        "side": external.side,
    }


def _external_from_dict(payload: Any, where: str) -> ExternalParticipant:
    data = require_mapping(payload, where)
    reject_unknown_keys(data, _EXTERNAL_KEYS, where)
    require_keys(data, {"species_ref"}, where)
    return ExternalParticipant(
        species_ref=require_string(data["species_ref"], f"{where}.species_ref"),
        charge=_optional_int_or_unknown(data, "charge", where),
        stoichiometry=(
            1
            if "stoichiometry" not in data
            else require_int(data["stoichiometry"], f"{where}.stoichiometry", minimum=1)
        ),
        side=("neither" if "side" not in data else require_string(data["side"], f"{where}.side")),
    )


def _atom_mapping_to_dict(entry: AtomMappingEntry) -> dict[str, Any]:
    return {
        "reactant_uid": entry.reactant_uid,
        "product_uid": _encode_unknownable(entry.product_uid),
    }


def _atom_mapping_from_dict(payload: Any, where: str) -> AtomMappingEntry:
    data = require_mapping(payload, where)
    reject_unknown_keys(data, _ATOM_MAPPING_KEYS, where)
    require_keys(data, _ATOM_MAPPING_KEYS, where)
    product_uid = data["product_uid"]
    return AtomMappingEntry(
        reactant_uid=require_string(data["reactant_uid"], f"{where}.reactant_uid"),
        product_uid=(
            Unknown.from_dict(product_uid, f"{where}.product_uid")
            if isinstance(product_uid, Mapping)
            else require_string(product_uid, f"{where}.product_uid")
        ),
    )


def _bond_change_to_dict(change: BondChange) -> dict[str, Any]:
    return {
        "a_uid": change.a_uid,
        "b_uid": change.b_uid,
        "change": change.change,
        "from_order": _encode_unknownable(change.from_order),
        "to_order": _encode_unknownable(change.to_order),
    }


def _bond_change_from_dict(payload: Any, where: str) -> BondChange:
    data = require_mapping(payload, where)
    reject_unknown_keys(data, _BOND_CHANGE_KEYS, where)
    require_keys(data, {"a_uid", "b_uid", "change"}, where)
    return BondChange(
        a_uid=require_string(data["a_uid"], f"{where}.a_uid"),
        b_uid=require_string(data["b_uid"], f"{where}.b_uid"),
        change=require_string(data["change"], f"{where}.change"),
        from_order=_optional_order(data, "from_order", where),
        to_order=_optional_order(data, "to_order", where),
    )


def _unresolved_to_dict(entry: UnresolvedEntry) -> dict[str, Any]:
    return entry.to_dict()


def _unresolved_from_dict(payload: Any, where: str) -> UnresolvedEntry:
    data = require_mapping(payload, where)
    reject_unknown_keys(data, _UNRESOLVED_KEYS, where)
    require_keys(data, _UNRESOLVED_KEYS, where)
    return UnresolvedEntry.from_dict(data, where)


def reaction_ir_to_dict(ir: ReactionIR) -> dict[str, Any]:
    """Return the canonical schema-shaped mapping for *ir*."""
    return {
        "schema_version": ir.schema_version,
        "revision": ir.revision,
        "participants": [_participant_to_dict(item) for item in ir.participants],
        "atom_mapping": [_atom_mapping_to_dict(item) for item in ir.atom_mapping],
        "bond_changes": [_bond_change_to_dict(item) for item in ir.bond_changes],
        "external_participants": [_external_to_dict(item) for item in ir.external_participants],
        "unresolved": [_unresolved_to_dict(item) for item in ir.unresolved],
    }


def _reject_platform_fields_reaction(data: Mapping[str, Any]) -> None:
    """Apply the platform-field ban while keeping the scientific participant role.

    ``Participant.role`` is a scientific role (reactant/product/...), not the
    platform/model ``role`` the frozen forbidden-field list targets, so the scan
    runs over a view with only that one declared key removed.  Every other
    nested key is still checked by :func:`reject_forbidden_keys`.
    """
    sanitized: dict[str, Any] = dict(data)
    participants = data.get("participants")
    if isinstance(participants, Sequence) and not isinstance(participants, (str, bytes, bytearray)):
        rows: list[Any] = []
        for entry in participants:
            if isinstance(entry, Mapping):
                rows.append({key: item for key, item in entry.items() if key != "role"})
            else:
                rows.append(entry)
        sanitized["participants"] = rows
    reject_forbidden_keys(sanitized, "reaction_ir")


def reaction_ir_from_dict(payload: Mapping[str, Any]) -> ReactionIR:
    """Build a reaction IR from canonical v1 JSON, rejecting unknown majors."""
    data = require_mapping(payload, "reaction_ir")
    _reject_platform_fields_reaction(data)
    version = read_schema_version(data, "reaction_ir")
    if version != REACTION_IR_SCHEMA_VERSION:
        raise ReactionIRError(
            f"unsupported reaction IR schema_version {version!r}; only "
            f"{REACTION_IR_SCHEMA_VERSION} is readable (unknown majors are never coerced)"
        )
    reject_unknown_keys(data, REACTION_IR_KEYS, "reaction_ir")
    require_keys(data, {"schema_version", "participants"}, "reaction_ir")
    participants = tuple(
        _participant_from_dict(item, f"reaction_ir.participants[{index}]")
        for index, item in enumerate(
            _mapping_items(data.get("participants", []), "reaction_ir.participants")
        )
    )
    atom_mapping = tuple(
        _atom_mapping_from_dict(item, f"reaction_ir.atom_mapping[{index}]")
        for index, item in enumerate(
            _mapping_items(data.get("atom_mapping", []), "reaction_ir.atom_mapping")
        )
    )
    bond_changes = tuple(
        _bond_change_from_dict(item, f"reaction_ir.bond_changes[{index}]")
        for index, item in enumerate(
            _mapping_items(data.get("bond_changes", []), "reaction_ir.bond_changes")
        )
    )
    external = tuple(
        _external_from_dict(item, f"reaction_ir.external_participants[{index}]")
        for index, item in enumerate(
            _mapping_items(
                data.get("external_participants", []),
                "reaction_ir.external_participants",
            )
        )
    )
    unresolved = tuple(
        _unresolved_from_dict(item, f"reaction_ir.unresolved[{index}]")
        for index, item in enumerate(
            _mapping_items(data.get("unresolved", []), "reaction_ir.unresolved")
        )
    )
    return ReactionIR(
        participants=participants,
        atom_mapping=atom_mapping,
        bond_changes=bond_changes,
        external_participants=external,
        unresolved=unresolved,
        revision=(
            1
            if "revision" not in data
            else require_int(data["revision"], "reaction_ir.revision", minimum=1)
        ),
        schema_version=version,
    )


def reaction_ir_to_json(ir: ReactionIR) -> str:
    """Return the canonical JSON text for *ir* (sorted keys, stable whitespace)."""
    return canonical_json(reaction_ir_to_dict(ir))


def reaction_ir_from_json(text: str) -> ReactionIR:
    """Parse canonical JSON text into a reaction IR (closed shape)."""
    return reaction_ir_from_dict(_decode_json_text(text, "reaction_ir"))


# ── research IR ────────────────────────────────────────────────────────────────


def _hypothesis_to_dict(hypothesis: Hypothesis) -> dict[str, Any]:
    return {
        "hypothesis_id": hypothesis.hypothesis_id,
        "statement": hypothesis.statement,
        "disconfirming_evidence_types": list(hypothesis.disconfirming_evidence_types),
    }


def _hypothesis_from_dict(payload: Any, where: str) -> Hypothesis:
    data = require_mapping(payload, where)
    reject_unknown_keys(data, _HYPOTHESIS_KEYS, where)
    require_keys(data, {"hypothesis_id", "statement"}, where)
    return Hypothesis(
        hypothesis_id=require_string(data["hypothesis_id"], f"{where}.hypothesis_id"),
        statement=require_string(data["statement"], f"{where}.statement"),
        disconfirming_evidence_types=tuple(
            require_string(item, f"{where}.disconfirming_evidence_types[{index}]")
            for index, item in enumerate(
                _mapping_items(
                    data.get("disconfirming_evidence_types", []),
                    f"{where}.disconfirming_evidence_types",
                )
            )
        ),
    )


def _stopping_rule_to_dict(rule: StoppingRule) -> dict[str, Any]:
    return {
        "rule_id": rule.rule_id,
        "condition": rule.condition,
        "action": rule.action,
    }


def _stopping_rule_from_dict(payload: Any, where: str) -> StoppingRule:
    data = require_mapping(payload, where)
    reject_unknown_keys(data, _STOPPING_RULE_KEYS, where)
    require_keys(data, _STOPPING_RULE_KEYS, where)
    return StoppingRule(
        rule_id=require_string(data["rule_id"], f"{where}.rule_id"),
        condition=require_string(data["condition"], f"{where}.condition"),
        action=require_string(data["action"], f"{where}.action"),
    )


def _electronic_state_from_dict(payload: Any, where: str) -> ElectronicStateRef | Unknown:
    if isinstance(payload, Mapping) and "unknown_reason" in payload:
        return Unknown.from_dict(payload, where)
    return ElectronicStateRef.from_dict(require_mapping(payload, where), where)


def research_ir_to_dict(ir: ResearchIR) -> dict[str, Any]:
    """Return the canonical schema-shaped mapping for *ir*."""
    return {
        "schema_version": ir.schema_version,
        "revision": ir.revision,
        "question": ir.question.to_dict(),
        "competing_hypotheses": [
            _hypothesis_to_dict(hypothesis) for hypothesis in ir.competing_hypotheses
        ],
        "required_evidence_types": list(ir.required_evidence_types),
        "comparison_conditions": ir.comparison_conditions.to_dict(),
        "electronic_state": _encode_unknownable_object(ir.electronic_state),
        "stopping_rules": [_stopping_rule_to_dict(rule) for rule in ir.stopping_rules],
        "unresolved": [_unresolved_to_dict(entry) for entry in ir.unresolved],
    }


def research_ir_from_dict(payload: Mapping[str, Any]) -> ResearchIR:
    """Build a research IR from canonical v1 JSON, rejecting unknown majors."""
    data = require_mapping(payload, "research_ir")
    reject_forbidden_keys(data, "research_ir")
    version = read_schema_version(data, "research_ir")
    if version != RESEARCH_IR_SCHEMA_VERSION:
        raise ResearchIRError(
            f"unsupported research IR schema_version {version!r}; only "
            f"{RESEARCH_IR_SCHEMA_VERSION} is readable (unknown majors are never coerced)"
        )
    reject_unknown_keys(data, RESEARCH_IR_KEYS, "research_ir")
    require_keys(
        data,
        {
            "schema_version",
            "question",
            "competing_hypotheses",
            "required_evidence_types",
            "comparison_conditions",
            "electronic_state",
        },
        "research_ir",
    )
    return ResearchIR(
        question=Question.from_dict(require_mapping(data["question"], "research_ir.question")),
        competing_hypotheses=tuple(
            _hypothesis_from_dict(item, f"research_ir.competing_hypotheses[{index}]")
            for index, item in enumerate(
                _mapping_items(data["competing_hypotheses"], "research_ir.competing_hypotheses")
            )
        ),
        required_evidence_types=tuple(
            require_string(item, f"research_ir.required_evidence_types[{index}]")
            for index, item in enumerate(
                _mapping_items(
                    data["required_evidence_types"], "research_ir.required_evidence_types"
                )
            )
        ),
        comparison_conditions=ComparisonConditions.from_dict(
            require_mapping(data["comparison_conditions"], "research_ir.comparison_conditions"),
            "research_ir.comparison_conditions",
        ),
        electronic_state=_electronic_state_from_dict(
            data["electronic_state"], "research_ir.electronic_state"
        ),
        stopping_rules=tuple(
            _stopping_rule_from_dict(item, f"research_ir.stopping_rules[{index}]")
            for index, item in enumerate(
                _mapping_items(data.get("stopping_rules", []), "research_ir.stopping_rules")
            )
        ),
        unresolved=tuple(
            _unresolved_from_dict(item, f"research_ir.unresolved[{index}]")
            for index, item in enumerate(
                _mapping_items(data.get("unresolved", []), "research_ir.unresolved")
            )
        ),
        revision=(
            1
            if "revision" not in data
            else require_int(data["revision"], "research_ir.revision", minimum=1)
        ),
        schema_version=version,
    )


def research_ir_to_json(ir: ResearchIR) -> str:
    """Return the canonical JSON text for *ir* (sorted keys, stable whitespace)."""
    return canonical_json(research_ir_to_dict(ir))


def research_ir_from_json(text: str) -> ResearchIR:
    """Parse canonical JSON text into a research IR (closed shape)."""
    return research_ir_from_dict(_decode_json_text(text, "research_ir"))
