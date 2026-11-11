/*
 * ACP Next Shell — research navigation model (UI-01 / A-PR7+8).
 * Authority: ACP_Frontend_DSH_Pluginization_Plan_20261102.md §13.16.2 (three
 * surfaces / two modes, default navigation priority) and §13.16.9 (shared
 * navigation, return state, lifecycle), plus the UI-01 row of §13.16.11.
 *
 * WHAT THIS FILE OWNS
 *   - the shell-internal navigation model
 *       { navVersion, primaryView, mode, config{open,questionRef,draftKey},
 *         tools{terminalOpen,filesOpen,taskConsoleOpen}, returnToken, generation }
 *     i.e. VIEW state, return state and recoverable UI state ONLY
 *     (`guide` is exposed next to it because §13.16.9 derives it from the
 *     project / deep link / draft — it is never an independent fact);
 *   - the default navigation priority (deep link > project > Guide);
 *   - the project-switch rule set (dirty decision first, then cross-project
 *     cleanup, then generation bump + request cancellation);
 *   - the async staleness fence (generation / controller / project / source
 *     revision) every late reply must pass;
 *   - the UI return snapshot behind `returnToken`;
 *   - rendering of the Guide entry state and of the shell context strip (the
 *     Guide module itself is UI-05a and does not exist yet, so the shell draws
 *     an honest state with real entry points — no fake canvas, no Ketcher).
 *
 * WHAT THIS FILE MUST NEVER OWN
 *   project / task / structure / object / question FACTS. Those live in
 *   WorkspaceContext (`ACPShell.context`, the single object-focus authority).
 *   This module only READS a context snapshot — it never keeps a second copy
 *   and never returns a science value the backend did not send. It never
 *   schedules layout itself either: the one dispatcher is `ACPShell.commands`
 *   (context write + `layout.switchWorkspace`, in that order), so there is no
 *   second event bus. A legacy-menu (layout-only) switch therefore leaves
 *   `primaryView` untouched; the chrome derives its highlight from the live
 *   route, while `primaryView` only moves through a semantic navigation.
 *
 * Shell internal model, not a published API or wire schema.
 */
window.ACPShell = window.ACPShell || {};
ACPShell.researchNavigation = (function () {
  "use strict";

  var NAV_VERSION = 1;
  var MODES = { normal: true, config: true, tools: true };
  // A dirty/flush decision. Anything else fails CLOSED (treated as "cancel"),
  // so an unknown answer can never silently drop a draft.
  var DECISIONS = { "save-copy": true, "keep-draft": true, discard: true, cancel: true };

  /*
   * The ONLY fields a return snapshot may carry (§13.16.9): pan/zoom, filters,
   * expansion, inspector focus, result tab/frame and dirty draft REFERENCES.
   * Execution facts, a full IR/geometry, logs and credentials are never stored
   * here — the allowlist below is the enforcement, the deny list is a second
   * belt for a future caller.
   */
  var RETURN_FIELDS = [
    "surface", "route", "pan", "zoom", "filters", "expanded", "inspector",
    "resultTab", "resultFrame", "drafts", "focusKind", "focusId", "objectFocusId", "note"
  ];
  var RETURN_DENY = /^(ir|ir_bundle|geometry|coordinates|coords|atoms|bonds|xyz|stdout|stderr|log|logs|credentials?|token|secret|password|apikey|api_key|authorization|execution|jobstate|attempt)$/i;

  var state = {
    navVersion: NAV_VERSION,
    primaryView: "chemical-network",
    mode: "normal",                                 // "normal" | "config" | "tools"
    config: { open: false, questionRef: null, draftKey: null },
    tools: { terminalOpen: false, filesOpen: false, taskConsoleOpen: false },
    returnToken: null,
    generation: 0
  };

  var deps = { context: null, i18n: null, commands: null, location: null };
  var docRef = null;
  var controller = null;      // runtime controller id (host seam); a change invalidates replies
  var guide = false;          // derived Guide entry state (§13.16.2 rule 2)
  var notice = null;          // {key, params} — shell-owned, never a science claim
  var returnSnapshots = Object.create(null);
  var returnSeq = 0;
  var dirtyProviders = [];
  var inFlight = [];
  var sourceRevisions = Object.create(null);
  var subscribers = [];
  var lastProjectId = null;
  var contextUnsub = null;
  var guideEl = null;
  var stripEl = null;
  var guideModule = null;       // the real research-guide instance (UI-05a)
  var guideHostEl = null;       // its host inside #acp-guide
  var guideModuleUnavailable = false;
  var initialized = false;

  function t(key, vars) {
    var i18n = deps.i18n || (window.ACPShell && ACPShell.i18n);
    try { return i18n && i18n.t ? i18n.t(key, vars) : key; } catch (e) { return key; }
  }
  function doc() {
    if (docRef) return docRef;
    if (window.ACPShell && window.ACPShell.env && ACPShell.env.doc) return ACPShell.env.doc();
    return window.document;
  }
  function context() { return deps.context || (window.ACPShell && ACPShell.context) || null; }
  function recipes() { return window.ACPShell && window.ACPShell.recipes ? ACPShell.recipes : null; }
  function projectSnapshot() {
    var ctx = context();
    return ctx && typeof ctx.getSnapshot === "function" ? ctx.getSnapshot() : null;
  }
  function projectIdOf() { var snap = projectSnapshot(); return snap ? snap.projectId : null; }

  // ── state ────────────────────────────────────────────────────────────────

  function copy(value) {
    if (value == null || typeof value !== "object") return value;
    try { return JSON.parse(JSON.stringify(value)); } catch (e) { return null; }
  }
  function freeze(value) {
    if (value == null || typeof value !== "object") return value;
    Object.getOwnPropertyNames(value).forEach(function (key) {
      var inner = value[key];
      if (inner && typeof inner === "object" && !Object.isFrozen(inner)) freeze(inner);
    });
    return Object.freeze(value);
  }

  /** The internal navigation model, frozen. Never includes a project/task fact. */
  function getState() {
    return freeze({
      navVersion: state.navVersion,
      primaryView: state.primaryView,
      mode: state.mode,
      config: copy(state.config) || { open: false, questionRef: null, draftKey: null },
      tools: copy(state.tools) || { terminalOpen: false, filesOpen: false, taskConsoleOpen: false },
      returnToken: state.returnToken,
      generation: state.generation,
      guide: guide
    });
  }

  /** Navigation state + a READ of the context snapshot (never a copy of it). */
  function viewSnapshot() {
    return freeze({ nav: getState(), project: copy(projectSnapshot()) });
  }

  function subscribe(fn) {
    if (typeof fn !== "function") return function () {};
    subscribers.push(fn);
    return function unsubscribe() {
      var idx = subscribers.indexOf(fn);
      if (idx >= 0) subscribers.splice(idx, 1);
    };
  }

  function notify() {
    var snap = getState();
    subscribers.slice().forEach(function (fn) {
      try { fn(snap); } catch (error) {
        if (typeof console !== "undefined" && console.error) console.error("navigation subscriber failed", error);
      }
    });
    render();
  }

  /** The route the shell should be showing for the current navigation state. */
  function currentRoute() {
    if (guide) return null;
    if (state.mode === "config") return "config";
    if (state.mode === "tools") return "files";
    var r = recipes();
    return r && r.routeForSurface ? r.routeForSurface(state.primaryView) : null;
  }

  function isGuide() { return guide; }

  // ── Guide entry state (§13.16.2 rule 2) ─────────────────────────────────

  /**
   * Enter/leave the Guide entry state. A future Guide module (UI-05a) uses this
   * instead of inventing a fourth route.
   */
  function setGuide(active) {
    var next = !!active;
    var changed = next !== guide;
    guide = next;
    if (guide) {
      state.mode = "normal";
      state.config = { open: false, questionRef: null, draftKey: null };
      state.tools.filesOpen = false;
    }
    if (changed) notify();
    else render();
    return guide;
  }

  function render() {
    var d = doc();
    if (!d) return;
    var shellRoot = d.getElementById ? d.getElementById("acp-shell") : null;
    if (shellRoot && shellRoot.setAttribute) {
      shellRoot.setAttribute("data-guide", guide ? "true" : "false");
      shellRoot.setAttribute("data-acp-mode", state.mode);
    }
    if (!guideEl && d.getElementById) guideEl = d.getElementById("acp-guide");
    if (guideEl) {
      guideEl.hidden = !guide;
      if (guideEl.setAttribute) guideEl.setAttribute("data-guide-state", guide ? "active" : "idle");
      if (guide) mountGuideModule(d);
      else unmountGuideAttention();
    }
    renderStrip();
  }

  /**
   * UI-05a: the Guide state renders the REAL `research-guide` module.
   *
   * The static card in next/index.html is the pre-boot / no-module FALLBACK and
   * stays available until the module mounts. After a successful mount it is
   * detached, so CSS cannot expose a second copy. Every entry — the
   * unavailable one included — comes from the module, so there is exactly one
   * live Guide surface. A mount failure keeps the fallback visible instead of
   * drawing an empty state.
   *
   * The module is mounted from the registry (the sanctioned adoption path) and
   * never registered as a layout panel: the Guide is a shell state, not a
   * fourth surface.
   */
  function mountGuideModule(d) {
    if (guideModule || guideModuleUnavailable || !guideEl) return guideModule;
    var registry = window.ACPShell && ACPShell.registry;
    var resolved = registry && typeof registry.resolve === "function" ? registry.resolve("research-guide") : null;
    if (!resolved || resolved.ok !== true) {
      // Module absent (unit-test shell, trimmed bundle): keep the static card.
      guideModuleUnavailable = true;
      return null;
    }
    var moduleDeps = {
      context: context(),
      i18n: deps.i18n || (window.ACPShell && ACPShell.i18n) || null,
      commands: deps.commands || (window.ACPShell && ACPShell.commands) || null,
      navigation: api
    };
    var card = guideEl.querySelector ? guideEl.querySelector(".acp-guide-card") : null;
    var instance = null;
    try {
      instance = resolved.factory(moduleDeps);
      guideHostEl = d.createElement("div");
      guideHostEl.setAttribute("class", "acp-guide-module-host");
      guideHostEl.setAttribute("data-guide-module", "research-guide");
      guideEl.appendChild(guideHostEl);
      if (instance && typeof instance.mount === "function") instance.mount(guideHostEl, moduleDeps);
    } catch (error) {
      if (typeof console !== "undefined" && console.error) console.error("research-guide mount failed", error);
      instance = null;
    }
    if (!instance) {
      guideModuleUnavailable = true;
      if (guideHostEl && guideHostEl.parentNode && guideHostEl.parentNode.removeChild) {
        try { guideHostEl.parentNode.removeChild(guideHostEl); } catch (e) { /* host already gone */ }
      }
      guideHostEl = null;
      return null;
    }
    guideModule = instance;
    // The static card is the fallback copy only; the module owns the Guide now.
    if (card) {
      card.hidden = true;
      if (card.parentNode) card.parentNode.removeChild(card);
    }
    if (guideEl.setAttribute) guideEl.setAttribute("aria-labelledby", "acp-guide-mod-title");
    if (guideEl.setAttribute) guideEl.setAttribute("data-guide-module", "research-guide");
    updateGuideContext();
    return guideModule;
  }

  /** The Guide reads a context snapshot; it never owns a project fact. */
  function updateGuideContext() {
    if (!guideModule || typeof guideModule.updateContext !== "function") return;
    try { guideModule.updateContext(projectSnapshot()); } catch (error) { /* module gone */ }
  }

  function unmountGuideAttention() {
    if (!guideModule) return;
    if (typeof guideModule.suspend === "function") {
      try { guideModule.suspend(); } catch (error) { /* module gone */ }
    }
  }

  /** Shell context strip: first-object affordance, unlinked note, return action. */
  function renderStrip() {
    var d = doc();
    if (!stripEl && d && d.getElementById) stripEl = d.getElementById("acp-context-strip");
    if (!stripEl) return;
    clearChildren(stripEl);
    if (guide) { stripEl.hidden = true; return; }
    var snap = projectSnapshot();
    var mode = state.mode;
    var kind = null;
    if (notice && notice.key) kind = "notice";
    else if (mode === "normal" && state.primaryView === "validation" && state.returnToken) kind = "return-network";
    else if (mode === "normal" && state.primaryView === "chemical-network" && snap && snap.projectId && !snap.objectFocus && !snap.networkNodeId) {
      // "first object" is about what the USER has not chosen yet — it never
      // claims the project is empty (that fact belongs to the network view).
      kind = "first-object";
    }
    if (!kind) { stripEl.hidden = true; return; }
    stripEl.hidden = false;
    if (kind === "notice") {
      var text = el("p", { "class": "acp-context-strip-text" });
      text.textContent = t(notice.key, notice.params || null);
      stripEl.appendChild(text);
      stripEl.setAttribute("data-strip-kind", "notice");
      return;
    }
    if (kind === "return-network") {
      // The way back into the network, carrying its recorded UI snapshot.
      stripEl.setAttribute("data-strip-kind", "return-network");
      stripEl.appendChild(actionButton("acp-strip-back-network", t("shell.nav.back_to_network"), "return-network"));
      return;
    }
    stripEl.setAttribute("data-strip-kind", "first-object");
    var label = el("p", { "class": "acp-context-strip-text" });
    label.textContent = t("shell.network.first_object_hint");
    stripEl.appendChild(label);
    // ONE action, one honest phrase: the canvas is where a first object is
    // recorded (import today; the 2D editor is UI-05a/05b and is NOT faked).
    stripEl.appendChild(actionButton("acp-strip-first-object", t("shell.network.first_object"), "start-research"));
  }

  function actionButton(id, label, action) {
    var button = el("button", { "class": "acp-context-strip-btn", "type": "button", "id": id, "data-acp-nav-action": action });
    button.textContent = label;
    if (button.addEventListener) {
      button.addEventListener("click", function () {
        var commands = deps.commands || (window.ACPShell && ACPShell.commands);
        if (!commands) return;
        if (action === "start-research" && typeof commands.startResearch === "function") {
          commands.startResearch({ source: "shell.context-strip" });
        } else if (action === "return-network" && typeof commands.returnToNetwork === "function") {
          commands.returnToNetwork({ source: "shell.context-strip" });
        }
      });
    }
    return button;
  }

  function clearChildren(node) {
    if (!node) return;
    if (typeof node.replaceChildren === "function") { try { node.replaceChildren(); return; } catch (e) { /* fall through */ } }
    if (!node.children) return;
    while (node.children.length) {
      var child = node.children[node.children.length - 1];
      if (node.removeChild) node.removeChild(child); else node.children.pop();
    }
  }

  function el(tag, attrs) {
    var node = doc().createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (name) { node.setAttribute(name, attrs[name]); });
    return node;
  }

  // ── notices ──────────────────────────────────────────────────────────────

  function setNotice(next) {
    notice = next && next.key ? { key: next.key, params: next.params || null } : null;
    notify();
  }

  // ── dirty / flush decisions ──────────────────────────────────────────────

  /**
   * Register a module that may hold unsaved state (a draft, a preview, an
   * edited structure). The provider answers three questions:
   *   dirty(info)           -> boolean
   *   decide(info)          -> "save-copy" | "keep-draft" | "discard" | "cancel"
   *   flush(decision, info) -> side effect (save a copy / drop the draft ...)
   * A provider that throws, or answers anything outside DECISIONS, is treated
   * as "cancel": navigation must not gamble with unsaved work.
   */
  function registerDirtyProvider(provider) {
    if (!provider || typeof provider.dirty !== "function") return function () {};
    var entry = {
      id: String(provider.id || ("dirty-" + (dirtyProviders.length + 1))),
      dirty: provider.dirty,
      decide: typeof provider.decide === "function" ? provider.decide : null,
      flush: typeof provider.flush === "function" ? provider.flush : null
    };
    dirtyProviders.push(entry);
    return function unregister() {
      var idx = dirtyProviders.indexOf(entry);
      if (idx >= 0) dirtyProviders.splice(idx, 1);
    };
  }

  /** Ask every dirty provider BEFORE anything changes. A cancel keeps the page. */
  function askFlush(info) {
    info = info || {};
    var answers = [];
    var blocked = false;
    dirtyProviders.slice().forEach(function (provider) {
      var dirty = false;
      try { dirty = !!provider.dirty(info); } catch (error) {
        dirty = true;
        blocked = true;
      }
      if (!dirty) return;
      var decision = "cancel";
      if (!blocked && provider.decide) {
        try { decision = String(provider.decide(info) || ""); } catch (error) { decision = "cancel"; }
      }
      if (!DECISIONS[decision]) decision = "cancel";
      answers.push({ id: provider.id, decision: decision, provider: provider });
      if (decision === "cancel") blocked = true;
    });
    if (blocked) {
      return { ok: false, cancelled: true, decisions: answers.map(publicAnswer) };
    }
    answers.forEach(function (entry) {
      if (!entry.provider.flush) return;
      try { entry.provider.flush(entry.decision, info); } catch (error) {
        if (typeof console !== "undefined" && console.error) console.error("dirty flush failed for " + entry.id, error);
      }
    });
    return { ok: true, cancelled: false, decisions: answers.map(publicAnswer) };
  }
  function publicAnswer(entry) { return { id: entry.id, decision: entry.decision }; }

  // ── return snapshots (§13.16.9) ──────────────────────────────────────────

  /** Copy only the allowlisted, non-science keys of a UI return snapshot. */
  function sanitizeReturn(payload) {
    var out = {};
    if (!payload || typeof payload !== "object") return out;
    RETURN_FIELDS.forEach(function (key) {
      if (!(key in payload)) return;
      if (RETURN_DENY.test(key)) return;
      var value = payload[key];
      if (value === undefined) return;
      out[key] = copy(value === null ? null : value);
    });
    return out;
  }

  /**
   * Record a return snapshot and return its token. The snapshot is the UI state
   * the user expects to come back to (pan/zoom/filter/expansion/inspector/
   * result tab/frame/draft refs) — never an execution fact, IR, geometry or
   * credential.
   */
  function captureReturn(payload) {
    returnSeq += 1;
    var token = "return-" + returnSeq;
    returnSnapshots[token] = freeze(sanitizeReturn(payload));
    state.returnToken = token;
    notify();
    return token;
  }

  /** Capture from what the shell itself knows (the network restores its own camera). */
  function captureReturnFromCurrent(extra) {
    var snap = projectSnapshot();
    var payload = {
      surface: state.primaryView,
      route: currentRoute() || "research",
      focusKind: snap && snap.objectFocus ? snap.objectFocus.kind : null,
      focusId: snap && snap.objectFocus ? snap.objectFocus.id : (snap ? snap.networkNodeId : null),
      note: null
    };
    if (extra && typeof extra === "object") {
      Object.keys(extra).forEach(function (key) { payload[key] = extra[key]; });
    }
    return captureReturn(payload);
  }

  function peekReturn(token) {
    var key = token || state.returnToken;
    if (!key || !returnSnapshots[key]) return null;
    return copy(returnSnapshots[key]);
  }

  /** One-shot: the recorded snapshot is handed back once, then the token is cleared. */
  function consumeReturn() {
    if (!state.returnToken) return null;
    var token = state.returnToken;
    var snapshot = copy(returnSnapshots[token]);
    delete returnSnapshots[token];
    state.returnToken = null;
    notify();
    return snapshot || null;
  }

  // ── lifecycle / staleness fence ──────────────────────────────────────────

  function setController(next) {
    var id = next == null ? null : String(next);
    if (id === controller) return { changed: false };
    controller = id;
    bumpGeneration("controller");
    cancelAll("controller");
    return { changed: true };
  }
  function getController() { return controller; }

  function bumpGeneration(reason) {
    state.generation += 1;
    return { generation: state.generation, reason: reason || "invalidate" };
  }

  /**
   * Open a request ticket. A reply may only be applied through
   * applyIfCurrent(), which re-checks generation, controller, project and the
   * source revision — a reply from a project/source the shell has left is
   * dropped even when the transport could not be cancelled.
   */
  function beginRequest(options) {
    options = options || {};
    var snap = projectSnapshot();
    var sourceKey = options.sourceKey ? String(options.sourceKey) : null;
    var ticket = {
      kind: options.kind ? String(options.kind) : "request",
      generation: state.generation,
      controller: controller,
      projectId: snap ? snap.projectId : null,
      revision: snap ? snap.revision : 0,
      sourceKey: sourceKey,
      sourceRevision: options.sourceRevision != null
        ? options.sourceRevision
        : (sourceKey && sourceRevisions[sourceKey] != null ? sourceRevisions[sourceKey] : null),
      cancellation: options.cancellation || options.abort || null,
      settled: false
    };
    if (ticket.cancellation && typeof ticket.cancellation.abort === "function") inFlight.push(ticket);
    return ticket;
  }

  function isCurrent(ticket) {
    if (!ticket || ticket.settled) return false;
    if (ticket.generation !== state.generation) return false;
    if (ticket.controller !== controller) return false;
    var snap = projectSnapshot();
    var projectId = snap ? snap.projectId : null;
    if (ticket.projectId !== projectId) return false;
    if (ticket.sourceKey && ticket.sourceRevision != null) {
      var current = sourceRevisions[ticket.sourceKey];
      if (current != null && current !== ticket.sourceRevision) return false;
    }
    return true;
  }

  /** Run `apply` only for a still-current reply. Returns false when dropped. */
  function applyIfCurrent(ticket, apply) {
    var current = isCurrent(ticket);
    forgetTicket(ticket);
    if (!current) return false;
    if (typeof apply !== "function") return true;
    try { apply(); } catch (error) {
      if (typeof console !== "undefined" && console.error) console.error("late reply handler failed", error);
      return false;
    }
    return true;
  }

  function forgetTicket(ticket) {
    var idx = inFlight.indexOf(ticket);
    if (idx >= 0) inFlight.splice(idx, 1);
    if (ticket) ticket.settled = true;
  }

  function cancelAll(reason) {
    var open = inFlight.splice(0);
    open.forEach(function (ticket) {
      ticket.settled = true;
      var cancellation = ticket.cancellation;
      if (!cancellation) return;
      try { if (typeof cancellation.abort === "function") cancellation.abort(); } catch (error) { /* already gone */ }
    });
    return { cancelled: open.length, reason: reason || "cancelled" };
  }
  function pendingRequests() { return inFlight.length; }

  function noteSourceRevision(key, revision) {
    if (!key) return null;
    sourceRevisions[String(key)] = revision == null ? null : revision;
    return sourceRevisions[String(key)];
  }

  /** Project/source switch: cancel first, then bump, so a late reply can never land. */
  function invalidate(reason, options) {
    options = options || {};
    var cancelled = cancelAll(reason).cancelled;
    bumpGeneration(reason);
    if (options.clearSources !== false) sourceRevisions = Object.create(null);
    notify();
    return { generation: state.generation, cancelled: cancelled, reason: reason || "invalidate" };
  }

  // ── cross-project cleanup ────────────────────────────────────────────────

  /**
   * Everything project-scoped the shell keeps: the open config drawer with its
   * draft key + question, the return snapshot, the shell notice, the in-flight
   * requests and the source revisions. Files/terminal are a session tool mode,
   * not a project document, so those flags are kept (the files client re-scopes
   * itself from the project id) — `tools.taskConsoleOpen` is task-scoped and
   * therefore reset.
   */
  function resetProjectState() {
    cancelAll("project-switch");
    bumpGeneration("project-switch");
    returnSnapshots = Object.create(null);
    sourceRevisions = Object.create(null);
    state.returnToken = null;
    state.mode = "normal";
    state.config = { open: false, questionRef: null, draftKey: null };
    state.tools.taskConsoleOpen = false;
    state.tools.filesOpen = false;
    notice = null;
    return { ok: true };
  }

  /**
   * Dirty-first project switch (§13.16.2 rule 4). Nothing is written when a
   * module answers "cancel": the current view, its objects and its drawers stay
   * exactly as they were. A server 404 never creates a project here — this
   * function only applies a project id the caller already resolved.
   */
  function requestProjectSwitch(projectId, options) {
    options = options || {};
    var ctx = context();
    if (!ctx || typeof ctx.setFocus !== "function") return { ok: false, error: "context unavailable" };
    var target = projectId == null ? null : projectId;
    var flush = askFlush({ reason: "project-switch", target: target, source: options.source || "research-navigation" });
    if (!flush.ok) return { ok: false, cancelled: true, decisions: flush.decisions, projectId: projectIdOf() };
    var before = projectIdOf();
    // ONE context write; the context itself drops every cross-project ref.
    ctx.setFocus({ projectId: target }, options.source || "research-navigation");
    var switched = before !== target;
    if (switched) resetProjectState();
    guide = !target;
    notify();
    return { ok: true, cancelled: false, decisions: flush.decisions, projectId: projectIdOf(), changed: switched };
  }

  // ── deep links and the default priority (§13.16.2) ───────────────────────

  function search() {
    var loc = deps.location || (window.ACPShell && ACPShell.env && ACPShell.env.location ? ACPShell.env.location() : window.location);
    return (loc && loc.search) || "";
  }

  /**
   * Parse an explicit deep link. A link is only "valid" when it names a real
   * object (a task id, a structure id or a graph node id); anything else is
   * ignored so the normal priority applies.
   */
  function normalizeDeepLink(input) {
    var raw = {};
    if (typeof input === "string") {
      var query = input.charAt(0) === "?" ? input.slice(1) : input;
      query.split("&").forEach(function (pair) {
        if (!pair) return;
        var idx = pair.indexOf("=");
        var key = idx < 0 ? pair : pair.slice(0, idx);
        var value = idx < 0 ? "" : pair.slice(idx + 1);
        try { raw[decodeURIComponent(key)] = decodeURIComponent(value.replace(/\+/g, " ")); } catch (e) { raw[key] = value; }
      });
    } else if (input && typeof input === "object") {
      raw = input;
    }
    var link = {
      projectId: typeof raw.projectId === "string" && raw.projectId ? raw.projectId : (typeof raw.project === "string" && raw.project ? raw.project : null),
      jobId: firstString(raw.jobId, raw.job, raw.taskId, raw.task),
      attempt: numberOrNull(raw.attempt != null ? raw.attempt : raw.attempt_index),
      structureId: firstString(raw.structureId, raw.structure),
      nodeId: firstString(raw.nodeId, raw.node),
      objectKind: firstString(raw.objectKind, raw.object_kind),
      objectId: firstString(raw.objectId, raw.object_id),
      raw: raw
    };
    // "?object=species:s-1" is the compact form of objectKind + objectId.
    if (!link.objectId && typeof raw.object === "string" && raw.object) {
      var parts = raw.object.split(":");
      if (parts.length > 1) { link.objectKind = parts[0] || null; link.objectId = parts.slice(1).join(":") || null; }
      else link.objectId = raw.object;
    }
    if (link.objectKind && link.objectId) {
      var ctx = context();
      if (ctx && typeof ctx.isObjectFocusKind === "function" && !ctx.isObjectFocusKind(link.objectKind)) {
        // Unknown wire kind: keep the raw id as a graph node, never invent a kind.
        link.nodeId = link.nodeId || link.objectId;
        link.objectKind = null;
        link.objectId = null;
      }
    }
    if (!link.projectId && !link.jobId && !link.structureId && !link.nodeId && !link.objectId) return null;
    return link;
  }

  function firstString() {
    for (var i = 0; i < arguments.length; i += 1) {
      var value = arguments[i];
      if (typeof value === "string" && value) return value;
    }
    return null;
  }
  function numberOrNull(value) {
    if (value == null || value === "") return null;
    var number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function surfaceRoute(surfaceId) {
    var r = recipes();
    return r && r.routeForSurface ? r.routeForSurface(surfaceId) : null;
  }

  /**
   * The plan for an explicit deep link. `objectFocus` is only ever set from an
   * explicit object/structure in the link: a task name/id is NOT a species, so
   * a bare task link opens validation with the 未关联研究对象 note rather than
   * guessing (the copy lives in the shell dictionary).
   */
  function deepLinkPlan(link) {
    var plan = basePlan("initial");
    plan.rule = "deep-link";
    plan.patch = {};
    plan.notice = null;
    if (link.projectId) plan.patch.projectId = link.projectId;
    if (link.projectId && !link.jobId && !link.structureId && !link.nodeId && !link.objectId) {
      plan.surface = "chemical-network"; plan.route = "research";
    }

    if (link.jobId) {
      plan.patch.taskRef = { jobId: link.jobId, attempt: link.attempt };
      plan.surface = "validation";
      plan.route = surfaceRoute("validation");
      plan.panel = { bindsField: "taskRef", providesTag: "energy.profile" };
      plan.method = "openTask";
      plan.ref = plan.patch.taskRef;
    }
    if (link.structureId) {
      plan.patch.structureRef = { structureId: link.structureId, source: "deep-link" };
      plan.surface = "validation";
      plan.route = "molecular";
      plan.panel = { bindsField: "structureRef", providesTag: "structure.render" };
    plan.strictCapability = true;
      plan.method = "loadStructure";
      plan.ref = plan.patch.structureRef;
    }
    if (link.objectId) {
      plan.patch.objectFocus = {
        kind: link.objectKind || "structure",
        id: link.objectId,
        revision: numberOrNull(link.raw.objectRevision != null ? link.raw.objectRevision : link.raw.revision)
      };
      if (!plan.patch.structureRef) plan.patch.structureRef = { objectId: link.objectId, source: "deep-link" };
    }
    if (link.nodeId) {
      // A graph node id is not a species: publish the node the user asked for
      // and let the network resolve the real kind.
      plan.patch.networkNodeId = link.nodeId;
      if (!plan.surface) {
        plan.surface = "chemical-network";
        plan.route = surfaceRoute("chemical-network");
        plan.panel = { bindsField: "networkNodeId", providesTag: "network.read" };
        plan.method = "openNetwork";
        plan.ref = { nodeId: link.nodeId };
      }
    }
    if (plan.patch.taskRef && !plan.patch.objectFocus && !link.structureId) {
      // §13.16.2 rule 1: no chemical association -> say so, never infer a species.
      plan.notice = { key: "shell.validation.unlinked_object" };
    }
    return plan;
  }

  function basePlan(kind) {
    return {
      ok: true,
      kind: kind,
      rule: null,
      surface: null,
      route: null,
      mode: "normal",
      patch: {},
      panel: null,
      method: null,
      ref: null,
      returnToken: false,
      returnSnapshot: null,
      restoreReturn: false,
      config: null,
      tools: null,
      notice: null,
      guide: false,
      invalidate: false,
      source: "shell.research-navigation"
    };
  }

  /**
   * §13.16.2 default navigation priority, in this exact order:
   *   1. a valid explicit task/structure deep link -> validation/editing view;
   *   2. no projectId and no deep link -> Guide;
   *   3. project selected -> Network (an empty project stays inside Network);
   *   4. project switching is the dirty-first path (requestProjectSwitch).
   */
  function resolveInitialView(options) {
    options = options || {};
    var plan;
    if (options.demo) {
      // ?demo=1 boots the mock recipe: a test surface, not a research view.
      return basePlan("demo");
    }
    var link = options.deepLink === undefined
      ? normalizeDeepLink(options.search === undefined ? search() : options.search)
      : normalizeDeepLink(options.deepLink);
    if (link) {
      plan = deepLinkPlan(link);
      plan.source = "shell.deep-link";
      guide = false;
      return plan;
    }
    var projectId = options.projectId === undefined ? projectIdOf() : options.projectId;
    if (!projectId) {
      plan = basePlan("guide");
      plan.guide = true;
      plan.rule = "guide";
      plan.source = "shell.guide";
      setGuide(true);
      return plan;
    }
    plan = basePlan("initial");
    plan.rule = "project";
    plan.surface = "chemical-network";
    plan.route = surfaceRoute("chemical-network");
    plan.source = "shell.research-navigation";
    guide = false;
    return plan;
  }

  // ── navigation plans (§13.16.9 semantic entries) ─────────────────────────

  function planSwitchSurface(targetId, options) {
    options = options || {};
    var r = recipes();
    var target = r && r.resolveTarget ? r.resolveTarget(targetId) : null;
    if (!target) return { ok: false, error: "unknown surface: " + String(targetId) };
    if (target.kind === "mode") return planOpenMode(target.id, options);
    var plan = basePlan("switch-surface");
    plan.surface = target.surface.id;
    // Always the CANONICAL route of the surface: a legacy alias (`molecular`)
    // resolves to Validation, it does not create a fourth destination.
    plan.route = target.surface.route;
    if (targetId === "molecular") plan.route = "molecular";
    if (plan.surface === "validation") {
      var selectedContext = context();
      var selected = selectedContext && selectedContext.getSnapshot ? selectedContext.getSnapshot() : {};
      if (!selected.structureRef && !(selected.taskRef && selected.taskRef.jobId)) {
        plan.surface = "chemical-network"; plan.route = "research";
      }
    }

    plan.rule = "explicit";
    plan.source = options.source || "shell.research-navigation.switchSurface";
    plan.returnToken = !!options.returnToken && plan.surface !== "chemical-network";
    plan.patch = options.patch || {};
    return plan;
  }

  function planOpenMode(modeId, options) {
    options = options || {};
    if (!MODES[modeId] || modeId === "normal") return { ok: false, error: "unknown mode: " + String(modeId) };
    var plan = basePlan("open-mode");
    plan.mode = modeId;
    plan.route = modeId === "config" ? "config" : "files";
    plan.rule = "explicit";
    plan.returnToken = modeId === "config";
    plan.returnSnapshot = options.returnSnapshot || null;
    plan.patch = options.patch || {};
    plan.source = options.source || "shell.research-navigation.openMode";
    if (modeId === "config") {
      plan.config = { questionRef: options.questionRef || null, draftKey: options.draftKey || null };
      plan.panel = { bindsField: null, providesTag: "task.wizard" };
      plan.method = options.method || null;
      plan.ref = options.ref || null;
    } else {
      plan.tools = {
        filesOpen: options.filesOpen !== false,
        terminalOpen: options.terminalOpen === undefined ? null : !!options.terminalOpen
      };
      plan.panel = { bindsField: "projectId", providesTag: "project.files" };
    }
    return plan;
  }

  /** Explicit home keeps the selected project and all module drafts. */
  function planGoHome() {
    var plan = basePlan("home");
    plan.guide = true;
    plan.rule = "explicit";
    plan.invalidate = true;
    plan.source = "shell.home";
    return plan;
  }

  /** Guide / first-object entry: open the Canvas surface for a new study. */
  function planStartResearch(ref) {
    ref = ref || {};
    var plan = basePlan("start-research");
    plan.surface = "research-canvas";
    plan.route = surfaceRoute("research-canvas");
    plan.rule = "guide-entry";
    // A new study starts with no object focus; the canvas records the first one.
    plan.patch = { structureRef: ref.structureRef || null, objectFocus: null, networkNodeId: null };
    if (ref.questionRef) plan.patch.questionRef = ref.questionRef;
    plan.source = ref.source || "shell.commands.startResearch";
    plan.panel = { bindsField: "structureRef", providesTag: "structure.import" };
    return plan;
  }

  /** Open one network object (the default study home). */
  function planOpenResearchObject(ref) {
    ref = ref || {};
    var plan = basePlan("open-object");
    plan.surface = "chemical-network";
    plan.route = surfaceRoute("chemical-network");
    plan.rule = "explicit";
    plan.source = ref.source || "shell.commands.openResearchObject";
    plan.panel = { bindsField: "networkNodeId", providesTag: "network.read" };
    plan.method = "openNetwork";
    plan.patch = {};
    if (ref.jobId) plan.patch.taskRef = { jobId: String(ref.jobId), attempt: typeof ref.attempt === "number" ? ref.attempt : null };
    if (ref.nodeId) plan.patch.networkNodeId = String(ref.nodeId);
    addObjectFocus(plan, ref);
    plan.ref = ref;
    return plan;
  }

  /** Open validation for one task/attempt; record the way back into the network. */
  function planOpenValidation(ref) {
    ref = ref || {};
    if (typeof ref.jobId !== "string" || !ref.jobId) return { ok: false, error: "task ref requires jobId" };
    var plan = basePlan("open-validation");
    plan.surface = "validation";
    plan.route = surfaceRoute("validation");
    plan.rule = "explicit";
    plan.source = ref.source || "shell.commands.openValidation";
    plan.returnToken = state.primaryView !== "validation";
    var taskRef = { jobId: ref.jobId, attempt: typeof ref.attempt === "number" ? ref.attempt : null };
    if (ref.taskId) taskRef.taskId = String(ref.taskId);
    if (ref.workflow) taskRef.workflow = String(ref.workflow);
    plan.patch = { taskRef: taskRef, structureRef: null };
    if (ref.nodeId) plan.patch.networkNodeId = String(ref.nodeId);
    addObjectFocus(plan, ref);
    plan.panel = { bindsField: "taskRef", providesTag: "energy.profile" };
    plan.method = "openTask";
    plan.ref = taskRef;
    // The way back is the caller's UI snapshot (pan/zoom/filter/...), scrubbed
    // by the capture allowlist — never an execution fact or a geometry string.
    plan.returnSnapshot = ref.returnSnapshot || null;
    // §13.16.2 rule 1: only an explicit object counts as a chemical association.
    plan.notice = (ref.objectKind || ref.objectId || ref.nodeId) ? null : { key: "shell.validation.unlinked_object" };
    return plan;
  }

  /**
   * Structure focus / deep link (§13.16.2 rule 1 — the editing/viewing view).
   * The mounted viewer is used where it is; with no viewer mounted yet the
   * Validation surface is opened, because the ONE shared Viewer lives there.
   * `preview: true` still means "focus only, do not leave the current view".
   */
  function planOpenStructure(ref, options) {
    options = options || {};
    ref = ref || {};
    var plan = basePlan("open-structure");
    plan.rule = "explicit";
    plan.source = options.source || "shell.commands.openStructure";
    plan.patch = { structureRef: ref };
    plan.panel = { bindsField: "structureRef", providesTag: "structure.render" };
    plan.strictCapability = true;
    plan.method = ref.preview ? null : "loadStructure";
    plan.ref = ref;
    plan.skipNavigate = !!ref.preview;
    plan.routeFromPanel = true;
    plan.fallbackRoute = "molecular";
    return plan;
  }

  /** Open the task-configuration MODE for one question (never a fourth tab). */
  function planOpenQuestionConfig(ref) {
    ref = ref || {};
    var plan = basePlan("open-question-config");
    plan.mode = "config";
    plan.route = "config";
    plan.rule = "explicit";
    plan.source = ref.source || "shell.commands.openQuestionConfig";
    plan.returnToken = true;
    plan.patch = {};
    if (ref.questionRef) plan.patch.questionRef = copy(ref.questionRef);
    if (ref.nodeId) plan.patch.networkNodeId = String(ref.nodeId);
    addObjectFocus(plan, ref);
    plan.config = { questionRef: ref.questionRef || null, draftKey: ref.draftKey || null };
    plan.returnSnapshot = ref.returnSnapshot || null;
    plan.panel = { bindsField: null, providesTag: "task.wizard" };
    plan.method = ref.method || null;
    plan.ref = ref.ref || null;
    return plan;
  }

  /** Return to the network and hand its recorded UI snapshot back. */
  function planReturnToNetwork(ref) {
    ref = ref || {};
    var plan = basePlan("return-network");
    plan.surface = "chemical-network";
    plan.route = surfaceRoute("chemical-network");
    plan.rule = "return";
    plan.source = ref.source || "shell.commands.returnToNetwork";
    plan.restoreReturn = true;
    plan.returnToken = false;
    plan.panel = { bindsField: "networkNodeId", providesTag: "network.read" };
    plan.method = "restoreReturn";
    return plan;
  }

  /** Professional-tools mode (Linux / files / task operations) — not a 4th tab. */
  function planOpenTools(options) {
    options = options || {};
    var plan = planOpenMode("tools", options);
    if (plan.ok === false) return plan;
    plan.source = options.source || "shell.commands.openTools";
    return plan;
  }

  /** Only an explicitly named, KNOWN wire kind becomes an objectFocus. */
  function addObjectFocus(plan, ref) {
    if (!ref || !ref.objectKind || !ref.objectId) return;
    var ctx = context();
    var kind = String(ref.objectKind);
    if (ctx && typeof ctx.isObjectFocusKind === "function" && !ctx.isObjectFocusKind(kind)) return;
    plan.patch.objectFocus = {
      kind: kind,
      id: String(ref.objectId),
      revision: typeof ref.revision === "number" ? ref.revision : null
    };
  }

  // ── commit (state only; the dispatcher does context + layout) ────────────

  /**
   * Apply a plan to the navigation model. Called by `ACPShell.commands` AFTER
   * the dirty decision and together with the context write + workspace switch,
   * so state, focus and layout never disagree.
   */
  function commit(plan) {
    if (!plan || plan.ok === false) return getState();
    if (plan.invalidate) { cancelAll("navigate"); bumpGeneration("navigate"); }
    if (plan.guide) {
      guide = true;
      state.mode = "normal";
      state.config = { open: false, questionRef: null, draftKey: null };
      state.tools.filesOpen = false;
    } else {
      guide = false;
      if (plan.surface) state.primaryView = plan.surface;
      state.mode = MODES[plan.mode] ? plan.mode : "normal";
      if (state.mode === "config") {
        state.config = {
          open: true,
          questionRef: plan.config && plan.config.questionRef ? copy(plan.config.questionRef) : state.config.questionRef,
          draftKey: plan.config && plan.config.draftKey ? String(plan.config.draftKey) : state.config.draftKey
        };
      } else {
        state.config = { open: false, questionRef: null, draftKey: null };
      }
      if (state.mode === "tools") {
        state.tools.filesOpen = plan.tools && "filesOpen" in plan.tools ? !!plan.tools.filesOpen : true;
        if (plan.tools && plan.tools.terminalOpen != null) state.tools.terminalOpen = !!plan.tools.terminalOpen;
      } else {
        state.tools.filesOpen = false;
      }
      if (plan.tools && plan.tools.taskConsoleOpen != null) state.tools.taskConsoleOpen = !!plan.tools.taskConsoleOpen;
      if (plan.tools && plan.tools.terminalOpen != null && state.mode !== "tools") state.tools.terminalOpen = !!plan.tools.terminalOpen;
    }
    // Every committed navigation republishes the shell notice (usually "none");
    // a cancelled navigation sets its own notice without committing, so the
    // user still sees why nothing moved.
    notice = plan.notice && plan.notice.key ? { key: plan.notice.key, params: plan.notice.params || null } : null;
    notify();
    return getState();
  }

  // ── context subscription: a project change is a cross-project switch ─────

  function onContextChange(snapshot) {
    var projectId = snapshot ? snapshot.projectId : null;
    if (projectId === lastProjectId) return;
    lastProjectId = projectId;
    // The switch itself was already confirmed by whoever wrote the context
    // (project switcher / requestProjectSwitch); everything project-scoped in
    // the shell is dropped here, in one place.
    resetProjectState();
    // No project -> the Guide entry state; a project -> its Network home.
    guide = !projectId;
    updateGuideContext();
    notify();
  }

  function init(options) {
    options = options || {};
    deps.context = options.context || (window.ACPShell && ACPShell.context) || null;
    deps.i18n = options.i18n || (window.ACPShell && ACPShell.i18n) || null;
    deps.commands = options.commands || null;
    deps.location = options.location || null;
    docRef = options.document || null;
    if (typeof options.controller === "string" && options.controller) controller = options.controller;
    if (deps.context && typeof deps.context.subscribe === "function") {
      if (typeof contextUnsub === "function") { try { contextUnsub(); } catch (e) { /* previous context is gone */ } }
      lastProjectId = projectIdOf();
      contextUnsub = deps.context.subscribe(onContextChange);
    }
    // Initial state: the Guide shows until a project or a deep link says otherwise.
    guide = !projectIdOf();
    state.navVersion = NAV_VERSION;
    if (!initialized) {
      initialized = true;
      var d = doc();
      guideEl = d && d.getElementById ? d.getElementById("acp-guide") : null;
      stripEl = d && d.getElementById ? d.getElementById("acp-context-strip") : null;
      bindGuide(d);
    }
    render();
    return true;
  }

  function bindGuide(d) {
    if (!d || !d.getElementById) return;
    var newBtn = d.getElementById("acp-guide-new"), continueBtn = d.getElementById("acp-guide-continue");
    if (newBtn) newBtn.addEventListener("click", function() { ACPShell.projectSwitcher.createPage(); });
    if (continueBtn) continueBtn.addEventListener("click", function() { ACPShell.projectSwitcher.managementPage(); });
  }

  function reset() {
    if (typeof contextUnsub === "function") { try { contextUnsub(); } catch (e) { /* gone */ } }
    contextUnsub = null;
    cancelAll("reset");
    state = {
      navVersion: NAV_VERSION,
      primaryView: "chemical-network",
      mode: "normal",
      config: { open: false, questionRef: null, draftKey: null },
      tools: { terminalOpen: false, filesOpen: false, taskConsoleOpen: false },
      returnToken: null,
      generation: 0
    };
    guide = false;
    notice = null;
    returnSnapshots = Object.create(null);
    sourceRevisions = Object.create(null);
    dirtyProviders = [];
    subscribers = [];
    controller = null;
    initialized = false;
    lastProjectId = null;
    if (guideModule && typeof guideModule.dispose === "function") {
      try { guideModule.dispose(); } catch (error) { /* module gone */ }
    }
    guideModule = null;
    guideHostEl = null;
    guideModuleUnavailable = false;
    return { ok: true };
  }

  var api = {
    NAV_VERSION: NAV_VERSION,
    RETURN_FIELDS: RETURN_FIELDS.slice(),
    init: init,
    reset: reset,
    // model
    getState: getState,
    viewSnapshot: viewSnapshot,
    getSnapshot: getState,
    subscribe: subscribe,
    currentRoute: currentRoute,
    isGuide: isGuide,
    setGuide: setGuide,
    // plans
    resolveInitialView: resolveInitialView,
    normalizeDeepLink: normalizeDeepLink,
    planGoHome: planGoHome,
    planStartResearch: planStartResearch,
    planOpenResearchObject: planOpenResearchObject,
    planOpenValidation: planOpenValidation,
    planOpenStructure: planOpenStructure,
    planOpenQuestionConfig: planOpenQuestionConfig,
    planReturnToNetwork: planReturnToNetwork,
    planSwitchSurface: planSwitchSurface,
    planOpenMode: planOpenMode,
    planOpenTools: planOpenTools,
    commit: commit,
    // dirty / flush
    registerDirtyProvider: registerDirtyProvider,
    askFlush: askFlush,
    // project switch
    requestProjectSwitch: requestProjectSwitch,
    // return state
    captureReturn: captureReturn,
    captureReturnFromCurrent: captureReturnFromCurrent,
    peekReturn: peekReturn,
    consumeReturn: consumeReturn,
    sanitizeReturn: sanitizeReturn,
    // lifecycle
    setController: setController,
    getController: getController,
    beginRequest: beginRequest,
    isCurrent: isCurrent,
    applyIfCurrent: applyIfCurrent,
    invalidate: invalidate,
    cancelAll: cancelAll,
    pendingRequests: pendingRequests,
    noteSourceRevision: noteSourceRevision,
    getGeneration: function () { return state.generation; },
    // notices
    setNotice: setNotice,
    getNotice: function () { return copy(notice); },
    render: render,
    // UI-05a: the mounted Guide module (null when the static fallback is shown)
    guideInstance: function () { return guideModule; },
    mountGuide: function () { return mountGuideModule(doc()); }
  };
  return api;
})();
