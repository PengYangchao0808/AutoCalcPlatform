/* file: js/modules/research-guide/module.js */
/*
 * ACP3 A-PR7 / UI-05a — Research Guide.
 *
 * Authority: ACP_Frontend_DSH_Pluginization_Plan_20261102.md
 *   §13.16.5  Research Guide / Canvas interaction — content max 840px, the two
 *             fixed sentences, four entries (绘制 / 导入 / 比较机理模板 /
 *             继续项目) as REAL buttons, 2 columns on desktop and 1 on a narrow
 *             container, the drawing entry UNAVAILABLE with the honest copy and
 *             no clickable empty canvas, the mechanism template seeding a
 *             QUESTION only (never a path, never a pre-filled mechanism), and
 *             「继续项目」opening the real project picker;
 *   §13.16.2  rule 2 — no projectId and no explicit deep link → the Guide;
 *   §13.16.11 the UI-05a row (guide + real import + local draft + honest
 *             未就绪 diagnostics; without Ketcher nothing is faked).
 *
 * WHERE IT LIVES
 *   The Guide is a SHELL STATE, not a fourth surface and not a route. The shell
 *   (`ACPShell.researchNavigation`) owns that state, decides when it applies and
 *   mounts this module into `#acp-guide`; the static card in next/index.html
 *   stays as the pre-boot / no-module fallback. This module therefore owns NO
 *   navigation state and NO project fact: it reads a context snapshot, asks
 *   `ACPShell.commands` (the one dispatcher) for every move, and reports what it
 *   did in its own `role="status"` line.
 *
 * WHAT IT DELIBERATELY DOES NOT DO
 *   - no drawing surface, no Ketcher, no empty "canvas" to click: the 绘制 entry
 *     is a disabled <button> whose text states the real situation;
 *   - no mechanism: 比较机理模板 seeds a question ("compare candidate mechanism
 *     paths") and nothing else — no path, no step list, no candidate set, no
 *     either/or arbitration. Chemistry comes from the server, not from here;
 *   - no project creation: 「继续项目」clicks the shell's project button, so the
 *     REAL picker opens and a 404 can never turn into a phantom project;
 *   - no network call at all (this module has no request path).
 */
(function () {
  "use strict";

  var MODULE_ID = "research-guide";

  var DESCRIPTOR = {
    id: MODULE_ID,
    interfaceVersion: 1,
    version: "0.5.0",
    provides: ["research.guide"],
    binds: ["projectId"],
    hosts: ["acp-web"],
    supportedInstancing: "single",
    error: { titleKey: "next.guide.errorTitle", messageKey: "next.guide.errorMessage" }
  };

  // Fallback copy for the keys this module ADDS. Shell-owned keys
  // (shell.guide.*) resolve from the shell dictionary and are not duplicated
  // here; the four entry labels and the two sentences come from there, so the
  // Guide and the shell card can never drift apart.
  var ZH = {
    "next.guide.entries_label": "研究入口",
    "next.guide.mechanism": "比较机理模板",
    "next.guide.mechanism_hint": "只预置一个问题，不猜路径、不预填机理",
    "next.guide.mechanism_seed": "比较候选机理路径",
    "next.guide.status.import": "已打开结构导入：粘贴或选择文件后由服务端解析；解析不会提交计算。",
    "next.guide.status.mechanism": "已预置问题「{question}」：没有选择任何路径，也没有预填机理。",
    "next.guide.status.mechanism_blocked": "预置问题失败：导航被取消，页面保持不变。",
    "next.guide.status.picker_missing": "顶栏没有可用的项目选择器：请从顶栏手动打开项目列表。",
    "next.guide.status.picker": "已打开项目选择器：选择一个已存在的项目继续。",
    "next.guide.errorTitle": "研究引导不可用",
    "next.guide.errorMessage": "研究引导模块加载失败；请查看控制台。"
  };

  function create(deps) {
    deps = deps || {};
    var disposed = false;
    var root = null;
    var ui = {};
    var docRef = null;
    var projectId = "";
    var lastStatus = "";

    function doc() {
      if (docRef) return docRef;
      if (window.ACPShell && window.ACPShell.env && ACPShell.env.doc) docRef = ACPShell.env.doc();
      else docRef = window.document;
      return docRef;
    }

    function fill(template, vars) {
      var out = String(template == null ? "" : template);
      if (!vars) return out;
      Object.keys(vars).forEach(function (name) {
        out = out.split("{" + name + "}").join(String(vars[name]));
      });
      return out;
    }

    /**
     * Shell dictionary first (zh/en stay paired, one batch), then this module's
     * own fallback so an isolated panel still reads correctly. A key with no
     * translation is never rendered as raw-key noise.
     */
    function t(key, vars) {
      var shell = window.ACPShell && window.ACPShell.i18n;
      var value = null;
      if (shell && typeof shell.t === "function") {
        var found = shell.t(key);
        if (found && found !== key) value = found;
      }
      if (value == null && Object.prototype.hasOwnProperty.call(ZH, key)) value = ZH[key];
      if (value == null) value = key;
      return fill(value, vars);
    }

    function el(tag, cls, text) {
      var node = doc().createElement(tag);
      if (cls) node.className = cls;
      if (text != null) node.textContent = text;
      return node;
    }

    /** A node whose copy comes from the dictionary and follows a language switch. */
    function i18nNode(tag, cls, key, vars) {
      var node = el(tag, cls, t(key, vars));
      node.setAttribute("data-i18n", key);
      return node;
    }

    function commands() {
      if (deps.commands) return deps.commands;
      return (window.ACPShell && window.ACPShell.commands) || null;
    }

    function setStatus(text) {
      lastStatus = text == null ? "" : String(text);
      if (ui.status) {
        ui.status.textContent = lastStatus;
        ui.status.hidden = !lastStatus;
      }
      return lastStatus;
    }

    /* ── the four entries ───────────────────────────────────────────────── */

    /**
     * One entry = one real <button>. The drawing entry is the ONLY disabled one
     * and carries the required reason; nothing here draws a fake canvas.
     */
    function entry(spec) {
      var button = el("button", "acp-guide-entry", null);
      button.type = "button";
      button.setAttribute("data-guide-entry", spec.id);
      var title = i18nNode("strong", null, spec.labelKey);
      var hint = i18nNode("small", null, spec.hintKey);
      if (spec.noteId) {
        hint.setAttribute("id", spec.noteId);
        button.setAttribute("aria-describedby", spec.noteId);
      }
      button.appendChild(title);
      button.appendChild(hint);
      if (spec.unavailable) {
        // No handler at all: a disabled entry cannot do anything, and an empty
        // "canvas" is never offered as a clickable trap.
        button.disabled = true;
        button.setAttribute("aria-disabled", "true");
        button.setAttribute("data-guide-entry-state", "unavailable");
      } else {
        button.setAttribute("data-guide-entry-state", "available");
        button.addEventListener("click", function (event) {
          if (event && event.preventDefault) event.preventDefault();
          spec.run();
        });
      }
      return button;
    }

    /**
     * The mechanism template's WHOLE output: a question seed. No path, no step,
     * no candidate and no "either/or" choice is invented here — comparing
     * mechanisms is a research decision the user (and later the server-side
     * plan) makes, never a UI guess.
     */
    function seedQuestion() {
      return {
        kind: "question",
        text: t("next.guide.mechanism_seed"),
        source: "research-guide.mechanism-template",
        template: "compare-mechanisms",
        path: null,
        mechanism: null,
        steps: [],
        candidates: []
      };
    }

    function startImport() {
      var api = commands();
      setStatus(t("next.guide.status.import"));
      if (!api || typeof api.startResearch !== "function") {
        setStatus(t("next.guide.status.mechanism_blocked"));
        return { ok: false, error: "commands unavailable" };
      }
      return api.startResearch({ source: "research-guide.import" });
    }

    function startMechanismQuestion() {
      var api = commands();
      var seed = seedQuestion();
      if (!api || typeof api.startResearch !== "function") {
        setStatus(t("next.guide.status.mechanism_blocked"));
        return { ok: false, error: "commands unavailable" };
      }
      var moved = api.startResearch({ questionRef: seed, source: "research-guide.mechanism-template" });
      if (moved && moved.ok === false && moved.cancelled) setStatus(t("next.guide.status.mechanism_blocked"));
      else setStatus(t("next.guide.status.mechanism", { question: seed.text }));
      return moved;
    }

    /**
     * 「继续项目」 opens the REAL project picker (the shell's own button). No
     * project is invented, no list is mocked, and a missing control is reported
     * instead of silently doing nothing.
     */
    function openProjectPicker() {
      var d = doc();
      var button = d && d.getElementById ? d.getElementById("acp-project-btn") : null;
      if (!button) {
        setStatus(t("next.guide.status.picker_missing"));
        return { ok: false, error: "project picker unavailable" };
      }
      if (typeof button.click === "function") button.click();
      else if (typeof button.focus === "function") button.focus();
      setStatus(t("next.guide.status.picker"));
      return { ok: true, target: "acp-project-btn" };
    }

    /* ── mount ──────────────────────────────────────────────────────────── */

    function build() {
      root = el("div", "acp-guide-mod", null);
      root.setAttribute("data-guide-module", MODULE_ID);
      var card = el("div", "acp-guide-card", null);

      var kicker = i18nNode("p", "acp-guide-kicker", "shell.guide.kicker");
      var title = i18nNode("h2", "acp-guide-title", "shell.guide.title");
      title.setAttribute("id", "acp-guide-mod-title");
      var lead = i18nNode("p", "acp-guide-lead", "shell.guide.lead");

      var entries = el("div", "acp-guide-entries", null);
      entries.setAttribute("role", "group");
      entries.setAttribute("aria-label", t("next.guide.entries_label"));
      entries.setAttribute("data-i18n-aria", "next.guide.entries_label");

      var draw = entry({
        id: "draw",
        labelKey: "shell.guide.draw",
        hintKey: "shell.guide.draw_unavailable",
        noteId: "acp-guide-mod-draw-note",
        unavailable: true,
        run: function () { /* unreachable: the button is disabled */ }
      });
      var importEntry = entry({
        id: "import",
        labelKey: "shell.guide.import",
        hintKey: "shell.guide.import_hint",
        run: startImport
      });
      var mechanism = entry({
        id: "mechanism",
        labelKey: "next.guide.mechanism",
        hintKey: "next.guide.mechanism_hint",
        run: startMechanismQuestion
      });
      var cont = entry({
        id: "continue",
        labelKey: "shell.guide.continue",
        hintKey: "shell.guide.continue_hint",
        run: openProjectPicker
      });
      [draw, importEntry, mechanism, cont].forEach(function (button) { entries.appendChild(button); });

      var status = el("p", "acp-guide-status", "");
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      status.hidden = true;

      var note = i18nNode("p", "acp-guide-note", "shell.guide.offline");
      note.setAttribute("data-guide-note", "local-draft");

      card.appendChild(kicker);
      card.appendChild(title);
      card.appendChild(lead);
      card.appendChild(entries);
      card.appendChild(status);
      card.appendChild(note);
      root.appendChild(card);

      return {
        root: root,
        card: card,
        entries: entries,
        draw: draw,
        importEntry: importEntry,
        mechanism: mechanism,
        continueEntry: cont,
        status: status
      };
    }

    function mount(host) {
      var target = host || (deps && deps.panel && deps.panel.bodyEl) || doc().createElement("div");
      if (!target || disposed) return null;
      ui = build();
      target.appendChild(ui.root);
      applyContext(deps.context ? deps.context.getSnapshot() : null);
      return { ok: true, moduleId: MODULE_ID };
    }

    function applyContext(snapshot) {
      projectId = snapshot && snapshot.projectId ? String(snapshot.projectId) : "";
      if (root && root.setAttribute) {
        root.setAttribute("data-guide-project", projectId ? "selected" : "none");
        // The Guide states the shell's rule instead of inventing a project: with
        // no project the draft is local, and that is what the note says.
        root.setAttribute("data-guide-mode", projectId ? "project-selected" : "entry");
      }
    }

    function updateContext(snapshot) {
      if (disposed) return;
      applyContext(snapshot || null);
    }

    function dispose() {
      disposed = true;
      if (ui && ui.root && ui.root.parentNode && ui.root.parentNode.removeChild) {
        try { ui.root.parentNode.removeChild(ui.root); } catch (error) { /* host already gone */ }
      }
      ui = {};
      root = null;
    }

    return {
      mount: mount,
      updateContext: updateContext,
      suspend: function () { /* the Guide keeps no request and no timer */ },
      resume: function () { /* nothing to rebuild: the DOM is still mounted */ },
      dispose: dispose,
      // Test seams: the four entries, the question seed and the story so far.
      _entries: function () {
        return { draw: ui.draw, import: ui.importEntry, mechanism: ui.mechanism, continue: ui.continueEntry };
      },
      _root: function () { return root; },
      _seedQuestion: seedQuestion,
      _status: function () { return lastStatus; },
      _state: function () { return { moduleId: MODULE_ID, projectId: projectId, status: lastStatus }; },
      _actions: { import: startImport, mechanism: startMechanismQuestion, continueProject: openProjectPicker }
    };
  }

  window.ACPNextModules = window.ACPNextModules || {};
  window.ACPNextModules[MODULE_ID] = { descriptor: DESCRIPTOR, factory: create };
})();

