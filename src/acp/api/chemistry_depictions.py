"""Bind prepared 2D illustrations to registered identities and structure sources."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from cccp.analysis.identity import identity_fingerprint
from cccp.chemistry.foundation.depiction import DEPICTION_RULE, passive_svg
from cccp.chemistry.foundation.errors import FoundationUnavailable, FoundationUnsupported
from cccp.chemistry.foundation.rdkit_provider import RDKitFoundation

DEPICTION_FILE = "network-depictions.v1.json"
DEPICTION_SCHEMA = "acp3.chemistry.depictions.v1"


class PreparedDepiction(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)

    identity_key: str = Field(min_length=1, max_length=256)
    identity_scheme: str = Field(min_length=1, max_length=256)
    canonical_smiles: str = Field(max_length=4096)
    charge: int | None
    multiplicity: int | None = Field(ge=1)
    source_uid: str = Field(min_length=1, max_length=256)
    structure_checksum: str = Field(pattern=r"^sha256:[0-9a-f]{64}$")
    state: Literal[
        "ready",
        "unknown_topology",
        "provider_unavailable",
        "ts_not_applicable",
        "source_unavailable",
        "drawing_refused",
    ]
    rule: Literal["rdkit-2d-svg-v1"] = DEPICTION_RULE
    renderer_version: str | None = Field(default=None, max_length=64)
    svg: str | None = Field(default=None, max_length=100_000)

    @model_validator(mode="after")
    def check_drawing(self) -> PreparedDepiction:
        if self.state == "ready":
            if (
                not self.svg
                or not self.renderer_version
                or not self.canonical_smiles
                or self.charge is None
            ):
                raise ValueError("ready depiction requires complete drawing provenance")
            if passive_svg(self.svg) != self.svg:
                raise ValueError("depiction is outside the serialized passive profile")
        elif self.svg is not None or self.renderer_version is not None:
            raise ValueError("unavailable depiction must not carry a drawing")
        return self

    def metadata(self) -> dict[str, Any]:
        data = self.model_dump(exclude_none=True)
        return {**data, "version": identity_fingerprint(data)}


class DepictionIndex(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)

    schema_id: Literal["acp3.chemistry.depictions.v1"] = Field(alias="schema")
    project_id: str = Field(min_length=1, max_length=256)
    depictions: list[PreparedDepiction] = Field(max_length=500)


def prepare_depiction(
    identity: dict[str, Any],
    source: dict[str, Any],
    *,
    verified_checksum: str | None,
) -> PreparedDepiction:
    """Explicit producer for an already registered and verified source."""
    if (
        source.get("project_id") != identity["project_id"]
        or source.get("molecule_identity_key") != identity["identity_key"]
    ):
        raise ValueError("depiction source binding mismatch")
    fields = {
        "identity_key": identity["identity_key"],
        "identity_scheme": identity["scheme"],
        "canonical_smiles": identity["canonical_smiles"] or "",
        "charge": identity["charge"],
        "multiplicity": identity["multiplicity"],
        "source_uid": source["source_uid"],
        "structure_checksum": source["content_checksum"],
    }
    if str(source.get("role", "")).upper() in {"TS", "TRANSITION_STATE"}:
        return PreparedDepiction(**fields, state="ts_not_applicable")
    if not fields["canonical_smiles"] or fields["charge"] is None:
        return PreparedDepiction(**fields, state="unknown_topology")
    if verified_checksum != fields["structure_checksum"]:
        return PreparedDepiction(**fields, state="source_unavailable")
    try:
        drawing = RDKitFoundation().depict_smiles(
            fields["canonical_smiles"], charge=fields["charge"]
        )
    except FoundationUnavailable:
        return PreparedDepiction(**fields, state="provider_unavailable")
    except FoundationUnsupported:
        return PreparedDepiction(**fields, state="drawing_refused")
    return PreparedDepiction(
        **fields, state="ready", renderer_version=drawing.renderer_version, svg=drawing.svg
    )


def attach_depictions(
    graph: dict[str, Any],
    index: DepictionIndex,
    project_id: str,
    sources: list[dict[str, Any]],
) -> int:
    """Match cached observations against current project identity and source facts."""
    if index.project_id != project_id:
        raise ValueError("depiction index project mismatch")
    nodes = graph["nodes"]
    species = {node["node_id"]: node for node in nodes if node["layer"] == "species"}
    structures = {node["node_id"]: node for node in nodes if node["layer"] == "structure"}
    by_uid = {
        source.get("source_uid"): source
        for source in sources
        if source.get("project_id") == project_id
    }
    if len({item.identity_key for item in index.depictions}) != len(index.depictions):
        raise ValueError("duplicate species depiction")
    stale = 0
    for depiction in index.depictions:
        source = by_uid.get(depiction.source_uid)
        node = species.get(depiction.identity_key)
        structure = structures.get(depiction.structure_checksum)
        if (
            not source
            or not node
            or not structure
            or (
                source.get("molecule_identity_key") != depiction.identity_key
                or source.get("content_checksum") != depiction.structure_checksum
                or source.get("availability") != "available"
                or (
                    depiction.state == "ready"
                    and str(source.get("role", "")).upper() in {"TS", "TRANSITION_STATE"}
                )
                or structure.get("molecule_identity_key") != depiction.identity_key
                or len(structure["metadata"].get("molecule_identity_keys", [])) > 1
                or node["metadata"].get("canonical_smiles") != depiction.canonical_smiles
                or node["metadata"].get("identity_scheme") != depiction.identity_scheme
                or node["metadata"].get("charge") != depiction.charge
                or node["metadata"].get("multiplicity") != depiction.multiplicity
            )
        ):
            stale += 1
            continue
        metadata = depiction.metadata()
        node["metadata"]["depiction"] = metadata
        structure["metadata"]["depiction"] = metadata
    return stale
