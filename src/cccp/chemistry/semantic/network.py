"""Canonical, presentation-neutral reaction-step references from Chemical IR."""

from __future__ import annotations

from typing import Any

from cccp.analysis.identity import identity_fingerprint
from cccp.chemistry.ir.codec import reaction_ir_to_dict
from cccp.chemistry.ir.reaction import ReactionIR
from cccp.chemistry.semantic.checks import validate_reaction

__all__ = ["reaction_step"]


def reaction_step(ir: ReactionIR) -> dict[str, Any]:
    """Preserve every participant/role/coefficient; never infer endpoints or TS.

    A diagnostic report accompanies even underdeclared reactions. An invalid
    reaction remains inspectable but cannot be treated as a supported step.
    Identity is of the declared object, not of a chemical equivalence class.
    """
    body = reaction_ir_to_dict(ir)
    report = validate_reaction(ir)
    return {
        "schema": "acp3.chemistry.reaction-step-preview.v1",
        "step_ref": identity_fingerprint(body),
        "reaction": body,
        "participants": [
            {"species_ref": p.species_ref, "role": p.role, "stoichiometry": p.stoichiometry}
            for p in ir.participants
        ],
        "diagnostics": report.to_dict(),
        "semantic_ok": report.ok,
        "conclusion": "unassessed",
        "transition_state_refs": [],
        "direction": "unspecified",
    }
