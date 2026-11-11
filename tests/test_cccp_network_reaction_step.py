"""Multi-participant preview preserves Chemical IR rather than fabricating edges."""

from __future__ import annotations

from cccp.chemistry.ir.reaction import Participant, ReactionIR
from cccp.chemistry.semantic.network import reaction_step


def test_step_preserves_all_coefficients_and_unknown_direction() -> None:
    ir = ReactionIR(
        participants=(
            Participant("a", "reactant", 2),
            Participant("b", "reactant", 1),
            Participant("c", "product", 1),
            Participant("d", "product", 2),
        )
    )
    result = reaction_step(ir)
    assert len(result["participants"]) == 4
    assert result["participants"][0]["stoichiometry"] == 2
    assert result["direction"] == "unspecified"
    assert result["conclusion"] == "unassessed"
    assert result["transition_state_refs"] == []
    assert result == reaction_step(ir)
