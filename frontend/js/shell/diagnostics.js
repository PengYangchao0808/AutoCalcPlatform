/* ACP Next Shell — host diagnostics ring buffer (ACP-NEXT §4 / P0).
 *
 * A read-only record of the two error channels the browser gives a page:
 * `window.onerror` (`error`) and `unhandledrejection`. The last 50 entries are
 * kept so a user can open Settings → 诊断 and see what actually failed instead
 * of guessing whether a layout glitch is a CSS problem or a JS exception.
 *
 * The buffer NEVER changes app behaviour: it does not preventDefault, does not
 * swallow the event, does not retry, and stores only text/metadata (no DOM).
 * The public object is `window.ACPDiagnostics = {list, count, clear,
 * subscribe}`; `init()` is called as early as possible from bootstrap.js (and
 * once more lazily from the Settings section, so a late script load still
 * captures the next error).
 *
 * This file is additive: shell modules never require it, so the shell boots
 * unchanged when the script tag is absent.
 */
window.ACPShell = window.ACPShell || {};
(function () {
  "use strict";

  var LIMIT = 50;
  var MAX_LISTED = 5;
  var MAX_MESSAGE = 220;

  var entries = [];
  var nextId = 0;
  var subscribers = [];
  var initialized = false;
  var warnCount = 0;
  var sections = [];   // { menu, node, unsubscribe } — one mounted Settings section

  function winRoot() {
    if (window.ACPShell && ACPShell.env) return ACPShell.env.win();
    return typeof window !== "undefined" ? window : null;
  }
  function docRoot() {
    if (window.ACPShell && ACPShell.env) return ACPShell.env.doc();
    return typeof document !== "undefined" ? document : null;
  }
  function warn(message) {
    if (warnCount >= 2) return;
    warnCount += 1;
    try { if (typeof console !== "undefined" && console && console.warn) console.warn("[ACP diagnostics] " + message); } catch (error) { /* no console */ }
  }
  /** i18n first (a later round may add the keys), a local fallback second. */
  function t(key, fallback) {
    try {
      var value = window.ACPShell && ACPShell.i18n && typeof ACPShell.i18n.t === "function"
        ? ACPShell.i18n.t(key) : key;
      return value && value !== key ? value : fallback;
    } catch (error) { return fallback; }
  }
  function text(value) {
    if (value == null) return "";
    var string = String(value).replace(/\s+/g, " ").replace(/^\s+|\s+$/g, "");
    if (string.length > MAX_MESSAGE) string = string.slice(0, MAX_MESSAGE) + "…";
    return string;
  }
  function messageOf(error) {
    if (error == null) return "unknown error";
    if (typeof error === "string") return text(error) || "unknown error";
    var message = text(error.message);
    if (message) return message;
    if (error.reason != null) return messageOf(error.reason);
    try { return text(JSON.stringify(error)) || "unknown error"; } catch (e) { return "unknown error"; }
  }
  function timestamp() {
    try { return new Date().toISOString(); } catch (error) { return ""; }
  }
  function notify() {
    var snapshot = api.list();
    subscribers.slice().forEach(function (fn) {
      try { fn(snapshot); } catch (error) { /* a subscriber never breaks capture */ }
    });
    sections.slice().forEach(function (section) { renderSection(section); });
  }
  function record(kind, payload) {
    payload = payload || {};
    var entry = {
      id: ++nextId,
      kind: kind === "unhandledrejection" ? "unhandledrejection" : "error",
      message: messageOf(payload.message != null ? payload.message : payload.error),
      source: text(payload.source) || null,
      line: payload.line == null ? null : Number(payload.line),
      column: payload.column == null ? null : Number(payload.column),
      stack: text(payload.stack) || null,
      at: timestamp()
    };
    entries.push(entry);
    while (entries.length > LIMIT) entries.shift();
    notify();
    return entry;
  }

  function onWindowError(event) {
    if (!event) return;
    var error = event.error;
    var message = error && (error.message || String(error));
    if (!message) message = event.message;
    if (!message && event.target && event.target !== winRoot() && event.target.src) {
      message = "resource failed: " + event.target.src;
    }
    record("error", {
      message: message,
      error: error,
      source: event.filename || (event.target && (event.target.src || event.target.href)) || null,
      line: event.lineno,
      column: event.colno,
      stack: error && error.stack
    });
  }
  function onUnhandledRejection(event) {
    if (!event) return;
    record("unhandledrejection", { message: event.reason, error: event.reason, stack: event.reason && event.reason.stack });
  }

  function init() {
    if (initialized) return api;
    initialized = true;
    var w = winRoot();
    if (!w || typeof w.addEventListener !== "function") {
      warn("window.addEventListener is unavailable; error capture is not installed");
      return api;
    }
    w.addEventListener("error", onWindowError, true);
    w.addEventListener("unhandledrejection", onUnhandledRejection);
    return api;
  }

  function list() {
    // Newest first: the UI always shows the latest failure at the top.
    return entries.slice().reverse();
  }
  function count() { return entries.length; }
  function clear() { entries = []; notify(); return api; }
  function subscribe(fn) {
    if (typeof fn !== "function") return function () {};
    subscribers.push(fn);
    return function unsubscribe() {
      var index = subscribers.indexOf(fn);
      if (index >= 0) subscribers.splice(index, 1);
    };
  }

  /* ── Settings menu section (read-only) ─────────────────────────────── */

  function itemLabel(entry) {
    return entry.kind === "unhandledrejection"
      ? t("shell.diagnostics.kind.rejection", "未处理的 Promise")
      : t("shell.diagnostics.kind.error", "脚本错误");
  }
  function renderSection(section) {
    if (!section || !section.node) return;
    var d = section.doc;
    var countNow = entries.length;
    var status = section.status;
    if (status) {
      status.textContent = countNow === 0
        ? t("shell.diagnostics.none", "正常 · 未记录到错误")
        : t("shell.diagnostics.count", "{n} 条最近错误").replace("{n}", String(countNow));
      if (status.className != null) status.className = "acp-settings-diag-status" + (countNow === 0 ? " is-ok" : " is-error");
    }
    var host = section.list;
    if (!host) return;
    if (typeof host.replaceChildren === "function") host.replaceChildren();
    else if (host.children) host.children = [];
    var recent = api.list().slice(0, MAX_LISTED);
    if (!recent.length) return;
    recent.forEach(function (entry) {
      var row = d.createElement("p");
      row.className = "acp-settings-diag-item";
      row.setAttribute("role", "listitem");
      row.setAttribute("title", itemLabel(entry) + " · " + entry.message);
      var kind = d.createElement("strong");
      kind.textContent = itemLabel(entry);
      var message = d.createElement("span");
      message.textContent = entry.message;
      row.appendChild(kind);
      row.appendChild(message);
      host.appendChild(row);
    });
  }
  function unmountSection(section) {
    if (!section) return;
    if (section.unsubscribe) { try { section.unsubscribe(); } catch (error) { /* gone */ } }
    if (section.node && section.node.parentNode && section.node.parentNode.removeChild) {
      try { section.node.parentNode.removeChild(section.node); } catch (error) { /* gone */ }
    }
  }
  /**
   * Mount (or re-mount) the read-only diagnostics block at the bottom of the
   * Settings popover. The section shows the error count and the latest entries;
   * an empty buffer says 正常, so "no errors" is a fact, not an empty box.
   */
  function mountSettingsSection(menu) {
    if (!menu || typeof menu.appendChild !== "function") return null;
    var existing = null;
    sections = sections.filter(function (section) {
      if (section.menu !== menu) return true;
      existing = section;
      return false;
    });
    if (existing) unmountSection(existing);
    var d = (menu.ownerDocument && typeof menu.ownerDocument.createElement === "function")
      ? menu.ownerDocument : docRoot();
    if (!d || typeof d.createElement !== "function") return null;
    var node = d.createElement("div");
    node.className = "acp-settings-diag";
    node.setAttribute("data-acp-diagnostics", "1");
    node.setAttribute("role", "group");
    node.setAttribute("aria-label", t("shell.diagnostics.title", "诊断"));
    var label = d.createElement("p");
    label.className = "acp-settings-label";
    label.textContent = t("shell.diagnostics.title", "诊断");
    node.appendChild(label);
    var status = d.createElement("p");
    status.className = "acp-settings-diag-status is-ok";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    node.appendChild(status);
    var items = d.createElement("div");
    items.className = "acp-settings-diag-list";
    items.setAttribute("role", "list");
    node.appendChild(items);
    menu.appendChild(node);
    var section = { menu: menu, node: node, status: status, list: items, doc: d, unsubscribe: subscribe(function () { renderSection(section); }) };
    sections.push(section);
    renderSection(section);
    return node;
  }

  var api = {
    list: list,
    count: count,
    clear: clear,
    subscribe: subscribe,
    init: init,
    // host-side hooks
    record: record,
    mountSettingsSection: mountSettingsSection,
    // test seams
    _limit: LIMIT,
    _entries: function () { return entries.slice(); }
  };

  window.ACPDiagnostics = api;
  if (window.ACPShell) ACPShell.diagnostics = api;
})();
