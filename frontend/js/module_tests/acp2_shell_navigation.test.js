/*
 * ACP3 A-PR7+8 / UI-01 — shell navigation (three surfaces / two modes).
 *
 * Authority: docs/reference/next-change/ACP_Frontend_DSH_Pluginization_Plan_20261102.md
 *   §13.16.2  three surfaces, two modes, default navigation priority
 *   §13.16.9  shared navigation, return state, lifecycle
 *   §13.16.11 the UI-01 row
 *
 * Drives the REAL shell stack (i18n, context, registry, loader, commands,
 * layout-manager, recipes, research-navigation, preferences, topbar, bootstrap)
 * inside the vm harness with a hand-rolled DOM stub — no jsdom, no browser.
 *
 * Pinned contracts:
 *  1. every legacy recipe id still resolves and maps onto one of three surfaces;
 *     config/files are MODES, never a fourth primary tab;
 *  2. default navigation priority: deep link > project > Guide, and an empty
 *     project stays INSIDE Network (it never bounces back to Guide);
 *  3. a project switch asks dirty modules first; a cancelled answer keeps the
 *     page, the focus and the return context untouched;
 *  4. returnToNetwork restores the recorded UI snapshot and invents no fact;
 *  5. objectFocus/questionRef are published while the legacy fields stay readable
 *     (and `transition_state` is labelled "TS" without renaming the wire value);
 *  6. opening the config/tools modes never disposes the network or the viewer;
 *  7. a stale reply (older generation, other project, other source revision or
 *     other controller) is dropped;
 *  8. the surface nav is real buttons with aria state and keyboard traversal,
 *     and collapses to a compact selector under 850px (CSS contract only here —
 *     browser pixels are NOT_VERIFIED on this host).
 */
"use strict";

const fs = require("fs");
const path = require("path");

const FRONTEND = path.resolve(__dirname, "..", "..");
const NEXT_CSS = path.join(FRONTEND, "css", "shell", "next-layout.css");
const NEXT_HTML = path.join(FRONTEND, "next", "index.html");

const WORKSPACES = ["research", "drawing", "molecular", "config", "execution", "files"];

// ── minimal DOM stub (no jsdom, no network) ─────────────────────────────

function makeClassList() {
  const set = new Set();
  return {
    add(...names) { names.forEach((n) => set.add(n)); },
    remove(...names) { names.forEach((n) => set.delete(n)); },
    toggle(name, force) {
      const want = force === undefined ? !set.has(name) : !!force;
      if (want) set.add(name); else set.delete(name);
      return want;
    },
    contains(name) { return set.has(name); },
    _set: set,
  };
}

function matchesSelector(node, selector) {
  const s = String(selector).trim();
  let m = /^([A-Za-z0-9_-]+)$/.exec(s);
  if (m) return node.tagName === m[1].toUpperCase();
  m = /^\.([A-Za-z0-9_-]+)$/.exec(s);
  if (m) return node.classList.contains(m[1]);
  m = /^\[([A-Za-z0-9_-]+)\]$/.exec(s);
  if (m) return node.getAttribute(m[1]) !== null;
  m = /^\[([A-Za-z0-9_-]+)="([^"]*)"\]$/.exec(s);
  if (m) return node.getAttribute(m[1]) === m[2];
  m = /^\[([A-Za-z0-9_-]+)='([^']*)'\]$/.exec(s);
  if (m) return node.getAttribute(m[1]) === m[2];
  return false;
}

function queryDeep(node, selector, all) {
  const out = [];
  (function walk(current) {
    for (const child of current.children) {
      if (matchesSelector(child, selector)) {
        out.push(child);
        if (!all) return;
      }
      walk(child);
    }
  })(node);
  return all ? out : (out[0] || null);
}

function makeElement(doc, tag) {
  const node = {
    tagName: String(tag).toUpperCase(),
    ownerDocument: doc,
    parentNode: null,
    children: [],
    attrs: {},
    textContent: "",
    hidden: false,
    value: "",
    listeners: {},
    classList: makeClassList(),
    focus() { doc.activeElement = node; },
    blur() { if (doc.activeElement === node) doc.activeElement = null; },
    setAttribute(name, value) {
      node.attrs[name] = String(value);
      if (name === "class") {
        node.classList._set.clear();
        String(value).split(/\s+/).filter(Boolean).forEach((c) => node.classList._set.add(c));
      }
      if (name === "hidden") node.hidden = true;
      if (name === "id") doc._byId.set(String(value), node);
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(node.attrs, name) ? node.attrs[name] : null;
    },
    hasAttribute(name) { return node.getAttribute(name) !== null; },
    removeAttribute(name) {
      const had = name in node.attrs;
      delete node.attrs[name];
      if (name === "hidden") node.hidden = false;
      return had;
    },
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = node;
      node.children.push(child);
      doc._all.push(child);
      return child;
    },
    removeChild(child) {
      const idx = node.children.indexOf(child);
      if (idx >= 0) node.children.splice(idx, 1);
      child.parentNode = null;
      const allIdx = doc._all.indexOf(child);
      if (allIdx >= 0) doc._all.splice(allIdx, 1);
      return child;
    },
    addEventListener(type, handler) {
      (node.listeners[type] = node.listeners[type] || []).push(handler);
    },
    removeEventListener(type, handler) {
      const list = node.listeners[type] || [];
      const idx = list.indexOf(handler);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(type, event) {
      (node.listeners[type] || []).slice().forEach((h) => h(event || { type, target: node }));
    },
    click() { node.dispatch("click", { type: "click", target: node, preventDefault() {}, stopPropagation() {} }); },
    querySelector(selector) { return queryDeep(node, selector, false); },
    querySelectorAll(selector) { return queryDeep(node, selector, true); },
    get firstChild() { return node.children[0] || null; },
    get isConnected() { return true; },
  };
  Object.defineProperty(node, "className", {
    get() { return node.attrs.class || ""; },
    set(value) {
      node.attrs.class = String(value);
      node.classList._set.clear();
      String(value).split(/\s+/).filter(Boolean).forEach((name) => node.classList._set.add(name));
    },
  });
  return node;
}

function makeDocument() {
  const byId = new Map();
  const docListeners = {};
  const doc = {
    _all: [],
    _byId: byId,
    documentElement: { lang: "zh-CN" },
    title: "",
    activeElement: null,
    body: null,
    createElement(tag) { return makeElement(doc, tag); },
    createElementNS(namespace, tag) { return makeElement(doc, tag); },
    getElementById(id) { return byId.get(String(id)) || null; },
    querySelectorAll(selector) { return doc._all.filter((n) => matchesSelector(n, selector)); },
    querySelector(selector) { return doc._all.find((n) => matchesSelector(n, selector)) || null; },
    addEventListener(type, handler) { (docListeners[type] = docListeners[type] || []).push(handler); },
    removeEventListener(type, handler) {
      const list = docListeners[type] || [];
      const idx = list.indexOf(handler);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(event) {
      (docListeners[event && event.type] || []).slice().forEach((h) => h(event));
      return true;
    },
    createRange() { return { selectNodeContents() {} }; },
    _docListeners: docListeners,
  };
  doc.body = doc.createElement("body");
  return doc;
}

function el(doc, tag, attrs) {
  const node = doc.createElement(tag);
  Object.keys(attrs || {}).forEach((name) => node.setAttribute(name, attrs[name]));
  return node;
}

/** Mirrors frontend/next/index.html: guide + strip + surface nav + 6 workspaces. */
function buildShellDom(doc) {
  const shell = el(doc, "div", { class: "acp-shell", id: "acp-shell", "data-workspace": "research", "data-acp-ready": "false" });

  const skip = el(doc, "a", { class: "acp-skip-link", id: "acp-skip-link", href: "#acp-ws-research", "data-i18n": "shell.a11y.skip" });
  skip.textContent = "跳到工作区";
  shell.appendChild(skip);

  const topbar = el(doc, "header", { class: "acp-shell-topbar" });
  shell.appendChild(topbar);

  const langBtn = el(doc, "button", { id: "acp-lang-toggle", type: "button" });
  topbar.appendChild(langBtn);

  const projectBtn = el(doc, "button", { id: "acp-project-btn", type: "button" });
  topbar.appendChild(projectBtn);

  const surfaceNav = el(doc, "nav", { class: "acp-surface-nav", id: "acp-surface-nav", "aria-label": "研究界面" });
  topbar.appendChild(surfaceNav);

  const compact = el(doc, "div", { class: "acp-surface-compact", id: "acp-surface-compact" });
  const selectBtn = el(doc, "button", { id: "acp-surface-select-btn", type: "button", "aria-expanded": "false" });
  const currentName = el(doc, "strong", { id: "acp-surface-current-name" });
  const currentIcon = el(doc, "use", { id: "acp-surface-current-icon" });
  selectBtn.appendChild(currentName);
  selectBtn.appendChild(currentIcon);
  compact.appendChild(selectBtn);
  const surfaceMenu = el(doc, "div", { class: "acp-surface-menu", id: "acp-surface-menu", role: "menu" });
  surfaceMenu.hidden = true;
  compact.appendChild(surfaceMenu);
  topbar.appendChild(compact);

  const viewBtn = el(doc, "button", { id: "acp-view-menu-btn", type: "button", "aria-expanded": "false" });
  topbar.appendChild(viewBtn);
  const viewMenu = el(doc, "div", { id: "acp-view-menu", role: "menu" });
  viewMenu.hidden = true;
  topbar.appendChild(viewMenu);
  const tabs = {};
  WORKSPACES.forEach((ws, index) => {
    const tab = el(doc, "button", { id: "acp-tab-" + ws, role: "menuitemradio", "data-workspace-id": ws, "aria-checked": index === 0 ? "true" : "false" });
    tab.textContent = ws;
    viewMenu.appendChild(tab);
    tabs[ws] = tab;
  });

  const settingsBtn = el(doc, "button", { id: "acp-settings-btn", type: "button", "aria-expanded": "false" });
  topbar.appendChild(settingsBtn);
  const settingsMenu = el(doc, "div", { id: "acp-settings-menu", role: "menu" });
  settingsMenu.hidden = true;
  topbar.appendChild(settingsMenu);

  const chip = el(doc, "div", { id: "acp-focus-chip", role: "status", "data-empty": "true" });
  topbar.appendChild(chip);

  const body = el(doc, "div", { class: "acp-next-body", id: "acp-next-body" });
  shell.appendChild(body);

  const main = el(doc, "main", { class: "acp-shell-main", id: "acp-shell-main", "data-acp-landmark": "workspace-area" });
  body.appendChild(main);

  const guide = el(doc, "section", { class: "acp-guide", id: "acp-guide", role: "region" });
  guide.hidden = true;
  const guideCard = el(doc, "div", { class: "acp-guide-card" });
  const guideLead = el(doc, "p", { class: "acp-guide-lead", "data-i18n": "shell.guide.lead" });
  guideLead.textContent = "从空白计算工作区开始，或载入已有的分子反应网络";
  guideCard.appendChild(guideLead);
  const drawBtn = el(doc, "button", { class: "acp-guide-entry", id: "acp-guide-draw", type: "button", disabled: "disabled" });
  const drawNote = el(doc, "small", { id: "acp-guide-draw-note" });
  drawNote.textContent = "绘图器尚未接入，可先导入结构";
  drawBtn.appendChild(drawNote);
  guideCard.appendChild(drawBtn);
  const importBtn = el(doc, "button", { class: "acp-guide-entry", id: "acp-guide-import", type: "button" });
  guideCard.appendChild(importBtn);
  const continueBtn = el(doc, "button", { class: "acp-guide-entry", id: "acp-guide-continue", type: "button" });
  guideCard.appendChild(continueBtn);
  guide.appendChild(guideCard);
  main.appendChild(guide);

  const strip = el(doc, "div", { class: "acp-context-strip", id: "acp-context-strip", role: "note" });
  strip.hidden = true;
  main.appendChild(strip);

  const sections = {};
  const slots = {};
  WORKSPACES.forEach((ws, index) => {
    const section = el(doc, "section", { class: "acp-workspace", id: "acp-ws-" + ws, role: "region", "data-workspace-id": ws, "data-acp-landmark": "workspace", tabindex: "0" });
    if (index > 0) section.hidden = true;
    main.appendChild(section);
    sections[ws] = section;
    slots[ws] = {};
    ["main", "side", "bottom"].forEach((slotName) => {
      const slot = el(doc, "div", { class: "acp-slot", "data-slot": slotName, id: "acp-slot-" + ws + "-" + slotName });
      section.appendChild(slot);
      slots[ws][slotName] = slot;
    });
  });

  const fatal = el(doc, "div", { id: "acp-shell-fatal" });
  fatal.hidden = true;
  shell.appendChild(fatal);

  return { shell, topbar, skip, main, guide, guideLead, drawBtn, importBtn, continueBtn, strip, sections, slots, tabs, fatal, projectBtn, surfaceNav, selectBtn, surfaceMenu, currentName, currentIcon };
}

// ── harness ────────────────────────────────────────────────────────────

const SHELL_SCRIPTS = [
  "js/shell/i18n.js",
  "js/shell/workspace-context.js",
  "js/shell/module-registry.js",
  "js/shell/module-loader.js",
  "js/shell/commands.js",
  "js/shell/layout-manager.js",
  "js/shell/recipes.js",
  "js/shell/research-navigation.js",
  "js/shell/layout-preferences.js",
  "js/shell/topbar.js",
  "js/shell/bootstrap.js",
];

async function flush(rounds) {
  for (let i = 0; i < (rounds || 6); i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function keyEvent(key, extra) {
  const event = {
    type: "keydown",
    key,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this.propagationStopped = true; },
  };
  Object.assign(event, extra || {});
  return event;
}

module.exports.register = async function (h) {
  const { test, assert, assertEq, loadScript, makeSandbox } = h;

  function setup(options) {
    options = options || {};
    const doc = makeDocument();
    const dom = buildShellDom(doc);
    const storage = {};
    const sandbox = makeSandbox({
      history: options.history,
      addEventListener: options.addEventListener,
      document: doc,
      localStorage: {
        getItem(k) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null; },
        setItem(k, v) { storage[k] = String(v); },
        removeItem(k) { delete storage[k]; },
      },
      location: { search: options.search || "" },
      CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = (init && init.detail) || {}; },
      navigator: { clipboard: null },
      fetch: function () { throw new Error("fetch is forbidden in shell navigation"); },
    });
    sandbox.ACPNextModules = {};
    SHELL_SCRIPTS.forEach((rel) => loadScript(rel, sandbox));
    const A = sandbox.window.ACPShell;
    if (options.projectId) A.context.setFocus({ projectId: options.projectId }, "test:seed");
    if (typeof options.register === "function") options.register(A);
    const booted = A.bootstrap.boot();
    return { sandbox, doc, dom, storage, A, booted };
  }

  /** Recording module stub registered under a recipe's module id. */
  function registerStub(A, moduleId, log, opts) {
    opts = opts || {};
    const res = A.registry.register(
      { id: moduleId, interfaceVersion: 1, version: "0.1.0", provides: opts.provides || [], binds: opts.binds || [] },
      function (host) {
        const entry = { module: moduleId, instanceId: host && host.instanceId, calls: [], snapshots: [] };
        log.push(entry);
        return {
          mount() { entry.calls.push("mount"); },
          updateContext(snapshot) { entry.snapshots.push(snapshot || {}); entry.calls.push("updateContext"); },
          suspend() { entry.calls.push("suspend"); },
          resume() { entry.calls.push("resume"); },
          dispose() { entry.calls.push("dispose"); },
          openTask(ref) { entry.calls.push("openTask:" + (ref && ref.jobId)); },
          openNetwork(ref) { entry.calls.push("openNetwork:" + (ref && ref.nodeId)); },
          loadStructure(ref) { entry.calls.push("loadStructure"); },
          countOf(name) { return entry.calls.filter((c) => c === name).length; },
        };
      }
    );
    assertEq(res.ok, true, "stub register failed: " + JSON.stringify(res));
    return log[log.length - 1];
  }

  function recordCore(A, log) {
    registerStub(A, "reaction-network", log, { provides: ["network.read"], binds: ["networkNodeId"] });
    registerStub(A, "molecule-viewer", log, { provides: ["viewer"], binds: ["structureRef"] });
    registerStub(A, "energy-profile", log, { provides: ["energy.profile"], binds: ["taskRef"] });
    registerStub(A, "config-workspace", log, { provides: ["task.wizard"] });
    registerStub(A, "files-workspace", log, { provides: ["project.files"], binds: ["projectId"] });
  }

  function callsOf(log, moduleId) {
    return log.filter((entry) => entry.module === moduleId).reduce((all, entry) => all.concat(entry.calls), []);
  }

  // ── 1. recipe → surface mapping ──────────────────────────────────────

  await test("acp2_shell_navigation: every legacy recipe id still resolves onto a surface", async () => {
    const sandbox = makeSandbox();
    loadScript("js/shell/recipes.js", sandbox);
    const recipes = sandbox.window.ACPShell.recipes;

    // No route id was deleted: the six recipes still exist, in order.
    assertEq(recipes.list(), ["research", "drawing", "molecular", "config", "execution", "files"]);
    // Exactly three primary surfaces, in navigation order.
    assertEq(recipes.surfaces().map((s) => s.id), ["research-canvas", "chemical-network"]);

    const map = {};
    recipes.routes().forEach((route) => {
      const surface = recipes.surfaceForRoute(route);
      map[route] = { surface: surface ? surface.id : null, mode: recipes.modeForRoute(route) };
    });
    assertEq(map, {
      drawing: { surface: "research-canvas", mode: "normal" },
      research: { surface: "chemical-network", mode: "normal" },
      execution: { surface: "validation", mode: "normal" },
      // `molecular` is a documented COMPAT ALIAS of Validation — not a 4th surface.
      molecular: { surface: "validation", mode: "normal" },
      // config/files are MODES, never primary tabs.
      config: { surface: null, mode: "config" },
      files: { surface: null, mode: "tools" },
    });
    assertEq(recipes.routeForSurface("validation"), "execution");
    assertEq(recipes.routeForSurface("research-canvas"), "drawing");
    assertEq(recipes.resolveTarget("molecular").route, "molecular", "the legacy route id itself stays usable");
    assertEq(recipes.resolveTarget("config").kind, "mode");
    assertEq(recipes.resolveTarget("nope"), null, "an unknown id is rejected, never guessed");

    // A restored presentation value is a ROUTE, normalized to a surface/mode
    // pair; the Guide is derived at boot and never persisted.
    loadScript("js/shell/layout-preferences.js", sandbox);
    const prefs = sandbox.window.ACPShell.preferences;
    assertEq(prefs.restoreTarget(), { route: "research", surface: "chemical-network", mode: "normal", primarySurface: "chemical-network", guide: false });
    prefs.setActive("molecular");
    assertEq(prefs.restoreTarget(), { route: "molecular", surface: "validation", mode: "normal", primarySurface: "validation", guide: false }, "a legacy route restores through its surface");
    prefs.setActive("config");
    assertEq(prefs.restoreTarget(), { route: "config", surface: null, mode: "config", primarySurface: "chemical-network", guide: false }, "a restored mode is not the primary surface");
    prefs.setActive("files");
    assertEq(prefs.restoreTarget().mode, "tools");

    // The same mapping drives the live commands (one dispatcher).
    const ctx = setup({ projectId: "p-map", register: (A) => recordCore(A, []) });
    const A = ctx.A;
    assertEq(A.commands.switchSurface("molecular").surface, "chemical-network");
    assertEq(A.layout.getCurrentWorkspace(), "research", "unbound legacy viewer returns to network");
    assertEq(A.commands.switchSurface("drawing").surface, "research-canvas");
    assertEq(A.layout.getCurrentWorkspace(), "drawing");
    assertEq(A.commands.switchSurface("research").surface, "chemical-network");
    assertEq(A.layout.getCurrentWorkspace(), "research");

    const config = A.commands.openQuestionConfig({ questionRef: { questionId: "q-1", revision: 2 } });
    assertEq(config.ok, true, JSON.stringify(config));
    assertEq(config.mode, "config");
    assertEq(A.layout.getCurrentWorkspace(), "config");
    assertEq(A.researchNavigation.getState().mode, "config");
    assertEq(A.researchNavigation.getState().config.open, true);
    assertEq(A.researchNavigation.getState().primaryView, "chemical-network", "a mode does not replace the primary surface");

    const tools = A.commands.openTools({ terminalOpen: true });
    assertEq(tools.mode, "tools");
    assertEq(A.layout.getCurrentWorkspace(), "files");
    assertEq(A.researchNavigation.getState().tools.filesOpen, true);
    assertEq(A.researchNavigation.getState().tools.terminalOpen, true);
  });

  // ── 2. default navigation priority (§13.16.2) ───────────────────────

  await test("acp2_shell_navigation: deep link beats project beats Guide; empty project stays in Network", async () => {
    // (b) no project + no deep link → Guide.
    const guideRun = setup({ search: "" });
    await flush();
    const G = guideRun.A;
    assertEq(G.bootstrap.startupPlan().rule, "guide", "landing plan is the Guide entry state");
    assertEq(G.researchNavigation.isGuide(), true);
    assertEq(guideRun.dom.shell.getAttribute("data-guide"), "true");
    assertEq(guideRun.dom.guide.hidden, false, "the Guide is a real visible shell state");
    assertEq(G.layout.getCurrentWorkspace(), "research", "no forced route switch — the workspaces stay mounted");
    // Honest copy + real entry points, no fake canvas.
    assert(guideRun.dom.guideLead.textContent.includes("从空白计算工作区开始"), "guide lead copy");
    assertEq(guideRun.dom.drawBtn.getAttribute("disabled"), "disabled", "the draw entry is disabled while the editor is absent");
    assert(guideRun.dom.drawBtn.children[0].textContent.includes("绘图器尚未接入"), "the unavailable reason is stated");
    assertEq(guideRun.dom.importBtn.getAttribute("disabled"), null, "import is a real, usable entry");

    // (a) a valid deep link beats the selected project.
    const linkRun = setup({ search: "?job=job-deep-1&attempt=2", projectId: "p-selected" });
    await flush();
    const L = linkRun.A;
    const plan = L.bootstrap.startupPlan();
    assertEq(plan.rule, "deep-link", JSON.stringify(plan.rule));
    assertEq(L.layout.getCurrentWorkspace(), "execution", "the task deep link opens Validation");
    assertEq(L.context.getSnapshot().taskRef.jobId, "job-deep-1");
    assertEq(L.context.getSnapshot().taskRef.attempt, 2);
    assertEq(L.researchNavigation.isGuide(), false, "a deep link never lands on the Guide");

    // (c) a project is the study home: Network, even when it holds no objects.
    const projectRun = setup({ projectId: "p-home" });
    await flush();
    const P = projectRun.A;
    assertEq(P.bootstrap.startupPlan().rule, "project");
    assertEq(P.layout.getCurrentWorkspace(), "research", "a project always lands on Network");
    assertEq(P.researchNavigation.isGuide(), false, "an empty project does not bounce back to Guide");
    assertEq(P.researchNavigation.getState().primaryView, "chemical-network");
    // The empty-project affordance lives INSIDE Network (shell strip), and it
    // never claims the project is empty — that fact belongs to the network view.
    assertEq(projectRun.dom.strip.hidden, false);
    assertEq(projectRun.dom.strip.getAttribute("data-strip-kind"), "first-object");
    const stripText = projectRun.dom.strip.children[1].textContent;
    assertEq(stripText, "绘制/导入第一项研究对象");
    assert(projectRun.dom.strip.children[0].textContent.indexOf("该项目暂无结构") === -1, "the shell never claims project emptiness");

    // Selecting a project later leaves the Guide and lands on Network.
    const later = setup({});
    await flush();
    const N = later.A;
    assertEq(N.researchNavigation.isGuide(), true);
    N.context.setFocus({ projectId: "p-later" }, "project-switcher");
    await flush();
    assertEq(N.researchNavigation.isGuide(), false, "a selected project ends the Guide state");
    assertEq(later.dom.shell.getAttribute("data-guide"), "false");
    assertEq(N.researchNavigation.currentRoute(), "research");
  });

  await test("acp2_shell_navigation: a task deep link without a chemical object says 未关联研究对象", async () => {
    const run = setup({ search: "?job=job-no-object" });
    await flush();
    const A = run.A;
    const snap = A.context.getSnapshot();
    assertEq(snap.objectFocus, null, "the shell never guesses a species from a task id/name");
    assertEq(snap.structureRef, null);
    assertEq(A.researchNavigation.getNotice().key, "shell.validation.unlinked_object");
    assertEq(run.dom.strip.getAttribute("data-strip-kind"), "notice");
    assert(run.dom.strip.children[0].textContent.includes("未关联研究对象"));
    assert(run.dom.strip.children[0].textContent.includes("不按任务名推断物种"));

    // An explicit object in the link IS published (and then the note is gone).
    const linked = setup({ search: "?job=job-linked&object=transition_state:ts-1&revision=4" });
    await flush();
    const B = linked.A;
    const focused = B.context.getSnapshot();
    assertEq(focused.objectFocus, { kind: "transition_state", id: "ts-1", revision: 4 });
    assertEq(B.researchNavigation.getNotice(), null, "an associated object clears the unlinked note");
    assertEq(linked.dom.strip.hidden, true);
  });

  // ── 3. project switch: dirty first, then cross-project cleanup ──────

  await test("acp2_shell_navigation: project switch asks dirty modules first and a cancel keeps the page", async () => {
    const run = setup({ projectId: "p-a", register: (A) => recordCore(A, []) });
    await flush();
    const A = run.A;
    A.commands.openValidation({ jobId: "job-a", nodeId: "node-1" });
    await flush();
    const before = A.researchNavigation.getState();
    assert(before.returnToken, "opening validation recorded a return token");
    assertEq(A.layout.getCurrentWorkspace(), "execution");

    const seen = [];
    let answer = "cancel";
    A.researchNavigation.registerDirtyProvider({
      id: "structure-import",
      dirty: () => true,
      decide: () => { seen.push("decide"); return answer; },
      flush: (decision) => { seen.push("flush:" + decision); },
    });

    const cancelled = A.researchNavigation.requestProjectSwitch("p-b", { source: "test" });
    assertEq(cancelled.ok, false);
    assertEq(cancelled.cancelled, true);
    assertEq(seen, ["decide"], "the module was asked and was NOT flushed on a cancel");
    assertEq(A.context.getSnapshot().projectId, "p-a", "a cancelled decision changes no context");
    assertEq(A.layout.getCurrentWorkspace(), "execution", "a cancelled decision changes no page");
    assertEq(A.researchNavigation.getState().returnToken, before.returnToken, "the return context survives a cancel");
    assertEq(A.researchNavigation.getGeneration(), before.generation, "no generation bump on a cancel");

    // Dirty providers that THROW fail closed (never a silent discard).
    const throwing = setup({ projectId: "p-a" });
    await flush();
    throwing.A.researchNavigation.registerDirtyProvider({ id: "broken", dirty: () => { throw new Error("boom"); } });
    assertEq(throwing.A.researchNavigation.requestProjectSwitch("p-b").ok, false);
    assertEq(throwing.A.context.getSnapshot().projectId, "p-a");

    // Explicit decisions flush and then clear every cross-project object.
    answer = "keep-draft";
    seen.length = 0;
    A.context.setFocus({ taskRef: { jobId: "job-a", attempt: 1 }, structureRef: { structureId: "s-1" }, objectFocus: { kind: "species", id: "sp-1", revision: 1 }, networkNodeId: "node-1", questionRef: { questionId: "q-1" } }, "test");
    A.commands.openQuestionConfig({ questionRef: { questionId: "q-1" } });
    await flush();
    assertEq(A.researchNavigation.getState().config.open, true);
    seen.length = 0;
    const switched = A.researchNavigation.requestProjectSwitch("p-b", { source: "test" });
    assertEq(switched.ok, true, JSON.stringify(switched));
    assertEq(switched.changed, true);
    assertEq(seen, ["decide", "flush:keep-draft"], "the module was asked once and its decision applied once");
    assertEq(A.layout.getCurrentWorkspace(), "research", "the new project's home is its Network");
    const after = A.context.getSnapshot();
    assertEq(after.projectId, "p-b");
    assertEq(after.taskRef, null, "cross-project task cleared");
    assertEq(after.structureRef, null, "cross-project structure cleared");
    assertEq(after.objectFocus, null, "cross-project object focus cleared");
    assertEq(after.networkNodeId, null);
    assertEq(after.questionRef, null);
    const nav = A.researchNavigation.getState();
    assertEq(nav.returnToken, null, "return context cleared on a project switch");
    assertEq(nav.mode, "normal", "the project-scoped config drawer was closed");
    assertEq(nav.config.open, false);
    assertEq(nav.config.questionRef, null);
    assert(nav.generation > before.generation, "the generation fence advanced");
    assertEq(A.researchNavigation.pendingRequests(), 0, "in-flight requests were cancelled");
  });

  // ── 4. return state ─────────────────────────────────────────────────

  await test("acp2_shell_navigation: returnToNetwork restores the recorded UI snapshot only", async () => {
    const run = setup({ projectId: "p-return", register: (A) => recordCore(A, []) });
    await flush();
    const A = run.A;
    A.context.setFocus({ objectFocus: { kind: "species", id: "sp-9", revision: 2 }, networkNodeId: "sp-9" }, "test");
    const res = A.commands.openValidation({
      jobId: "job-9",
      returnSnapshot: {
        pan: { x: 12, y: 34 },
        zoom: 1.4,
        filters: { text: "cat" },
        expanded: ["sp-1"],
        inspector: { kind: "node", id: "sp-9" },
        resultTab: "frames",
        resultFrame: 3,
        drafts: [{ key: "draft-1" }],
        // Everything below must be dropped by the allowlist.
        ir: { schema: "acp3.chemical.ir.v1" },
        geometry: "1\nH\nH 0 0 0",
        credential: "secret",
        apiKey: "k",
        jobState: "RUNNING",
      },
    });
    assertEq(res.ok, true, JSON.stringify(res));
    const token = A.researchNavigation.getState().returnToken;
    assert(token, "leaving the network recorded a return token");
    const recorded = A.researchNavigation.peekReturn(token);
    assertEq(Object.keys(recorded).sort(), ["drafts", "expanded", "filters", "focusId", "focusKind", "inspector", "note", "pan", "resultFrame", "resultTab", "route", "surface", "zoom"].sort());    assertEq(recorded.pan, { x: 12, y: 34 });
    assertEq(recorded.zoom, 1.4);
    assertEq(recorded.resultFrame, 3);
    assertEq(recorded.focusKind, "species", "the recorded focus comes from the context, not a guess");
    assertEq(recorded.ir, undefined, "an IR is never part of a UI return snapshot");
    assertEq(recorded.geometry, undefined, "geometry is never part of a UI return snapshot");
    assertEq(recorded.credential, undefined);
    assertEq(recorded.apiKey, undefined);
    assertEq(recorded.jobState, undefined, "an execution fact is never part of a UI return snapshot");

    const back = A.commands.returnToNetwork({ source: "test" });
    assertEq(back.ok, true, JSON.stringify(back));
    assertEq(A.layout.getCurrentWorkspace(), "research", "returned to the Network");
    assertEq(A.researchNavigation.getState().returnToken, null, "the token is one-shot");
    assertEq(back.restored.pan, { x: 12, y: 34 });
    assertEq(back.restored.inspector, { kind: "node", id: "sp-9" });
    // Never invents a fact: the focus is exactly what the context still holds.
    assertEq(A.context.getSnapshot().objectFocus, { kind: "species", id: "sp-9", revision: 2 });
    assertEq(back.restored.unlinked, undefined);

    const again = A.commands.returnToNetwork({ source: "test" });
    assertEq(again.ok, true);
    assertEq(again.restored, null, "a second return has nothing recorded and invents nothing");
  });

  // ── 5. objectFocus / questionRef published; legacy fields readable ──

  await test("acp2_shell_navigation: objectFocus and questionRef publish alongside the legacy fields", async () => {
    const sandbox = makeSandbox();
    loadScript("js/shell/workspace-context.js", sandbox);
    const ctx = sandbox.window.ACPShell.context;

    const snap = ctx.setFocus({
      objectFocus: { kind: "transition_state", id: "ts-1", revision: 3 },
      networkNodeId: "ts-1",
      questionRef: { questionId: "q-7", revision: 1 },
      taskRef: { jobId: "job-1", attempt: 1 },
      structureRef: { structureId: "s-1" },
    }, "test");
    assertEq(snap.objectFocus, { kind: "transition_state", id: "ts-1", revision: 3 });
    assertEq(snap.questionRef, { questionId: "q-7", revision: 1 });
    // Compatibility reads stay untouched for the legacy panels.
    assertEq(snap.networkNodeId, "ts-1");
    assertEq(snap.taskRef.jobId, "job-1");
    assertEq(snap.structureRef.structureId, "s-1");
    // A clone, like taskRef: mutating it cannot reach the store.
    snap.objectFocus.id = "mutated";
    assertEq(ctx.getSnapshot().objectFocus.id, "ts-1", "objectFocus handed out is a clone");

    // Wire name vs UI label: `transition_state` is stored, "TS" is only a label.
    assertEq(ctx.objectFocusLabel("transition_state"), "TS");
    assertEq(ctx.isObjectFocusKind("transition_state"), true);
    assertEq(ctx.isObjectFocusKind("ts"), false, "the discussed name `ts` is never a stored kind");
    assertEq(snap.objectFocus.kind, "transition_state", "the wire name is what the store keeps");

    // A project switch clears both new fields with the legacy ones.
    const moved = ctx.setFocus({ projectId: "p-2" }, "project-switcher");
    assertEq(moved.objectFocus, null, "objectFocus is project-scoped");
    assertEq(moved.questionRef, null, "questionRef is project-scoped");
    assertEq(moved.networkNodeId, null);
    assertEq(moved.taskRef, null);

    // The commands publish objectFocus/questionRef through one context write.
    const run = setup({ projectId: "p-obj", register: (A) => recordCore(A, []) });
    await flush();
    const A = run.A;
    const opened = A.commands.openResearchObject({ nodeId: "sp-3", objectKind: "species", objectId: "sp-3", revision: 5 });
    assertEq(opened.ok, true, JSON.stringify(opened));
    assertEq(A.context.getSnapshot().objectFocus, { kind: "species", id: "sp-3", revision: 5 });
    assertEq(A.context.getSnapshot().networkNodeId, "sp-3", "the legacy network field stays readable for old panels");
    const config = A.commands.openQuestionConfig({ questionRef: { questionId: "q-9", revision: 2 }, objectKind: "species", objectId: "sp-3" });
    assertEq(config.ok, true);
    assertEq(A.context.getSnapshot().questionRef, { questionId: "q-9", revision: 2 });
    assertEq(A.researchNavigation.getState().config.questionRef, { questionId: "q-9", revision: 2 });
    assertEq(A.context.getSnapshot().objectFocus, { kind: "species", id: "sp-3", revision: null }, "the focus survives a mode change");
  });

  // ── 6. mode opening never disposes the underlying surfaces ──────────

  await test("acp2_shell_navigation: config and tools modes suspend, never dispose, the network and viewer", async () => {
    const log = [];
    const run = setup({ projectId: "p-modes", register: (A) => recordCore(A, log) });
    await flush();
    const A = run.A;
    assertEq(A.layout.getCurrentWorkspace(), "research");

    A.commands.openStructure({ structureId: "s-mode" });
    await flush();
    const viewer = A.layout.getPanel("shared-viewer");
    assert(viewer && viewer.instance, "the single viewer is mounted in Validation");
    const networkCallsBefore = callsOf(log, "reaction-network").slice();
    const viewerDisposeBefore = callsOf(log, "molecule-viewer").filter((c) => c === "dispose").length;

    // Config mode: the network is suspended, the viewer keeps its instance.
    A.commands.openQuestionConfig({ questionRef: { questionId: "q-mode" } });
    await flush();
    assertEq(A.layout.getCurrentWorkspace(), "config");
    assert(callsOf(log, "reaction-network").includes("suspend"), "the hidden network is suspended");
    assertEq(callsOf(log, "reaction-network").filter((c) => c === "dispose").length, 0, "the network is never disposed by a mode");
    assertEq(callsOf(log, "molecule-viewer").filter((c) => c === "dispose").length, viewerDisposeBefore, "the viewer is never disposed by a mode");
    assert(A.layout.getPanel("shared-viewer") && A.layout.getPanel("shared-viewer").instance === viewer.instance, "the same viewer instance survives");
    assert(callsOf(log, "reaction-network").length > networkCallsBefore.length);

    // Tools mode with a terminal: still no dispose of the viewer, and both
    // states coexist (config draft ≠ terminal session, §13.16.3).
    A.commands.openTools({ terminalOpen: true });
    await flush();
    assertEq(A.layout.getCurrentWorkspace(), "files");
    assertEq(A.researchNavigation.getState().tools.terminalOpen, true);
    assert(callsOf(log, "molecule-viewer").some((c) => c === "suspend"), "the viewer is suspended, not disposed");
    assertEq(callsOf(log, "molecule-viewer").filter((c) => c === "dispose").length, viewerDisposeBefore);
    assert(A.layout.getPanel("shared-viewer"), "the viewer panel record still exists");

    // Returning restores the network; nothing was rebuilt from scratch.
    A.commands.returnToNetwork({});
    await flush();
    assertEq(A.layout.getCurrentWorkspace(), "research");
    assert(callsOf(log, "reaction-network").includes("resume"), "the network resumes with its own view snapshot");
    assertEq(callsOf(log, "reaction-network").filter((c) => c === "dispose").length, 0);
  });

  // ── 7. stale replies are dropped ────────────────────────────────────

  await test("acp2_shell_navigation: a stale reply (generation / project / source / controller) is dropped", async () => {
    const run = setup({ projectId: "p-stale" });
    await flush();
    const A = run.A;
    const nav = A.researchNavigation;

    // Current reply → applied.
    let applied = 0;
    const fresh = nav.beginRequest({ kind: "graph" });
    assertEq(nav.isCurrent(fresh), true);
    assertEq(nav.applyIfCurrent(fresh, () => { applied += 1; }), true);
    assertEq(applied, 1);

    // Same ticket replayed → dropped (one shot).
    assertEq(nav.applyIfCurrent(fresh, () => { applied += 1; }), false);
    assertEq(applied, 1);

    // Older generation (an explicit invalidate) → dropped.
    const old = nav.beginRequest({ kind: "graph" });
    nav.invalidate("controller-switch");
    let late = 0;
    assertEq(nav.applyIfCurrent(old, () => { late += 1; }), false);
    assertEq(late, 0);
    assertEq(nav.getGeneration(), old.generation + 1);

    // Different project → dropped even when the transport could not cancel.
    const forProjectA = nav.beginRequest({ kind: "graph" });
    A.context.setFocus({ projectId: "p-other" }, "project-switcher");
    assertEq(nav.applyIfCurrent(forProjectA, () => { late += 1; }), false);
    assertEq(late, 0);

    // Changed source revision (structure edited/moved under the request).
    nav.noteSourceRevision("structure:s-1", 4);
    const forSource = nav.beginRequest({ kind: "depiction", sourceKey: "structure:s-1" });
    nav.noteSourceRevision("structure:s-1", 5);
    assertEq(nav.applyIfCurrent(forSource, () => { late += 1; }), false);
    assertEq(late, 0);

    // Controller change invalidates everything in flight.
    const forController = nav.beginRequest({ kind: "graph" });
    nav.setController("controller-b");
    assertEq(nav.applyIfCurrent(forController, () => { late += 1; }), false);
    assertEq(late, 0);

    // A cancellable request is aborted and then dropped.
    const controllerObj = { aborted: false, abort() { this.aborted = true; } };
    const cancellable = nav.beginRequest({ kind: "depiction", abort: controllerObj });
    assertEq(nav.pendingRequests(), 1);
    const cancelResult = nav.cancelAll("project-switch");
    assertEq(cancelResult.cancelled, 1);
    assertEq(controllerObj.aborted, true);
    assertEq(nav.applyIfCurrent(cancellable, () => { late += 1; }), false);
    assertEq(nav.pendingRequests(), 0);
  });

  // ── 8. nav markup: keyboard + aria + responsive contract ────────────

  await test("acp2_shell_navigation: surface nav is real buttons with aria state and keyboard traversal", async () => {
    const run = setup({ projectId: "p-nav", register: (A) => recordCore(A, []) });
    await flush();
    const A = run.A;
    const navEl = run.dom.surfaceNav;

    assertEq(A.topbar._surfaces(), ["research-canvas", "chemical-network"]);
    assertEq(navEl.children.length, 2, "three surface buttons, no fourth tab");
    navEl.children.forEach((button) => {
      assertEq(button.tagName, "BUTTON", "a real <button>, never a clickable div");
      assertEq(button.getAttribute("type"), "button");
      assert(button.getAttribute("data-surface-id"), "each button carries its surface id");
      assert(String(button.children[1].textContent).length > 0, "each button has a visible label");
    });
    assertEq(navEl.children.map((b) => b.getAttribute("data-surface-id")), ["research-canvas", "chemical-network"]);
    assertEq(navEl.children[1].getAttribute("aria-current"), "page", "the project's Network home is current");
    assertEq(navEl.children[0].getAttribute("aria-current"), "false");
    assertEq(navEl.children[1].getAttribute("aria-pressed"), "true");
    assertEq(navEl.getAttribute("aria-label"), "研究界面", "the strip has an accessible name");

    // Arrow traversal moves focus only; Enter/Space (native click) navigates.
    navEl.children[1].focus();
    const right = keyEvent("ArrowRight");
    navEl.dispatch("keydown", right);
    assertEq(right.defaultPrevented, true);
    assert(run.doc.activeElement === navEl.children[0], "ArrowRight moves focus to the next surface");
    assertEq(A.layout.getCurrentWorkspace(), "research", "arrow traversal does not navigate by itself");
    const home = keyEvent("Home");
    navEl.dispatch("keydown", home);
    assert(run.doc.activeElement === navEl.children[0], "Home moves focus to the first surface");

    // Clicking a surface goes through the one dispatcher.
    navEl.children[0].click(); await flush();
    assertEq(A.layout.getCurrentWorkspace(), "drawing");
    assertEq(navEl.children[0].getAttribute("aria-current"), "page");
    A.commands.openQuestionConfig({}); await flush();
    assertEq(navEl.children[0].getAttribute("aria-current"), "page");

    // Compact selector <850px: same three surfaces, keyboard reachable.
    const compact = run.dom;
    assertEq(compact.surfaceMenu.hidden, true);
    compact.selectBtn.click();
    assertEq(compact.surfaceMenu.hidden, false);
    assertEq(compact.selectBtn.getAttribute("aria-expanded"), "true");
    const items = compact.surfaceMenu.children;
    assertEq(items.length, 2, "the compact selector offers the same three surfaces");
    items.forEach((item) => {
      assertEq(item.getAttribute("role"), "menuitemradio");
      assert(item.getAttribute("aria-checked") === "true" || item.getAttribute("aria-checked") === "false");
    });
    run.doc.activeElement = null;
    const down = keyEvent("ArrowDown");
    compact.surfaceMenu.dispatch("keydown", down);
    assertEq(down.defaultPrevented, true);
    assert(run.doc.activeElement && items.indexOf(run.doc.activeElement) === 0, "ArrowDown enters the compact menu");
    const escape = keyEvent("Escape");
    compact.surfaceMenu.dispatch("keydown", escape);
    assertEq(compact.surfaceMenu.hidden, true);
    assertEq(compact.selectBtn.getAttribute("aria-expanded"), "false");
    assert(run.doc.activeElement === compact.selectBtn, "Escape restores focus to the compact trigger");

    // The guide state clears the highlight instead of keeping a stale surface.
    const guideRun = setup({});
    await flush();
    assertEq(guideRun.dom.surfaceNav.children[0].getAttribute("aria-current"), "false");
    assertEq(guideRun.dom.surfaceNav.children[1].getAttribute("aria-current"), "false");
    assertEq(guideRun.dom.surfaceNav.children.length, 2);
  });

  await test("acp2_shell_navigation: shipped markup + CSS carry the three-surface contract", async () => {
    const html = fs.readFileSync(NEXT_HTML, "utf8");
    assert(html.includes('id="acp-surface-nav"'), "the surface strip container ships");
    assert(html.includes('id="acp-surface-select-btn"') && html.includes('id="acp-surface-menu"'), "the compact selector ships");
    assert(html.includes('id="acp-guide"') && html.includes('id="acp-guide-new"') && html.includes('id="acp-guide-continue"'));
    assert(!html.includes('id="acp-guide-draw"'), "drawing belongs inside the project");
    assert(html.includes('id="acp-context-strip"'), "the context strip ships");
    // Script order: the navigation model loads after the surface table and before
    // the chrome/bootstrap that consume it.
    const recipes = html.indexOf("/js/shell/recipes.js");
    const navigation = html.indexOf("/js/shell/research-navigation.js");
    const topbar = html.indexOf("/js/shell/topbar.js");
    const bootstrap = html.indexOf("/js/shell/bootstrap.js");
    assert(recipes >= 0 && recipes < navigation, "research-navigation.js loads after recipes.js");
    assert(navigation < topbar && navigation < bootstrap, "research-navigation.js loads before topbar/bootstrap");
    // The Guide copy is bilingual in the shell dictionary (zh + en, same batch).
    const i18n = fs.readFileSync(path.join(FRONTEND, "js", "shell", "i18n.js"), "utf8");
    ["shell.guide.lead", "shell.guide.draw_unavailable", "shell.network.first_object", "shell.validation.unlinked_object", "shell.nav.back_to_network"].forEach((key) => {
      assertEq(i18n.split('"' + key + '"').length - 1, 2, key + " must be defined once per language");
    });
    assert(i18n.includes("从空白计算工作区开始，或载入已有的分子反应网络"), "the required Guide sentence exists");

    // Responsive contract: labels ≥1024, truncation 1024–1199, compact <850.
    const css = fs.readFileSync(NEXT_CSS, "utf8");
    assert(/\.acp-surface-nav\s*\{[^}]*display:\s*flex/.test(css), "the strip is laid out by default (labels visible)");
    assert(/@container \(max-width: 1199px\)[\s\S]*?\.acp-project-btn strong\s*\{[^}]*text-overflow:\s*ellipsis/.test(css), "1024–1199 truncates the project name and keeps the labels");
    assert(/@container \(max-width: 849px\)[\s\S]*?\.acp-surface-nav\s*\{\s*display:\s*none/.test(css), "<850 hides the strip");
    assert(/@container \(max-width: 849px\)[\s\S]*?\.acp-surface-compact\s*\{\s*display:\s*flex/.test(css), "<850 shows the compact selector");
    assert(/\.acp-guide\[hidden\]\s*\{\s*display:\s*none/.test(css), "the Guide honours its hidden attribute");
    assert(/\.acp-shell\[data-guide="true"\] \.acp-workspace\s*\{\s*display:\s*none/.test(css), "the Guide hides (never disposes) the workspaces");

    // This slice introduced no token system of its own (that is UI-02, which
    // has since landed): the UI-01 block CONSUMES the `--next-*` roles instead
    // of adding one, and still carries no colour literal of its own.
    const marker = css.indexOf("ACP3 A-PR7+8 / UI-01: three-surface nav");
    assert(marker > 0, "the UI-01 block is marked in next-layout.css");
    const block = css.slice(marker);
    assert(/var\(--next-/.test(block), "UI-01 consumes the UI-02 role table");
    assert(!/--(shell|ui|acp)-[a-z-]+\s*:/.test(block), "UI-01 declares no new custom property");
    assert(!/\n\s*--next-[a-z0-9-]+\s*:/.test(block), "UI-01 declares no --next-* role (UI-02 owns them)");
    const before = css.slice(0, marker);
    const literals = new Set((block.match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g) || []).map((v) => v.toLowerCase()));
    const unknown = [...literals].filter((value) => before.toLowerCase().indexOf(value) === -1);
    assertEq(unknown, [], "every colour literal in the UI-01 block already exists in next-layout.css");
    assertEq(literals.size, 0, "UI-01 adds no colour literal at all — the roles carry them");
  });
  await test("home: explicit return keeps the project, obeys dirty cancellation and closes config", async () => {
    const run = setup({ projectId: "BCB" });
    await flush();
    run.A.commands.openQuestionConfig({});
    assertEq(run.A.researchNavigation.getState().mode, "config");
    const release = run.A.researchNavigation.registerDirtyProvider({
      id: "home-test", dirty: () => true, decide: () => "cancel"
    });
    assertEq(run.A.commands.goHome().cancelled, true);
    assertEq(run.A.researchNavigation.getState().mode, "config");
    release();
    assertEq(run.A.commands.goHome().ok, true);
    assertEq(run.A.researchNavigation.isGuide(), true);
    assertEq(run.A.context.getSnapshot().projectId, "BCB", "home does not clear project data");
    assertEq(run.A.researchNavigation.getState().mode, "normal");
    run.A.commands.switchSurface("chemical-network");
    assertEq(run.A.researchNavigation.isGuide(), false);
  });

  await test("history: back and forward restore views and a dirty cancellation restores the cursor", async () => {
    const entries = [], listeners = {}; let cursor = -1;
    const history = {
      state: null,
      replaceState(value) { if (cursor < 0) cursor = 0; entries[cursor] = value; this.state = value; },
      pushState(value) { entries.splice(++cursor); entries[cursor] = value; this.state = value; },
      go(delta) { cursor += delta; this.state = entries[cursor]; listeners.popstate({state: this.state}); }
    };
    const run = setup({projectId: "BCB", history, addEventListener: (type, fn) => { listeners[type] = fn; }});
    await flush();
    run.A.commands.openQuestionConfig({});
    run.A.commands.goHome();
    assertEq(entries.length, 3);
    history.go(-1);
    assertEq(run.A.researchNavigation.getState().mode, "config");
    const release = run.A.researchNavigation.registerDirtyProvider({id:"history-test", dirty:()=>true, decide:()=>"cancel"});
    history.go(-1);
    assertEq(cursor, 1, "cancel returns browser cursor to config");
    assertEq(run.A.researchNavigation.getState().mode, "config");
    release();
    history.go(1);
    assertEq(run.A.researchNavigation.isGuide(), true);
    assertEq(entries.length, 3, "replaying history never pushes another entry");
  });

  await test("network result frame opens the structure viewer and returns to its task", async () => {
    const run=setup({projectId:"p-frame",register:(A)=>recordCore(A,[])}); await flush();
    const A=run.A;
    A.commands.openTask({jobId:"j-frame",attempt:1}); await flush();
    assertEq(A.layout.getCurrentWorkspace(),"execution");
    A.commands.openStructure({kind:"job-file",jobId:"j-frame",attempt:1,path:"RESULT/f1.xyz",frameIndex:1,view:"energy",preview:false});
    await flush();
    assertEq(A.layout.getCurrentWorkspace(),"molecular");
    assertEq(A.context.getSnapshot().structureRef.path,"RESULT/f1.xyz");
    A.commands.openTask({jobId:"j-frame",attempt:1}); await flush();
    assertEq(A.layout.getCurrentWorkspace(),"execution");
    A.commands.returnToNetwork(); await flush();
    assertEq(A.layout.getCurrentWorkspace(),"research");
  });

};
