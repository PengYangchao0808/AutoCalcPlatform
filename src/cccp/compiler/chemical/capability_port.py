"""Capability catalog port for the ACP3 ``ResearchPlan -> WorkflowRecipe`` lowering.

The lowering adapter (A-PR4, :mod:`cccp.compiler.chemical.lowering`) must never
invent a capability id and must never read the provider/capability internals of
the science stack directly.  It asks a **port** — the four-method
:class:`CapabilityCatalogPort` — what the science capability catalog currently
declares, and it maps a plan step onto one declared capability only.

Four capability states, deliberately **independent**:

``installed``
    The capability's implementation is present in this deployment.
``enabled``
    An operator has enabled the capability for selection.
``runtime_available``
    The runtime prerequisites (binary, environment, license gate) resolve now.
``scientifically_supported``
    The capability is scientifically supported for the claimed question class.

They are *not* one ladder that can be collapsed into a single boolean and none
of them implies the next: a capability can be installed and disabled, enabled
and runtime-unavailable, or runtime-available while its science is explicitly
unsupported.  A view is selectable only when **all four** hold; a capability
that is merely installed must not be chosen for a plan step.

Snapshot metadata is **platform-side**: the snapshot carries its digest plus the
retrieval provenance (:class:`CapabilitySnapshotMetadata` — ``retrieved_at``,
``source``, ``freshness``).  None of that ever reaches the produced
:class:`~cccp.calculation.recipes.contracts.Recipe`: the recipe stays 100 %
scientific, and the lowering only records the snapshot *digest* in its own
traceability record (see :mod:`cccp.compiler.chemical.lowering`).

``FixtureCapabilityCatalog`` reads a frozen JSON snapshot with a strict closed
shape and verifies its declared ``snapshot_digest`` against a digest recomputed
with the shared identity implementation
(:func:`cccp.analysis.identity.identity_fingerprint`) — so a hand-edited
snapshot cannot silently pass, and the snapshot identity is the same ``v2:``
fingerprint family used everywhere else.

The digest covers the catalog *content* (schema version + capability views);
retrieval provenance is deliberately excluded from it, so re-fetching the same
catalog keeps the same digest while its freshness may legitimately change.  The
snapshot ordering is not part of the identity either: capabilities are exposed
and digested in ascending ``capability_id`` order, so reordering the JSON array
never changes the digest.

Author: QCcalc Team
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final, Protocol, runtime_checkable

from cccp.analysis.identity import identity_fingerprint
from cccp.calculation.capabilities import EXISTING_TASK_KINDS

logger = logging.getLogger(__name__)

__all__ = [
    "CAPABILITY_ID_PATTERN",
    "CAPABILITY_KINDS",
    "CAPABILITY_VIEW_KEYS",
    "CATALOG_SNAPSHOT_KEYS",
    "CATALOG_SNAPSHOT_SCHEMA_VERSION",
    "SNAPSHOT_FRESHNESS_STATES",
    "SNAPSHOT_SOURCES",
    "CapabilityCatalogPort",
    "CapabilitySnapshotError",
    "CapabilitySnapshotMetadata",
    "CapabilitySnapshotShapeError",
    "CapabilityView",
    "CatalogDigestMismatchError",
    "FixtureCapabilityCatalog",
    "compute_snapshot_digest",
]

#: Only readable capability catalog snapshot schema major.
CATALOG_SNAPSHOT_SCHEMA_VERSION: Final = 1

#: Closed shape of a capability catalog snapshot document.
CATALOG_SNAPSHOT_KEYS: Final[frozenset[str]] = frozenset(
    {
        "capabilities",
        "freshness",
        "retrieved_at",
        "schema_version",
        "snapshot_digest",
        "source",
    }
)

#: Where a snapshot came from (platform-side provenance, never lowered).
SNAPSHOT_SOURCES: Final[tuple[str, ...]] = ("fixture", "controller")

#: Closed freshness vocabulary of a snapshot.
SNAPSHOT_FRESHNESS_STATES: Final[tuple[str, ...]] = ("fresh", "stale", "unknown")

#: Closed shape of one capability view inside a snapshot.
CAPABILITY_VIEW_KEYS: Final[frozenset[str]] = frozenset(
    {
        "capability_id",
        "kind",
        "task_kind",
        "installed",
        "enabled",
        "runtime_available",
        "scientifically_supported",
        "method_domains",
    }
)

#: The two execution semantics a capability may declare (mirrors
#: ``cccp.calculation.capabilities.contracts.CapabilityKind``).
CAPABILITY_KINDS: Final[tuple[str, ...]] = ("compute", "pure_analysis")

#: Capability id grammar shared with the frozen capability contract
#: (``cccp.calculation.capabilities.contracts``): dotted lowercase segments.
CAPABILITY_ID_PATTERN: Final = r"^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$"

_CAPABILITY_ID_RE = re.compile(CAPABILITY_ID_PATTERN)
_DIGEST_RE = re.compile(r"^v2:[0-9a-f]{32}$")


# ---------------------------------------------------------------------------
# Typed snapshot errors
# ---------------------------------------------------------------------------


class CapabilitySnapshotError(ValueError):
    """Base class for a capability catalog snapshot/port failure.

    Attributes:
        code: Stable machine code carried into the lowering refusal when the
            failure is a refusal-worthy condition (for example
            ``catalog_digest_mismatch``).
        where: Dotted location of the offending snapshot field.
    """

    code = "catalog_snapshot_invalid"

    def __init__(self, message: str, *, where: str = "capability_catalog") -> None:
        super().__init__(f"{where}: {message}")
        self.where = where
        self.message = message


class CapabilitySnapshotShapeError(CapabilitySnapshotError):
    """The snapshot document does not have the declared closed shape."""

    code = "catalog_snapshot_invalid"


class CatalogDigestMismatchError(CapabilitySnapshotError):
    """The declared ``snapshot_digest`` is not the digest of the snapshot body."""

    code = "catalog_digest_mismatch"

    def __init__(self, declared: str, recomputed: str) -> None:
        super().__init__(
            "declared snapshot_digest is not the digest of the snapshot body "
            f"(declared {declared!r}, recomputed {recomputed!r}); a hand-edited "
            "snapshot never passes",
            where="capability_catalog.snapshot_digest",
        )
        self.declared = declared
        self.recomputed = recomputed


# ---------------------------------------------------------------------------
# Capability view
# ---------------------------------------------------------------------------


def _as_mapping(value: Any, where: str) -> dict[str, Any]:
    if not isinstance(value, Mapping):
        raise CapabilitySnapshotShapeError(
            f"expected a JSON object, got {type(value).__name__}", where=where
        )
    return {str(key): item for key, item in value.items()}


def _as_sequence(value: Any, where: str) -> list[Any]:
    if not isinstance(value, Sequence) or isinstance(value, (str, bytes, bytearray)):
        raise CapabilitySnapshotShapeError(
            f"expected a JSON array, got {type(value).__name__}", where=where
        )
    return list(value)


def _as_string(value: Any, where: str) -> str:
    if not isinstance(value, str) or not value:
        raise CapabilitySnapshotShapeError("expected a non-empty string", where=where)
    return value


def _as_bool(value: Any, where: str) -> bool:
    if not isinstance(value, bool):
        raise CapabilitySnapshotShapeError(
            f"expected a boolean, got {type(value).__name__}", where=where
        )
    return value


@dataclass(frozen=True, slots=True)
class CapabilityView:
    """One capability as the catalog currently reports it.

    The four state flags are independent facts and are never derived from one
    another (see the module docstring); :attr:`selectable` is the *derived*
    conjunction the lowering may use.

    Attributes:
        capability_id: Dotted capability identity, e.g. ``geometry.optimize``.
        kind: Execution semantics, one of :data:`CAPABILITY_KINDS`.
        task_kind: The existing task kind a compute capability delegates to, or
            ``None`` for capabilities that do not delegate to one.
        installed: The implementation is present in this deployment.
        enabled: The capability is enabled for selection.
        runtime_available: The runtime prerequisites resolve right now.
        scientifically_supported: The capability is scientifically supported for
            the question class it would serve.
        method_domains: Scientific method domains the capability covers
            (declarative, sorted for determinism).
    """

    capability_id: str
    kind: str
    task_kind: str | None
    installed: bool
    enabled: bool
    runtime_available: bool
    scientifically_supported: bool
    method_domains: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        capability_id = _as_string(self.capability_id, "capability.capability_id")
        if not _CAPABILITY_ID_RE.fullmatch(capability_id):
            raise CapabilitySnapshotShapeError(
                f"{capability_id!r} does not match {CAPABILITY_ID_PATTERN}",
                where="capability.capability_id",
            )
        object.__setattr__(self, "capability_id", capability_id)
        kind = _as_string(self.kind, "capability.kind")
        if kind not in CAPABILITY_KINDS:
            raise CapabilitySnapshotShapeError(
                f"must be one of {list(CAPABILITY_KINDS)}, got {kind!r}",
                where="capability.kind",
            )
        object.__setattr__(self, "kind", kind)
        if self.task_kind is not None:
            task_kind = _as_string(self.task_kind, "capability.task_kind")
            if task_kind not in EXISTING_TASK_KINDS:
                raise CapabilitySnapshotShapeError(
                    f"{task_kind!r} is not one of the fifteen existing task kinds "
                    f"{list(EXISTING_TASK_KINDS)}",
                    where="capability.task_kind",
                )
            object.__setattr__(self, "task_kind", task_kind)
        for field_name in (
            "installed",
            "enabled",
            "runtime_available",
            "scientifically_supported",
        ):
            object.__setattr__(
                self, field_name, _as_bool(getattr(self, field_name), f"capability.{field_name}")
            )
        domains = self.method_domains
        if isinstance(domains, (str, bytes, bytearray)):
            raise CapabilitySnapshotShapeError(
                "expected a sequence of strings", where="capability.method_domains"
            )
        object.__setattr__(
            self,
            "method_domains",
            tuple(sorted(_as_string(item, "capability.method_domains") for item in domains)),
        )

    @property
    def selectable(self) -> bool:
        """Whether all four independent states allow selection."""
        return (
            self.installed
            and self.enabled
            and self.runtime_available
            and self.scientifically_supported
        )

    def blocking_state(self) -> str | None:
        """Return the first blocking state name, or ``None`` when selectable.

        The order is fixed (installed, enabled, runtime availability, scientific
        support) so a refusal is deterministic for a given view.
        """
        if not self.installed:
            return "not_installed"
        if not self.enabled:
            return "not_enabled"
        if not self.runtime_available:
            return "runtime_unavailable"
        if not self.scientifically_supported:
            return "scientifically_unsupported"
        return None

    def to_dict(self) -> dict[str, Any]:
        """Return the schema-shaped capability view (closed shape)."""
        return {
            "capability_id": self.capability_id,
            "enabled": self.enabled,
            "installed": self.installed,
            "kind": self.kind,
            "method_domains": list(self.method_domains),
            "runtime_available": self.runtime_available,
            "scientifically_supported": self.scientifically_supported,
            "task_kind": self.task_kind,
        }

    @classmethod
    def from_dict(cls, payload: Mapping[str, Any], where: str = "capability") -> CapabilityView:
        """Build a view from its canonical mapping (closed shape)."""
        data = _as_mapping(payload, where)
        unknown = sorted(set(data) - CAPABILITY_VIEW_KEYS)
        if unknown:
            raise CapabilitySnapshotShapeError(f"unknown field(s) {unknown}", where=where)
        missing = sorted(CAPABILITY_VIEW_KEYS - set(data))
        if missing:
            raise CapabilitySnapshotShapeError(f"missing field(s) {missing}", where=where)
        return cls(
            capability_id=_as_string(data["capability_id"], f"{where}.capability_id"),
            kind=data["kind"],
            task_kind=data["task_kind"],
            installed=_as_bool(data["installed"], f"{where}.installed"),
            enabled=_as_bool(data["enabled"], f"{where}.enabled"),
            runtime_available=_as_bool(
                data["runtime_available"], f"{where}.runtime_available"
            ),
            scientifically_supported=_as_bool(
                data["scientifically_supported"], f"{where}.scientifically_supported"
            ),
            method_domains=tuple(
                _as_string(item, f"{where}.method_domains[{index}]")
                for index, item in enumerate(
                    _as_sequence(data["method_domains"], f"{where}.method_domains")
                )
            ),
        )


# ---------------------------------------------------------------------------
# Snapshot metadata (platform-side provenance; never lowered)
# ---------------------------------------------------------------------------

_RETRIEVED_AT_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$")


@dataclass(frozen=True, slots=True)
class CapabilitySnapshotMetadata:
    """Platform-side provenance of one capability catalog snapshot.

    This is *not* science: none of these fields may appear inside a
    :class:`~cccp.calculation.recipes.contracts.Recipe`.  They are reported to
    the platform (and to a reviewer), never lowered into an execution artifact.

    Attributes:
        snapshot_digest: Identity digest of the snapshot content.
        retrieved_at: When the snapshot was retrieved (ISO-8601 UTC, ``Z``).
        source: Where it came from, one of :data:`SNAPSHOT_SOURCES`.
        freshness: One of :data:`SNAPSHOT_FRESHNESS_STATES`.
    """

    snapshot_digest: str
    retrieved_at: str
    source: str
    freshness: str

    def __post_init__(self) -> None:
        digest = _as_string(self.snapshot_digest, "snapshot.snapshot_digest")
        if not _DIGEST_RE.fullmatch(digest):
            raise CapabilitySnapshotShapeError(
                "must be a v2: identity fingerprint",
                where="capability_catalog.snapshot_digest",
            )
        retrieved_at = _as_string(self.retrieved_at, "snapshot.retrieved_at")
        if not _RETRIEVED_AT_RE.fullmatch(retrieved_at):
            raise CapabilitySnapshotShapeError(
                "must be an ISO-8601 UTC timestamp ending in Z",
                where="capability_catalog.retrieved_at",
            )
        source = _as_string(self.source, "snapshot.source")
        if source not in SNAPSHOT_SOURCES:
            raise CapabilitySnapshotShapeError(
                f"must be one of {list(SNAPSHOT_SOURCES)}, got {source!r}",
                where="capability_catalog.source",
            )
        freshness = _as_string(self.freshness, "snapshot.freshness")
        if freshness not in SNAPSHOT_FRESHNESS_STATES:
            raise CapabilitySnapshotShapeError(
                f"must be one of {list(SNAPSHOT_FRESHNESS_STATES)}, got {freshness!r}",
                where="capability_catalog.freshness",
            )
        object.__setattr__(self, "snapshot_digest", digest)
        object.__setattr__(self, "retrieved_at", retrieved_at)
        object.__setattr__(self, "source", source)
        object.__setattr__(self, "freshness", freshness)

    def to_dict(self) -> dict[str, Any]:
        """Return the closed-shape metadata record (platform side only)."""
        return {
            "freshness": self.freshness,
            "retrieved_at": self.retrieved_at,
            "snapshot_digest": self.snapshot_digest,
            "source": self.source,
        }


# ---------------------------------------------------------------------------
# Snapshot identity
# ---------------------------------------------------------------------------


def compute_snapshot_digest(
    *,
    schema_version: int,
    capabilities: Sequence[CapabilityView],
) -> str:
    """Return the identity fingerprint of a catalog snapshot body.

    The body is the declared schema version plus every view in ascending
    ``capability_id`` order, so the digest never depends on the JSON array order.
    Retrieval provenance (``retrieved_at`` / ``source`` / ``freshness``) is
    deliberately **not** part of the content identity: the same catalog fetched
    twice keeps the same digest.  The digest is the shared ``v2:`` identity
    fingerprint — no second hash implementation is introduced here.
    """
    if (
        isinstance(schema_version, bool)
        or not isinstance(schema_version, int)
        or schema_version != CATALOG_SNAPSHOT_SCHEMA_VERSION
    ):
        raise CapabilitySnapshotShapeError(
            f"unsupported snapshot schema_version {schema_version!r}; only "
            f"{CATALOG_SNAPSHOT_SCHEMA_VERSION} is readable",
            where="capability_catalog.schema_version",
        )
    ordered = sorted(capabilities, key=lambda view: view.capability_id)
    return identity_fingerprint(
        {
            "capabilities": [view.to_dict() for view in ordered],
            "schema_version": CATALOG_SNAPSHOT_SCHEMA_VERSION,
        }
    )


# ---------------------------------------------------------------------------
# Port protocol
# ---------------------------------------------------------------------------


@runtime_checkable
class CapabilityCatalogPort(Protocol):
    """Read-only view of the science capability catalog.

    Implementations must be deterministic and side-effect free: the same
    underlying catalog always yields the same digest and the same ordered views.
    """

    def snapshot_digest(self) -> str:
        """Return the identity digest of the snapshot this port exposes."""
        ...

    def snapshot_metadata(self) -> CapabilitySnapshotMetadata:
        """Return the platform-side provenance of the snapshot."""
        ...

    def capabilities(self) -> tuple[CapabilityView, ...]:
        """Return every declared capability in ascending ``capability_id`` order."""
        ...

    def supports(self, capability_id: str) -> bool:
        """Whether the catalog *declares* ``capability_id`` (in any state)."""
        ...

    def parameter_schema(self, capability_id: str) -> Mapping[str, Any] | None:
        """Return the declared parameter schema of a capability, or ``None``."""
        ...


# ---------------------------------------------------------------------------
# Fixture-backed catalog
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class FixtureCapabilityCatalog:
    """A capability catalog loaded from a frozen, digest-verified JSON snapshot.

    The snapshot is closed-shape: unknown document or capability fields are
    rejected, so a typo cannot silently become a new capability state.  Loading
    refuses a snapshot whose declared ``snapshot_digest`` is not the recomputed
    digest of its own body.

    Attributes:
        digest: Verified content digest of the snapshot.
        views: Capability views, ordered by ``capability_id``.
        metadata: Platform-side provenance (never lowered into a recipe).
        schema_version: Snapshot contract major.
    """

    digest: str
    views: tuple[CapabilityView, ...]
    metadata: CapabilitySnapshotMetadata
    schema_version: int = CATALOG_SNAPSHOT_SCHEMA_VERSION

    def __post_init__(self) -> None:
        if not isinstance(self.digest, str) or not _DIGEST_RE.fullmatch(self.digest):
            raise CapabilitySnapshotShapeError(
                "must be a v2: identity fingerprint",
                where="capability_catalog.snapshot_digest",
            )
        if not isinstance(self.metadata, CapabilitySnapshotMetadata):
            raise CapabilitySnapshotShapeError(
                "must be a CapabilitySnapshotMetadata",
                where="capability_catalog.metadata",
            )
        if self.metadata.snapshot_digest != self.digest:
            raise CapabilitySnapshotShapeError(
                "metadata.snapshot_digest must equal the snapshot digest",
                where="capability_catalog.metadata.snapshot_digest",
            )
        ordered = tuple(sorted(self.views, key=lambda view: view.capability_id))
        seen: set[str] = set()
        for view in ordered:
            if not isinstance(view, CapabilityView):
                raise CapabilitySnapshotShapeError(
                    "capabilities entries must be CapabilityView values",
                    where="capability_catalog.capabilities",
                )
            if view.capability_id in seen:
                raise CapabilitySnapshotShapeError(
                    f"duplicate capability_id {view.capability_id!r}",
                    where="capability_catalog.capabilities",
                )
            seen.add(view.capability_id)
        object.__setattr__(self, "views", ordered)
        expected = compute_snapshot_digest(
            schema_version=self.schema_version,
            capabilities=ordered,
        )
        if expected != self.digest:
            raise CatalogDigestMismatchError(self.digest, expected)

    # -- port surface ------------------------------------------------------

    def snapshot_digest(self) -> str:
        """Return the verified snapshot digest."""
        return self.digest

    def snapshot_metadata(self) -> CapabilitySnapshotMetadata:
        """Return the platform-side provenance of the snapshot."""
        return self.metadata

    def capabilities(self) -> tuple[CapabilityView, ...]:
        """Return every declared capability, ordered by ``capability_id``."""
        return self.views

    def supports(self, capability_id: str) -> bool:
        """Whether the snapshot declares *capability_id* (in any state)."""
        return any(view.capability_id == capability_id for view in self.views)

    def parameter_schema(self, capability_id: str) -> Mapping[str, Any] | None:
        """Return ``None``: the frozen snapshot declares no parameter defaults."""
        return None

    # -- constructors ------------------------------------------------------

    @classmethod
    def from_dict(cls, payload: Mapping[str, Any]) -> FixtureCapabilityCatalog:
        """Build a catalog from a snapshot document (strict closed shape).

        Raises:
            CapabilitySnapshotShapeError: The document carries an unknown field,
                a missing field, or a malformed capability view.
            CatalogDigestMismatchError: The declared digest is not the digest of
                the body.
        """
        data = _as_mapping(payload, "capability_catalog")
        unknown = sorted(set(data) - CATALOG_SNAPSHOT_KEYS)
        if unknown:
            raise CapabilitySnapshotShapeError(
                f"unknown field(s) {unknown}; snapshots are closed", where="capability_catalog"
            )
        missing = sorted(CATALOG_SNAPSHOT_KEYS - set(data))
        if missing:
            raise CapabilitySnapshotShapeError(
                f"missing field(s) {missing}", where="capability_catalog"
            )
        version = data["schema_version"]
        if (
            isinstance(version, bool)
            or not isinstance(version, int)
            or version != CATALOG_SNAPSHOT_SCHEMA_VERSION
        ):
            raise CapabilitySnapshotShapeError(
                f"unsupported schema_version {version!r}; only "
                f"{CATALOG_SNAPSHOT_SCHEMA_VERSION} is readable",
                where="capability_catalog.schema_version",
            )
        views = tuple(
            CapabilityView.from_dict(item, f"capability_catalog.capabilities[{index}]")
            for index, item in enumerate(
                _as_sequence(data["capabilities"], "capability_catalog.capabilities")
            )
        )
        digest = _as_string(data["snapshot_digest"], "capability_catalog.snapshot_digest")
        metadata = CapabilitySnapshotMetadata(
            snapshot_digest=digest,
            retrieved_at=_as_string(data["retrieved_at"], "capability_catalog.retrieved_at"),
            source=_as_string(data["source"], "capability_catalog.source"),
            freshness=_as_string(data["freshness"], "capability_catalog.freshness"),
        )
        return cls(
            digest=digest,
            views=views,
            metadata=metadata,
            schema_version=version,
        )

    @classmethod
    def from_json(cls, text: str) -> FixtureCapabilityCatalog:
        """Parse a snapshot from JSON text."""
        try:
            payload = json.loads(text)
        except json.JSONDecodeError as exc:
            raise CapabilitySnapshotShapeError(
                f"payload is not valid JSON: {exc}", where="capability_catalog"
            ) from exc
        return cls.from_dict(_as_mapping(payload, "capability_catalog"))

    @classmethod
    def from_path(cls, path: str | Path) -> FixtureCapabilityCatalog:
        """Load a snapshot from a UTF-8 JSON file."""
        return cls.from_json(Path(path).read_text(encoding="utf-8"))
