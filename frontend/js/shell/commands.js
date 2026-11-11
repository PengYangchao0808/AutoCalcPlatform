/*
 * ACP Next Shell — navigation commands (UI-01 / A-PR7+8).
 * Authority: UI-00 module recipe contract (embedded) + Shell Design §3.3 +
 * ACP_Frontend_DSH_Pluginization_Plan_20261102.md §13.16.9.
 *
 * THIS IS THE ONE DISPATCHER. Every navigation — the semantic entries
 * `startResearch / openResearchObject / openValidation / openQuestionConfig /
 * returnToNetwork`, the surface/mode switches, and the legacy adapters
 * `openTask / openStructure / openNetwork` — goes through `applyPlan()`, which
 * performs, in this order:
 *
 *   1. ask `ACPShell.researchNavigation` for the dirty/flush decision
 *      (save copy / keep draft / discard); a "cancel" changes nothing at all;
 *   2. capture a UI return snapshot when leaving the network;
 *   3. ONE WorkspaceContext write (the object-focus authority);
 *   4. `researchNavigation.commit(plan)` (view/mode/notice state, no facts);
 *   5. ONE `layout.switchWorkspace` call, then the optional panel method.
 *
 * There is no second event bus and no second state store: the navigation model
 * only ever reads a context snapshot, and modules keep talking to
 * WorkspaceContext + their own instance methods.
 *
 * Commands are READ-ONLY navigation: they never submit, never mutate a task,
 * never call job-commands. Opening the config mode does not dispose the
 * underlying network; opening the tools mode does not dispose the viewer —
 * `layout.switchWorkspace` suspends hidden panels, it never disposes them.
 *
 * Result shape (never throws):
 *   { ok, targetInstanceId|null, workspace|null, via: "instance"|"context",
 *     surface|null, mode|null, rule|null, cancelled?, restored?, decisions? }
 */
window.ACPShell = window.ACPShell || {};
ACPShell.commands = (function () {
  "use strict";

  // Injected by bootstrap; both may be absent in unit tests.
  var context = null;
  var layout = null;
  var nav = null;
  var historyBound = false, historyReady = false, historyIndex = 0, replaying = false;
  var historySession = String(Date.now()) + "-" + Math.random().toString(36).slice(2);

  // Standalone navigation owns only this page's entries; embedded hosts own
  // their browser history. Stored patches contain references, never structures.
  function historyWindow() {
    if (ACPShell.env && ACPShell.env.host() !== "acp-web") return null;
    return window.history && window.addEventListener ? window : null;
  }
  function rememberNavigation() {
    if (replaying) return;
    var win = historyWindow(), model = navigation();
    if (!win || !model || !context) return;
    var view = model.getState(), focus = context.getSnapshot(), patch = {};
    ["projectId", "taskRef", "networkNodeId", "objectFocus", "questionRef", "editRef"].forEach(function (key) {
      patch[key] = focus[key] == null ? null : focus[key];
    });
    if (focus.structureRef && focus.structureRef.kind !== "inline-xyz") {
      patch.structureRef = {};
      ["kind", "jobId", "entryId", "structureId", "nodeId", "path", "frameIndex", "attempt", "projectId", "contentChecksum", "moleculeIdentityKey", "view", "name", "source"].forEach(function (key) {
        var value = focus.structureRef[key];
        if (typeof value === "string" || typeof value === "number") patch.structureRef[key] = value;
      });
    } else patch.structureRef = null;
    var entry = { session: historySession, index: historyIndex, guide: view.guide,
      surface: view.primaryView, route: layout && layout.getCurrentWorkspace ? layout.getCurrentWorkspace() : null, mode: view.mode, patch: patch };
    var previous = win.history.state && win.history.state.acpNext;
    if (historyReady && previous && JSON.stringify([previous.guide, previous.surface, previous.route, previous.mode, previous.patch]) ===
      JSON.stringify([entry.guide, entry.surface, entry.route, entry.mode, entry.patch])) return;
    if (historyReady) entry.index = ++historyIndex;
    var saved = Object.assign({}, win.history.state || {}, { acpNext: entry });
    try {
      win.history[historyReady ? "pushState" : "replaceState"](saved, "");
      historyReady = true;
    } catch (error) { /* history is optional on restricted hosts */ }
  }
  function bindHistory() {
    var win = historyWindow();
    if (!win || historyBound) return;
    historyBound = true;
    win.addEventListener("popstate", function (event) {
      var entry = event.state && event.state.acpNext, model = navigation();
      if (!entry || entry.session !== historySession || !model) return;
      var plan = entry.guide ? model.planGoHome() : entry.mode && entry.mode !== "normal"
        ? model.planOpenMode(entry.mode) : model.planSwitchSurface(entry.route || entry.surface);
      plan.patch = entry.patch;
      if (entry.route === "molecular" || entry.route === "execution") plan.route = entry.patch && (entry.patch.structureRef || entry.patch.taskRef) ? entry.route : "research";
      plan.source = "shell.history";
      replaying = true;
      var outcome;
      try { outcome = applyPlan(plan); } finally { replaying = false; }
      if (!outcome.ok) {
        var delta = historyIndex - entry.index;
        if (delta) win.history.go(delta);
      } else historyIndex = entry.index;
    });
  }

  function init(deps) {
    deps = deps || {};
    if (deps.context) context = deps.context;
    if (deps.layout) layout = deps.layout;
    if (deps.navigation !== undefined) nav = deps.navigation;
    bindHistory();
    return true;
  }

  function navigation() {
    if (nav) return nav;
    return (window.ACPShell && ACPShell.researchNavigation) || null;
  }

  function result(ok, extra) {
    return Object.assign({ ok: !!ok }, extra || {});
  }

  function planFailed(plan) {
    return result(false, { error: (plan && plan.error) || "unknown navigation target" });
  }

  /**
   * Pick the target panel for a ref: prefer a panel that binds the context
   * field, then one that provides the capability tag. Only panels of the
   * CURRENT recipe are considered (design §3.3: focus flows within what the
   * user can see; dormant panels get the context update on resume).
   */
  function resolvePanel(bindsField, providesTag) {
    if (!layout || typeof layout.findPanelFor !== "function") return null;
    return layout.findPanelFor(bindsField, providesTag) || null;
  }

  function navigate(target, workspaceId) {
    if (!layout) return;
    if (workspaceId && typeof layout.switchWorkspace === "function") {
      layout.switchWorkspace(workspaceId, { focusTarget: target ? target.instanceId : null });
    } else if (target && typeof layout.focusPanel === "function") {
      layout.focusPanel(target.instanceId);
    }
  }

  function callInstance(target, method, ref) {
    if (!target || !method || !target.instance || typeof target.instance[method] !== "function") return false;
    try {
      target.instance[method](ref == null ? undefined : ref);
      return true;
    } catch (error) {
      if (typeof console !== "undefined" && console.error) {
        console.error("Command delivery to " + target.instanceId + " failed", error);
      }
      return false;
    }
  }

  /**
   * The single dispatch point (§13.16.9). `plan` comes from
   * `ACPShell.researchNavigation`; this function never invents one.
   */
  function applyPlan(plan) {
    if (!plan || plan.ok === false) return planFailed(plan);
    var model = navigation();

    // 1. Dirty decision FIRST: a cancelled answer must not change the page.
    //    `skipFlush` is used only by a consequence of an already-confirmed
    //    project switch (the dirty question was answered there).
    var flush = { ok: true, cancelled: false, decisions: [] };
    if (!plan.skipFlush && model && typeof model.askFlush === "function") {
      flush = model.askFlush({ reason: plan.kind, target: plan.route || plan.surface || plan.mode || null });
    }
    if (!flush.ok) {
      // A cancelled dirty answer leaves the page exactly as it was; say so
      // instead of silently doing nothing.
      if (model && typeof model.setNotice === "function") model.setNotice({ key: "shell.flush.cancelled" });
      return result(false, {
        cancelled: true,
        decisions: flush.decisions || [],
        surface: plan.surface || null,
        mode: plan.mode || null,
        page: "unchanged"
      });
    }

    // 2. The way back is recorded BEFORE the page changes.
    if (plan.returnToken && model && typeof model.captureReturnFromCurrent === "function") {
      model.captureReturnFromCurrent(plan.returnSnapshot || null);
    }
    var restored = null;
    if (plan.restoreReturn && model && typeof model.consumeReturn === "function") {
      restored = model.consumeReturn();
    }

    // 3. One context write (or none), through the object-focus authority.
    var applied = null;
    var patch = plan.patch || {};
    if (context && typeof context.setFocus === "function" && Object.keys(patch).length) {
      applied = context.setFocus(patch, plan.source);
    }

    // 4. Navigation model: view/mode/notice state only.
    if (model && typeof model.commit === "function") model.commit(plan);

    // 5. One layout switch, then the panel method.
    var target = plan.panel ? resolvePanel(plan.strictCapability ? null : plan.panel.bindsField, plan.panel.providesTag) : null;
    var route = plan.route;
    if (plan.routeFromPanel) route = target ? target.workspaceId : (plan.fallbackRoute || null);
    if (plan.skipNavigate) route = null;
    if (route) navigate(target, route);
    else if (target && layout && typeof layout.focusPanel === "function") layout.focusPanel(target.instanceId);

    var ref = plan.restoreReturn ? restored : plan.ref;
    var delivered = plan.method ? callInstance(target, plan.method, ref) : false;
    rememberNavigation();
    return result(true, {
      targetInstanceId: target ? target.instanceId : null,
      workspace: target ? target.workspaceId : null,
      via: delivered ? "instance" : "context",
      contextRevision: applied ? applied.revision : null,
      surface: plan.surface || null,
      mode: plan.mode || null,
      rule: plan.rule || null,
      notice: plan.notice ? plan.notice.key : null,
      restored: restored || null,
      decisions: flush.decisions || []
    });
  }

  function dispatch(plan) { return applyPlan(plan); }

  // ── semantic entries (§13.16.9) ──────────────────────────────────────────

  function goHome() {
    var model = navigation();
    return model && model.planGoHome ? dispatch(model.planGoHome()) : result(false, { error: "navigation unavailable" });
  }

  /** Guide / first-object entry: start a study on the Canvas surface. */
  function startResearch(ref) {
    var model = navigation();
    if (!model || typeof model.planStartResearch !== "function") {
      return navigateLegacySurface("research-canvas");
    }
    return dispatch(model.planStartResearch(ref || {}));
  }

  /** Open one object in its project Network (the default study home). */
  function openResearchObject(ref) {
    if (!ref || typeof ref !== "object") return result(false, { error: "ref must be an object" });
    var model = navigation();
    if (!model || typeof model.planOpenResearchObject !== "function") return result(false, { error: "navigation unavailable" });
    return dispatch(model.planOpenResearchObject(ref));
  }

  /** Open the Validation surface for one task/attempt; remembers the way back. */
  function openValidation(ref) {
    if (!ref || typeof ref !== "object" || typeof ref.jobId !== "string" || !ref.jobId) {
      return result(false, { error: "task ref requires jobId" });
    }
    var model = navigation();
    if (!model || typeof model.planOpenValidation !== "function") return result(false, { error: "navigation unavailable" });
    return dispatch(model.planOpenValidation(ref));
  }

  /** Open the task-configuration MODE for one question (never a fourth tab). */
  function openQuestionConfig(ref) {
    ref = ref || {};
    var model = navigation();
    if (!model || typeof model.planOpenQuestionConfig !== "function") return result(false, { error: "navigation unavailable" });
    return dispatch(model.planOpenQuestionConfig(ref));
  }

  /** Back to the Network, restoring the recorded UI snapshot (no science invented). */
  function returnToNetwork(ref) {
    ref = ref || {};
    var model = navigation();
    if (!model || typeof model.planReturnToNetwork !== "function") return navigateLegacySurface("chemical-network");
    return dispatch(model.planReturnToNetwork(ref));
  }

  /** Switch a primary surface (three-surface nav) — `molecular` still resolves. */
  function switchSurface(targetId, options) {
    options = options || {};
    var model = navigation();
    if (!model || typeof model.planSwitchSurface !== "function") return navigateLegacySurface(targetId);
    return dispatch(model.planSwitchSurface(targetId, options));
  }

  /** Professional-tools mode (files / terminal / task console) — not a 4th tab. */
  function openTools(options) {
    options = options || {};
    var model = navigation();
    if (!model || typeof model.planOpenTools !== "function") return navigateLegacySurface("files");
    return dispatch(model.planOpenTools(options));
  }

  /** Open the task-configuration mode explicitly (drawer/full width). */
  function openConfigMode(options) {
    options = options || {};
    var model = navigation();
    if (!model || typeof model.planOpenMode !== "function") return navigateLegacySurface("config");
    return dispatch(model.planOpenMode("config", options));
  }

  /** Fallback for a shell booted without the navigation model (defensive only). */
  function navigateLegacySurface(targetId) {
    var recipes = window.ACPShell && ACPShell.recipes;
    if (!recipes || typeof recipes.resolveTarget !== "function") return result(false, { error: "navigation unavailable" });
    var target = recipes.resolveTarget(targetId);
    if (!target) return result(false, { error: "unknown surface: " + String(targetId) });
    var route = target.kind === "route" ? target.route : target.route;
    if (layout && typeof layout.switchWorkspace === "function") layout.switchWorkspace(route, { source: "surface" });
    return result(true, { targetInstanceId: null, workspace: null, via: "context", surface: target.kind === "mode" ? null : target.surface.id, mode: target.kind === "mode" ? target.id : "normal" });
  }

  // ── legacy adapters (kept: old callers, old URLs, old menus) ─────────────

  /**
   * Legacy structure adapter. Keeps its historical semantics — it focuses the
   * mounted viewer and, when none is mounted yet, opens the Validation surface
   * (the one Viewer the validation recipe owns). `preview: true` still means
   * "do not leave the current view".
   */
  function openStructure(ref) {
    if (!ref || typeof ref !== "object") return result(false, { error: "ref must be an object" });
    var model = navigation();
    var source = typeof ref.source === "string" && ref.source ? ref.source : "shell.commands.openStructure";
    if (!model || typeof model.planOpenStructure !== "function") {
      // Pre-navigation fallback (a shell with no model): previous behaviour.
      var legacyTarget = resolvePanel("structureRef", "structure.render");
      var legacyApplied = context && context.setFocus ? context.setFocus({ structureRef: ref }, source) : null;
      if (!ref.preview) navigate(legacyTarget, legacyTarget ? legacyTarget.workspaceId : "molecular");
      var legacyVia = callInstance(legacyTarget, "loadStructure", ref);
      return result(true, {
        targetInstanceId: legacyTarget ? legacyTarget.instanceId : null,
        workspace: legacyTarget ? legacyTarget.workspaceId : null,
        via: legacyVia ? "instance" : "context",
        contextRevision: legacyApplied ? legacyApplied.revision : null
      });
    }
    return dispatch(model.planOpenStructure(ref, { source: source }));
  }

  /** Legacy task adapter → Validation (`execution`), unchanged destination. */
  function openTask(ref) {
    if (!ref || typeof ref !== "object" || typeof ref.jobId !== "string" || !ref.jobId) {
      return result(false, { error: "task ref requires jobId" });
    }
    var model = navigation();
    if (!model || typeof model.planOpenValidation !== "function") {
      var taskRef = { jobId: ref.jobId, attempt: typeof ref.attempt === "number" ? ref.attempt : null };
      if (ref.taskId) taskRef.taskId = ref.taskId;
      if (ref.workflow) taskRef.workflow = String(ref.workflow);
      var source = typeof ref.source === "string" && ref.source ? ref.source : "shell.commands.openTask";
      var target = resolvePanel("taskRef", "energy.profile");
      var applied = context && context.setFocus ? context.setFocus({ taskRef: taskRef, structureRef: null }, source) : null;
      navigate(target, "execution");
      var via = callInstance(target, "openTask", taskRef);
      return result(true, {
        targetInstanceId: target ? target.instanceId : null,
        workspace: target ? target.workspaceId : null,
        via: via ? "instance" : "context",
        contextRevision: applied ? applied.revision : null
      });
    }
    return dispatch(model.planOpenValidation(Object.assign({}, ref, {
      source: typeof ref.source === "string" && ref.source ? ref.source : "shell.commands.openTask"
    })));
  }

  /** Legacy network adapter → Network surface. */
  function openNetwork(ref) {
    if (!ref || typeof ref !== "object") return result(false, { error: "ref must be an object" });
    var model = navigation();
    if (!model || typeof model.planOpenResearchObject !== "function") {
      var source = typeof ref.source === "string" && ref.source ? ref.source : "shell.commands.openNetwork";
      var patch = {};
      if (ref.jobId) patch.taskRef = { jobId: ref.jobId, attempt: typeof ref.attempt === "number" ? ref.attempt : null };
      if (ref.nodeId) patch.networkNodeId = String(ref.nodeId);
      var target = resolvePanel("networkNodeId", "network.read");
      navigate(target, target ? target.workspaceId : null);
      var applied = context && context.setFocus ? context.setFocus(patch, source) : null;
      var via = callInstance(target, "openNetwork", ref);
      return result(true, {
        targetInstanceId: target ? target.instanceId : null,
        workspace: target ? target.workspaceId : null,
        via: via ? "instance" : "context",
        contextRevision: applied ? applied.revision : null
      });
    }
    return dispatch(model.planOpenResearchObject(Object.assign({}, ref, {
      source: typeof ref.source === "string" && ref.source ? ref.source : "shell.commands.openNetwork"
    })));
  }

  /** ref: { source, jobId, attempt?, artifactId? } — evidence browsing only. */
  function openEvidence(ref) {
    if (!ref || typeof ref !== "object") return result(false, { error: "ref must be an object" });
    var source = typeof ref.source === "string" && ref.source ? ref.source : "shell.commands.openEvidence";
    var patch = {};
    if (ref.jobId) patch.taskRef = { jobId: ref.jobId, attempt: typeof ref.attempt === "number" ? ref.attempt : null };
    var target = resolvePanel("taskRef", "research.evidence");
    navigate(target, target ? target.workspaceId : null);
    var applied = context && context.setFocus ? context.setFocus(patch, source) : null;
    var via = callInstance(target, "openEvidence", ref);
    return result(true, {
      targetInstanceId: target ? target.instanceId : null,
      workspace: target ? target.workspaceId : null,
      via: via ? "instance" : "context",
      contextRevision: applied ? applied.revision : null
    });
  }

  /** ref: { source, proposalId, revision? } — proposal/evidence browsing only. */
  function openProposal(ref) {
    if (!ref || typeof ref !== "object") return result(false, { error: "ref must be an object" });
    var source = typeof ref.source === "string" && ref.source ? ref.source : "shell.commands.openProposal";
    var patch = {};
    if (ref.proposalId) {
      patch.researchRef = { proposalId: ref.proposalId, revision: typeof ref.revision === "number" ? ref.revision : null };
    }
    var target = resolvePanel("researchRef", "research.summary");
    navigate(target, target ? target.workspaceId : null);
    var applied = context && context.setFocus ? context.setFocus(patch, source) : null;
    var via = callInstance(target, "openProposal", ref);
    return result(true, {
      targetInstanceId: target ? target.instanceId : null,
      workspace: target ? target.workspaceId : null,
      via: via ? "instance" : "context",
      contextRevision: applied ? applied.revision : null
    });
  }

  /** Explicit structure → configuration; never submits or replaces a draft implicitly. */
  function openConfiguration(ref) {
    if (!ref || typeof ref.kind !== "inline-xyz" || typeof ref.text !== "string" || !ref.text.trim()) {
      return result(false, { error: "configuration requires inline-xyz text" });
    }
    var source = typeof ref.source === "string" && ref.source ? ref.source : "shell.commands.openConfiguration";
    var model = navigation();
    if (model && typeof model.planOpenMode === "function") {
      var plan = model.planOpenMode("config", { source: source, patch: { structureRef: ref } });
      plan.method = "loadStructure";
      plan.ref = ref;
      return dispatch(plan);
    }
    var target = resolvePanel(null, "task.wizard");
    navigate(target, "config");
    var applied = context && context.setFocus ? context.setFocus({ structureRef: ref }, source) : null;
    var via = callInstance(target, "loadStructure", ref);
    return result(true, {
      targetInstanceId: target ? target.instanceId : null,
      workspace: target ? target.workspaceId : null,
      via: via ? "instance" : "context",
      contextRevision: applied ? applied.revision : null
    });
  }

  /** Existing-task edit → config mode; never creates a new task, never replaces the draft. */
  function openJobEdit(ref) {
    if (!ref || typeof ref !== "object" || typeof ref.jobId !== "string" || !ref.jobId) {
      return result(false, { error: "edit requires jobId" });
    }
    var taskRef = { jobId: ref.jobId, attempt: typeof ref.attempt === "number" ? ref.attempt : null };
    if (ref.workflow) taskRef.workflow = String(ref.workflow);
    var source = "shell.commands.openJobEdit";
    var model = navigation();
    if (model && typeof model.planOpenMode === "function") {
      var plan = model.planOpenMode("config", { source: source, patch: { taskRef: taskRef, editRef: taskRef } });
      plan.method = "openJobEdit";
      plan.ref = taskRef;
      return dispatch(plan);
    }
    var target = resolvePanel(null, "task.wizard");
    navigate(target, "config");
    var applied = context && context.setFocus ? context.setFocus({ taskRef: taskRef, editRef: taskRef }, source) : null;
    var via = callInstance(target, "openJobEdit", taskRef);
    return result(true, {
      targetInstanceId: target ? target.instanceId : null,
      workspace: target ? target.workspaceId : null,
      via: via ? "instance" : "context",
      contextRevision: applied ? applied.revision : null
    });
  }

  return {
    init: init,
    applyPlan: applyPlan,
    applyNavigationPlan: applyPlan,
    // ACP3 semantic entries
    goHome: goHome,
    startResearch: startResearch,
    openResearchObject: openResearchObject,
    openValidation: openValidation,
    openQuestionConfig: openQuestionConfig,
    returnToNetwork: returnToNetwork,
    switchSurface: switchSurface,
    openTools: openTools,
    openConfigMode: openConfigMode,
    // legacy adapters (kept resolvable)
    openStructure: openStructure,
    openConfiguration: openConfiguration,
    openJobEdit: openJobEdit,
    openTask: openTask,
    openNetwork: openNetwork,
    openEvidence: openEvidence,
    openProposal: openProposal
  };
})();
