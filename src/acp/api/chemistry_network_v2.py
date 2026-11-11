"""Pure versioned network projection: reaction junctions and historical tasks."""

from __future__ import annotations

from copy import deepcopy
from typing import Any

from acp.api.chemistry_graph_projection import CLOSED_CLAIM_STATUSES
from cccp.analysis.identity import identity_fingerprint

__all__ = ["unified_network"]


def _project_task(node: dict[str, Any], row: dict[str, Any]) -> None:
    task_id = node["node_id"]
    job_id, attempt = row.get("job_id"), row.get("attempt")
    known = bool(job_id) and type(attempt) is int and attempt > 0
    node["layer"] = "task_attempt" if known else "task_record"
    node["task_ref"] = {"job_id": job_id, "attempt": attempt, "task_id": task_id} if known else None
    node["metadata"] = {
        "task_id": task_id,
        "attempt_known": known,
        "recorded_status": row.get("status"),
        "workflow": row.get("workflow"),
        "historical_record": not known,
    }


def _project_structure_tasks(
    nodes: list[dict[str, Any]],
    tasks: list[dict[str, Any]],
    sources: list[dict[str, Any]],
    input_sources: dict[str, dict[str, Any]],
) -> None:
    """Attach indexed sources by checksum, keeping source and current attempt separate."""
    structures = {
        node["structure_checksum"]: node
        for node in nodes
        if node["layer"] in {"structure", "transition_state"}
    }
    task_nodes = {
        node["node_id"]: node for node in nodes if node["layer"] in {"task_record", "task_attempt"}
    }
    by_job = {
        row["job_id"]: task_nodes[row["task_id"]]
        for row in tasks
        if row.get("job_id") and row.get("task_id") in task_nodes
    }
    bindings: dict[tuple[str, str, str], dict[str, Any]] = {}
    indexed = {}

    def bind(checksum: str, task: dict[str, Any], role: str, source: dict[str, Any]) -> None:
        task_id = task["node_id"]
        task_ref = task["task_ref"]
        binding = bindings.setdefault(
            (checksum, task_id, role),
            {
                "task_id": task_id,
                "label": task["label"],
                "workflow": task["metadata"]["workflow"],
                "recorded_status": task["metadata"]["recorded_status"],
                "structure_role": role,
                "current_task_ref": task_ref,
                "binding_attempt": task_ref["attempt"] if task_ref and role == "input" else None,
                "sources": [],
            },
        )
        binding["sources"].append(source)

    for row in sorted(sources, key=lambda row: str(row.get("source_uid") or "")):
        checksum = row.get("content_checksum")
        uid = row.get("source_uid")
        job_id = row.get("job_id")
        path = row.get("relative_path")
        if checksum not in structures or not uid or not job_id or not path:
            continue
        kind = row.get("source_kind")
        source = {
            "source_uid": uid,
            "source_kind": kind,
            "availability": row.get("availability"),
        }
        indexed[(job_id, path, checksum)] = source
        if job_id in by_job:
            bind(
                checksum,
                by_job[job_id],
                "output" if kind in {"final", "partial_result"} else "observed",
                source,
            )

    for job_id, ref in input_sources.items():
        checksum = ref.get("checksum")
        source = indexed.get((ref.get("job_id"), ref.get("path"), checksum))
        if job_id in by_job and source is not None:
            bind(checksum, by_job[job_id], "input", source)

    for (checksum, _, _), binding in sorted(bindings.items()):
        structures[checksum]["metadata"].setdefault("task_bindings", []).append(binding)


def _project_claims(
    result: dict[str, Any], claims: list[dict[str, Any]], attempts: dict[str, int]
) -> None:
    records = {}
    by_node: dict[str, list[dict[str, Any]]] = {}
    task_refs_by_id = {
        node["node_id"]: node["task_ref"]
        for node in result["nodes"]
        if node["layer"] == "task_attempt"
    }
    for claim in sorted(claims, key=lambda row: row["claim_id"]):
        if claim.get("conclusion") not in CLOSED_CLAIM_STATUSES:
            continue
        task_refs = claim.get("task_refs") or []
        verified_refs = [ref for ref in task_refs if isinstance(ref, dict)]
        known_attempts = [attempts.get(ref.get("job_id")) for ref in verified_refs]
        if any(
            current is not None and current != ref.get("attempt")
            for current, ref in zip(known_attempts, verified_refs)
        ):
            applicability = "historical"
        elif len(verified_refs) != len(task_refs) or any(
            task_refs_by_id.get(ref.get("task_id")) != ref for ref in verified_refs
        ):
            applicability = "unverified"
        else:
            applicability = "current"
        record = {
            key: claim[key]
            for key in (
                "claim_id",
                "revision",
                "statement",
                "relation_kind",
                "source",
                "conclusion",
                "species_refs",
                "structure_refs",
                "task_refs",
                "evidence_refs",
            )
            if key in claim
        }
        record["applicability"] = applicability
        records[claim["claim_id"]] = record
        refs = set(claim.get("species_refs") or []) | set(claim.get("structure_refs") or [])
        for ref in verified_refs:
            task_id = ref.get("task_id")
            current_ref = task_refs_by_id.get(task_id)
            if current_ref is not None and current_ref["job_id"] == ref.get("job_id"):
                refs.add(task_id)
        for ref in refs:
            by_node.setdefault(ref, []).append(record)

    for node in result["nodes"]:
        if node["layer"] == "reaction_step":
            continue
        node["claim_status"] = None
        node["revision"] = 0
        related = by_node.get(node["node_id"], [])
        if not related:
            continue
        current = [row for row in related if row["applicability"] == "current"]
        conclusions = sorted({row["conclusion"] for row in current})
        if len(conclusions) == 1:
            node["claim_status"] = conclusions[0]
        node["revision"] = max((row["revision"] for row in current), default=0)
        node["metadata"]["claim_summary"] = {
            "state": "mixed" if len(conclusions) > 1 else "current" if current else "no_current",
            "conclusions": conclusions,
            "current_refs": [row["claim_id"] for row in current],
            "historical_refs": [
                row["claim_id"] for row in related if row["applicability"] == "historical"
            ],
            "unverified_refs": [
                row["claim_id"] for row in related if row["applicability"] == "unverified"
            ],
        }
    edges = []
    for edge in result["edges"]:
        if edge["edge_id"].startswith("claim:"):
            claim = records.get(edge["edge_id"].removeprefix("claim:"))
            if claim is None or claim["applicability"] != "current":
                continue
            edge.setdefault("metadata", {})["claim_ref"] = claim["claim_id"]
            edge["metadata"]["claim_conclusion"] = claim["conclusion"]
        edges.append(edge)
    result["edges"] = edges
    result["claim_records"] = list(records.values())


def unified_network(
    base: dict[str, Any],
    *,
    reactions: list[dict[str, Any]],
    tasks: list[dict[str, Any]],
    sources: list[dict[str, Any]],
    input_sources: dict[str, dict[str, Any]],
    claims: list[dict[str, Any]],
    attempts: dict[str, int],
    observations: list[dict[str, Any]],
    browse: dict[str, dict[str, Any]] | None = None,
    browse_diagnostics: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Never substitute species, collapse participants or invent an attempt."""
    result = deepcopy(base)
    result["schema"] = "acp3.chemistry.graph.v2"
    task_rows = {str(row.get("task_id") or row.get("job_id")): row for row in tasks}
    for node in result["nodes"]:
        if node["layer"] != "task_attempt":
            continue
        _project_task(node, task_rows.get(node["node_id"], {}))
    known = {node["node_id"] for node in result["nodes"]}
    diagnostics = list(browse_diagnostics or [])
    for task in sorted(tasks, key=lambda row: str(row.get("task_id", ""))):
        task_id = str(task.get("task_id") or task.get("job_id") or "")
        if not task_id or task_id in known:
            continue
        node = {
            "node_id": task_id,
            "identity_kind": "unidentified",
            "label": task.get("display_name") or task.get("molecule_name") or task_id,
        }
        _project_task(node, task)
        result["nodes"].append(node)
        known.add(task_id)
    _project_structure_tasks(result["nodes"], tasks, sources, input_sources)
    if browse:
        for node in result["nodes"]:
            if node["layer"] in {"task_record", "task_attempt"} and node["node_id"] in browse:
                node.setdefault("metadata", {})["research_materials"] = browse[node["node_id"]]
    loaded_steps = {record["claim_id"] for record in reactions}
    loaded_ts = {node["node_id"] for node in result["nodes"] if node["layer"] == "transition_state"}
    by_step: dict[str, list[dict[str, Any]]] = {}
    for observation in sorted(observations, key=lambda row: row["observation_id"]):
        by_step.setdefault(observation["reaction_id"], []).append(observation)
    for record in sorted(reactions, key=lambda row: row["claim_id"]):
        body = record["claim"]
        step_id = record["claim_id"]
        step = body["step"]
        participants = step["participants"]
        direction = step.get("direction", "unspecified")
        ts_refs = step.get("transition_state_refs", [])
        competing = step.get("competing_step_refs", [])
        irc_observations = []
        for observation in by_step.get(step_id, []):
            current_attempt = attempts.get(observation["job_id"])
            if observation["reaction_revision"] != record["revision"] or (
                current_attempt is not None and current_attempt != observation["attempt"]
            ):
                applicability = "historical"
            else:
                applicability = "current" if current_attempt is not None else "unverified"
            irc_observations.append({**observation, "applicability": applicability})
        for refs, loaded, code in (
            (ts_refs, loaded_ts, "transition_state_not_in_loaded_structures"),
            (competing, loaded_steps, "competing_step_not_loaded"),
        ):
            diagnostics.extend(
                {"code": code, "step_ref": step_id, "ref": ref} for ref in refs if ref not in loaded
            )
        result["nodes"].append(
            {
                "node_id": step_id,
                "layer": "reaction_step",
                "identity_kind": "unidentified",
                "label": body["label"],
                "claim_status": "not_evaluated",
                "task_ref": None,
                "revision": record["revision"],
                "metadata": {
                    "participants": participants,
                    "direction": direction,
                    "conditions": step.get("conditions"),
                    "external_participants": step.get("reaction", {}).get(
                        "external_participants", []
                    ),
                    "transition_state_refs": ts_refs,
                    "competing_step_refs": competing,
                    "irc_observations": irc_observations,
                    "source": body["source"],
                    "semantic_diagnostics": step["diagnostics"],
                },
            }
        )
        for index, participant in enumerate(participants):
            species = participant["species_ref"]
            if species not in known:
                # Versioned reference stub, not a fabricated Species object.
                result["nodes"].append(
                    {
                        "node_id": species,
                        "layer": "reference",
                        "label": species,
                        "identity_kind": "unidentified",
                        "task_ref": None,
                        "claim_status": None,
                        "revision": 0,
                        "metadata": {"unresolved_reference": True},
                    }
                )
                known.add(species)
                diagnostics.append({"code": "participant_not_in_loaded_structures", "ref": species})
            role = participant["role"]
            edge_direction = direction if role in {"reactant", "product"} else "unspecified"
            start, end = (step_id, species) if role == "product" else (species, step_id)
            if edge_direction == "reverse":
                start, end = end, start
            result["edges"].append(
                {
                    "edge_id": f"{step_id}:participant:{index}",
                    "relation": "reaction_participant",
                    "from": start,
                    "to": end,
                    "label": f"{role} ×{participant['stoichiometry']}",
                    "metadata": {
                        "role": role,
                        "stoichiometry": participant["stoichiometry"],
                        "direction_known": edge_direction != "unspecified",
                        "direction": edge_direction,
                    },
                    "evidence_ref": None,
                }
            )
    _project_claims(result, claims, attempts)
    result["counts"]["reaction_steps"] = len(reactions)
    result["counts"]["task_attempts"] = sum(n["layer"] == "task_attempt" for n in result["nodes"])
    result["counts"]["historical_records"] = sum(
        n["layer"] == "task_record" for n in result["nodes"]
    )
    result["counts"]["edges"] = len(result["edges"])
    result["counts"]["unresolved_references"] = sum(
        n["layer"] == "reference" for n in result["nodes"]
    )
    result["diagnostics"] = diagnostics
    result["snapshot_id"] = identity_fingerprint(result)
    return result
