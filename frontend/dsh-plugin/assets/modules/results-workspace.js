/* file: js/modules/results-workspace/module.js */
/*
 * ACP Next — results-workspace / VALIDATION WORKSPACE composition
 * (ACP3 A-PR8 / UI-04, plan §13.16.7 "一份 Viewer、一份当前任务").
 *
 * This module is the Validation surface. It owns the surface HEADER, the
 * science column and the applicable-result tabs; it does NOT own a 3D stack.
 * The one Viewer is the `shared-viewer` panel of the same recipe, reached
 * through `window.ACPViewerSlot` (molecule-viewer): this module asks the slot
 * for the result feed and never constructs a second viewer, a second scene or
 * a second subscription.
 *
 * Surface header (§13.16.7):
 *   返回网络 · 物种或反应 · 结构 · 任务·attempt | 执行状态
 *
 * Science column, in the order the plan lists it:
 *   科学结论（针对 claim） · 证据判据与诊断 · 原始来源 ·
 *   结构与帧 / 频率 / IRC / 输出 / 日志 · 适用的 NMR/PES 等专用结果 ·
 *   Artifact 可用性 / 查看 / 下载 · 迷你网络（默认折叠）
 *
 * TWO SEPARATE DIMENSIONS — never folded into one another:
 *   1. EXECUTION status is the full job enum
 *      QUEUED / RUNNING / PAUSED / WAITING_REVIEW / FAILED / CANCELLED /
 *      COMPLETED. PAUSED and WAITING_REVIEW are their own pill kinds; they are
 *      NOT "running" (§13.16.7). COMPLETED never means "supported".
 *   2. SCIENTIFIC conclusion is the claim's server status
 *      supported / refuted / inconclusive / not_evaluated, projected verbatim.
 *      With NO linked claim the column says 尚无关联判断 — the UI never writes
 *      `not_evaluated` on the server's behalf.
 *
 * SCIENCE HONESTY:
 *   - the UI never defines a verdict: it shows the claim status the evidence
 *     projection already carries and the COUNT of server-declared criteria
 *     (evidence refs) plus the server-declared missing checks;
 *   - "无显著虚频" is not a confirmation and a high energy is not a refutation;
 *     neither rule exists in this file;
 *   - a TS focus only adds a hint that the relevant mode AND the applicable
 *     connectivity evidence are required — it never decides.
 *
 * EMPTY / PARTIAL STATES:
 *   - no frames yet → 初始输入结构 (labelled with its source) is distinguished
 *     from 计算结果尚未生成;
 *   - no structure at all → task status + logs only; no sample molecule, no
 *     fixture, no fabricated geometry;
 *   - COMPLETED but the artifact is remote/archived (`availability` != readable)
 *     → availability is shown and the artifact is read ONLY after an explicit,
 *     successful prepare.
 *
 * Everything read comes from the existing seams: `ACPClient.science` (view:
 * claims + artifacts + provenance), `ACPClient.jobDetail` (task identity /
 * status) and the applicable result modules. Nothing is inferred, and no write
 * route is called from this module.
 */
(function () {
  "use strict";

  var MODULE_ID = "results-workspace";
  var PANEL_ID = "acp-result-panel";

  // The seven job states (jobs.py::JobStatus). Copied for display ONLY — the
  // run facts themselves are managed by the platform, never by this module.
  var EXEC_STATUSES = ["QUEUED", "RUNNING", "PAUSED", "WAITING_REVIEW", "FAILED", "CANCELLED", "COMPLETED"];
  // status → pill kind. PAUSED / WAITING_REVIEW deliberately get their own
  // kinds: they must never be presented as "running".
  var EXEC_KIND = {
    QUEUED: "queued",
    RUNNING: "running",
    PAUSED: "paused",
    WAITING_REVIEW: "review",
    FAILED: "failed",
    CANCELLED: "cancelled",
    COMPLETED: "completed"
  };
  var EXEC_STATE_LABEL = {
    queued: "排队中",
    running: "运行中",
    paused: "已暂停",
    review: "等待评审",
    failed: "失败",
    cancelled: "已取消",
    completed: "已完成",
    unknown: "状态未知"
  };
  // Claim states come from the experience contract (view-model.schema.json).
  // This is the local fallback only; the contract wins when it is loaded.
  var CLAIM_STATES = ["supported", "refuted", "inconclusive", "not_evaluated"];
  var CLAIM_STATE_LABEL = {
    supported: "supported",
    refuted: "refuted",
    inconclusive: "inconclusive",
    not_evaluated: "not_evaluated"
  };
  // Artifact availability is the four-state contract vocabulary.
  var ARTIFACT_STATES = ["unprepared", "preparing", "readable", "failed"];
  var ARTIFACT_STATE_LABEL = {
    unprepared: "数据未准备",
    preparing: "数据准备中",
    readable: "可读取",
    failed: "读取失败",
    unknown: "可用性未知"
  };
  // Result modules per workflow: applicability is never guessed, it follows the
  // real workflow name (unchanged from the A-45 router).
  var DEFS = [
    { id: "energy", moduleId: "energy-profile", label: "能量与轨迹", workflows: { pessearch: 1, scan: 1, irc: 1, confsearch: 1, batchoptimize: 1, optimize: 1, xtb_optimize: 1, xtbpathsearch: 1, xtbconstrainedopt: 1, orcagradient: 1, tsmode: 1 } },
    { id: "path", moduleId: "path-view", label: "路径与结构", workflows: { pessearch: 1, scan: 1, irc: 1, xtbpathsearch: 1 } },
    { id: "pes", moduleId: "pes-handoff", label: "候选与 Batch", workflows: { pessearch: 1 } },
    { id: "nmr", moduleId: "nmr-report", label: "NMR", workflows: { nmr: 1 } },
    { id: "mechanism", moduleId: "mechanism-plan", label: "历史机理（只读）", workflows: { mechanism: 1 }, historyOnly: true },
    { id: "evidence", moduleId: "research-record", label: "研究证据", all: true }
  ];

  function applicable(workflow) {
    var name = String(workflow || "").toLowerCase();
    return DEFS.filter(function (d) { return d.all || d.workflows[name]; });
  }

  /* ── pure projection helpers (exported through `_internals`) ───────────── */

  /** A job status string → { status, kind, label }. Unknown stays unknown. */
  function execStatus(value) {
    var raw = value == null ? "" : String(value).trim();
    var upper = raw.toUpperCase();
    if (EXEC_STATUSES.indexOf(upper) < 0) {
      return { status: raw || null, kind: "unknown", label: EXEC_STATE_LABEL.unknown, known: false };
    }
    var kind = EXEC_KIND[upper];
    return { status: upper, kind: kind, label: EXEC_STATE_LABEL[kind], known: true };
  }

  /** Known claim states, from the contract when it is loaded. */
  function claimStates() {
    var contract = window.ACPWorkbench && window.ACPWorkbench.contracts && window.ACPWorkbench.contracts.experience;
    var states = contract && Array.isArray(contract.CLAIM_STATES) ? contract.CLAIM_STATES : CLAIM_STATES;
    return states.slice();
  }
  function isClaimState(value) {
    return claimStates().indexOf(String(value)) >= 0;
  }

  /**
   * The scientific summary for a task.
   * NO linked claim → state "none" (rendered as 尚无关联判断). `not_evaluated`
   * is only ever shown when a server claim literally carries it.
   */
  function claimSummary(claims) {
    var list = Array.isArray(claims) ? claims : [];
    var out = { state: "none", label: "尚无关联判断", count: list.length, claims: [] };
    if (!list.length) return out;
    var primary = list[0] || {};
    var status = isClaimState(primary.status) ? String(primary.status) : null;
    out.state = status || "unknown";
    out.label = status ? (CLAIM_STATE_LABEL[status] || status) : "服务端状态不可识别";
    out.statement = primary.statement == null ? "" : String(primary.statement);
    out.claim_id = primary.claim_id == null ? "" : String(primary.claim_id);
    out.claims = list.map(function (item) {
      var state = isClaimState(item.status) ? String(item.status) : "unknown";
      return {
        claim_id: item.claim_id == null ? "" : String(item.claim_id),
        statement: item.statement == null ? "" : String(item.statement),
        state: state,
        label: state === "unknown" ? "服务端状态不可识别" : (CLAIM_STATE_LABEL[state] || state),
        evidence: Array.isArray(item.evidence_refs) ? item.evidence_refs.length : 0,
        primary: item === primary
      };
    });
    return out;
  }

  /**
   * The evidence/diagnostic COUNTS only. This function must never contain a
   * scientific verdict of its own: `declared` is how many evidence refs the
   * server attached to the claim, `missing` is how many blocking checks the
   * server declares as outstanding.
   */
  function criteriaSummary(claim) {
    var out = { available: false, declared: 0, missing: 0, evidence_status: null, note: "尚无关联判断，无可展示的判据。" };
    if (!claim || typeof claim !== "object") return out;
    var refs = Array.isArray(claim.evidence_refs) ? claim.evidence_refs : [];
    var blocking = Array.isArray(claim.blocking_missing_checks) ? claim.blocking_missing_checks : [];
    out.available = true;
    out.declared = refs.length;
    out.missing = blocking.length;
    out.blocking = blocking.map(function (item) {
      return typeof item === "string" ? item : String((item && (item.check || item.code || item.id)) || "");
    }).filter(function (text) { return text !== ""; });
    out.evidence_status = typeof claim.evidence_status === "string" ? claim.evidence_status : null;
    out.note = "判据与结论由服务端证据投影给出；本界面只统计，不计算科学判定。";
    return out;
  }

  /**
   * What the LEFT (viewer) side is showing, labelled with its real source.
   * `input` = the initial structure the task was started from; `computed` = a
   * computed catalog frame; `task-file` = a task file whose role this module
   * cannot know; `none` = nothing to show (never a sample molecule).
   */
  function structureSource(ref, options) {
    options = options || {};
    var kind = ref && typeof ref === "object" ? (ref.kind || ref.type || null) : (typeof ref === "string" ? null : null);
    if (!kind) {
      return {
        kind: "none", state: "none",
        label: "尚未选择结构",
        detail: options.taskStatus
          ? "当前只有任务状态与日志可用；不会加载示例分子。"
          : "尚未选择任务或结构。",
        computed: false
      };
    }
    var wire = String(kind);
    if (wire === "inline-xyz") {
      return { kind: "input", wire: wire, label: "初始输入结构", detail: "来源：任务输入的 XYZ 文本（不是计算结果帧）。", computed: false };
    }
    if (wire === "structure-entry") {
      return { kind: "computed", wire: wire, label: "计算结果结构", detail: "来源：任务结构条目（计算产物）。", computed: true };
    }
    if (wire === "job-file" || wire === "job-remote-file") {
      return { kind: "task-file", wire: wire, label: "任务文件结构", detail: "来源：任务文件；输入还是产物由文件来源决定，界面不推断。", computed: false };
    }
    return { kind: "unknown", wire: wire, label: "结构来源未知", detail: "无法识别该结构引用的来源。", computed: false };
  }

  /** `focus` may be `{kind, id}`, a bare id, or nothing — always normalized. */
  function cacheFocus(focus) {
    if (focus == null) return null;
    if (typeof focus === "object" && !Array.isArray(focus)) {
      if (focus.id == null || focus.id === "") return null;
      return { kind: focus.kind == null ? "" : String(focus.kind), id: String(focus.id) };
    }
    var raw = String(focus);
    return raw === "" ? null : { kind: "", id: raw };
  }

  /**
   * Normalize whatever a cache seam returned into a neighbour source.
   * Two accepted shapes:
   *   - the published `window.ACPNetworkCache.peek()` payload
   *     `{projectId, version, updatedAt, focus, nodes, edges}`;
   *   - the older injected `{ok, reason, nodes, edges}` seam.
   * A miss/absent/throwing seam is `ok:false` — never a fetch.
   */
  function cacheSource(cached, projectId) {
    function miss(reason) { return { ok: false, reason: reason, nodes: [], edges: [], projectId: null, version: null }; }
    if (!cached || typeof cached !== "object") return miss("not_cached");
    if (cached.ok === false) return miss(cached.reason || "not_cached");
    var published = Array.isArray(cached.nodes);
    if (cached.ok !== true && !published) return miss("not_cached");
    var cachedProject = cached.projectId == null || cached.projectId === "" ? null : String(cached.projectId);
    var wantedProject = projectId == null || projectId === "" ? null : String(projectId);
    // Defence in depth: the publisher scopes its entry per project and `peek`
    // already refuses a mismatch. A foreign payload still never gets drawn.
    if (cachedProject && wantedProject && cachedProject !== wantedProject) return miss("not_cached");
    return {
      ok: true,
      reason: null,
      nodes: published ? cached.nodes : [],
      edges: Array.isArray(cached.edges) ? cached.edges : [],
      projectId: cachedProject,
      version: cached.version == null ? null : cached.version
    };
  }

  /**
   * First-order neighbourhood of ONE focus, from an ALREADY CACHED graph.
   *
   * Pure: no request, no layout engine, no clock, no randomness — the same
   * cached payload and focus always produce a deep-equal model.
   *
   * Bounds (documented, not implied):
   *   - `limit` direct neighbours (default 8) → at most 1 + limit objects, which
   *     is what a 260×180 plate can hold without turning into a hairball;
   *   - at most `limit * 2` incident edges;
   *   - nothing outside the first order is ever added (a neighbour of a
   *     neighbour is not a neighbour).
   * Ordering is the focus first, then the neighbours in the order the cached
   * edge list carries them (wire order), de-duplicated. Coordinates come from a
   * fixed ring formula, so drawing the map never runs a layout.
   */
  function miniNetworkModel(cached, focus, options) {
    options = options || {};
    var limit = options.limit > 0 ? Math.floor(options.limit) : 8;
    var source = cacheSource(cached, options.projectId);
    var spec = cacheFocus(focus);
    var focusId = spec ? spec.id : null;
    if (!source.ok) {
      return { ok: false, reason: source.reason, nodes: [], edges: [], focus: focusId, focusKind: spec ? spec.kind : "" };
    }
    var nodes = source.nodes;
    var edges = source.edges;
    if (!nodes.length) {
      return { ok: false, reason: "empty", nodes: [], edges: [], focus: focusId, focusKind: spec ? spec.kind : "" };
    }
    var byId = {};
    nodes.forEach(function (node) {
      var id = node && node.id != null ? String(node.id) : null;
      if (id) byId[id] = node;
    });
    // No focus (or a focus that is not in the cached graph) → no neighbourhood.
    // Choosing another object silently would draw a graph the task is not about.
    if (!spec || !byId[spec.id]) {
      return {
        ok: false,
        reason: spec ? "not_in_cache" : "no_focus",
        nodes: [], edges: [],
        focus: focusId,
        focusKind: spec ? spec.kind : ""
      };
    }
    var keep = {};
    keep[spec.id] = true;
    var picked = [];
    edges.forEach(function (edge) {
      var edgeSource = edge && edge.source != null ? String(edge.source) : null;
      var edgeTarget = edge && edge.target != null ? String(edge.target) : null;
      if (!edgeSource || !edgeTarget) return;
      var other = null;
      if (edgeSource === spec.id) other = edgeTarget;
      else if (edgeTarget === spec.id) other = edgeSource;
      if (!other || keep[other] || !byId[other]) return;
      if (picked.length >= limit) return;
      keep[other] = true;
      picked.push(other);
    });
    var ordered = [spec.id].concat(picked);
    var width = options.width > 0 ? options.width : 260;
    var height = options.height > 0 ? options.height : 180;
    var cx = width / 2, cy = height / 2, radius = Math.min(cx, cy) - 26;
    var out = ordered.map(function (id, index) {
      var node = byId[id] || {};
      var angle = ordered.length <= 1 ? 0 : (2 * Math.PI * (index - 1)) / (ordered.length - 1);
      return {
        id: id,
        label: node.label == null ? "" : String(node.label),
        kind: node.kind == null ? "" : String(node.kind),
        focus: id === spec.id,
        x: id === spec.id ? cx : cx + radius * Math.cos(angle),
        y: id === spec.id ? cy : cy + radius * Math.sin(angle)
      };
    });
    var kept = {};
    out.forEach(function (n) { kept[n.id] = true; });
    var keptEdges = edges.filter(function (edge) {
      var was = edge && edge.source != null ? String(edge.source) : null;
      var wto = edge && edge.target != null ? String(edge.target) : null;
      return !!(was && wto && kept[was] && kept[wto]);
    }).slice(0, limit * 2).map(function (edge) {
      return { source: String(edge.source), target: String(edge.target), label: edge.label == null ? "" : String(edge.label) };
    });
    return {
      ok: true,
      reason: null,
      focus: spec.id,
      focusKind: spec.kind,
      version: source.version,
      nodes: out,
      edges: keptEdges,
      width: width,
      height: height,
      truncated: picked.length >= limit
    };
  }

  /* ── module instance ──────────────────────────────────────────────────── */

  function create(deps) {
    deps = deps || {};
    var doc = deps.doc || document;
    var host = null, root = null, chrome = null, tablist = null, content = null, note = null;
    var head = null, returnBtn = null, objectEl = null, structureEl = null, taskEl = null, statusEl = null;
    var statusLive = null, engineBtn = null;
    var claimSection = null, claimBody = null, claimHint = null;
    var criteriaSection = null, criteriaBody = null;
    var provenanceSection = null, provenanceBody = null;
    var framesSection = null, framesBody = null, detailHost = null;
    var artifactSection = null, artifactBody = null, artifactNote = null;
    var miniSection = null, miniToggle = null, miniFrame = null, miniNote = null;
    var snapshot = {}, generation = 0, active = "energy", available = [], current = null;
    var suspended = false, disposed = false, mounted = false;
    var view = null, viewKey = "", viewToken = 0;
    var task = null, taskKey = "", taskToken = 0;
    var renderedWorkflow = null;
    var detailModule = null;
    var resultsListener = null, resultsUnsub = null, resultsViaSlot = false;
    var miniExpanded = false;
    // Artifact ids the server confirmed as prepared in this instance's life.
    var prepared = Object.create(null);
    var modules = deps.modules || window.ACPNextModules || {};

    function el(tag, cls, text) {
      var node = doc.createElement(tag);
      if (cls) node.className = cls;
      if (text != null) node.textContent = text;
      return node;
    }
    function section(cls, titleKey, title) {
      var node = el("section", cls);
      var heading = el("h4", "acp-validation-title", title);
      if (titleKey) heading.setAttribute("data-i18n", titleKey);
      node.appendChild(heading);
      var body = el("div", "acp-validation-body");
      node.appendChild(body);
      return { section: node, body: body, heading: heading };
    }
    function setState(name) { if (root && root.setAttribute) root.setAttribute("data-acp-module-state", name || "ready"); }
    function clear(node) { if (node && typeof node.replaceChildren === "function") node.replaceChildren(); else if (node) node.textContent = ""; }

    /* ---- clients ------------------------------------------------------- */

    function science() { return deps.science || (window.ACPClient && window.ACPClient.science) || null; }
    function jobDetail() { return deps.jobDetail || (window.ACPClient && window.ACPClient.jobDetail) || null; }
    function slot() { return window.ACPViewerSlot || null; }
    function commands() { return deps.commands || (window.ACPShell && window.ACPShell.commands) || null; }
    function nav() { return window.ACPShell && window.ACPShell.researchNavigation ? window.ACPShell.researchNavigation : null; }
    function scope() {
      var projectId = snapshot && snapshot.projectId ? String(snapshot.projectId) : null;
      var permission = (deps.scope && deps.scope.permission) || "read";
      return projectId ? { projectId: projectId, permission: permission } : null;
    }
    function taskRefOf(snap) {
      var ref = snap && snap.taskRef ? snap.taskRef : null;
      if (!ref || !ref.jobId) return null;
      return { jobId: String(ref.jobId), attempt: ref.attempt == null ? null : Number(ref.attempt), workflow: ref.workflow || null };
    }

    /* ---- header -------------------------------------------------------- */

    function renderHeader() {
      if (!head) return;
      var snap = snapshot || {};
      var focus = snap.objectFocus || null;
      var ctx = deps.context || (window.ACPShell && window.ACPShell.context) || null;
      var objectText;
      if (focus && focus.kind && focus.id) {
        var kindLabel = ctx && typeof ctx.objectFocusLabel === "function" ? ctx.objectFocusLabel(focus.kind) : String(focus.kind);
        objectText = (kindLabel ? kindLabel + " · " : "") + String(focus.id);
        if (focus.revision != null) objectText += " · r" + String(focus.revision);
      } else if (snap.networkNodeId) {
        objectText = String(snap.networkNodeId);
      } else {
        objectText = "未关联化学对象";
      }
      if (objectEl) {
        objectEl.textContent = objectText;
        objectEl.setAttribute("data-acp-object-linked", focus || snap.networkNodeId ? "true" : "false");
      }
      var source = structureSource(snap.structureRef, { taskStatus: task && task.status });
      if (structureEl) {
        structureEl.textContent = source.label;
        structureEl.setAttribute("data-acp-structure-source", source.kind);
      }
      if (taskEl) {
        var ref = taskRefOf(snap);
        taskEl.textContent = ref
          ? ref.jobId + " · attempt " + String(ref.attempt == null ? "—" : ref.attempt)
          : "未选择任务";
      }
      renderStatusPill();
      if (returnBtn) returnBtn.hidden = false;
      if (engineBtn) engineBtn.hidden = false;
    }

    function renderStatusPill() {
      if (!statusEl) return;
      var status = task && task.status ? task.status : null;
      var info = execStatus(status);
      statusEl.textContent = info.label;
      statusEl.setAttribute("data-acp-exec-state", info.kind);
      statusEl.setAttribute("data-acp-exec-status", info.status || "");
      statusEl.setAttribute("aria-label", "执行状态：" + info.label);
      if (statusLive) statusLive.textContent = info.known ? "执行状态：" + info.label : "";
    }

    /* ---- science: claim / criteria / provenance / artifacts ------------- */

    function renderClaim() {
      if (!claimBody) return;
      clear(claimBody);
      var claims = view && Array.isArray(view.claims) ? view.claims : [];
      var summary = claimSummary(claims);
      // §13.16.7: NO linked claim → 尚无关联判断. `not_evaluated` is never
      // written here on the server's behalf.
      var stateLine = el("p", "acp-validation-claim-state", summary.label);
      stateLine.setAttribute("data-acp-claim-state", summary.state);
      claimBody.appendChild(stateLine);
      if (claimHint) claimHint.hidden = summary.state !== "none";
      if (summary.state === "none") return;
      summary.claims.forEach(function (claim) {
        var row = el("article", "acp-validation-claim");
        row.setAttribute("data-acp-claim-id", claim.claim_id);
        row.setAttribute("data-acp-claim-state", claim.state);
        row.appendChild(el("span", "acp-validation-claim-status", claim.label));
        row.appendChild(el("p", "acp-validation-claim-text", claim.statement || "（服务端未提供命题文本）"));
        row.appendChild(el("span", "acp-validation-claim-count", "引用证据 " + claim.evidence + " 项"));
        claimBody.appendChild(row);
      });
    }

    // The criteria panel shows COUNTS the server already declared. It must not
    // contain a scientific verdict of its own (no local supported/refuted).
    function renderCriteria() {
      if (!criteriaBody) return;
      clear(criteriaBody);
      var claims = view && Array.isArray(view.claims) ? view.claims : [];
      var summary = criteriaSummary(claims.length ? claims[0] : null);
      if (!summary.available) {
        criteriaBody.appendChild(el("p", "acp-validation-note", summary.note));
        return;
      }
      var counts = el("p", "acp-validation-counts",
        "服务端声明的证据判据 " + summary.declared + " 项 · 未完成检查 " + summary.missing + " 项");
      counts.setAttribute("data-acp-criteria-declared", String(summary.declared));
      counts.setAttribute("data-acp-criteria-missing", String(summary.missing));
      criteriaBody.appendChild(counts);
      if (summary.evidence_status) {
        var evidence = el("p", "acp-validation-note", "证据状态：" + summary.evidence_status);
        evidence.setAttribute("data-acp-evidence-status", summary.evidence_status);
        criteriaBody.appendChild(evidence);
      }
      if (summary.blocking.length) {
        var list = el("ul", "acp-validation-list");
        summary.blocking.forEach(function (check) {
          var item = el("li", "acp-validation-list-item", check);
          item.setAttribute("data-acp-blocking-check", check);
          list.appendChild(item);
        });
        criteriaBody.appendChild(list);
      }
      if (isTransitionStateFocus()) {
        var ts = el("p", "acp-validation-hint",
          "TS 结论需要相关振动模式与适用的连通性证据；虚频数量本身不构成判定。");
        ts.setAttribute("data-acp-ts-hint", "true");
        criteriaBody.appendChild(ts);
      }
      criteriaBody.appendChild(el("p", "acp-validation-note", summary.note));
    }

    function isTransitionStateFocus() {
      var focus = snapshot && snapshot.objectFocus ? snapshot.objectFocus : null;
      return !!(focus && String(focus.kind) === "transition_state");
    }

    function renderProvenance() {
      if (!provenanceBody) return;
      clear(provenanceBody);
      var provenance = view && view.provenance ? view.provenance : null;
      var ref = taskRefOf(snapshot);
      var rows = 0;
      if (ref) {
        provenanceBody.appendChild(row("任务", ref.jobId + (ref.attempt == null ? "" : " · attempt " + ref.attempt), true));
        rows += 1;
      }
      if (provenance) {
        ["source", "producer_revision", "produced_at", "digest"].forEach(function (key) {
          if (provenance[key] == null || provenance[key] === "") return;
          provenanceBody.appendChild(row(key, String(provenance[key]), true));
          rows += 1;
        });
      }
      if (!rows) {
        provenanceBody.appendChild(el("p", "acp-validation-note", "原始来源尚未提供（服务端未返回 provenance 或任务）。"));
      }
    }
    function row(label, value, mono) {
      var wrap = el("div", "acp-validation-row");
      wrap.appendChild(el("span", "acp-validation-row-label", label));
      var val = el("span", "acp-validation-row-value" + (mono ? " acp-validation-mono" : ""), value);
      val.setAttribute("title", value);
      wrap.appendChild(val);
      return wrap;
    }

    /** Artifact availability gate: only `readable` may be read/downloaded. */
    function renderArtifacts() {
      if (!artifactBody) return;
      clear(artifactBody);
      var artifacts = view && Array.isArray(view.artifacts) ? view.artifacts : [];
      if (!view) {
        if (artifactNote) { artifactNote.textContent = "尚未读取证据视图（缺 project 或任务）。"; artifactNote.hidden = false; }
        return;
      }
      if (!artifacts.length) {
        if (artifactNote) { artifactNote.textContent = "该任务没有登记工件。"; artifactNote.hidden = false; }
        return;
      }
      var readable = 0;
      artifacts.forEach(function (artifact) {
        var reported = ARTIFACT_STATES.indexOf(artifact.availability) >= 0 ? artifact.availability : "unknown";
        // A successful prepare is remembered locally; the artifact entry the
        // server returned is never mutated.
        var state = prepared[String(artifact.artifact_id)] ? "readable" : reported;
        var item = el("div", "acp-validation-artifact");
        item.setAttribute("data-acp-artifact-id", artifact.artifact_id == null ? "" : String(artifact.artifact_id));
        item.setAttribute("data-acp-artifact-state", state);
        item.appendChild(el("span", "acp-validation-artifact-role", artifact.role == null ? "—" : String(artifact.role)));
        item.appendChild(el("span", "acp-validation-artifact-availability", ARTIFACT_STATE_LABEL[state]));
        if (state === "readable") {
          readable += 1;
          var link = el("a", "acp-validation-artifact-action", "查看 / 下载");
          link.setAttribute("href", "/api/v1/artifacts/" + encodeURIComponent(String(artifact.artifact_id)) + "/download");
          link.setAttribute("data-acp-artifact-download", String(artifact.artifact_id));
          item.appendChild(link);
        } else {
          var prepare = el("button", "acp-validation-artifact-action");
          prepare.type = "button";
          prepare.textContent = "准备数据";
          prepare.setAttribute("data-acp-artifact-prepare", String(artifact.artifact_id));
          prepare.setAttribute("aria-label", "准备数据（可用性：" + ARTIFACT_STATE_LABEL[state] + "）");
          var seam = typeof deps.prepareArtifact === "function";
          prepare.disabled = !seam;
          prepare.setAttribute("data-acp-prepare-available", seam ? "true" : "false");
          if (!seam) prepare.setAttribute("title", "数据准备接口未接入，无法在此读取。");
          prepare.addEventListener("click", function () { prepareArtifact(artifact, item, prepare); });
          item.appendChild(prepare);
          item.appendChild(el("span", "acp-validation-note", "可用性为「" + ARTIFACT_STATE_LABEL[state] + "」，读取前必须先完成服务端准备。"));
        }
        artifactBody.appendChild(item);
      });
      if (artifactNote) {
        artifactNote.textContent = "可读取 " + readable + " / " + artifacts.length + " 项。";
        artifactNote.hidden = false;
      }
    }

    function prepareArtifact(artifact, item, button) {
      if (typeof deps.prepareArtifact !== "function" || disposed) return;
      button.disabled = true;
      var note = el("span", "acp-validation-note", "正在请求服务端准备…");
      item.appendChild(note);
      Promise.resolve(deps.prepareArtifact({
        artifactId: artifact.artifact_id == null ? null : String(artifact.artifact_id),
        role: artifact.role == null ? null : String(artifact.role),
        taskRef: taskRefOf(snapshot)
      })).then(function (result) {
        if (disposed) return;
        var ok = !!(result && result.ok === true && result.availability === "readable");
        note.textContent = ok
          ? "服务端已准备就绪，现在可以读取。"
          : "准备未成功：" + ((result && (result.message || result.reason)) || "服务端未确认可用");
        item.setAttribute("data-acp-artifact-state", ok ? "readable" : "unprepared");
        if (!ok) button.disabled = false;
        if (ok) {
          // The successful prepare is remembered locally: the server's artifact
          // entry is left untouched, and a later re-render keeps the read open.
          prepared[String(artifact.artifact_id)] = true;
          renderArtifacts();
        }
      }, function (error) {
        if (disposed) return;
        note.textContent = "准备未成功：" + ((error && error.message) || String(error));
        button.disabled = false;
      });
    }

    /* ---- structure / frames / output / logs ----------------------------- */

    function renderFrames() {
      if (!framesBody) return;
      clear(framesBody);
      var source = structureSource(snapshot && snapshot.structureRef, { taskStatus: task && task.status });
      var state = el("p", "acp-validation-source", source.label);
      state.setAttribute("data-acp-frame-source", source.kind);
      framesBody.appendChild(state);
      framesBody.appendChild(el("p", "acp-validation-note", source.detail));
      if (source.kind === "input") {
        var partial = el("p", "acp-validation-note", "计算结果尚未生成：当前显示的是任务输入结构。");
        partial.setAttribute("data-acp-frames", "input-only");
        framesBody.appendChild(partial);
      } else if (!source.computed) {
        var none = el("p", "acp-validation-note",
          task && task.status
            ? "计算结果尚未生成；本区只显示任务状态与日志，不会加载示例分子。"
            : "尚未选择任务或结构，不会加载示例分子。");
        none.setAttribute("data-acp-frames", "none");
        framesBody.appendChild(none);
      } else {
        var ready = el("p", "acp-validation-note", "帧、频率与 IRC 由左侧共享视图显示。");
        ready.setAttribute("data-acp-frames", "computed");
        framesBody.appendChild(ready);
      }
    }

    /** The task detail/logs module (logs + file tree + stage progress). */
    function mountDetail() {
      if (detailModule || !detailHost) return;
      var entry = modules["exec-detail"];
      if (!entry || typeof entry.factory !== "function") {
        detailHost.appendChild(el("p", "acp-validation-note", "任务详情/日志模块不可用。"));
        return;
      }
      try {
        detailModule = entry.factory({
          doc: doc, context: deps.context, commands: deps.commands, i18n: deps.i18n,
          client: deps.client || window.ACPClient, panel: panelApi(detailHost)
        });
        Promise.resolve(detailModule.mount(detailHost, snapshot)).then(function () {
          if (disposed) return;
          if (detailModule.updateContext) detailModule.updateContext(snapshot);
          if (suspended && detailModule.suspend) detailModule.suspend();
        }).catch(function (e) { if (!disposed) panelApi(detailHost).reportError(e); });
      } catch (e) {
        panelApi(detailHost).reportError(e);
      }
    }
    function panelApi(h) {
      return {
        setState: function (s) { h.setAttribute("data-acp-state", s || "ready"); },
        reportError: function (e) {
          h.setAttribute("data-acp-state", "error");
          var p = el("p", "acp-next-error", (e && e.message) || String(e));
          p.setAttribute("role", "alert");
          h.replaceChildren ? h.replaceChildren(p) : null;
        },
        el: h, bodyEl: h, statusEl: null
      };
    }

    /* ---- mini network --------------------------------------------------- */

    /**
     * The read-only cache seam. `reaction-network` publishes
     * `window.ACPNetworkCache`; nothing here reaches into that module, and when
     * the object is absent (module not loaded, another host) the mini map keeps
     * its honest "not cached" state instead of reading the project network
     * itself.
     */
    function networkCache() {
      if (deps.networkCache && typeof deps.networkCache.peek === "function") return deps.networkCache;
      var published = typeof window !== "undefined" ? window.ACPNetworkCache : null;
      return published && typeof published.peek === "function" ? published : null;
    }
    function snapshotProjectId() {
      return snapshot && snapshot.projectId ? String(snapshot.projectId) : null;
    }
    /** The focused object as `{kind, id}` — the same object WorkspaceContext holds. */
    function focusRef() {
      var focus = snapshot && snapshot.objectFocus ? snapshot.objectFocus : null;
      if (focus && focus.id) return { kind: focus.kind == null ? "" : String(focus.kind), id: String(focus.id) };
      if (snapshot && snapshot.networkNodeId) return { kind: "", id: String(snapshot.networkNodeId) };
      return null;
    }
    function miniCopy(reason) {
      if (reason === "no_focus") {
        return "尚未缓存该项目网络；请先在网络界面聚焦一个对象，迷你网络只复用已缓存的一阶邻域（不会为此发起新的项目网络请求）。";
      }
      if (reason === "not_in_cache") {
        return "该对象不在已缓存的网络里；迷你网络只复用已缓存的一阶邻域（不会为此发起新的项目网络请求）。";
      }
      if (reason === "empty") {
        return "已缓存的项目网络为空，没有可复用的邻域（不会为此发起新的项目网络请求）。";
      }
      if (reason === "not_cached") {
        return "尚未缓存该项目网络；请先在网络界面打开本项目（不会为此发起新的项目网络请求）。";
      }
      return "该位置没有可复用的邻域（不会为此发起新的项目网络请求）。";
    }
    /** Cache-only: never issues a project-network request, never re-lays out. */
    function refreshMini() {
      if (!miniFrame) return;
      clear(miniFrame);
      var source = networkCache();
      var project = snapshotProjectId();
      var focus = focusRef();
      var cached = null;
      if (source) {
        try {
          cached = source.peek({ projectId: project, focus: focus });
        } catch (error) {
          // A seam that throws is a miss. It is never retried over the network.
          cached = null;
        }
      }
      var model = miniNetworkModel(cached, focus, { limit: 8, width: 260, height: 180, projectId: project });
      if (!model.ok) {
        miniFrame.appendChild(el("p", "acp-validation-note", miniCopy(model.reason)));
        miniFrame.setAttribute("data-acp-mini-network", model.reason);
        if (miniNote) { miniNote.textContent = "复用已缓存的一阶邻域；不重排布。"; miniNote.hidden = false; }
        return;
      }
      var box = el("div", "acp-validation-mini-box");
      box.setAttribute("data-acp-mini-network", "ready");
      box.setAttribute("data-acp-mini-nodes", String(model.nodes.length));
      box.setAttribute("data-acp-mini-edges", String(model.edges.length));
      box.setAttribute("data-acp-mini-version", String(model.version == null ? "" : model.version));
      box.setAttribute("role", "img");
      box.setAttribute("aria-label", "一阶邻域迷你图，共 " + model.nodes.length + " 个对象");
      // Relations first (they sit under the objects): one hairline per kept
      // first-order edge, drawn from the SAME ring coordinates. Geometry only —
      // no layout pass, no collision handling, no overlap with the model.
      var positions = {};
      model.nodes.forEach(function (node) { positions[node.id] = node; });
      model.edges.forEach(function (edge) {
        var from = positions[edge.source];
        var to = positions[edge.target];
        if (!from || !to) return;
        var dx = to.x - from.x;
        var dy = to.y - from.y;
        var length = Math.sqrt(dx * dx + dy * dy);
        if (!length) return;
        var angle = (Math.atan2(dy, dx) * 180) / Math.PI;
        var line = el("span", "acp-validation-mini-edge");
        line.setAttribute("data-acp-mini-edge", edge.source + ">" + edge.target);
        line.setAttribute("aria-hidden", "true");
        line.setAttribute("style", "left:" + Math.round(from.x) + "px;top:" + Math.round(from.y) +
          "px;width:" + Math.round(length) + "px;transform:rotate(" + angle.toFixed(2) + "deg);");
        box.appendChild(line);
      });
      model.nodes.forEach(function (node) {
        var dot = el("span", "acp-validation-mini-node" + (node.focus ? " is-focus" : ""), node.label || node.id);
        dot.setAttribute("data-acp-mini-node", node.id);
        dot.setAttribute("style", "left:" + Math.round(node.x) + "px;top:" + Math.round(node.y) + "px;");
        box.appendChild(dot);
      });
      miniFrame.appendChild(box);
      if (miniNote) {
        miniNote.textContent = "复用已缓存的一阶邻域（" + model.nodes.length + " 个对象）· 不重排布。";
        miniNote.hidden = false;
      }
    }
    function toggleMini() {
      miniExpanded = !miniExpanded;
      if (miniToggle) {
        miniToggle.setAttribute("aria-expanded", miniExpanded ? "true" : "false");
        miniToggle.textContent = miniExpanded ? "收起迷你网络" : "展开迷你网络";
      }
      if (miniFrame) miniFrame.hidden = !miniExpanded;
      if (miniExpanded) refreshMini();
    }

    /* ---- data ---------------------------------------------------------- */

    function resolveWorkflow(ref) {
      if (ref && ref.workflow) return Promise.resolve(String(ref.workflow));
      if (deps.taskStatus && typeof deps.taskStatus === "function") {
        return Promise.resolve(deps.taskStatus(ref)).then(function (facts) {
          return facts && facts.workflow ? String(facts.workflow) : "";
        }, function () { return ""; });
      }
      var detail = jobDetail();
      if (!ref || !ref.jobId || !detail || typeof detail.fetchDetail !== "function") return Promise.resolve("");
      return detail.fetchDetail(ref.jobId).then(function (payload) {
        var job = payload && payload.job ? payload.job : null;
        return job && job.workflow ? String(job.workflow) : "";
      }, function () { return ""; });
    }

    /** The execution status pill: job detail first, then a task-status seam. */
    function resolveTask(ref, token) {
      if (!ref || !ref.jobId) return Promise.resolve(null);
      var detail = jobDetail();
      var loadFacts = null;
      if (deps.taskStatus && typeof deps.taskStatus === "function") {
        loadFacts = function () { return Promise.resolve(deps.taskStatus(ref)); };
      } else if (detail && typeof detail.fetchDetail === "function") {
        loadFacts = function () {
          return detail.fetchDetail(ref.jobId).then(function (payload) {
            var job = payload && payload.job ? payload.job : {};
            return { status: job.status || null, workflow: job.workflow || (job.spec && job.spec.workflow) || null, attempt: job.attempt };
          });
        };
      }
      if (!loadFacts) return Promise.resolve(null);
      return loadFacts().then(function (facts) {
        if (disposed || token !== taskToken) return null;
        return facts || null;
      }, function () { return null; });
    }

    function applyTask(ref) {
      var key = ref ? String(ref.jobId) + ":" + String(ref.attempt == null ? "" : ref.attempt) : "";
      if (key === taskKey) { renderHeader(); return; }
      taskKey = key;
      task = null;
      taskToken += 1;
      var token = taskToken;
      renderHeader();
      if (!ref) {
        renderMiniSection();
        return;
      }
      resolveTask(ref, token).then(function (facts) {
        if (disposed || token !== taskToken) return;
        task = facts || null;
        renderHeader();
        renderFrames();
        renderMiniSection();
      });
    }

    function viewScopeKey() {
      var ref = taskRefOf(snapshot);
      var scopeRef = scope();
      if (!ref || !ref.attempt || !scopeRef) return "";
      return scopeRef.projectId + ":" + ref.jobId + ":" + ref.attempt;
    }

    function bindResults() {
      if (resultsUnsub) return;
      var ctx = deps.context || (window.ACPShell && window.ACPShell.context) || null;
      resultsListener = function (next) { if (!disposed) update(next); };
      var shared = slot();
      if (shared && typeof shared.subscribeResults === "function") {
        // ONE underlying subscription for the whole Validation surface: the
        // viewer's consumers and this rail share it.
        resultsUnsub = shared.subscribeResults(resultsListener, ctx && typeof ctx.subscribe === "function" ? ctx : null);
        resultsViaSlot = true;
        return;
      }
      if (ctx && typeof ctx.subscribe === "function") {
        resultsUnsub = ctx.subscribe(resultsListener);
      }
    }

    function loadView() {
      var ref = taskRefOf(snapshot);
      var scopeRef = scope();
      var key = viewScopeKey();
      if (!ref || !scopeRef) { view = null; viewKey = ""; renderView(); return; }
      if (ref.attempt == null) { view = null; viewKey = ""; renderView(); return; }
      if (key === viewKey && view) { renderView(); return; }
      var client = science();
      if (!client || typeof client.fetchView !== "function") { view = null; viewKey = ""; renderView(); return; }
      viewKey = key;
      viewToken += 1;
      var token = viewToken;
      var promise;
      try {
        promise = client.fetchView({ jobId: ref.jobId, attempt: ref.attempt }, scopeRef);
      } catch (e) { view = null; renderView(); return; }
      Promise.resolve(promise).then(function (payload) {
        if (disposed || token !== viewToken) return;
        view = payload || null;
        renderView();
      }, function () {
        if (disposed || token !== viewToken) return;
        view = null;
        renderView();
      });
    }

    function renderView() {
      renderClaim();
      renderCriteria();
      renderProvenance();
      renderArtifacts();
      renderFrames();
      renderMiniSection();
    }

    function renderMiniSection() {
      if (!miniSection) return;
      if (miniToggle) miniToggle.setAttribute("aria-expanded", miniExpanded ? "true" : "false");
      if (miniFrame) miniFrame.hidden = !miniExpanded;
      if (miniExpanded) refreshMini();
    }

    /* ---- result tabs (unchanged applicability contract) ----------------- */

    function clearCurrent() {
      if (current && current.instance && current.instance.dispose) current.instance.dispose();
      current = null;
      if (content) clear(content);
    }

    function moduleDeps(h, def) {
      return {
        doc: doc, context: deps.context, commands: deps.commands, i18n: deps.i18n,
        client: deps.client || window.ACPClient, panel: panelApi(h),
        historyOnly: !!(def && def.historyOnly)
      };
    }

    function select(id) {
      if (available.indexOf(id) < 0) return;
      active = id;
      clearCurrent();
      Array.prototype.forEach.call(tablist.children, function (b) {
        var on = b.getAttribute("data-result-tab") === id;
        b.setAttribute("aria-selected", on ? "true" : "false");
        b.tabIndex = on ? 0 : -1;
      });
      var def = DEFS.filter(function (d) { return d.id === id; })[0];
      var entry = modules[def.moduleId];
      var currentHost = el("div", "acp-result-module");
      currentHost.setAttribute("data-result-module", def.moduleId);
      content.appendChild(currentHost);
      if (!entry || typeof entry.factory !== "function") {
        panelApi(currentHost).reportError(new Error("结果模块未注册：" + def.moduleId));
        return;
      }
      var gen = generation;
      try {
        var instance = entry.factory(moduleDeps(currentHost, def));
        current = { id: id, instance: instance };
        Promise.resolve(instance.mount(currentHost, snapshot)).then(function () {
          if (gen !== generation || disposed) return;
          if (instance.updateContext) instance.updateContext(snapshot);
          if (suspended && instance.suspend) instance.suspend();
        }).catch(function (e) { if (gen === generation) panelApi(currentHost).reportError(e); });
      } catch (e) { panelApi(currentHost).reportError(e); }
    }

    function renderTabs(workflow) {
      clearCurrent();
      available = applicable(workflow).map(function (d) { return d.id; });
      clear(tablist);
      note.hidden = available.length > 0;
      if (!available.length) {
        note.textContent = workflow ? "该工作流没有已装配的结果模块。" : "未选择任务。";
        setState(snapshot.taskRef ? "ready" : "empty");
        return;
      }
      available.forEach(function (id) {
        var def = DEFS.filter(function (d) { return d.id === id; })[0];
        var b = el("button", "acp-result-tab", def.label);
        b.type = "button";
        b.id = "acp-result-tab-" + id;
        b.setAttribute("role", "tab");
        b.setAttribute("data-result-tab", id);
        b.setAttribute("aria-controls", PANEL_ID);
        b.addEventListener("click", function () { select(id); });
        b.addEventListener("keydown", function (e) {
          var i = available.indexOf(id);
          var next = e.key === "ArrowRight" ? (i + 1) % available.length
            : e.key === "ArrowLeft" ? (i - 1 + available.length) % available.length : -1;
          if (next >= 0) { e.preventDefault(); select(available[next]); tablist.children[next].focus(); }
        });
        tablist.appendChild(b);
      });
      setState("ready");
      select(available.indexOf(active) >= 0 ? active : available[0]);
    }

    function update(next) {
      snapshot = next || {};
      var ref = taskRefOf(snapshot);
      generation += 1;
      renderHeader();
      applyTask(ref);
      loadView();
      if (!ref) { renderedWorkflow = null; renderTabs(""); return; }
      var gen = generation;
      note.hidden = false;
      note.textContent = "正在确认任务与适用产物…";
      var workflowHint = ref.workflow;
      resolveWorkflow(ref).then(function (workflow) {
        if (disposed || gen !== generation) return;
        var name = workflow || workflowHint || "";
        // A context change (a structure focus, a status push) must not tear the
        // specialist result module down and rebuild it: only a real workflow
        // change re-renders the tabs.
        if (name === renderedWorkflow && available.length) {
          note.hidden = true;
          setState("ready");
          return;
        }
        renderedWorkflow = name;
        renderTabs(name);
      });
    }

    /* ---- DOM ----------------------------------------------------------- */

    function build() {
      root = el("div", "acp-validation");
      root.setAttribute("data-module", MODULE_ID);
      setState("empty");

      // [0] the result tab strip (the stable first child: the shipped
      //     applicability contract is anchored on it), [1] the state line,
      //     [2] the surface header, [3] the scrollable science column.
      tablist = el("div", "acp-result-tabs");
      tablist.setAttribute("role", "tablist");
      tablist.setAttribute("aria-label", "结果视图");
      root.appendChild(tablist);
      note = el("p", "acp-result-note", "未选择任务");
      note.setAttribute("role", "status");
      root.appendChild(note);

      head = el("div", "acp-validation-head");
      returnBtn = el("button", "acp-btn acp-btn--ghost acp-validation-back", "返回网络");
      returnBtn.type = "button";
      returnBtn.setAttribute("data-acp-nav-action", "return-network");
      returnBtn.addEventListener("click", onReturnToNetwork);
      head.appendChild(returnBtn);

      objectEl = el("span", "acp-validation-object", "未关联化学对象");
      objectEl.setAttribute("data-acp-header-field", "object");
      head.appendChild(objectEl);
      structureEl = el("span", "acp-validation-structure", "尚未选择结构");
      structureEl.setAttribute("data-acp-header-field", "structure");
      head.appendChild(structureEl);
      taskEl = el("span", "acp-validation-task", "未选择任务");
      taskEl.setAttribute("data-acp-header-field", "task");
      head.appendChild(taskEl);
      statusLive = el("span", "acp-visually-hidden", "");
      statusLive.setAttribute("aria-live", "polite");
      head.appendChild(statusLive);
      statusEl = el("span", "acp-validation-status", "状态未知");
      statusEl.setAttribute("data-acp-header-field", "status");
      statusEl.setAttribute("data-acp-exec-state", "unknown");
      head.appendChild(statusEl);
      engineBtn = el("button", "acp-btn acp-btn--ghost acp-validation-console", "在任务台查询");
      engineBtn.type = "button";
      engineBtn.addEventListener("click", onOpenTaskConsole);
      head.appendChild(engineBtn);
      root.appendChild(head);

      // [3] the science column.
      var rail = el("div", "acp-validation-rail");
      root.appendChild(rail);

      var claim = section("acp-validation-claim-section", null, "科学结论");
      claimSection = claim.section; claimBody = claim.body;
      claimHint = el("p", "acp-validation-note",
        "该任务尚未关联判断（claim）；结论只来自服务端证据投影，界面不补写。");
      claimSection.appendChild(claimHint);
      rail.appendChild(claimSection);

      var criteria = section("acp-validation-criteria-section", null, "证据判据与诊断");
      criteriaSection = criteria.section; criteriaBody = criteria.body;
      rail.appendChild(criteriaSection);

      var provenance = section("acp-validation-provenance-section", null, "原始来源");
      provenanceSection = provenance.section; provenanceBody = provenance.body;
      rail.appendChild(provenanceSection);

      var frames = section("acp-validation-frames-section", null, "结构与帧 · 频率 · IRC · 输出 · 日志");
      framesSection = frames.section; framesBody = frames.body;
      detailHost = el("div", "acp-validation-detail");
      detailHost.setAttribute("data-acp-detail-host", "exec-detail");
      framesSection.appendChild(detailHost);
      rail.appendChild(framesSection);

      var artifacts = section("acp-validation-artifact-section", null, "Artifact 可用性 / 查看 / 下载");
      artifactSection = artifacts.section; artifactBody = artifacts.body;
      artifactNote = el("p", "acp-validation-note", "");
      artifactNote.setAttribute("aria-live", "polite");
      artifactNote.hidden = true;
      artifactSection.appendChild(artifactNote);
      rail.appendChild(artifactSection);

      content = el("div", "acp-result-content");
      content.setAttribute("id", PANEL_ID);
      content.setAttribute("role", "tabpanel");
      var specialist = el("section", "acp-validation-specialist");
      specialist.appendChild(el("h4", "acp-validation-title", "适用的专用结果"));
      specialist.appendChild(content);
      rail.appendChild(specialist);

      miniSection = el("section", "acp-validation-mini");
      miniToggle = el("button", "acp-btn acp-btn--ghost acp-validation-mini-toggle", "展开迷你网络");
      miniToggle.type = "button";
      miniToggle.setAttribute("aria-expanded", "false");
      miniToggle.setAttribute("aria-controls", "acp-validation-mini-frame");
      miniToggle.addEventListener("click", toggleMini);
      miniSection.appendChild(miniToggle);
      miniNote = el("p", "acp-validation-note", "复用已缓存的一阶邻域；不重排布。");
      miniNote.hidden = true;
      miniSection.appendChild(miniNote);
      miniFrame = el("div", "acp-validation-mini-frame");
      miniFrame.setAttribute("id", "acp-validation-mini-frame");
      miniFrame.hidden = true;
      miniFrame.setAttribute("data-acp-mini-network", "collapsed");
      miniSection.appendChild(miniFrame);
      rail.appendChild(miniSection);

      if (host && typeof host.appendChild === "function") host.appendChild(root);
    }

    function onReturnToNetwork() {
      var api = commands();
      if (!api || typeof api.returnToNetwork !== "function") return;
      try { api.returnToNetwork({ source: MODULE_ID }); } catch (e) { /* navigation stays local */ }
    }
    function onOpenTaskConsole() {
      var ref = taskRefOf(snapshot);
      var api = commands();
      var regions = window.ACPShell && window.ACPShell.globalRegions;
      if (regions && typeof regions.setTasks === "function") regions.setTasks(true);
      if (api && typeof api.openTask === "function" && ref) {
        try { api.openTask({ jobId: ref.jobId, attempt: ref.attempt, source: MODULE_ID }); } catch (e) { /* no-op */ }
      }
    }

    /* ---- lifecycle ----------------------------------------------------- */

    function mount(hostEl) {
      host = hostEl;
      mounted = true;
      build();
      bindResults();
      var initial = deps.context && typeof deps.context.getSnapshot === "function"
        ? deps.context.getSnapshot() : {};
      update(initial);
      mountDetail();
      return Promise.resolve();
    }

    function updateContext(next) {
      if (disposed) return;
      update(next || {});
      if (detailModule && detailModule.updateContext) detailModule.updateContext(next || {});
    }

    function resize() {
      if (disposed) return;
      if (miniExpanded) refreshMini();
    }

    function suspend() {
      suspended = true;
      if (current && current.instance && current.instance.suspend) current.instance.suspend();
      if (detailModule && detailModule.suspend) detailModule.suspend();
    }

    function resume() {
      suspended = false;
      if (current && current.instance && current.instance.resume) current.instance.resume();
      if (detailModule && detailModule.resume) detailModule.resume();
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      generation += 1;
      viewToken += 1;
      taskToken += 1;
      if (typeof resultsUnsub === "function") { try { resultsUnsub(); } catch (e) { /* already released */ } }
      resultsUnsub = null;
      clearCurrent();
      if (detailModule && detailModule.dispose) detailModule.dispose();
      detailModule = null;
      if (host && typeof host.replaceChildren === "function") {
        try { host.replaceChildren(); } catch (e) { /* host gone */ }
      }
      host = null;
      view = null;
      task = null;
    }

    return {
      mount: mount,
      updateContext: updateContext,
      resize: resize,
      suspend: suspend,
      resume: resume,
      dispose: dispose,
      /** Explicit "open this task" delivery from `commands.openTask`. */
      openTask: function (ref) {
        if (!ref || !ref.jobId) return;
        var next = {
          projectId: snapshot ? snapshot.projectId : null,
          taskRef: { jobId: String(ref.jobId), attempt: ref.attempt == null ? null : Number(ref.attempt), workflow: ref.workflow || null }
        };
        applyTask(next.taskRef);
        loadView();
      }
    };
  }

  window.ACPNextModules = window.ACPNextModules || {};
  window.ACPNextModules[MODULE_ID] = {
    descriptor: {
      id: MODULE_ID, interfaceVersion: 1, version: "0.2.0",
      provides: ["energy.profile"], binds: ["taskRef"],
      hosts: ["acp-web"], supportedInstancing: "single"
    },
    factory: create,
    _internals: {
      applicable: applicable,
      execStatus: execStatus,
      execStatuses: function () { return EXEC_STATUSES.slice(); },
      claimStates: claimStates,
      claimSummary: claimSummary,
      criteriaSummary: criteriaSummary,
      structureSource: structureSource,
      miniNetworkModel: miniNetworkModel,
      ARTIFACT_STATES: ARTIFACT_STATES.slice()
    }
  };
})();

