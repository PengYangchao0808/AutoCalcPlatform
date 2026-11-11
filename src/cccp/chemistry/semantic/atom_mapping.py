"""Trusted per-frame atom mapping: evidence in, ordered mapping out (pure).

The conformer cohort requires an *ordered* ``(atom_uid, element)`` tuple that
covers the frame's atoms in the frame's own order. Producing that tuple is a
trust decision, so this module makes the decision explicit and refuses whenever
the evidence does not force one answer:

* the species registration must be a non-empty mapping of stable UIDs;
* the frame must have the same atom count and the same element composition;
* the frame's element *order* must equal the registered order — that is the one
  case where the producer's order is the evidence, so no permutation is needed.

A frame that is a permutation of the registration (same composition, different
order) is refused with ``element_order_differs``. Guessing a permutation from
geometry would need a reviewed, element-aware assignment rule and a trusted
reference; that work belongs to the scientific review, not here.
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass

__all__ = [
    "AtomMappingResolution",
    "REFUSAL_REASONS",
    "RULE_REGISTERED_ORDER",
    "resolve_atom_mapping",
]

RULE_REGISTERED_ORDER = "registered_order"
REFUSAL_REASONS = (
    "unverified_species_mapping",
    "atom_count_mismatch",
    "element_composition_mismatch",
    "element_order_differs",
)


@dataclass(frozen=True)
class AtomMappingResolution:
    """The resolved ordered mapping, or the concrete reason it was refused."""

    mapping: tuple[tuple[str, str], ...]
    rule: str | None
    reason: str | None
    ordered_match: bool
    multiset_match: bool

    @property
    def resolved(self) -> bool:
        return self.reason is None

    def to_dict(self) -> dict[str, object]:
        return {
            "resolved": self.resolved,
            "rule": self.rule,
            "reason": self.reason,
            "ordered_match": self.ordered_match,
            "multiset_match": self.multiset_match,
            "atom_count": len(self.mapping),
            "symbols": [symbol for _, symbol in self.mapping],
        }


def _refused(reason: str, *, ordered: bool, multiset: bool) -> AtomMappingResolution:
    return AtomMappingResolution(
        mapping=(),
        rule=None,
        reason=reason,
        ordered_match=ordered,
        multiset_match=multiset,
    )


def resolve_atom_mapping(
    *,
    frame_symbols: tuple[str, ...] | list[str],
    species_atoms: tuple[tuple[str, str], ...] | list[tuple[str, str]],
) -> AtomMappingResolution:
    """Resolve the frame's atom order against the registered species mapping."""
    atoms = tuple(
        (str(uid).strip(), str(symbol).strip()) for uid, symbol in species_atoms
    )
    symbols = tuple(str(symbol).strip() for symbol in frame_symbols)
    if not atoms or any(not uid or not symbol for uid, symbol in atoms):
        return _refused("unverified_species_mapping", ordered=False, multiset=False)
    if len(atoms) != len(symbols):
        return _refused("atom_count_mismatch", ordered=False, multiset=False)
    registered_symbols = tuple(symbol for _, symbol in atoms)
    if Counter(registered_symbols) != Counter(symbols):
        return _refused("element_composition_mismatch", ordered=False, multiset=False)
    if registered_symbols != symbols:
        # Same composition, different order: a permutation exists but is not
        # evidence. Refuse instead of picking one.
        return _refused("element_order_differs", ordered=False, multiset=True)
    return AtomMappingResolution(
        mapping=atoms,
        rule=RULE_REGISTERED_ORDER,
        reason=None,
        ordered_match=True,
        multiset_match=True,
    )
