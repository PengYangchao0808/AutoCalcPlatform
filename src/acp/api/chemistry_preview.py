"""Zero-side-effect chemistry preview projections (ACP3 A line, A-PR5).

The ACP3 chemistry preview answers one question only: *what would the settled
science layer say about this Chemical IR right now?*  Semantic findings and a
compiled ``ResearchPlan`` (plus, optionally, its single lowering) are projected
onto the wire shapes of ``POST /api/v2/chemistry/diagnostics`` and
``POST /api/v2/chemistry/compile-preview``.

Purity contract (the mirror of :mod:`acp.api.science_projection`)
-----------------------------------------------------------------
Everything in this module is a **pure function over in-memory data**.  It
imports only science contracts (``cccp.chemistry``, ``cccp.compiler.chemical``,
``cccp.calculation.capabilities``) and the one shared identity implementation
(``cccp.analysis.identity``).  Adding an import that opens a database, builds a
FastAPI app, starts a server, probes an executable, queues a prepare operation,
writes a file or touches the network is a bug: a preview must stay byte-for-byte
side-effect free (ANTI-PREVIEW-01, pinned by
``tests/test_acp_api_chemistry_preview.py``).

What a preview never does
-------------------------
* no store write, no job/attempt/queue row, no draft, no prepare enqueue, no
  ``fetch_catalog``, no software probe, no indexer start, no network;
* no execution fact in the response — no ``job_id``/``attempt``/``queue``/
  ``account``/``price``/``cost``/``host``/``path``/``argv``/``executable``/
  ``estimated_*``.  Resource, budget and cost belong to the platform execution
  preflight, not to a scientific compilation;
* no invented science: a refusal is a normal outcome (``plan: null`` +
  ``refusal``), a lowering gap is reported as ``{"ok": false, "gaps": [...]}``
  while the plan stays visible, and an unknown is never filled with a
  plausible value.

Two-stage honesty
-----------------
Compilation and lowering are reported separately, because they fail for
different reasons.  A ``CompilationRefused`` produces ``200`` with
``plan: null`` and the compiler's closed-set refusal record; a
``LoweringRefused`` produces ``200`` with the plan still shown and
``lowering: {"ok": false, "gaps": [...]}``.  No plan is ever invented to keep
a response shape intact.

Digest discipline
-----------------
``preview_fingerprint`` *is* the plan digest (``plan.plan_id``), emitted once
and reused, so the two can never diverge — exactly the
:func:`acp.api.science_projection.science_preflight` pattern.  When the
compiler refuses there is no plan identity, so ``plan_id`` and
``preview_fingerprint`` are both ``null`` instead of a second, made-up digest.

Capability catalog
------------------
The default snapshot is built from the shipped
:mod:`cccp.calculation.capabilities` descriptor set with
``source="builtin-default"`` and ``freshness="unknown"``.  ``installed`` and
``enabled`` describe what this deployment ships and seeds; ``runtime_available``
is **always False**, because whether a provider/binary resolves right now is
genuinely unknown without a real probe and a preview must not claim it.  A
verified snapshot can be injected (``FixtureCapabilityCatalog`` on
``app.state.chemistry_catalog``) so tests and later AB-01 wiring can preview
against a real catalog.  The default snapshot is computed once and immutable.

Author: ACP3 A line (A-PR5).
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Final

from cccp.analysis.identity import identity_fingerprint
from cccp.calculation.capabilities import BUILTIN_DESCRIPTORS, DOMAIN_DESCRIPTORS
from cccp.chemistry.ir.codec import (
    molecular_ir_from_dict,
    molecular_ir_to_dict,
    reaction_ir_from_dict,
    reaction_ir_to_dict,
    research_ir_from_dict,
    research_ir_to_dict,
)
from cccp.chemistry.semantic import (
    DIAGNOSTICS_SCHEMA_ID,
    DiagnosticReport,
    validate_all,
)
from cccp.compiler.chemical import (
    COMPILER_VERSION,
    CORE_RULE_ID,
    CORE_RULEPACK,
    CapabilityView,
    CompilationRefused,
    LoweringRefused,
    RulepackRef,
    compile_research_plan,
    compute_snapshot_digest,
    ir_digest,
    lower_plan,
    research_plan_to_dict,
)

__all__ = [
    "CATALOG_FRESHNESS_UNKNOWN",
    "CATALOG_PREVIEW_SCHEMA_ID",
    "CATALOG_SOURCE_BUILTIN_DEFAULT",
    "IR_KINDS",
    "PERCEPTION_DIAGNOSTIC_CODES",
    "PREVIEW_INPUT_RULES",
    "PLAN_PREVIEW_SCHEMA_ID",
    "ChemistryCatalogSnapshot",
    "ChemistryPreviewError",
    "ChemistrySnapshotProvenance",
    "DecodedIr",
    "catalog_block",
    "capability_view",
    "compile_preview",
    "catalog_from_port",
    "decode_ir",
    "default_catalog_snapshot",
    "diagnostics_preview",
    "report_fingerprint",
    "rulepack_for",
    "semantic_report",
]

logger = logging.getLogger(__name__)

#: Schema id of the plan-preview wire shape (the compiler owns the plan itself).
PLAN_PREVIEW_SCHEMA_ID: Final = "acp3.chemistry.plan-preview.v1"

#: Schema id of the read-only catalog wire shape (block + capability view).
CATALOG_PREVIEW_SCHEMA_ID: Final = "acp3.chemistry.catalog.v1"

#: Request ``ir.kind`` values, in the closed order this surface accepts.
IR_KINDS: Final[tuple[str, ...]] = ("molecular", "reaction", "research")

#: IR contract kind recorded by the compiler for a compilable IR.
_PLAN_IR_KIND: Final = "research_ir"

#: Closed set of ``params.rule`` values a rejected preview request can carry.
PREVIEW_INPUT_RULES: Final[tuple[str, ...]] = (
    "ir_kind_unknown",
    "ir_decode_failed",
    "ir_kind_not_compilable",
    "unknown_rulepack",
)

#: Diagnostics that only report *whether structural perception ran*.  They are
#: dropped when the caller did not ask for a foundation report
#: (``include_foundation=false``); nothing about the input is hidden by that.
PERCEPTION_DIAGNOSTIC_CODES: Final[frozenset[str]] = frozenset(
    {"chem.ir.perception_unavailable", "chem.ir.perception_conflict"}
)

#: Platform provenance of the default built-in capability snapshot.
CATALOG_SOURCE_BUILTIN_DEFAULT: Final = "builtin-default"

#: The default snapshot was never retrieved, so its freshness is unknown.
CATALOG_FRESHNESS_UNKNOWN: Final = "unknown"


# ---------------------------------------------------------------------------
# Typed request errors (mapped onto 422 ``input_invalid`` by the router)
# ---------------------------------------------------------------------------


class ChemistryPreviewError(ValueError):
    """A preview request cannot be projected at all.

    This is a *request* problem, not a science outcome: an unknown ``ir.kind``,
    an IR the codec rejects, a kind that cannot carry a research plan, or a
    rulepack this deployment does not ship.  The router turns it into the frozen
    ``422 input_invalid`` envelope carrying ``params.rule``/``params.where``; it
    never becomes a 500 and never a partially-filled preview.

    Attributes:
        rule: One of :data:`PREVIEW_INPUT_RULES`.
        where: Dotted request location the rejection is about.
        message: Plain-language reason (deterministic, never a narration).
    """

    def __init__(self, message: str, *, rule: str, where: str) -> None:
        if rule not in PREVIEW_INPUT_RULES:
            raise ValueError(f"preview rule {rule!r} is not one of {list(PREVIEW_INPUT_RULES)}")
        self.rule = rule
        self.where = where
        self.message = message
        super().__init__(message)


# ---------------------------------------------------------------------------
# IR decoding (through the codec, never a hand parser)
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class DecodedIr:
    """One decoded Chemical IR plus the identity a preview reports.

    Attributes:
        kind: The request's ``ir.kind`` (``molecular`` | ``reaction`` |
            ``research``).
        codec_kind: The contract kind of the decoded object
            (``molecular_ir`` | ``reaction_ir`` | ``research_ir``).
        ir: The frozen IR dataclass.
        ir_digest: ``v2:`` identity fingerprint of the canonical IR payload
            (the shared identity implementation — no second hash).
        revision: The IR revision carried by the payload.
    """

    kind: str
    codec_kind: str
    ir: Any
    ir_digest: str
    revision: int


#: ``ir.kind`` -> (codec kind, decoder, encoder).  One closed table, so a new IR
#: family is added in one place and never decoded by hand.
_IR_SPECS: Final[dict[str, tuple[str, Any, Any]]] = {
    "molecular": ("molecular_ir", molecular_ir_from_dict, molecular_ir_to_dict),
    "reaction": ("reaction_ir", reaction_ir_from_dict, reaction_ir_to_dict),
    "research": ("research_ir", research_ir_from_dict, research_ir_to_dict),
}


def decode_ir(kind: str, payload: Mapping[str, Any]) -> DecodedIr:
    """Decode one request IR through its canonical codec.

    Args:
        kind: Declared ``ir.kind``; must be one of :data:`IR_KINDS`.
        payload: The IR JSON object exactly as the client sent it.

    Returns:
        The decoded IR with its canonical digest and revision.

    Raises:
        ChemistryPreviewError: ``kind`` is unknown (``ir_kind_unknown``) or the
            codec rejected the payload (``ir_decode_failed``) — every science
            contract violation is a value error, so none of them escapes as a 500.
    """
    spec = _IR_SPECS.get(kind)
    if spec is None:
        raise ChemistryPreviewError(
            f"ir.kind must be one of {list(IR_KINDS)}, got {kind!r}",
            rule="ir_kind_unknown",
            where="ir.kind",
        )
    codec_kind, decode, encode = spec
    if not isinstance(payload, Mapping):
        raise ChemistryPreviewError(
            "ir.payload must be a JSON object",
            rule="ir_decode_failed",
            where="ir.payload",
        )
    try:
        ir = decode(dict(payload))
    except (TypeError, ValueError) as exc:
        # Every codec/semantic contract error subclasses ValueError
        # (``ScienceContractError``); catching exactly those two keeps a real
        # programming error visible instead of disguising it as bad input.
        raise ChemistryPreviewError(
            f"the {kind} IR payload was rejected by the codec: {exc}",
            rule="ir_decode_failed",
            where="ir.payload",
        ) from exc
    body = encode(ir)
    return DecodedIr(
        kind=kind,
        codec_kind=codec_kind,
        ir=ir,
        ir_digest=identity_fingerprint(body),
        revision=int(body["revision"]),
    )


# ---------------------------------------------------------------------------
# Semantic diagnostics projection
# ---------------------------------------------------------------------------


def _validate(decoded: DecodedIr, foundation: object | None) -> DiagnosticReport:
    """Run the settled semantic layer over exactly the decoded object."""
    if decoded.kind == "molecular":
        return validate_all(molecular=decoded.ir, foundation=foundation)
    if decoded.kind == "reaction":
        return validate_all(reaction=decoded.ir, foundation=foundation)
    return validate_all(research=decoded.ir)


def semantic_report(
    decoded: DecodedIr,
    *,
    include_foundation: bool = False,
    foundation: object | None = None,
) -> DiagnosticReport:
    """Return the canonical semantic report for *decoded*.

    ``include_foundation`` controls only the two *perception* codes: when it is
    false the report drops them, because the caller did not ask whether
    structural perception ran.  Every finding about the input itself is kept
    either way.  When it is true and no provider is configured, the settled
    layer answers with the single ``chem.ir.perception_unavailable`` warning per
    research object (a normal 200, never a 500) — a missing provider is reported
    instead of silently skipped.
    """
    report = _validate(decoded, foundation)
    if include_foundation:
        return report
    kept = tuple(
        item for item in report.diagnostics if item.code not in PERCEPTION_DIAGNOSTIC_CODES
    )
    return DiagnosticReport(diagnostics=kept)


def report_fingerprint(report: DiagnosticReport) -> str:
    """Return the ``v2:`` identity fingerprint of a diagnostics report.

    Computed over the report's own canonical wire mapping (counts + records +
    schema version), so two identical requests always answer the same digest and
    the counts can never disagree with the list.
    """
    return identity_fingerprint(report.to_dict())


def diagnostics_preview(
    *,
    project_id: str,
    decoded: DecodedIr,
    include_foundation: bool = False,
    foundation: object | None = None,
) -> dict[str, Any]:
    """Build the ``acp3.chemistry.diagnostics.v1`` wire payload.

    Pure projection: the settled semantic layer computes the report, this
    function only shapes it.  ``counts`` comes from the report (never counted a
    second time here) and ``report_fingerprint`` is stable across repeated calls.
    """
    report = semantic_report(
        decoded,
        include_foundation=include_foundation,
        foundation=foundation,
    )
    return {
        "schema": DIAGNOSTICS_SCHEMA_ID,
        "preview_only": True,
        "project_id": project_id,
        "ir_kind": decoded.kind,
        "ir_digest": decoded.ir_digest,
        "revision": decoded.revision,
        "counts": report.counts,
        "diagnostics": [item.to_dict() for item in report.diagnostics],
        "report_fingerprint": report_fingerprint(report),
    }


# ---------------------------------------------------------------------------
# Capability catalog snapshots (default built-in + injected verified snapshot)
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class ChemistrySnapshotProvenance:
    """Platform-side provenance of the snapshot a preview resolved against.

    Deliberately **not** :class:`cccp.compiler.chemical.CapabilitySnapshotMetadata`:
    that type's ``source`` vocabulary is ``fixture``/``controller`` (a retrieved
    snapshot), while the default built-in snapshot was never retrieved and must
    not masquerade as one.
    """

    snapshot_digest: str
    source: str
    freshness: str


@dataclass(frozen=True, slots=True)
class ChemistryCatalogSnapshot:
    """An immutable capability catalog snapshot usable as a catalog port.

    It implements the read surface
    :class:`cccp.compiler.chemical.CapabilityCatalogPort` needs
    (``capabilities``/``snapshot_digest``/``supports``/``parameter_schema``), so
    the lowering resolves step requirements through exactly the same port either
    way.  ``snapshot_metadata`` answers this module's own provenance record; the
    lowering never reads it, and the platform metadata is never lowered into a
    recipe.

    Attributes:
        digest: ``v2:`` content digest of the snapshot (retrieval provenance is
            not part of the identity, so re-reading the same catalog cannot
            change it).
        views: Capability views, ordered by ``capability_id``.
        source: Where the snapshot came from (``builtin-default`` |
            ``fixture`` | ``controller``).
        freshness: One of ``fresh`` | ``stale`` | ``unknown``.
    """

    digest: str
    views: tuple[CapabilityView, ...]
    source: str
    freshness: str

    # -- cccp.compiler.chemical.CapabilityCatalogPort surface ----------------

    def snapshot_digest(self) -> str:
        """Return the content digest of this snapshot."""
        return self.digest

    def snapshot_metadata(self) -> ChemistrySnapshotProvenance:
        """Return the platform-side provenance (never lowered into a recipe)."""
        return ChemistrySnapshotProvenance(
            snapshot_digest=self.digest,
            source=self.source,
            freshness=self.freshness,
        )

    def capabilities(self) -> tuple[CapabilityView, ...]:
        """Return every declared capability, ordered by ``capability_id``."""
        return self.views

    def supports(self, capability_id: str) -> bool:
        """Whether the snapshot declares *capability_id* in any state."""
        return any(view.capability_id == capability_id for view in self.views)

    def parameter_schema(self, capability_id: str) -> Mapping[str, Any] | None:
        """Return ``None``: this snapshot declares no parameter defaults."""
        return None

    def to_catalog_block(self) -> dict[str, Any]:
        """Return the three-field ``catalog`` wire block."""
        return {
            "snapshot_digest": self.digest,
            "source": self.source,
            "freshness": self.freshness,
        }


def _default_views() -> tuple[CapabilityView, ...]:
    """Project the shipped capability descriptors onto default snapshot views.

    The four states are set independently and never derived from one another:

    ``installed``
        The descriptor names an implementation that ships in this deployment.
    ``enabled``
        The seeded catalog is the enabled set; no operator disable fact exists.
    ``runtime_available``
        Always ``False``: whether the runtime prerequisites resolve right now
        needs a real probe, and a preview performs none — the value is unknown
        and is never claimed.
    ``scientifically_supported``
        The shipped descriptor set is the catalog's own declaration of support
        for the question class it serves; its declared limitations stay in the
        descriptor and are not evaluated here.
    """
    views: list[CapabilityView] = []
    for descriptor in (*BUILTIN_DESCRIPTORS, *DOMAIN_DESCRIPTORS):
        semantics = descriptor.execution_semantics
        kind = getattr(semantics.kind, "value", str(semantics.kind))
        views.append(
            CapabilityView(
                capability_id=descriptor.capability_id,
                kind=str(kind),
                task_kind=semantics.delegates_to_task_kind,
                installed=True,
                enabled=True,
                runtime_available=False,
                scientifically_supported=True,
            )
        )
    return tuple(sorted(views, key=lambda view: view.capability_id))


@lru_cache(maxsize=1)
def default_catalog_snapshot() -> ChemistryCatalogSnapshot:
    """Return the immutable built-in snapshot (computed once, never re-probed).

    ``snapshot_digest`` is the shared snapshot identity over the view content, so
    it is stable across processes and independent of any retrieval time.
    """
    views = _default_views()
    return ChemistryCatalogSnapshot(
        digest=compute_snapshot_digest(schema_version=1, capabilities=views),
        views=views,
        source=CATALOG_SOURCE_BUILTIN_DEFAULT,
        freshness=CATALOG_FRESHNESS_UNKNOWN,
    )


def catalog_from_port(port: Any) -> ChemistryCatalogSnapshot:
    """Wrap an injected catalog port (e.g. ``FixtureCapabilityCatalog``).

    The port's own digest and provenance are carried over unchanged: an injected
    verified snapshot keeps its ``source``/``freshness`` so the wire can never
    present a retrieved snapshot as the built-in default (or the reverse).
    """
    metadata = port.snapshot_metadata()
    return ChemistryCatalogSnapshot(
        digest=str(port.snapshot_digest()),
        views=tuple(port.capabilities()),
        source=str(metadata.source),
        freshness=str(metadata.freshness),
    )


def catalog_block(snapshot: ChemistryCatalogSnapshot) -> dict[str, Any]:
    """Return the wire ``catalog`` block for *snapshot*."""
    return snapshot.to_catalog_block()


def capability_view(snapshot: ChemistryCatalogSnapshot) -> list[dict[str, Any]]:
    """Return the wire ``capability_view`` list (four states + derived facts).

    ``selectable`` is the view's own conjunction of the four states and
    ``blocked_state`` its first blocking state, so the response can never
    present a capability as usable when one of its four states is missing.
    """
    return [
        {
            "capability_id": view.capability_id,
            "selectable": view.selectable,
            "blocked_state": view.blocking_state(),
            "installed": view.installed,
            "enabled": view.enabled,
            "runtime_available": view.runtime_available,
            "scientifically_supported": view.scientifically_supported,
        }
        for view in snapshot.capabilities()
    ]


# ---------------------------------------------------------------------------
# Two-stage compile / lowering preview
# ---------------------------------------------------------------------------


def rulepack_for(rulepack_id: str | None) -> Any:
    """Resolve the requested rulepack, refusing one this deployment does not ship.

    ``None`` selects the shipped core rulepack; any other id is a request error
    (``unknown_rulepack``) rather than a silently substituted plan.
    """
    if rulepack_id is None:
        return CORE_RULEPACK
    if str(rulepack_id) != CORE_RULE_ID:
        raise ChemistryPreviewError(
            f"rulepack_id must be {CORE_RULE_ID!r} or null, got {rulepack_id!r}",
            rule="unknown_rulepack",
            where="rulepack_id",
        )
    return CORE_RULEPACK


def _lowering_payload(
    plan: Any,
    *,
    snapshot: ChemistryCatalogSnapshot,
) -> dict[str, Any]:
    """Lower *plan* through the single adapter and shape the honest outcome."""
    try:
        lowered = lower_plan(plan, catalog=snapshot)
    except LoweringRefused as exc:
        # The plan stays visible: only the recipe is missing, and the gaps say
        # exactly which plan steps nothing in the catalog satisfies.
        return {"ok": False, "gaps": [gap.to_dict() for gap in exc.gaps]}
    return {
        "ok": True,
        "recipe": lowered.recipe.to_dict(),
        "step_map": {key: lowered.step_map[key] for key in sorted(lowered.step_map)},
        "recipe_validation": {
            "ok": bool(lowered.validation.is_valid),
            "issues": [],
        },
    }


def compile_preview(
    *,
    project_id: str,
    decoded: DecodedIr,
    snapshot: ChemistryCatalogSnapshot,
    rulepack_id: str | None = None,
    include_lowering: bool = True,
) -> dict[str, Any]:
    """Build the ``acp3.chemistry.plan-preview.v1`` wire payload.

    Stage 1 compiles the research IR; a refusal is a normal ``200`` outcome with
    ``plan: null`` and the compiler's own closed-set refusal record.  Stage 2
    lowers the plan when one exists and ``include_lowering`` is set; a lowering
    refusal keeps the plan and reports ``{"ok": false, "gaps": [...]}``.

    Args:
        project_id: Verified project scope of the request.
        decoded: The decoded research IR.
        snapshot: The capability catalog the lowering resolves through.
        rulepack_id: Requested rulepack id (``None`` = the shipped core one).
        include_lowering: Whether to attempt the recipe lowering at all.

    Raises:
        ChemistryPreviewError: The IR kind cannot carry a research plan
            (``ir_kind_not_compilable``) or an unknown rulepack was requested.
    """
    if decoded.kind != "research":
        raise ChemistryPreviewError(
            "only a research IR carries a question, hypotheses and required evidence; "
            f"a {decoded.kind} IR cannot be compiled into a research plan",
            rule="ir_kind_not_compilable",
            where="ir.kind",
        )
    rulepack = rulepack_for(rulepack_id)

    plan = None
    refusal: dict[str, Any] | None = None
    try:
        plan = compile_research_plan(decoded.ir, rulepack=rulepack)
    except CompilationRefused as exc:
        refusal = exc.to_dict()

    payload: dict[str, Any] = {
        "schema": PLAN_PREVIEW_SCHEMA_ID,
        "preview_only": True,
        "project_id": project_id,
        "ir_ref": (
            plan.ir_ref.to_dict()
            if plan is not None
            else {
                "kind": _PLAN_IR_KIND,
                "ir_digest": ir_digest(decoded.ir),
                "revision": decoded.revision,
            }
        ),
        "compiler_version": COMPILER_VERSION,
        "rulepack": RulepackRef(
            rule_id=str(rulepack.rule_id), version=str(rulepack.version)
        ).to_dict(),
        "plan": research_plan_to_dict(plan) if plan is not None else None,
        # Emitted once and reused: the fingerprint IS the plan identity, so the
        # two values can never drift.  A refusal has no plan identity, so both
        # stay null instead of inventing a second digest.
        "plan_id": plan.plan_id if plan is not None else None,
        "diagnostics": [dict(record) for record in plan.diagnostics] if plan is not None else [],
        "capability_view": capability_view(snapshot),
        "catalog": catalog_block(snapshot),
        "lowering": None,
        "refusal": refusal,
        "preview_fingerprint": plan.plan_id if plan is not None else None,
    }
    if include_lowering and plan is not None:
        payload["lowering"] = _lowering_payload(plan, snapshot=snapshot)
    return payload
