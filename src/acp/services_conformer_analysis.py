"""Publish and recover resolved conformer analyses through the Data Artifact store."""

from __future__ import annotations

import json
from collections.abc import Callable, Mapping
from pathlib import PurePosixPath
from typing import Any

from acp.results.structure_policy import collection_frame_xyz, collection_product
from acp_services.data.artifacts import (
    BODY_POLICY_REFUSE,
    ArtifactAuthorization,
    ArtifactAuthorizationError,
    ArtifactDigestMismatchError,
    ArtifactNotPreparedError,
    ArtifactRef,
    ArtifactStore,
    normalize_artifact_digest,
    resolve_artifact_read,
    validation_errors_for_artifact,
)
from acp_services.data.operations import PrepareOperationService
from acp_services.data.project_files import MAX_MAX_BYTES, MAX_MAX_LINES
from acp_services.data.transfer import sha256_bytes
from acp_services.runtime.canonical_digest import canonical_digest
from cccp.analysis.structure.network_space import MAX_OBJECTS
from cccp.chemistry.semantic.conformer_cohort import (
    COHORT_REPORT_SCHEMA,
    ResolvedGeometry,
    analyze_conformer_cohort,
)

__all__ = [
    "prepare_collection_frame",
    "prepare_frame_from_operation",
    "list_conformer_analysis_refs",
    "publish_conformer_analysis",
    "read_conformer_analysis",
]

_GENERATION = 1
_RESOURCE_PREFIX = "conf_analysis_"
_FRAME_SCHEMA = "acp3.chemistry.collection-frame-xyz.v1"


def _resource_id(digest: str) -> str:
    # ArtifactStore also includes the full digest in the filename.
    return _RESOURCE_PREFIX + digest[:16]


def list_conformer_analysis_refs(
    store: ArtifactStore, job_id: str, attempt: int
) -> list[ArtifactRef]:
    return [
        ref
        for ref in store.list_generation_refs(
            job_id=job_id,
            attempt=attempt,
            resource_prefix=_RESOURCE_PREFIX,
            generation=_GENERATION,
            scan_limit=256,
        )
        if ref.source_schema == COHORT_REPORT_SCHEMA
    ]


def _lookup_exact(
    store: ArtifactStore, ref: ArtifactRef, authorization: ArtifactAuthorization
) -> ArtifactRef:
    if validation_errors_for_artifact(ref):
        raise ArtifactDigestMismatchError("invalid conformer analysis artifact reference")
    stored = store.lookup(
        job_id=ref.job_id,
        attempt=ref.attempt,
        resource_id=ref.resource_id,
        generation=ref.generation,
        digest=ref.digest,
    )
    if stored is None:
        raise ArtifactNotPreparedError("conformer analysis artifact is not published")
    if stored.authorization.project_id != authorization.project_id or (
        stored.authorization.scope != authorization.scope or not stored.authorization.allowed
    ):
        raise ArtifactAuthorizationError("conformer analysis artifact scope mismatch")
    if stored != ref:
        raise ArtifactDigestMismatchError("conformer analysis artifact reference changed")
    return stored


def prepare_collection_frame(
    store: ArtifactStore,
    *,
    collection: ArtifactRef,
    frame_index: int,
    line_start: int,
    authorization: ArtifactAuthorization,
) -> tuple[str, ArtifactRef]:
    """Materialize an indexed frame of an authorized, already published collection.

    The caller selects a verified collection and locator. The extracted bytes
    inherit its real attempt and provenance, without a chemical assignment.
    """
    if not authorization.allowed or authorization.action != "write" or not authorization.project_id:
        raise ArtifactAuthorizationError("collection frame write authorization required")
    if not 0 <= frame_index < MAX_MAX_LINES or not 1 <= line_start <= MAX_MAX_LINES:
        raise ValueError("invalid collection frame locator")
    stored = _lookup_exact(store, collection, authorization)
    if stored.size_bytes > MAX_MAX_BYTES:
        raise ValueError("collection frame source exceeds the read budget")
    body = store.read(stored)
    return _publish_frame(store, stored, body, frame_index, line_start, authorization)


def prepare_frame_from_operation(
    operations: PrepareOperationService,
    store: ArtifactStore,
    *,
    job_id: str,
    attempt: int,
    artifact_id: str,
    generation: int,
    digest: str,
    frame_index: int,
    line_start: int,
    authorization: ArtifactAuthorization,
) -> tuple[str, ArtifactRef]:
    """Prepare from the authoritative successful operation, including legacy sidecars."""
    if not authorization.allowed or authorization.action != "write" or not authorization.project_id:
        raise ArtifactAuthorizationError("collection frame write authorization required")
    if not 0 <= frame_index < MAX_MAX_LINES or not 1 <= line_start <= MAX_MAX_LINES:
        raise ValueError("invalid collection frame locator")
    read = resolve_artifact_read(
        operations,
        store,
        job_id=job_id,
        attempt=attempt,
        resource_id=artifact_id,
        generation=generation,
        digest=digest,
        permission_scope=authorization.scope,
        max_bytes=MAX_MAX_BYTES,
        body_policy=BODY_POLICY_REFUSE,
    )
    if read.truncated or read.masked or len(read.body) != read.size_bytes:
        raise ValueError("collection frame source exceeds the read budget")
    operation = operations.get(read.ref.operation_id)
    if operation is None or operation.project_id != authorization.project_id:
        raise ArtifactAuthorizationError("collection prepare operation project mismatch")
    if (
        collection_product({"id": read.ref.resource_id}) is None
        or collection_product({"id": PurePosixPath(read.ref.relative_path).stem}) is None
        or PurePosixPath(read.ref.relative_path).suffix.lower() != ".xyz"
    ):
        raise ValueError("prepared artifact is not a recognized conformer collection")
    if read.ref.authorization.project_id not in {"", authorization.project_id}:
        raise ArtifactAuthorizationError("collection frame source project mismatch")
    return _publish_frame(store, read.ref, read.body, frame_index, line_start, authorization)


def _publish_frame(
    store: ArtifactStore,
    stored: ArtifactRef,
    body: bytes,
    frame_index: int,
    line_start: int,
    authorization: ArtifactAuthorization,
) -> tuple[str, ArtifactRef]:
    if len(body) > MAX_MAX_BYTES:
        raise ValueError("collection frame source exceeds the read budget")
    text = body.decode("utf-8")
    if len(text.splitlines()) > MAX_MAX_LINES:
        raise ValueError("collection frame source exceeds the line budget")
    frame = collection_frame_xyz(text, frame_index, line_start)
    locator = {
        "job_id": stored.job_id,
        "attempt": stored.attempt,
        "resource_id": stored.resource_id,
        "generation": stored.generation,
        "digest": stored.digest,
        "frame_index": frame_index,
        "line_start": line_start,
    }
    locator_digest = canonical_digest(locator).removeprefix("sha256:")
    resource_id = f"conf_frame_{locator_digest[:20]}"
    return frame, store.publish(
        ArtifactRef(
            job_id=stored.job_id,
            attempt=stored.attempt,
            resource_id=resource_id,
            generation=_GENERATION,
            media_type="chemical/x-xyz",
            relative_path=f"{resource_id}.xyz",
            source_schema=_FRAME_SCHEMA,
            source_refs=(locator,),
            authorization=ArtifactAuthorization(
                project_id=authorization.project_id, scope=authorization.scope
            ),
        ),
        frame.encode("utf-8"),
    )


def publish_conformer_analysis(
    store: ArtifactStore,
    *,
    owner: ArtifactRef,
    members: list[tuple[ResolvedGeometry, ArtifactRef]],
    authorization: ArtifactAuthorization,
    species_ref: str,
    charge: int,
    multiplicity: int,
    species_atom_symbols: dict[str, str],
    threshold: float = 0.5,
) -> ArtifactRef:
    """Publish under a real input attempt after the caller authorizes each input.

    The caller resolves scientific evidence and grants current write access for
    the owner. Each member's exact XYZ must be a published artifact. This
    adapter never turns an unprepared local collection into a published input.
    """
    if not authorization.allowed or authorization.action != "write" or not authorization.project_id:
        raise ArtifactAuthorizationError("conformer analysis write authorization required")
    if len(members) > MAX_OBJECTS:
        raise ValueError(f"cohort exceeds the {MAX_OBJECTS}-object budget")
    if not any(ref == owner for _, ref in members):
        raise ValueError("conformer analysis owner must be an input artifact")
    source_refs = []
    for member, ref in sorted(members, key=lambda pair: pair[0].membership.structure_ref):
        stored = _lookup_exact(store, ref, authorization)
        xyz = member.xyz.encode("utf-8")
        if stored.size_bytes != len(xyz) or store.read(stored) != xyz:
            raise ArtifactDigestMismatchError("resolved geometry differs from the published frame")
        source: dict[str, Any] = {
            "structure_ref": member.membership.structure_ref,
            "source_ref": member.source_ref,
            "job_id": stored.job_id,
            "attempt": stored.attempt,
            "resource_id": stored.resource_id,
            "generation": stored.generation,
            "digest": stored.digest,
        }
        if stored.source_schema == _FRAME_SCHEMA:
            if len(stored.source_refs) != 1:
                raise ArtifactDigestMismatchError("collection frame provenance is missing")
            source["collection"] = dict(stored.source_refs[0])
        source_refs.append(source)
    report = analyze_conformer_cohort(
        [member for member, _ in members],
        species_ref=species_ref,
        charge=charge,
        multiplicity=multiplicity,
        species_atom_symbols=species_atom_symbols,
        threshold=threshold,
    )
    body = json.dumps(
        {
            "project_id": authorization.project_id,
            "scope": authorization.scope,
            "owner_job_id": owner.job_id,
            "owner_attempt": owner.attempt,
            "sources": source_refs,
            "report": report,
        },
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        allow_nan=False,
    ).encode("utf-8")
    digest = sha256_bytes(body)
    resource_id = _resource_id(digest)
    return store.publish(
        ArtifactRef(
            job_id=owner.job_id,
            attempt=owner.attempt,
            resource_id=resource_id,
            generation=_GENERATION,
            digest="sha256:" + digest,
            relative_path=f"{resource_id}.json",
            media_type="application/json",
            source_schema=COHORT_REPORT_SCHEMA,
            source_refs=tuple(source_refs),
            authorization=ArtifactAuthorization(
                project_id=authorization.project_id, scope=authorization.scope
            ),
        ),
        body,
    )


def read_conformer_analysis(
    store: ArtifactStore,
    ref: ArtifactRef,
    *,
    authorization: ArtifactAuthorization,
    require_source_read: Callable[[Mapping[str, Any]], None],
) -> dict[str, Any]:
    """Restore exact published bytes after reauthorizing the owner and sources."""
    if not authorization.allowed or authorization.action != "read" or not authorization.project_id:
        raise ArtifactAuthorizationError("conformer analysis read authorization required")
    digest = normalize_artifact_digest(ref.digest).removeprefix("sha256:")
    if (
        not digest
        or ref.resource_id != _resource_id(digest)
        or ref.generation != _GENERATION
        or ref.source_schema != COHORT_REPORT_SCHEMA
    ):
        raise ArtifactDigestMismatchError("not a conformer analysis reference")
    stored = _lookup_exact(store, ref, authorization)
    try:
        payload = json.loads(store.read(stored, max_bytes=stored.size_bytes))
    except ValueError as exc:
        raise ArtifactDigestMismatchError("invalid conformer analysis body") from exc
    if (
        not isinstance(payload, dict)
        or payload.get("project_id") != authorization.project_id
        or payload.get("scope") != authorization.scope
        or payload.get("owner_job_id") != stored.job_id
        or payload.get("owner_attempt") != stored.attempt
        or payload.get("sources") != list(stored.source_refs)
        or not isinstance(payload.get("report"), dict)
        or payload["report"].get("schema") != COHORT_REPORT_SCHEMA
    ):
        raise ArtifactDigestMismatchError("conformer analysis body binding mismatch")
    for source in stored.source_refs:
        require_source_read(source)
        if "collection" in source:
            require_source_read(source["collection"])
    return payload
