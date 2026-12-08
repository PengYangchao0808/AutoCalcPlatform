/* ACP-NEXT §4 overlay layer (P0) — one overlay owner + host diagnostics.
 *
 * Coverage:
 *   1. collision-fit placement at 320 / 375 / 640 / 850 px (popover vs sheet,
 *      >=8 px side margins, never above the container, height <= min(70dvh,560));
 *   2. single-layer rule: settings menu / view menu / platform panel never stack;
 *   3. Escape + Tab trap + focus restore to the trigger;
 *   4. dirty overlay asks for confirmation before closing;
 *   5. diagnostics ring buffer (cap 50, newest first, clear, subscribe) and the
 *      read-only Settings section (normal state when empty, count + entries when not);
 *   6. topbar wiring: the settings menu is positioned by the owner, becomes a
 *      bottom sheet below 480 px and no longer relies on `right: 0`.
 */
"use strict";
module.exports.register = async function (h) {
  const { test, assert, assertEq, makeSandbox, loadScript } = h;
  const fs = require("fs"), path = require("path");
  const LAYOUT_CSS = path.resolve(__dirname, "..", "..", "css", "shell", "next-layout.css");

  // ── minimal DOM stub (no jsdom) ──────────────────────────────────────
  function matches(node, selector) {
    return String(selector).split(",").some(function (part) {
      let sel = part.trim();
      if (!sel) return false;
      let notDisabled = false;
      if (/:not\(\[disabled\]\)/.test(sel)) { notDisabled = true; sel = sel.replace(/:not\(\[disabled\]\)/, ""); }
      if (notDisabled && node.getAttribute("disabled") != null) return false;
      if (sel === "button" || sel === "a" || sel === "input" || sel === "select" || sel === "textarea") {
        return String(node.tagName || "").toLowerCase() === sel;
      }
      if (sel === "a[href]") return node.tagName === "A" && node.getAttribute("href") != null;
      if (/^[A-Za-z][A-Za-z0-9-]*$/.test(sel)) return String(node.tagName || "").toLowerCase() === sel.toLowerCase();
      const m = /^\[([A-Za-z0-9_-]+)(?:='([^']*)')?\]$/.exec(sel);
      if (m) {
        const value = node.getAttribute(m[1]);
        return m[2] == null ? value != null : value === m[2];
      }
      return false;
    });
  }

  function makeDoc() {
    const byId = new Map();
    const docListeners = {};
    const doc = {
      _all: [],
      _byId: byId,
      activeElement: null,
      body: null,
      documentElement: { clientWidth: 1024, clientHeight: 768 },
      createElement(tag) { return makeNode(doc, tag); },
      getElementById(id) { return byId.get(String(id)) || null; },
      addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
      removeEventListener(type, fn) {
        const list = docListeners[type] || [];
        const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1);
      },
      dispatch(type, event) { (docListeners[type] || []).slice().forEach((fn) => fn(event)); },
      _docListeners: docListeners
    };
    doc.body = makeNode(doc, "body");
    return doc;
  }

  function makeNode(doc, tag) {
    const node = {
      tagName: String(tag).toUpperCase(),
      ownerDocument: doc,
      parentNode: null,
      children: [],
      textContent: "",
      hidden: false,
      className: "",
      style: { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } },
      listeners: {},
      attrs: {},
      setAttribute(k, v) {
        this.attrs[k] = String(v);
        if (k === "id" && doc._byId) doc._byId.set(String(v), this);
        if (k === "hidden") this.hidden = true;
      },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
      hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); },
      removeAttribute(k) { delete this.attrs[k]; if (k === "hidden") this.hidden = false; },
      appendChild(child) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this; this.children.push(child); doc._all.push(child); return child;
      },
      removeChild(child) {
        const i = this.children.indexOf(child);
        if (i >= 0) this.children.splice(i, 1);
        child.parentNode = null; return child;
      },
      replaceChildren() {
        const next = Array.prototype.slice.call(arguments);
        this.children.slice().forEach((c) => this.removeChild(c));
        next.forEach((c) => this.appendChild(c));
      },
      addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
      removeEventListener(type, fn) {
        const list = this.listeners[type] || []; const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1);
      },
      dispatch(type, event) { (this.listeners[type] || []).slice().forEach((fn) => fn(event)); },
      focus() { doc.activeElement = this; },
      blur() { if (doc.activeElement === this) doc.activeElement = null; },
      click() { this.dispatch("click", { type: "click", target: this, stopPropagation() {}, preventDefault() {} }); },
      querySelectorAll(selector) {
        const out = [];
        (function walk(current) {
          current.children.forEach(function (child) {
            if (matches(child, selector)) out.push(child);
            walk(child);
          });
        })(this);
        return out;
      },
      querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
      getBoundingClientRect() { return this.rect || { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }; }
    };
    Object.defineProperty(node, "id", {
      get() { return this.attrs.id || ""; },
      set(v) { this.attrs.id = String(v); if (doc._byId) doc._byId.set(String(v), this); }
    });
    return node;
  }

  function event(overrides) {
    const ev = {
      type: "keydown", key: "", shiftKey: false, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
      target: null
    };
    return Object.assign(ev, overrides || {});
  }

  function collectText(node) {
    let out = node.textContent || "";
    node.children.forEach(function (child) { out += " " + collectText(child); });
    return out;
  }

  // ── 1. placement ─────────────────────────────────────────────────────
  function placement(viewport, container, trigger, align, width, kind) {
    const s = makeSandbox({ document: makeDoc() });
    loadScript("js/shell/overlay-manager.js", s);
    return s.ACPShell.overlayManager._computePlacement({
      viewport: viewport, container: container, trigger: trigger,
      align: align || "right", width: width || 284, kind: kind || "popover"
    });
  }

  await test("§4 placement: 850 / 640 px panes keep an 8 px collision margin and a 70dvh/560 cap", function () {
    const wide = placement(
      { left: 0, top: 0, width: 850, height: 600, right: 850, bottom: 600 },
      { left: 0, top: 0, width: 850, height: 600, right: 850, bottom: 600 },
      { left: 800, top: 8, right: 830, bottom: 40, width: 30, height: 32 }, "right", 284
    );
    assertEq(wide.mode, "popover", "850 px keeps an anchored popover");
    assert(wide.left >= 8, "left margin >= 8 px");
    assert(wide.left + wide.width <= 850 - 8, "right margin >= 8 px");
    assert(wide.top >= 8, "top never above container top + 8");
    assertEq(wide.maxHeight, Math.min(560, Math.round(600 * 0.7)), "height cap is min(70dvh, 560)");
    const desktop = placement(
      { left: 0, top: 0, width: 640, height: 900, right: 640, bottom: 900 },
      { left: 0, top: 0, width: 640, height: 900, right: 640, bottom: 900 },
      { left: 500, top: 10, right: 530, bottom: 42, width: 30, height: 32 }, "right", 284
    );
    assertEq(desktop.mode, "popover", "640 px is still a popover");
    assert(desktop.left >= 8 && desktop.left + desktop.width <= 632, "640 px collision fit");
    assertEq(desktop.maxHeight, 560, "tall viewport caps at 560, not above");
  });

  await test("§4 placement: 375 / 320 px and a <480 container become a bottom sheet", function () {
    const sheet = placement(
      { left: 0, top: 0, width: 375, height: 600, right: 375, bottom: 600 },
      { left: 0, top: 0, width: 375, height: 600, right: 375, bottom: 600 },
      { left: 330, top: 8, right: 360, bottom: 40, width: 30, height: 32 }, "right", 284
    );
    assertEq(sheet.mode, "sheet", "375 px window -> bottom sheet");
    assertEq(sheet.left, 8, "sheet respects the 8 px left margin");
    assertEq(sheet.bottom, 8, "sheet respects the 8 px bottom margin");
    assertEq(sheet.width, 375 - 16, "sheet spans the pane minus both margins");
    assertEq(sheet.maxHeight, Math.min(560, Math.round(600 * 0.7)), "sheet height cap");
    const tiny = placement(
      { left: 0, top: 0, width: 320, height: 480, right: 320, bottom: 480 },
      { left: 0, top: 0, width: 320, height: 480, right: 320, bottom: 480 },
      { left: 280, top: 8, right: 310, bottom: 40, width: 30, height: 32 }, "right", 284
    );
    assertEq(tiny.mode, "sheet", "320 px window -> bottom sheet");
    assertEq(tiny.width, 320 - 16);
    const narrowPane = placement(
      { left: 0, top: 0, width: 1200, height: 800, right: 1200, bottom: 800 },
      { left: 900, top: 0, width: 440, height: 800, right: 1340, bottom: 800 },
      { left: 1300, top: 8, right: 1330, bottom: 40, width: 30, height: 32 }, "right", 284
    );
    assertEq(narrowPane.mode, "sheet", "a <480 px DSH pane sheets even in a wide window");
    const dialog = placement(
      { left: 0, top: 0, width: 320, height: 600, right: 320, bottom: 600 },
      { left: 0, top: 0, width: 320, height: 600, right: 320, bottom: 600 },
      { left: 0, top: 0, right: 0, bottom: 0 }, "right", 400, "dialog"
    );
    assertEq(dialog.mode, "dialog", "a modal stays a centred dialog on a narrow pane");
    assert(dialog.maxHeight > 0, "dialog keeps a real height");
    const panel = placement(
      { left: 0, top: 0, width: 1024, height: 800, right: 1024, bottom: 800 },
      { left: 0, top: 0, width: 1024, height: 800, right: 1024, bottom: 800 },
      { left: 990, top: 8, right: 1014, bottom: 40, width: 24, height: 32 }, "right", 560, "panel"
    );
    assertEq(panel.mode, "panel", "a wide platform panel keeps its CSS side-sheet geometry");
  });

  await test("§4 placement: a trigger near the short-viewport bottom flips above and never clips", function () {
    const flipped = placement(
      { left: 0, top: 0, width: 900, height: 500, right: 900, bottom: 500 },
      { left: 0, top: 0, width: 900, height: 500, right: 900, bottom: 500 },
      { left: 830, top: 430, right: 870, bottom: 462, width: 40, height: 32 }, "right", 284
    );
    assertEq(flipped.mode, "popover");
    assert(flipped.top >= 8, "flipped popover stays inside the pane");
    assert(flipped.top + flipped.maxHeight <= 500 - 8 + 1, "popover never extends past the container bottom");
  });

  // ── 2 + 3. single layer, Esc, trap, focus restore ────────────────────
  function topbarSandbox(viewport) {
    const doc = makeDoc();
    const shell = makeNode(doc, "div"); shell.setAttribute("id", "acp-shell");
    const topbar = makeNode(doc, "header"); shell.appendChild(topbar);
    const viewButton = makeNode(doc, "button"); viewButton.setAttribute("id", "acp-view-menu-btn"); topbar.appendChild(viewButton);
    const viewMenu = makeNode(doc, "div"); viewMenu.setAttribute("id", "acp-view-menu"); viewMenu.hidden = true; topbar.appendChild(viewMenu);
    const settingsButton = makeNode(doc, "button"); settingsButton.setAttribute("id", "acp-settings-btn"); topbar.appendChild(settingsButton);
    const settingsMenu = makeNode(doc, "div"); settingsMenu.setAttribute("id", "acp-settings-menu"); settingsMenu.hidden = true; topbar.appendChild(settingsMenu);
    ["research", "drawing", "molecular", "config", "execution", "files"].forEach(function (id) {
      const item = makeNode(doc, "button");
      item.setAttribute("role", "menuitemradio"); item.setAttribute("data-workspace-id", id);
      viewMenu.appendChild(item);
    });
    ["acp-approvals-btn", "acp-system-btn", "acp-layout-edit", "acp-lang-toggle"].forEach(function (id) {
      const item = makeNode(doc, "button"); item.setAttribute("id", id); settingsMenu.appendChild(item);
    });
    const s = makeSandbox({ document: doc, innerWidth: viewport.width, innerHeight: viewport.height });
    s.ACPShell = { i18n: { t: function (k) { return k; } } };
    loadScript("js/shell/overlay-manager.js", s);
    loadScript("js/shell/topbar.js", s);
    s.ACPShell.topbar.init({ layout: { getCurrentWorkspace: function () { return "research"; } }, i18n: s.ACPShell.i18n });
    return { s, doc, shell, viewButton, viewMenu, settingsButton, settingsMenu };
  }

  await test("§4 single layer: settings and view menus never stack; Esc restores the trigger", function () {
    const c = topbarSandbox({ width: 1024, height: 800 });
    const A = c.s.ACPShell;
    c.settingsButton.click();
    assertEq(c.settingsMenu.hidden, false, "settings opens");
    assertEq(A.overlayManager.activeId(), "settings-menu");
    c.viewButton.click();
    assertEq(c.viewMenu.hidden, false, "view menu opens");
    assertEq(c.settingsMenu.hidden, true, "opening the view menu closed settings (single layer)");
    assertEq(A.overlayManager.activeId(), "view-menu");
    c.settingsButton.click();
    assertEq(c.viewMenu.hidden, true, "opening settings closed the view menu");
    assertEq(c.settingsMenu.hidden, false);
    const esc = event({ key: "Escape" });
    c.doc.dispatch("keydown", esc);
    assert(esc.defaultPrevented, "Escape is consumed by the owner");
    assertEq(c.settingsMenu.hidden, true, "Escape closes the menu");
    assert(c.doc.activeElement === c.settingsButton, "focus restored to the settings trigger");
    assertEq(A.overlayManager.activeId(), null, "no overlay stays active");
  });

  await test("§4 focus trap: Tab never leaves the open menu", function () {
    const c = topbarSandbox({ width: 1024, height: 800 });
    const items = c.settingsMenu.querySelectorAll("button");
    c.settingsButton.click();
    assert(c.doc.activeElement === items[0], "opening focuses the first menu entry");
    const last = items[items.length - 1];
    last.focus();
    const tab = event({ key: "Tab" });
    c.doc.dispatch("keydown", tab);
    assert(tab.defaultPrevented, "the trap consumes the wrapping Tab");
    assert(c.doc.activeElement === items[0], "Tab wraps to the first entry");
    items[0].focus();
    const back = event({ key: "Tab", shiftKey: true });
    c.doc.dispatch("keydown", back);
    assert(c.doc.activeElement === last, "Shift+Tab wraps to the last entry");
  });

  await test("§4 positioning: the settings menu is fitted by the owner and becomes a sheet under 480 px", function () {
    const wide = topbarSandbox({ width: 1024, height: 800 });
    wide.settingsButton.click();
    const menu = wide.settingsMenu;
    assertEq(menu.getAttribute("data-acp-overlay-mode"), "popover", "wide pane keeps a popover");
    assert(menu.style.left != null && menu.style.left !== "", "the owner writes a collision-fit left");
    assert(/px$/.test(menu.style.maxHeight), "the owner writes the height cap");
    const left = parseFloat(menu.style.left);
    assert(left >= 8 && left + 284 <= 1024 - 8, "fit left margin");

    const narrow = topbarSandbox({ width: 320, height: 600 });
    narrow.settingsButton.click();
    assertEq(narrow.settingsMenu.getAttribute("data-acp-overlay-mode"), "sheet", "320 px becomes a bottom sheet");
    assertEq(narrow.settingsMenu.hidden, false, "sheet is visible");
    assertEq(narrow.settingsMenu.style.left, "", "sheet geometry is CSS-owned, not inline");
    const css = fs.readFileSync(LAYOUT_CSS, "utf8");
    assert(/\[data-acp-overlay-mode="sheet"\][\s\S]{0,240}?left:\s*var\(--next-space-2\)/.test(css),
      "the sheet uses the 8 px space role");
  });

  // ── 4. dirty confirmation ────────────────────────────────────────────
  await test("§4 dirty overlay: closing asks first and a declined confirm keeps it open", function () {
    const doc = makeDoc();
    const shell = makeNode(doc, "div"); shell.setAttribute("id", "acp-shell");
    const trigger = makeNode(doc, "button"); shell.appendChild(trigger);
    const panel = makeNode(doc, "div"); panel.hidden = true; shell.appendChild(panel);
    let opened = false, closed = 0, dirty = true, answers = [], answer = false;
    const s = makeSandbox({
      document: doc, innerWidth: 1024, innerHeight: 800,
      confirm: function (message) { answers.push(message); return answer; }
    });
    s.ACPShell = {};
    loadScript("js/shell/overlay-manager.js", s);
    const mgr = s.ACPShell.overlayManager;
    mgr.register("draft-dialog", {
      kind: "dialog",
      trigger: function () { return trigger; },
      element: function () { return panel; },
      onOpen: function () { opened = true; panel.hidden = false; },
      onClose: function () { closed += 1; panel.hidden = true; },
      isDirty: function () { return dirty; },
      dirtyMessage: function () { return "discard?"; }
    });
    mgr.open("draft-dialog", { trigger: trigger });
    assert(opened && panel.hidden === false, "overlay opened");
    assertEq(mgr.close("draft-dialog", { restoreFocus: true }), false, "a declined confirmation does not close");
    assertEq(closed, 0, "onClose was not called");
    assertEq(answers, ["discard?"], "the dirty question was asked once");
    assertEq(mgr.activeId(), "draft-dialog", "the overlay stays active");
    answer = true;
    assertEq(mgr.close("draft-dialog", { restoreFocus: true }), true, "a confirmed dirty close proceeds");
    assertEq(closed, 1);
    assert(doc.activeElement === trigger, "focus returns to the trigger after closing");
    dirty = false;
    answers = [];
    mgr.open("draft-dialog", { trigger: trigger });
    mgr.close("draft-dialog", { restoreFocus: false });
    assertEq(answers, [], "a clean overlay closes without asking");
  });

  // ── 5. diagnostics ───────────────────────────────────────────────────
  function diagnosticsSandbox() {
    const listeners = {};
    const doc = makeDoc();
    const s = makeSandbox({
      document: doc,
      addEventListener: function (type, fn, capture) { (listeners[type] = listeners[type] || []).push({ fn: fn, capture: !!capture }); }
    });
    loadScript("js/shell/diagnostics.js", s);
    s.ACPDiagnostics.init();
    return { s, api: s.ACPDiagnostics, listeners, doc };
  }

  await test("diagnostics: error + unhandledrejection are captured in a 50-entry newest-first ring", function () {
    const c = diagnosticsSandbox();
    assertEq(c.api.count(), 0, "starts empty");
    const errorListeners = c.listeners.error || [];
    assertEq(errorListeners.length, 1, "window error listener installed");
    assertEq(errorListeners[0].capture, true, "error capture covers resource failures too");
    errorListeners[0].fn({ error: new Error("boom"), message: "boom", filename: "app.js", lineno: 12, colno: 4 });
    (c.listeners.unhandledrejection || [])[0].fn({ reason: new Error("rejected") });
    assertEq(c.api.count(), 2, "both channels recorded");
    const newest = c.api.list()[0];
    assertEq(newest.kind, "unhandledrejection", "list() is newest first");
    assertEq(c.api.list()[1].message, "boom");
    assertEq(c.api.list()[1].source, "app.js");
    for (let i = 0; i < 60; i++) c.api.record("error", { message: "e" + i });
    assertEq(c.api.count(), 50, "ring stops at 50");
    assertEq(c.api.list()[0].message, "e59", "newest entry kept");
    assertEq(c.api.list()[49].message, "e10", "oldest entries fall out of the ring");
    let notified = null;
    const unsub = c.api.subscribe(function (entries) { notified = entries; });
    c.api.record("error", { message: "subscribed" });
    assert(notified && notified[0].message === "subscribed", "subscribers see the new entry");
    unsub();
    c.api.clear();
    assertEq(c.api.count(), 0, "clear empties the ring");
  });

  await test("diagnostics: Settings shows a normal state when empty and a count + entries when not (read-only)", function () {
    const c = diagnosticsSandbox();
    const menu = c.doc.createElement("div");
    c.doc._byId.set("acp-settings-menu", menu);
    const section = c.api.mountSettingsSection(menu);
    assert(section, "section mounted");
    assertEq(section.getAttribute("data-acp-diagnostics"), "1");
    const status = section.querySelector("[role='status']");
    assert(status, "status line exists");
    assert(status.textContent.indexOf("正常") !== -1, "empty buffer shows the normal state");
    assertEq(section.querySelectorAll("button").length, 0, "the section is read-only (no buttons)");
    c.listeners.error[0].fn({ error: new Error("kaboom"), filename: "x.js", lineno: 1 });
    assert(status.textContent.indexOf("1") !== -1, "status names the error count");
    const items = section.querySelectorAll("[role='listitem']");
    assertEq(items.length, 1, "one entry listed");
    assert(collectText(items[0]).indexOf("kaboom") !== -1, "the newest error message is visible");
    c.api.clear();
    assert(status.textContent.indexOf("正常") !== -1, "clearing returns the section to the normal state");
  });

  // ── 6. layout editor joins the single layer + dirty confirm ──────────
  await test("§4 layout editor: one overlay, Esc closes, focus returns, dirty draft asks first", function () {
    const doc = makeDoc();
    const shell = makeNode(doc, "div"); shell.setAttribute("id", "acp-shell");
    const opener = makeNode(doc, "button"); opener.setAttribute("id", "acp-layout-edit"); shell.appendChild(opener);
    const settingsButton = makeNode(doc, "button"); settingsButton.setAttribute("id", "acp-settings-btn"); shell.appendChild(settingsButton);
    const settingsMenu = makeNode(doc, "div"); settingsMenu.setAttribute("id", "acp-settings-menu"); settingsMenu.hidden = true; shell.appendChild(settingsMenu);
    let answer = true, asks = 0;
    const base = { main: "main-panel", side: "", bottom: "", sideWidth: 32, bottomHeight: 30 };
    const s = makeSandbox({
      document: doc, innerWidth: 1024, innerHeight: 800,
      confirm: function () { asks += 1; return answer; }
    });
    s.ACPShell = {
      i18n: { t: function (k) { return k; } },
      preferences: {
        modules: function () { return { "main-panel": { titleKey: "t.main" }, "side-panel": { titleKey: "t.side" } }; },
        pickerModules: function () { return { "main-panel": { titleKey: "t.main" }, "side-panel": { titleKey: "t.side" } }; },
        get: function () { return JSON.parse(JSON.stringify(base)); },
        defaults: function () { return JSON.parse(JSON.stringify(base)); },
        save: function () { return { persisted: true }; }
      },
      layout: {
        getCurrentWorkspace: function () { return "research"; },
        setCollapsed: function () {},
        applyRecipe: function () {}
      }
    };
    loadScript("js/shell/overlay-manager.js", s);
    loadScript("js/shell/layout-editor.js", s);
    s.ACPShell.overlayManager.register("settings-menu", {
      kind: "popover", element: function () { return settingsMenu; },
      trigger: function () { return settingsButton; },
      onOpen: function () { settingsMenu.hidden = false; },
      onClose: function () { settingsMenu.hidden = true; }
    });
    s.ACPShell.overlayManager.open("settings-menu", { trigger: settingsButton });
    s.ACPShell.layoutEditor.init();
    opener.click();
    const dialog = doc.getElementById("acp-layout-dialog");
    assert(dialog, "layout dialog created");
    assertEq(settingsMenu.hidden, true, "opening the dialog closed the settings menu (single layer)");
    assertEq(s.ACPShell.overlayManager.activeId(), "layout-editor", "the owner tracks the dialog");
    assertEq(dialog.getAttribute("data-acp-overlay-mode"), "dialog", "the owner marks it as a modal");
    assertEq(dialog.getAttribute("data-acp-dialog-open"), "true");

    // Esc with a clean draft closes and restores the opener.
    dialog.dispatch("keydown", event({ key: "Escape" }));
    assertEq(dialog.getAttribute("data-acp-dialog-open"), "false", "Esc closes the clean dialog");
    assertEq(s.ACPShell.overlayManager.activeId(), null, "no overlay left open");
    assert(doc.activeElement === opener, "focus restored to the layout trigger");

    // Change the side-width range → the draft is dirty → Esc asks first.
    opener.click();
    const reopened = doc.getElementById("acp-layout-dialog");
    const range = reopened.querySelector("[data-layout-size='sideWidth']");
    assert(range, "side width control exists");
    range.value = "40";
    range.dispatch("input", { type: "input", target: range });
    assertEq(s.ACPShell.layoutEditor._isDirty(), true, "an edited draft is dirty");
    answer = false;
    reopened.dispatch("keydown", event({ key: "Escape" }));
    assertEq(reopened.getAttribute("data-acp-dialog-open"), "true", "a declined confirm keeps the dialog open");
    assertEq(asks, 1, "the dirty question was asked once");
    assertEq(s.ACPShell.overlayManager.activeId(), "layout-editor", "the dialog stays the active overlay");
    answer = true;
    reopened.dispatch("keydown", event({ key: "Escape" }));
    assertEq(reopened.getAttribute("data-acp-dialog-open"), "false", "a confirmed Esc discards and closes");
  });

  // ── 7. platform panel joins the single layer ─────────────────────────
  await test("§4 platform panel: opening a panel closes an open menu and is one overlay", function () {
    const doc = makeDoc();
    const shell = makeNode(doc, "div"); shell.setAttribute("id", "acp-shell");
    const main = makeNode(doc, "main"); main.setAttribute("id", "acp-shell-main"); shell.appendChild(main);
    const settingsButton = makeNode(doc, "button"); settingsButton.setAttribute("id", "acp-settings-btn"); shell.appendChild(settingsButton);
    const settingsMenu = makeNode(doc, "div"); settingsMenu.setAttribute("id", "acp-settings-menu"); settingsMenu.hidden = true; shell.appendChild(settingsMenu);
    const panel = makeNode(doc, "section"); panel.setAttribute("id", "acp-platform-panel"); panel.hidden = true; shell.appendChild(panel);
    panel.appendChild(makeNode(doc, "h2")).setAttribute("id", "acp-platform-title");
    panel.appendChild(makeNode(doc, "div")).setAttribute("id", "acp-platform-host");
    panel.appendChild(makeNode(doc, "button")).setAttribute("id", "acp-platform-close");
    ["acp-approvals-btn", "acp-system-btn"].forEach(function (id) {
      const b = makeNode(doc, "button"); b.setAttribute("id", id); settingsMenu.appendChild(b);
    });
    const mounted = [];
    const s = makeSandbox({ document: doc, innerWidth: 1024, innerHeight: 800 });
    s.ACPShell = {
      context: { getSnapshot: function () { return {}; } },
      i18n: { t: function (k) { return k; } },
      registry: { resolve: function () { return { ok: true, factory: function () { return { mount: function () { mounted.push("panel"); }, updateContext: function () {}, dispose: function () {} }; } }; } }
    };
    loadScript("js/shell/overlay-manager.js", s);
    loadScript("js/shell/platform-panels.js", s);
    s.ACPShell.platformPanels.init();
    s.ACPShell.overlayManager.register("settings-menu", {
      kind: "popover", element: function () { return settingsMenu; },
      trigger: function () { return settingsButton; },
      onOpen: function () { settingsMenu.hidden = false; },
      onClose: function () { settingsMenu.hidden = true; }
    });
    s.ACPShell.overlayManager.open("settings-menu", { trigger: settingsButton });
    assertEq(settingsMenu.hidden, false, "settings menu open");
    doc.getElementById("acp-system-btn").click();
    assertEq(settingsMenu.hidden, true, "opening the panel closed the menu (single layer)");
    assertEq(panel.hidden, false, "platform panel visible");
    assertEq(s.ACPShell.overlayManager.activeId(), "platform-panel");
    assertEq(mounted, ["panel"], "the real module mounted once");
    const esc = event({ key: "Escape" });
    doc.dispatch("keydown", esc);
    assertEq(panel.hidden, true, "Esc closes the panel");
    assertEq(settingsMenu.hidden, true, "no overlay is left open");
    assertEq(s.ACPShell.overlayManager.activeId(), null);
  });
};
