"""The single chemistry foundation port (ACP3 A-PR2 / A3, 2026-11).

CCCP needs a few structural facts that only a chemistry toolkit can compute:
what a text document actually contains, whether a declared graph is chemically
consistent, what the canonical identity of that graph is, and whether two graphs
are the same molecule.  This module defines the **one** seam through which that
perception is obtained; everything else in the Chemical IR family stays neutral
and dependency-free.

Design rules (they are contract, not style):

1. **One port, one provider.**  ``cccp.chemistry.foundation.rdkit_provider`` is
   the only module in this package that names a third-party chemistry toolkit,
   and it imports it lazily *inside* its methods, so ``import cccp.chemistry``,
   ``import cccp.chemistry.ir`` and ``import cccp.chemistry.semantic`` keep
   working in an environment where no toolkit is importable.
2. **The port speaks neutral data.**  Every method takes and returns the frozen
   DTOs of :mod:`cccp.chemistry.foundation.types`.  No third-party molecule, atom,
   bond, conformer or exception appears in a signature, a DTO, an IR payload, a
   JSON document or a diagnostic; a provider converts its own failures into
   :mod:`cccp.chemistry.foundation.errors` refusals.
3. **A refusal is a result.**  A missing provider is
   :class:`~cccp.chemistry.foundation.errors.FoundationUnavailable`; a provider
   that cannot answer honestly raises
   :class:`~cccp.chemistry.foundation.errors.FoundationUnsupported`.  Neither is
   ever turned into a fabricated structure, a silent skip or a default.
4. **Identity is borrowed, never re-implemented.**  :meth:`identify_molecule`
   returns the ``mol_identity_v1``
   :class:`~cccp.analysis.structure.identity.MoleculeIdentity` produced by
   :func:`~cccp.analysis.structure.identity.compute_molecule_identity`, or a
   typed refusal.  This module must never define a scheme tag, a key format or a
   second hashing rule: one molecule has one identity in ACP.
5. **The IR stays neutral.**  Nothing here carries coordinates, a canvas, a
   camera, a layout or any drawing hint (ANTI-CORE-01).  The port consumes and
   produces source-order positional records only.

Author: QCcalc Team
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Protocol, runtime_checkable

from cccp.chemistry.foundation.types import (
    AtomMapping,
    NormalizedStructure,
    ParsedStructure,
    StructureComparison,
    StructureValidation,
)

if TYPE_CHECKING:  # pragma: no cover - import-time neutrality
    # Annotations only: importing the identity module at runtime would pull in the
    # chemistry toolkit, and ``cccp.chemistry`` must import cleanly without it.
    from cccp.analysis.structure.identity import MoleculeIdentity
    from cccp.chemistry.foundation.errors import FoundationUnsupported

logger = logging.getLogger(__name__)

__all__ = ["ChemistryFoundationPort", "StructureInput"]

#: What a validation may inspect: a parsed document (no graph yet) or a fully
#: normalised graph.  A provider reports the shallower result for a
#: :class:`ParsedStructure` because valence/aromaticity need bonds.
StructureInput = ParsedStructure | NormalizedStructure


@runtime_checkable
class ChemistryFoundationPort(Protocol):
    """The single structural-perception seam of the Chemical IR family.

    A provider is injected by the caller (the semantic check layer takes an
    optional ``foundation=`` argument).  ``None`` is a legitimate state: the
    checks that genuinely need perception then report
    ``chem.ir.perception_unavailable`` once and make no claim.  They never pretend
    the check passed.
    """

    def parse_structure(self, source: str, *, format_hint: str | None = None) -> ParsedStructure:
        """Parse a structure document into a neutral source-order record.

        Args:
            source: The document text (SMILES or an MDL molfile at minimum).
            format_hint: A format name from
                :data:`~cccp.chemistry.foundation.types.FOUNDATION_FORMATS`; when
                omitted the provider detects the format from the content.

        Returns:
            A :class:`~cccp.chemistry.foundation.types.ParsedStructure` whose
            ``atom_symbols`` follow the **source** atom order and carry no uid.

        Raises:
            FoundationUnavailable: no backend is importable.
            FoundationUnsupported: the format is unsupported or the text does not
                parse.  A provider never returns a best-effort or empty structure
                in place of a parse failure.
        """
        ...

    def validate_structure(self, structure: StructureInput) -> StructureValidation:
        """Report whether the declared graph is chemically consistent.

        The perception-dependent claims (valence, aromaticity) need a graph, so a
        :class:`~cccp.chemistry.foundation.types.ParsedStructure` can only be
        validated shallowly (element symbols, charge/multiplicity shape) while a
        :class:`~cccp.chemistry.foundation.types.NormalizedStructure` is validated
        fully.

        Returns:
            A frozen :class:`~cccp.chemistry.foundation.types.StructureValidation`;
            ``ok`` is ``False`` exactly when an ``error`` issue is present.

        Raises:
            FoundationUnavailable: no backend is importable.
            FoundationUnsupported: the structure cannot be perceived at all (an
                undecidable structure is a refusal, not a failed validation).
        """
        ...

    def normalize_structure(self, structure: StructureInput) -> NormalizedStructure:
        """Attach the graph, per-atom formal charges and canonical SMILES.

        Args:
            structure: A parsed document or an already normalised graph (the
                latter is re-normalised idempotently).

        Returns:
            A :class:`~cccp.chemistry.foundation.types.NormalizedStructure`.

        Raises:
            FoundationUnavailable: no backend is importable.
            FoundationUnsupported: the graph cannot be sanitised or carries a bond
                order the neutral DTO cannot express.
        """
        ...

    def identify_molecule(self, normalized: NormalizedStructure) -> MoleculeIdentity:
        """Return the existing ``mol_identity_v1`` identity of *normalized*.

        The result is the :class:`~cccp.analysis.structure.identity.MoleculeIdentity`
        that :func:`~cccp.analysis.structure.identity.compute_molecule_identity`
        produces for the same molecule; the port adds no scheme, no key format and
        no second hashing rule.  ACP has exactly one molecule identity.

        Raises:
            FoundationUnavailable: no backend is importable.
            FoundationUnsupported: the structure carries no canonical spelling
                (``canonical_smiles == ""``) or its identity is unresolved; the
                caller must then report a hole rather than accept a guess.
        """
        ...

    def compare_structures(
        self, a: NormalizedStructure, b: NormalizedStructure
    ) -> StructureComparison:
        """Compare two normalised structures without inventing a relationship.

        Returns:
            A :class:`~cccp.chemistry.foundation.types.StructureComparison` carrying
            connectivity/stereo equality and integer deltas.

        Raises:
            FoundationUnavailable: no backend is importable.
            FoundationUnsupported: a structure has no graph to compare.
        """
        ...

    def map_atoms(
        self, a: NormalizedStructure, b: NormalizedStructure
    ) -> AtomMapping | FoundationUnsupported:
        """**Optional**: return an atom correspondence, or a typed refusal.

        A chemistry-graph atom mapping says which atom of *a* corresponds to which
        atom of *b*.  It is **not** a validated electron-flow (mechanism) mapping:
        it carries no statement about which bond electrons moved, in which order,
        or through which intermediate.  Therefore a result of this method must
        never be presented as an electron-flow mapping, and the default behaviour
        is to refuse with ``atom_mapping_not_supported`` rather than to dress a
        graph isomorphism up as mechanism evidence.

        Returns:
            An :class:`~cccp.chemistry.foundation.types.AtomMapping`, or a
            :class:`~cccp.chemistry.foundation.errors.FoundationUnsupported`
            value (returned, not raised: an absent optional capability is a
            result, not a caller error).
        """
        ...
