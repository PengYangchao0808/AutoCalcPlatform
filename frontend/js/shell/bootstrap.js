/*
 * ACP Next Shell — bootstrap (UI-01).
 * Wires i18n → client stack → registry → loader → context → layout →
 * commands, then applies the default (or ?demo=1) recipe.
 *
 * Client init mirrors js/workbench/compat/api.js:25-51 with the SAME
 * parameters (transport budgets, v1/v2 adapter injection, event-stream URL
 * base) — but the Shell owns its own thin api()/apiV2() closures over
 * ACPClient.transport and NEVER starts polling / SSE (UI-01 is read-silent;
 * data flows in via commands + context only).
 *
 * Error boundary: any failure in this start() chain renders the whole-page
 * fatal layer (design §2.2) with 重试初始化 + 返回经典工作台. A single panel
 * failing later never reaches here (layout-manager keeps it local).
 */
window.ACPShell = window.ACPShell || {};
ACPShell.bootstrap = (function () {
  "use strict";

  var API_TIMEOUT_MS = 8000;
  var API_REMOTE_TIMEOUT_MS = 60000;

  var started = false;
  var startupPlan = null;   // the result of the landing-navigation decision (test seam)

  // P0 (§4 弹层/诊断): the diagnostics ring buffer must be installed as early as
  // possible, and the overlay owner must exist before any popover/panel opens.
  // Both files are optional script tags — when one is missing the shell still
  // boots, but the gap is diagnosable instead of silently dead code.
  var warned = {};
  function warnMissing(name, file) {
    if (warned[name]) return;
    warned[name] = true;
    try {
      if (typeof console !== "undefined" && console && console.warn) {
        console.warn("[ACP shell] " + name + " is not loaded (expected " + file +
          "); the guarded integration is inert. Add its <script> tag to frontend/next/index.html.");
      }
    } catch (error) { /* no console in this host */ }
  }
  function initDiagnostics() {
    if (window.ACPDiagnostics && typeof window.ACPDiagnostics.init === "function") window.ACPDiagnostics.init();
    else if (ACPShell.diagnostics && typeof ACPShell.diagnostics.init === "function") ACPShell.diagnostics.init();
    else warnMissing("window.ACPDiagnostics", "/js/shell/diagnostics.js");
  }
  function initOverlays() {
    if (ACPShell.overlayManager && typeof ACPShell.overlayManager.init === "function") ACPShell.overlayManager.init();
    else warnMissing("ACPShell.overlayManager", "/js/shell/overlay-manager.js");
  }

  // Host seam (js/shell/host-env.js). Without it the shell keeps the literals
  // it always used, so the standalone Workbench is byte-for-byte unchanged.
  function env() {
    return window.ACPShell && window.ACPShell.env ? window.ACPShell.env : null;
  }
  function doc() {
    return env() ? env().doc() : window.document;
  }
  function apiBase() {
    return env() ? env().apiBase() : "/api/v1";
  }
  function apiV2Base() {
    return env() ? env().apiV2Base() : "/api/v2";
  }

  function api(path, opts) {
    return observed(window.ACPClient.transport.request(apiBase() + path, opts));
  }
  function apiV2(path, opts) {
    return observed(window.ACPClient.transport.request(apiV2Base() + path, opts));
  }
  function observed(promise) {
    return Promise.resolve(promise).then(function (value) {
      if (ACPShell.connection) ACPShell.connection.noteSuccess();
      return value;
    }, function (error) {
      if (ACPShell.connection) ACPShell.connection.noteFailure(error);
      throw error;
    });
  }
  function apiRemote(path, opts) {
    opts = opts || {};
    if (opts.timeoutMs == null) opts.timeoutMs = API_REMOTE_TIMEOUT_MS;
    return api(path, opts);
  }

  function initClient() {
    var C = window.ACPClient;
    if (!C || !C.transport) return;
    C.transport.init({
      defaultTimeoutMs: API_TIMEOUT_MS,
      remoteTimeoutMs: API_REMOTE_TIMEOUT_MS,
      translate: ACPShell.i18n.t
    });
    if (C.events) C.events.init({ baseUrl: apiBase() });
    if (C.taskView) C.taskView.init({ v1: api, v2: apiV2 });
    if (C.projectFiles) C.projectFiles.init({ v2: apiV2 });
    if (C.research) C.research.init({ v2: apiV2 });
    if (C.researchCommands) C.researchCommands.init({ v1: api, v2: apiV2 });
    if (C.eventInvalidation) C.eventInvalidation.init({ v1: api, v2: apiV2 });
    if (C.jobDetail) C.jobDetail.init({ v1: api, v1Remote: apiRemote, onLegacyPin: function () {} });
    if (C.jobCommands) C.jobCommands.init({ v1: api, v2: apiV2 });
    if (C.frameCandidates) C.frameCandidates.init({ v1: api });
    if (C.science) C.science.init({ v1: api, v2: apiV2 });
    if (C.chemistryGraph) C.chemistryGraph.init({ v1: api, v2: apiV2, getControllerKey: apiV2Base });
    if (C.chemistryPreview) C.chemistryPreview.init({ v1: api, v2: apiV2 });
    if (C.wizardEndpoints) {
      // wizardEndpoints takes { v1, direct, baseUrl } — direct = full-URL
      // transport (literal /api/backends etc.), same as compat/api.js.
      C.wizardEndpoints.init({
        v1: api,
        direct: function (url, opts) { return window.ACPClient.transport.request(url, opts); },
        baseUrl: apiBase()
      });
    }
    if (C.systemEndpoints) {
      C.systemEndpoints.init({
        v1: api,
        direct: function (url, opts) { return window.ACPClient.transport.request(url, opts); },
        baseUrl: apiBase()
      });
    }
    // NOTE: polling-strategy / event-stream are initialized but NOT started.
  }

  function showFatal(message) {
    var main = doc().getElementById("acp-shell-main");
    var fatal = doc().getElementById("acp-shell-fatal");
    if (!fatal) return;
    if (main) main.hidden = true;
    fatal.hidden = false;
    // A-63: the fatal layer is a labelled alert dialog and takes focus, so a
    // keyboard user lands on the recovery action instead of a silent page.
    fatal.setAttribute("role", "alertdialog");
    fatal.setAttribute("aria-labelledby", "acp-shell-fatal-title");
    fatal.setAttribute("aria-describedby", "acp-shell-fatal-msg");
    fatal.setAttribute("data-acp-dialog", "fatal");
    var existing = fatal.querySelector(".acp-shell-fatal-card");
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    var card = doc().createElement("div");
    card.setAttribute("class", "acp-shell-fatal-card");
    var title = doc().createElement("p");
    title.setAttribute("class", "acp-state-title");
    title.setAttribute("id", "acp-shell-fatal-title");
    title.textContent = ACPShell.i18n.t("shell.fatal.title");
    var msg = doc().createElement("p");
    msg.setAttribute("class", "acp-state-msg mono");
    msg.setAttribute("id", "acp-shell-fatal-msg");
    msg.textContent = String(message || "unknown error");
    var actions = doc().createElement("div");
    actions.setAttribute("class", "acp-state-actions");
    var retry = doc().createElement("button");
    retry.setAttribute("class", "acp-btn acp-btn--primary");
    retry.setAttribute("data-action", "fatal-retry");
    retry.textContent = ACPShell.i18n.t("shell.fatal.retry");
    retry.addEventListener("click", function () {
      fatal.hidden = true;
      if (main) main.hidden = false;
      try { start(); } catch (error) { showFatal(error && error.message ? error.message : error); }
    });
    var back = doc().createElement("a");
    back.setAttribute("class", "acp-btn acp-btn--ghost");
    back.setAttribute("href", env() ? env().homeHref() : "/");
    back.textContent = ACPShell.i18n.t("shell.fatal.back_classic");
    actions.appendChild(retry);
    actions.appendChild(back);
    card.appendChild(title);
    card.appendChild(msg);
    card.appendChild(actions);
    fatal.appendChild(card);
    if (typeof retry.focus === "function") {
      try { retry.focus(); } catch (error) { /* focus unavailable in this environment */ }
    }
  }

  function bindLangToggle() {
    var btn = doc().getElementById("acp-lang-toggle");
    if (!btn || !btn.addEventListener) return;
    btn.addEventListener("click", function () {
      ACPShell.i18n.toggle();
    });
  }

  function isDemo() {
    try {
      var loc = env() ? env().location() : window.location;
      return /(\?|&)demo=1(&|$)/.test(loc && loc.search || "");
    } catch (e) {
      return false;
    }
  }

  function locationSearch() {
    try {
      var loc = env() ? env().location() : window.location;
      return (loc && loc.search) || "";
    } catch (e) {
      return "";
    }
  }

  /**
   * ACP3 UI-01 default navigation priority (plan §13.16.2). The recipe applied
   * above is the restored/persisted view; this decides what the user actually
   * lands on, in this order:
   *   1. a valid explicit task/structure deep link → validation/editing view;
   *   2. no projectId and no deep link → Guide;
   *   3. a selected project → its Network home.
   * Everything goes through `ACPShell.commands` (the one dispatcher), so the
   * context write and the workspace switch cannot disagree.
   */
  function applyStartupNavigation() {
    var nav = ACPShell.researchNavigation;
    if (!nav || typeof nav.resolveInitialView !== "function") return null;
    var plan = nav.resolveInitialView({ search: locationSearch(), demo: isDemo() });
    if (!plan || !plan.kind || plan.kind === "demo") return null;
    return ACPShell.commands.applyPlan(plan);
  }

  /**
   * A project becoming selected is what turns the Guide into the project's
   * Network home (rule 3). A cleared project hands control back to the Guide
   * (the navigation model does that itself). Registered AFTER the startup plan
   * so an explicit deep link is never overridden by its own project write.
   */
  function watchProjectHome() {
    var ctx = ACPShell.context, nav = ACPShell.researchNavigation;
    if (!ctx || !nav || typeof ctx.subscribe !== "function") return false;
    var last = ctx.getSnapshot().projectId;
    ctx.subscribe(function (snapshot) {
      var next = snapshot ? snapshot.projectId : null;
      if (next === last) return;
      last = next;
      if (!next) return;                                   // Guide is the nav model's call
      var state = nav.getState();
      if (state.mode !== "normal") return;                  // an explicit mode is not yanked away
      if (ctx.getSnapshot().taskRef) return;                // a deep-linked task keeps its view
      var plan = nav.planSwitchSurface("chemical-network", { source: "shell.project-home" });
      // The project switch already asked the dirty question; asking twice would
      // be a second dialog for one user action.
      plan.skipFlush = true;
      ACPShell.commands.applyPlan(plan);
    });
    return true;
  }

  /**
   * Start (or restart after fatal). Idempotent for the wiring; the recipe is
   * re-applied on every call.
   */
  function start() {
    initOverlays();
    ACPShell.i18n.applyI18n(document);
    initClient();
    if (ACPShell.connection) ACPShell.connection.init({ request: api });
    // Bulk-collect mock / late-registered modules from the static table.
    ACPShell.registry.collectFrom(window.ACPNextModules);
    ACPShell.commands.init({ context: ACPShell.context, layout: ACPShell.layout, navigation: ACPShell.researchNavigation || null });
    ACPShell.layout.init({
      context: ACPShell.context,
      loader: ACPShell.loader,
      registry: ACPShell.registry,
      i18n: ACPShell.i18n,
      request: api
    });
    // ACP3 UI-01: the shell-internal navigation model reads WorkspaceContext
    // snapshots; it owns view/mode/return state only (plan §13.16.9).
    if (ACPShell.researchNavigation && typeof ACPShell.researchNavigation.init === "function") {
      ACPShell.researchNavigation.init({
        context: ACPShell.context,
        i18n: ACPShell.i18n,
        commands: ACPShell.commands,
        location: env() ? env().location() : (window.location || null)
      });
    }
    if (ACPShell.globalRegions) ACPShell.globalRegions.init({ context: ACPShell.context, loader: ACPShell.loader, request: api });
    if (ACPShell.platformPanels) ACPShell.platformPanels.init();
    if (ACPShell.projectSwitcher) ACPShell.projectSwitcher.init({ context: ACPShell.context, request: api, i18n: ACPShell.i18n });
    if (ACPShell.topbar) ACPShell.topbar.init({ layout: ACPShell.layout, i18n: ACPShell.i18n });
    bindLangToggle();
    bindThemeToggle();
    if (ACPShell.layoutEditor) ACPShell.layoutEditor.init();
    // The persisted value is a ROUTE; `restoreTarget()` normalizes it to a
    // surface/mode pair (a legacy id never becomes a fourth primary view, a mode
    // route is never restored as the primary surface, the Guide is never pinned).
    var restored = ACPShell.preferences && typeof ACPShell.preferences.restoreTarget === "function"
      ? ACPShell.preferences.restoreTarget()
      : { route: ACPShell.preferences ? ACPShell.preferences.active() : "research", mode: "normal", surface: null };
    var recipeId = isDemo() ? "demo" : restored.route;
    var applied = ACPShell.layout.applyRecipe(recipeId);
    if (!applied || applied.ok === false) {
      throw new Error("default recipe '" + recipeId + "' failed: " + (applied && applied.error || "no recipe"));
    }
    // A restored MODE (config / files) stays a mode: the primary surface keeps
    // its default so the three-surface strip never shows a fourth tab.
    if (restored.mode !== "normal" && ACPShell.researchNavigation && typeof ACPShell.researchNavigation.commit === "function") {
      ACPShell.researchNavigation.commit({ ok: true, mode: restored.mode, route: restored.route, surface: null, tools: { terminalOpen: null } });
    }
    // Landing view (deep link > Guide > project Network), one dispatcher.
    startupPlan = applyStartupNavigation();
    bindStatusbar();
    watchProjectHome();
    var shellRoot = doc().getElementById("acp-shell");
    if (shellRoot) shellRoot.setAttribute("data-acp-ready", "true");
    started = true;
    return applied;
  }

  /**
   * The footer statusbar is shell chrome. It must track the focused task on every
   * surface — the network and validation surfaces hide the task rail by policy,
   * and the rail drops its own context subscription while hidden, so the footer
   * cannot ride on the rail's lifecycle.
   */
  function toggleTheme() {
    var root = doc().documentElement;
    var current = root && root.getAttribute("data-theme") === "light" ? "light" : "dark";
    var next = current === "light" ? "dark" : "light";
    if (root) root.setAttribute("data-theme", next);
    var btn = doc().getElementById("acp-theme-toggle");
    if (btn) btn.setAttribute("aria-pressed", next === "light" ? "true" : "false");
    try {
      doc().dispatchEvent(new CustomEvent("acp:themechange", { detail: { theme: next } }));
    } catch (e) { /* event fallback */ }
    return next;
  }

  function bindThemeToggle() {
    var btn = doc().getElementById("acp-theme-toggle");
    if (!btn) return;
    btn.disabled = false;
    btn.removeAttribute("disabled");
    btn.removeAttribute("aria-disabled");
    btn.style.pointerEvents = "auto";
    btn.style.cursor = "pointer";
    btn.addEventListener("click", function (ev) {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      toggleTheme();
    });
  }

  function bindStatusbar() {
    var status = doc().getElementById("acp-next-status");
    var edit = doc().getElementById("acp-next-job-edit");
    if (!status || !ACPShell.context || typeof ACPShell.context.subscribe !== "function") return null;
    function apply(snapshot) {
      var ref = snapshot && snapshot.taskRef;
      var hasTask = !!(ref && ref.jobId);
      status.textContent = hasTask
        ? ref.jobId + (ref.attempt != null ? " · attempt " + ref.attempt : "")
        : "未选择任务";
      status.hidden = !hasTask;
      if (edit) edit.hidden = !hasTask;
    }
    var unsubscribe = ACPShell.context.subscribe(apply);
    apply(ACPShell.context.getSnapshot());
    return unsubscribe;
  }

  /** Entry: wrap start in the whole-page fatal boundary. */
  function boot() {
    // Earliest safe point: capture window errors that happen during start().
    initDiagnostics();
    try {
      return start();
    } catch (error) {
      showFatal(error && error.message ? error.message : error);
      return { ok: false, fatal: true };
    }
  }

  return {
    boot: boot,
    start: start,
    toggleTheme: toggleTheme,
    showFatal: showFatal,
    isStarted: function () { return started; },
    startupPlan: function () { return startupPlan; },
    // test seams
    _api: api,
    _apiV2: apiV2,
    _apiRemote: apiRemote,
    _initClient: initClient
  };
})();
