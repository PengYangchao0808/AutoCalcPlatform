/*
 * ACP Next Shell — external RPH-P snapshot source (ACP-NEXT P4).
 *
 * Authority: docs/reference/next-change/ACP_NEXT_Molecule_Workspace_Implementation_20261203.md
 * §3 (data contract C, the read-only projection endpoint) and §4 (the frontend
 * seam table: "RPH 前端适配 → 新增 frontend/js/client/rph-p-snapshot-source.js
 * — 只做 DTO 绑定；调用契约 C；外部快照横幅；不写 ACPNetworkCache").
 *
 * This file is that seam, kept in the shell layer because it is shell chrome
 * (a picker modal + a provenance banner), not a chemistry client. It owns:
 *
 *   - GET  /api/v2/rph-p/snapshots?root=<dir>  (list real snapshots only)
 *   - POST /api/v2/rph-p/project {path}        (server-side projection; the
 *     frontend never parses RPH SMILES and never computes identity/energy)
 *   - the ONLY write in this module is a display binding: the server-supplied
 *     `depictions[<species_node_id>]` SVG is copied onto
 *     `species.metadata.depiction = {svg, version: "rph-1"}`, which is the
 *     existing read-only depiction path of reaction-network. Nothing is
 *     fetched or prepared here.
 *
 * It is NOT a second graph source: reaction-network's graphSourceRef() returns
 * this object only while it is active, and fetchGraph() answers from the
 * already-projected snapshot. It never writes ACPNetworkCache and never writes
 * an ACP project/network database. The projection's own payload `project_id`
 * ("rph-p:<snapshot>") deliberately differs from the shell project id
 * ("rph-snapshot:<snapshot>"), so reaction-network's existing publishScope()
 * refuses to publish the external graph into the ACP mini-network cache.
 *
 * The banner states the provenance boundary in one fixed sentence and closes
 * the snapshot (deactivate → the project context is cleared) — the real task
 * data is never mixed with external, non-live snapshot data.
 */
window.ACPShell = window.ACPShell || {};
(function () {
  "use strict";

  var PROJECTION_SCHEMA = "acp3.rph-p.projection.v1";
  var GRAPH_SCHEMA = "acp3.chemistry.graph.v2";
  var PROJECT_PREFIX = "rph-snapshot:";
  var DEPICTION_VERSION = "rph-1";
  var SOURCE_NAME_KEY = "rph_p.source.name";
  var LIST_TIMEOUT_MS = 20000;
  var PROJECT_TIMEOUT_MS = 90000;
  // Default empty root asks the backend to scan all configured RPH result roots;
  // callers/tests can pass any explicit directory path.
  var DEFAULT_ROOT = "";

  // zh-CN fallbacks only for hosts without the shell dictionary (module tests).
  // The shipped copy lives in js/shell/i18n.js, zh-CN + en-US, mirrored.
  var FALLBACK = {
    "rph_p.picker.title": "导入 RPH 结果",
    "rph_p.picker.root": "结果目录",
    "rph_p.picker.root_hint": "扫描 RPH 快照、批次目录或机理图，登记为独立的 ACP 项目",
    "rph_p.picker.root_placeholder": "留空扫描默认全部 RPH 目录，或输入本地目录路径…",
    "rph_p.picker.refresh": "扫描",
    "rph_p.picker.close": "关闭",
    "rph_p.picker.loading": "正在扫描 RPH 结果…",
    "rph_p.picker.projecting": "正在登记独立项目…",
    "rph_p.picker.empty": "该目录下未发现 RPH 结果。",
    "rph_p.picker.count": "共发现 {count} 项 RPH 结果",
    "rph_p.picker.error": "RPH 扫描失败：{message}",
    "rph_p.picker.project_error": "RPH 登记失败：{message}",
    "rph_p.picker.batch": "记录 {records} · 体系 {systems}",
    "rph_p.picker.generated": "更新于 {time}",
    "rph_p.picker.open": "登记并打开",
    "rph_p.picker.open_existing": "打开已登记项目",
    "rph_p.picker.register_all": "全部登记为独立项目",
    "rph_p.picker.mode_batch": "整批建独立项目",
    "rph_p.picker.mode_system": "按体系拆分建项目",
    "rph_p.picker.registered_count": "已登记 {count} 个项目",
    "rph_p.picker.register_done": "已登记 {created} 个新项目（已存在 {existing}，更新 {updated}）",
    "rph_p.picker.preset_all": "全部默认目录",
    "rph_p.picker.preset_snapshot": "RPH-P 快照",
    "rph_p.picker.preset_v5": "RPH .v5_local",
    "rph_p.picker.kind.rphp_snapshot": "RPH-P 快照",
    "rph_p.picker.kind.rph_batch": "RPH 批次",
    "rph_p.picker.kind.rph_m0_graph": "RPH 机理图",
    "rph_p.banner.text": "外部 RPH-P 快照 · 未写入 ACP 项目 · 非实时任务数据",
    "rph_p.banner.close": "关闭外部快照",
    "rph_p.source.name": "RPH-P 快照",
    "rph_p.error.transport": "ACP 传输层不可用，无法读取 RPH 结果。",
    "rph_p.error.not_active": "RPH-P 快照未激活，无法读取图。",
    "rph_p.error.project_mismatch": "当前激活的是外部 RPH-P 快照（{id}）；请先关闭快照横幅再打开 ACP 项目。",
    "rph_p.error.invalid": "RPH-P 投影响应不符合 acp3.rph-p.projection.v1。"
  };

  function createSource(overrides) {
    var deps = overrides || {};
    var state = {
      active: null,       // {projectId, graph, snapshot, batch, systems, diagnostics, depictions, meta}
      modal: null,        // {overlay, dialog, input, refresh, registerAll, status, list, closeButton, onKeydown}
      banner: null,
      bannerResize: null,
      lastFocus: null,
      root: DEFAULT_ROOT,
      mode: "batch",      // "batch" | "per_system"
      items: [],
      busy: false
    };

    /* ── host seams (lazy: the shell may bootstrap after this file) ───────── */

    function winRoot() {
      if (deps.win) return deps.win;
      if (window.ACPShell && window.ACPShell.env && typeof window.ACPShell.env.win === "function") {
        return window.ACPShell.env.win();
      }
      return typeof window !== "undefined" ? window : null;
    }

    function docRoot() {
      if (deps.doc) return deps.doc;
      if (window.ACPShell && window.ACPShell.env && typeof window.ACPShell.env.doc === "function") {
        return window.ACPShell.env.doc();
      }
      return typeof document !== "undefined" ? document : null;
    }

    function shellContext() {
      if (deps.context) return deps.context;
      return window.ACPShell && window.ACPShell.context ? window.ACPShell.context : null;
    }

    function shellCommands() {
      if (deps.commands) return deps.commands;
      return window.ACPShell && window.ACPShell.commands ? window.ACPShell.commands : null;
    }

    function t(key, vars) {
      var text;
      var dict = deps.i18n || (window.ACPShell && window.ACPShell.i18n) || null;
      try {
        text = dict && typeof dict.t === "function" ? dict.t(key) : key;
      } catch (error) {
        text = key;
      }
      if (!text || text === key) text = FALLBACK[key] || key;
      if (vars) {
        Object.keys(vars).forEach(function (name) {
          text = text.split("{" + name + "}").join(String(vars[name]));
        });
      }
      return text;
    }

    function apiV2Base() {
      if (window.ACPShell && window.ACPShell.env && typeof window.ACPShell.env.apiV2Base === "function") {
        return window.ACPShell.env.apiV2Base();
      }
      return "/api/v2";
    }

    /** One HTTP read through the shell transport. `path` is v2-relative. */
    function requestV2(path, options) {
      if (typeof deps.request === "function") return Promise.resolve(deps.request(path, options));
      var win = winRoot();
      var client = win && win.ACPClient;
      if (!client || !client.transport || typeof client.transport.request !== "function") {
        return Promise.reject(new Error(t("rph_p.error.transport")));
      }
      return Promise.resolve(client.transport.request(apiV2Base() + path, options));
    }

    function errorMessage(error) {
      return error && error.message ? String(error.message) : String(error || "");
    }

    function el(tag, className, text) {
      var d = docRoot();
      var node = d.createElement(tag);
      if (className) node.className = className;
      if (text != null) node.textContent = text;
      return node;
    }

    function shellRoot() {
      var d = docRoot();
      if (!d) return null;
      var shell = typeof d.getElementById === "function" ? d.getElementById("acp-shell") : null;
      return shell || d.body || null;
    }

    function topbarNode() {
      var d = docRoot();
      if (!d) return null;
      if (typeof d.querySelector === "function") {
        try {
          var found = d.querySelector(".acp-shell-topbar");
          if (found) return found;
        } catch (error) { /* stub document without selector support */ }
      }
      return null;
    }

    function dispatchEvent(name, detail) {
      var d = docRoot();
      if (!d || typeof d.dispatchEvent !== "function") return;
      try {
        var win = winRoot();
        var Ctor = win && win.CustomEvent;
        var event = Ctor ? new Ctor(name, { detail: detail || {} }) : { type: name, detail: detail || {} };
        d.dispatchEvent(event);
      } catch (error) { /* an event emitter failure must not break activation */ }
    }

    /* ── picker modal ────────────────────────────────────────────────────── */

    function setStatus(text, kind) {
      if (!state.modal) return;
      var status = state.modal.status;
      if (!status) return;
      status.textContent = text || "";
      status.className = "acp-rph-p-status" + (kind ? " is-" + kind : "");
    }

    function setBusy(busy) {
      state.busy = !!busy;
      if (!state.modal) return;
      if (state.modal.refresh) state.modal.refresh.disabled = state.busy;
      if (state.modal.registerAll) state.modal.registerAll.disabled = state.busy || !state.items.length;
      if (state.modal.list) {
        var buttons = state.modal.list.querySelectorAll ? state.modal.list.querySelectorAll("button") : [];
        for (var i = 0; i < buttons.length; i += 1) buttons[i].disabled = state.busy;
      }
      if (state.modal.closeButton) state.modal.closeButton.disabled = false;
    }

    function clearList() {
      if (!state.modal || !state.modal.list) return;
      state.modal.list.replaceChildren();
    }

    function closePicker() {
      if (!state.modal) return;
      var overlay = state.modal.overlay;
      var lastFocus = state.lastFocus;
      if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
      if (overlay && state.modal.onKeydown) overlay.removeEventListener("keydown", state.modal.onKeydown);
      state.modal = null;
      state.lastFocus = null;
      if (lastFocus && typeof lastFocus.focus === "function") {
        try { lastFocus.focus(); } catch (error) { /* the opener may be gone */ }
      }
    }

    function trapFocus(event) {
      if (!state.modal || !state.modal.overlay || !state.modal.overlay.querySelectorAll) return;
      var focusable = [];
      var candidates = state.modal.overlay.querySelectorAll("input, button");
      for (var i = 0; i < candidates.length; i += 1) {
        if (!candidates[i].disabled) focusable.push(candidates[i]);
      }
      if (!focusable.length) return;
      var d = docRoot();
      var active = d && d.activeElement ? d.activeElement : null;
      var index = focusable.indexOf(active);
      var next = index;
      if (event.shiftKey) next = index <= 0 ? focusable.length - 1 : index - 1;
      else next = index === -1 || index === focusable.length - 1 ? 0 : index + 1;
      if (event.preventDefault) event.preventDefault();
      try { focusable[next].focus(); } catch (error) { /* no focus in this host */ }
    }

    function buildModal() {
      var d = docRoot();
      var overlay = el("div", "acp-rph-p-overlay");
      overlay.setAttribute("data-rphp-overlay", "true");
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-labelledby", "acp-rph-p-title");
      var dialog = el("div", "acp-rph-p-dialog");
      overlay.appendChild(dialog);

      var head = el("div", "acp-rph-p-head");
      var title = el("h2", "acp-rph-p-title", t("rph_p.picker.title"));
      title.setAttribute("id", "acp-rph-p-title");
      var headClose = el("button", "acp-rph-p-close", "×");
      headClose.type = "button";
      headClose.setAttribute("aria-label", t("rph_p.picker.close"));
      headClose.setAttribute("data-rphp-action", "close");
      headClose.addEventListener("click", function () { closePicker(); });
      head.appendChild(title);
      head.appendChild(headClose);
      dialog.appendChild(head);

      var note = el("p", "acp-rph-p-note", t("rph_p.picker.root_hint"));
      dialog.appendChild(note);

      var rootRow = el("div", "acp-rph-p-root");
      var rootLabel = el("label", "acp-rph-p-root-label");
      var rootCaption = el("span", "acp-rph-p-root-caption", t("rph_p.picker.root"));
      var input = el("input", "acp-rph-p-root-input");
      input.type = "text";
      input.value = state.root;
      input.setAttribute("placeholder", t("rph_p.picker.root_placeholder"));
      input.setAttribute("spellcheck", "false");
      input.setAttribute("autocomplete", "off");
      input.setAttribute("data-rphp-root", "true");
      rootLabel.appendChild(rootCaption);
      rootLabel.appendChild(input);
      var refresh = el("button", "acp-rph-p-btn acp-rph-p-btn--primary", t("rph_p.picker.refresh"));
      refresh.type = "button";
      refresh.setAttribute("data-rphp-action", "refresh");
      refresh.addEventListener("click", function () { loadSnapshots(input.value); });
      rootRow.appendChild(rootLabel);
      rootRow.appendChild(refresh);
      dialog.appendChild(rootRow);

      var toolbar = el("div", "acp-rph-p-toolbar");
      var presets = el("div", "acp-rph-p-presets");
      [
        { label: t("rph_p.picker.preset_all"), path: "" },
        { label: t("rph_p.picker.preset_snapshot"), path: "E:\\Calculations\\AI4S_ML_Studys\\Phobol\\_scratch\\rph_p_snapshot" },
        { label: t("rph_p.picker.preset_v5"), path: "E:\\Calculations\\AI4S_ML_Studys\\Phobol\\RPH\\.v5_local" }
      ].forEach(function (preset) {
        var pbtn = el("button", "acp-rph-p-chip", preset.label);
        pbtn.type = "button";
        pbtn.addEventListener("click", function () {
          input.value = preset.path;
          loadSnapshots(preset.path);
        });
        presets.appendChild(pbtn);
      });
      toolbar.appendChild(presets);

      var modeGroup = el("div", "acp-rph-p-modes");
      modeGroup.setAttribute("role", "radiogroup");
      var modeButtons = [];
      [["batch", t("rph_p.picker.mode_batch")], ["per_system", t("rph_p.picker.mode_system")]].forEach(function (spec) {
        var mbtn = el("button", "acp-rph-p-chip" + (state.mode === spec[0] ? " is-active" : ""), spec[1]);
        mbtn.type = "button";
        mbtn.setAttribute("role", "radio");
        mbtn.setAttribute("aria-checked", state.mode === spec[0] ? "true" : "false");
        mbtn.setAttribute("data-rphp-mode", spec[0]);
        mbtn.addEventListener("click", function () {
          state.mode = spec[0];
          modeButtons.forEach(function (b) {
            var active = b.getAttribute("data-rphp-mode") === state.mode;
            b.className = "acp-rph-p-chip" + (active ? " is-active" : "");
            b.setAttribute("aria-checked", active ? "true" : "false");
          });
        });
        modeButtons.push(mbtn);
        modeGroup.appendChild(mbtn);
      });
      toolbar.appendChild(modeGroup);
      dialog.appendChild(toolbar);

      var statusRow = el("div", "acp-rph-p-status-row");
      var status = el("div", "acp-rph-p-status", "");
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      status.setAttribute("data-rphp-status", "true");
      var registerAll = el("button", "acp-rph-p-btn", t("rph_p.picker.register_all"));
      registerAll.type = "button";
      registerAll.disabled = true;
      registerAll.setAttribute("data-rphp-action", "register-all");
      registerAll.addEventListener("click", function () {
        var paths = state.items.map(function (it) { return it && it.path; }).filter(Boolean);
        if (paths.length) registerPaths(paths);
      });
      statusRow.appendChild(status);
      statusRow.appendChild(registerAll);
      dialog.appendChild(statusRow);

      var list = el("div", "acp-rph-p-list");
      list.setAttribute("role", "list");
      list.setAttribute("data-rphp-list", "true");
      dialog.appendChild(list);

      var footer = el("div", "acp-rph-p-footer");
      var close = el("button", "acp-rph-p-btn", t("rph_p.picker.close"));
      close.type = "button";
      close.setAttribute("data-rphp-action", "cancel");
      close.addEventListener("click", function () { closePicker(); });
      footer.appendChild(close);
      dialog.appendChild(footer);

      var onKeydown = function (event) {
        if (!event) return;
        if (event.key === "Escape") {
          if (event.preventDefault) event.preventDefault();
          closePicker();
          return;
        }
        if (event.key === "Tab") trapFocus(event);
      };
      overlay.addEventListener("keydown", onKeydown);

      var root = shellRoot();
      if (!root) return null;
      state.lastFocus = d && d.activeElement ? d.activeElement : null;
      root.appendChild(overlay);
      state.modal = {
        overlay: overlay, dialog: dialog, input: input, refresh: refresh, registerAll: registerAll,
        status: status, list: list, closeButton: headClose, onKeydown: onKeydown
      };
      try { input.focus(); } catch (error) { /* no focus in this host */ }
      return state.modal;
    }

    function openRegisteredProject(project) {
      if (!project || !project.project_id) return;
      if (state.active) deactivate();
      var pid = String(project.project_id);
      var pname = String(project.name || pid);
      closePicker();
      var switcher = window.ACPShell && window.ACPShell.projectSwitcher;
      var ctx = shellContext();
      var commands = shellCommands();
      var afterFocus = function () {
        if (ctx && typeof ctx.setFocus === "function") {
          try { ctx.setFocus({ projectId: pid, projectName: pname }, "rph-register"); } catch (error) { /* context closed */ }
        }
        if (commands && typeof commands.switchSurface === "function") {
          try { commands.switchSurface("chemical-network", { source: "rph-register" }); } catch (error) { /* best-effort */ }
        }
      };
      if (switcher && typeof switcher.refresh === "function") {
        Promise.resolve(switcher.refresh()).then(afterFocus, afterFocus);
      } else {
        afterFocus();
      }
    }

    function snapshotButton(snapshot) {
      var path = snapshot && snapshot.path ? String(snapshot.path) : "";
      var id = snapshot && snapshot.id ? String(snapshot.id) : "";
      var kind = snapshot && snapshot.kind ? String(snapshot.kind) : "rphp_snapshot";
      var batch = snapshot && snapshot.batch && typeof snapshot.batch === "object" ? snapshot.batch : {};
      var regList = Array.isArray(snapshot && snapshot.registered_projects) ? snapshot.registered_projects : [];

      var card = el("div", "acp-rph-p-item");
      card.setAttribute("role", "listitem");
      card.setAttribute("data-rphp-snapshot-path", path);
      card.setAttribute("data-rphp-snapshot-id", id);

      var info = el("div", "acp-rph-p-item-info");
      var topLine = el("div", "acp-rph-p-item-top");
      var displayName = snapshot && snapshot.name ? String(snapshot.name) : (path ? path.split(/[\\/]/).pop() : (id || t("rph_p.picker.open")));
      topLine.appendChild(el("strong", "acp-rph-p-item-name", displayName));
      topLine.appendChild(el("span", "acp-badge", t("rph_p.picker.kind." + kind)));
      if (regList.length) {
        topLine.appendChild(el("span", "acp-badge is-registered", t("rph_p.picker.registered_count", { count: regList.length })));
      }
      info.appendChild(topLine);

      var small = el("small", "acp-rph-p-item-meta");
      var bits = [];
      if (batch.records != null || batch.systems != null) {
        bits.push(t("rph_p.picker.batch", {
          records: batch.records == null ? "—" : batch.records,
          systems: batch.systems == null ? "—" : batch.systems
        }));
      }
      if (snapshot && snapshot.generated_at) {
        bits.push(t("rph_p.picker.generated", { time: String(snapshot.generated_at).slice(0, 10) }));
      }
      small.textContent = bits.join(" · ");
      if (bits.length) info.appendChild(small);
      if (path) {
        var pathEl = el("div", "acp-rph-p-item-path", path);
        pathEl.title = path;
        info.appendChild(pathEl);
      }
      card.appendChild(info);

      var rowActions = el("div", "acp-rph-p-item-actions");
      if (regList.length && regList[0] && regList[0].project_id) {
        var openExistingBtn = el("button", "acp-rph-p-btn", t("rph_p.picker.open_existing"));
        openExistingBtn.type = "button";
        openExistingBtn.setAttribute("data-rphp-action", "open-existing");
        openExistingBtn.addEventListener("click", function () { openRegisteredProject(regList[0]); });
        rowActions.appendChild(openExistingBtn);
      }
      var regBtn = el("button", "acp-rph-p-btn acp-rph-p-btn--primary", t("rph_p.picker.open"));
      regBtn.type = "button";
      regBtn.setAttribute("data-rphp-action", "register-one");
      regBtn.addEventListener("click", function () { registerPaths([path]); });
      rowActions.appendChild(regBtn);
      card.appendChild(rowActions);
      return card;
    }

    function renderSnapshots(list) {
      if (!state.modal || !state.modal.list) return;
      state.items = Array.isArray(list) ? list.slice() : [];
      var box = state.modal.list;
      box.replaceChildren();
      state.items.forEach(function (snapshot) {
        if (!snapshot || typeof snapshot !== "object") return;
        box.appendChild(snapshotButton(snapshot));
      });
    }

    function loadSnapshots(rootValue) {
      if (!state.modal) return Promise.resolve([]);
      var value = rootValue == null ? state.root : String(rootValue).trim();
      state.root = value;
      if (state.modal.input) state.modal.input.value = value;
      clearList();
      state.items = [];
      setBusy(true);
      setStatus(t("rph_p.picker.loading"), "loading");
      var url = value
        ? "/rph-p/sources?root=" + encodeURIComponent(value)
        : "/rph-p/sources";
      return requestV2(url, {
        method: "GET",
        timeoutMs: LIST_TIMEOUT_MS
      }).then(function (body) {
        if (!state.modal) return [];
        var list = (body && Array.isArray(body.sources)) ? body.sources
          : (body && Array.isArray(body.snapshots) ? body.snapshots : null);
        if (!list) throw new Error("sources[]");
        renderSnapshots(list);
        setBusy(false);
        setStatus(list.length ? t("rph_p.picker.count", { count: list.length }) : t("rph_p.picker.empty"),
          list.length ? "" : "empty");
        return list;
      }).catch(function (error) {
        if (!state.modal) return [];
        setBusy(false);
        setStatus(t("rph_p.picker.error", { message: errorMessage(error) }), "error");
        return [];
      });
    }

    function registerPaths(paths) {
      if (state.busy || !Array.isArray(paths) || !paths.length) return Promise.resolve(null);
      setBusy(true);
      setStatus(t("rph_p.picker.projecting"), "loading");
      return requestV2("/rph-p/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          paths: paths.map(String),
          mode: state.mode === "per_system" ? "per_system" : "batch",
          if_exists: "reuse"
        }),
        timeoutMs: PROJECT_TIMEOUT_MS
      }).then(function (resp) {
        setBusy(false);
        var primary = resp && resp.primary_project;
        if (primary && primary.project_id) {
          openRegisteredProject(primary);
          return resp;
        }
        var c = (resp && resp.counts) || {};
        setStatus(t("rph_p.picker.register_done", {
          created: c.created || 0, existing: c.existing || 0, updated: c.updated || 0
        }), "");
        loadSnapshots(state.root);
        return resp;
      }).catch(function (error) {
        if (!state.modal) return null;
        setBusy(false);
        setStatus(t("rph_p.picker.project_error", { message: errorMessage(error) }), "error");
        return null;
      });
    }

    function openPicker() {
      if (state.modal) {
        try { state.modal.input.focus(); } catch (error) { /* already open */ }
        return state.modal;
      }
      buildModal();
      if (state.modal) loadSnapshots(state.root);
      return state.modal;
    }

    /* ── projection activation ───────────────────────────────────────────── */

    function depictionSvg(depictions, node) {
      if (!depictions || !node) return null;
      var direct = depictions[node.node_id];
      if (typeof direct === "string" && direct) return direct;
      // Defensive second key: some producers key by the RPH species id.
      var ids = node.metadata && Array.isArray(node.metadata.rph_species_ids) ? node.metadata.rph_species_ids : [];
      for (var i = 0; i < ids.length; i += 1) {
        var candidate = depictions[ids[i]];
        if (typeof candidate === "string" && candidate) return candidate;
      }
      return null;
    }

    /**
     * Bind one real projection into the shell. Read-only: the only write is
     * `species.metadata.depiction` (an already-prepared server SVG), so the
     * existing reaction-network depiction path renders it without a new
     * endpoint, a new fetch or a chemistry computation.
     */
    function activate(projection, meta) {
      if (!projection || projection.schema !== PROJECTION_SCHEMA) {
        throw new Error(t("rph_p.error.invalid"));
      }
      var graph = projection.graph;
      if (!graph || typeof graph !== "object" || Array.isArray(graph) || !Array.isArray(graph.nodes)) {
        throw new Error(t("rph_p.error.invalid"));
      }
      var snapshot = projection.snapshot && typeof projection.snapshot === "object" && !Array.isArray(projection.snapshot)
        ? projection.snapshot : {};
      var snapshotId = snapshot.id == null || snapshot.id === "" ? "" : String(snapshot.id);
      if (!snapshotId) throw new Error(t("rph_p.error.invalid"));

      var depictions = projection.depictions && typeof projection.depictions === "object" && !Array.isArray(projection.depictions)
        ? projection.depictions : {};
      var injected = 0;
      var graphCopy = Object.assign({}, graph);
      graphCopy.nodes = graph.nodes.map(function (node) {
        if (!node || typeof node !== "object" || Array.isArray(node)) return node;
        if (node.layer !== "species") return node;
        var svg = depictionSvg(depictions, node);
        if (!svg) return node;
        var copy = Object.assign({}, node);
        var metadata = node.metadata && typeof node.metadata === "object" && !Array.isArray(node.metadata)
          ? Object.assign({}, node.metadata) : {};
        metadata.depiction = { svg: svg, version: DEPICTION_VERSION };
        copy.metadata = metadata;
        injected += 1;
        return copy;
      });
      graphCopy.edges = Array.isArray(graph.edges) ? graph.edges.slice() : [];

      state.active = {
        projectId: PROJECT_PREFIX + snapshotId,
        // The projection's own project_id stays untouched on the payload; the
        // shell project id differs on purpose (see the file header).
        graph: graphCopy,
        chemicalSpace: projection.chemical_space && typeof projection.chemical_space === "object"
          ? projection.chemical_space : null,
        snapshot: Object.assign({}, snapshot),
        batch: snapshot.batch && typeof snapshot.batch === "object" ? Object.assign({}, snapshot.batch) : null,
        systems: Array.isArray(projection.systems) ? projection.systems : [],
        diagnostics: Array.isArray(projection.diagnostics) ? projection.diagnostics : [],
        depictions: injected,
        meta: meta && typeof meta === "object" ? Object.assign({}, meta) : {}
      };
      showBanner();
      focusSnapshot();
      dispatchEvent("acp:rph-p-activated", {
        projectId: state.active.projectId,
        snapshotId: snapshotId,
        nodes: graphCopy.nodes.length,
        depictions: injected
      });
      return state.active;
    }

    function focusSnapshot() {
      var ctx = shellContext();
      if (!ctx || typeof ctx.setFocus !== "function" || !state.active) return;
      var projectId = state.active.projectId;
      var current = null;
      try { current = ctx.getSnapshot ? ctx.getSnapshot().projectId : null; } catch (error) { current = null; }
      // reaction-network re-reads only on a projectId CHANGE. Re-activating the
      // same snapshot therefore clears first — one real reload, never a stale
      // graph. (The two writes are synchronous, so no empty paint is shown.)
      if (current != null && String(current) === projectId) {
        try { ctx.setFocus({ projectId: null }, "rph-p-snapshot"); } catch (error) { /* context closed */ }
      }
      try {
        ctx.setFocus({ projectId: projectId, projectName: t(SOURCE_NAME_KEY) }, "rph-p-snapshot");
      } catch (error) { /* a failing context write must not break activation */ }
      var commands = shellCommands();
      if (commands && typeof commands.switchSurface === "function") {
        try { commands.switchSurface("chemical-network", { source: "rph-p-snapshot" }); } catch (error) { /* best-effort */ }
      }
    }

    /* ── provenance banner ───────────────────────────────────────────────── */

    function positionBanner() {
      if (!state.banner || !state.banner.style) return;
      var topbar = topbarNode();
      if (!topbar || typeof topbar.getBoundingClientRect !== "function") return;
      var rect = null;
      try { rect = topbar.getBoundingClientRect(); } catch (error) { rect = null; }
      var height = rect ? Number(rect.height) : 0;
      if (height > 0) state.banner.style.top = height + "px";
    }

    function removeBanner() {
      var win = winRoot();
      if (state.bannerResize && win && typeof win.removeEventListener === "function") {
        try { win.removeEventListener("resize", state.bannerResize); } catch (error) { /* no window listener */ }
      }
      state.bannerResize = null;
      if (state.banner && state.banner.parentNode) state.banner.parentNode.removeChild(state.banner);
      state.banner = null;
      var d = docRoot();
      var slot = d && typeof d.getElementById === "function" ? d.getElementById("acp-next-rphp-slot") : null;
      if (slot) slot.hidden = true;
    }

    function showBanner() {
      removeBanner();
      if (!state.active) return;
      var d = docRoot();
      var root = shellRoot();
      if (!d || !root) return;
      var slot = typeof d.getElementById === "function" ? d.getElementById("acp-next-rphp-slot") : null;
      var banner = el("div", "acp-rph-p-banner");
      banner.setAttribute("data-rphp-banner", "true");
      banner.setAttribute("role", "note");
      var text = el("span", "acp-rph-p-banner-text", slot ? "只读快照" : t("rph_p.banner.text"));
      text.setAttribute("data-rphp-banner-text", "true");
      var close = el("button", "acp-rph-p-banner-close", "×");
      close.type = "button";
      close.setAttribute("aria-label", t("rph_p.banner.close"));
      close.setAttribute("data-rphp-action", "banner-close");
      close.addEventListener("click", function () { deactivate(); });
      banner.appendChild(text);
      banner.appendChild(close);
      var batch = state.active.batch || {};
      if (batch.records != null) banner.setAttribute("data-rphp-records", String(batch.records));
      if (batch.systems != null) banner.setAttribute("data-rphp-systems", String(batch.systems));
      banner.title = t("rph_p.banner.text") + (
        (batch.records != null || batch.systems != null)
          ? " · " + t("rph_p.picker.batch", {
              records: batch.records == null ? "—" : batch.records,
              systems: batch.systems == null ? "—" : batch.systems
            })
          : ""
      );
      if (slot) {
        slot.replaceChildren(banner);
        slot.hidden = false;
        state.banner = banner;
      } else {
        var topbar = topbarNode();
        if (topbar && topbar.parentNode) topbar.parentNode.insertBefore(banner, topbar.nextSibling);
        else root.appendChild(banner);
        state.banner = banner;
        positionBanner();
        var win = winRoot();
        if (win && typeof win.addEventListener === "function") {
          state.bannerResize = positionBanner;
          win.addEventListener("resize", state.bannerResize);
        }
      }
    }

    /* ── public seam ─────────────────────────────────────────────────────── */

    function isActive() {
      return !!state.active;
    }

    function activeProjectId() {
      return state.active ? state.active.projectId : null;
    }

    function activeSnapshot() {
      return state.active ? Object.assign({}, state.active.snapshot) : null;
    }

    /**
     * True for the synthetic shell project id of an external snapshot. Exposed
     * so a shell consumer that must NOT treat it as an ACP project (e.g. the
     * hidden task rail's task-view read) can branch on the provenance prefix
     * instead of matching a string by hand.
     */
    function isExternalProjectId(id) {
      return typeof id === "string" && id.indexOf(PROJECT_PREFIX) === 0;
    }

    /**
     * Graph-source adapter (same `{schema, payload}` contract as
     * ACPClient.chemistryGraph). Rejects a foreign project id instead of
     * answering with the external snapshot's graph.
     */
    function fetchGraph(query) {
      if (!state.active) return Promise.reject(new Error(t("rph_p.error.not_active")));
      var wanted = query && query.projectId != null ? String(query.projectId) : "";
      if (wanted && wanted !== state.active.projectId) {
        return Promise.reject(new Error(t("rph_p.error.project_mismatch", { id: state.active.projectId })));
      }
      return Promise.resolve({
        schema: GRAPH_SCHEMA,
        payload: state.active.graph,
        chemical_space: state.active.chemicalSpace || null,
        systems: state.active.systems || []
      });
    }

    function deactivate() {
      var had = !!state.active;
      var projectId = state.active ? state.active.projectId : "";
      var snapshotId = state.active && state.active.snapshot ? state.active.snapshot.id : null;
      state.active = null;
      removeBanner();
      if (state.modal) closePicker();
      var ctx = shellContext();
      if (ctx && typeof ctx.setFocus === "function") {
        var current = null;
        try { current = ctx.getSnapshot ? ctx.getSnapshot().projectId : null; } catch (error) { current = null; }
        // Only clear a project context this module opened; never a real one.
        if (current != null && String(current) === projectId) {
          try { ctx.setFocus({ projectId: null }, "rph-p-snapshot"); } catch (error) { /* context closed */ }
        }
      }
      dispatchEvent("acp:rph-p-deactivated", { projectId: projectId || null, snapshotId: snapshotId });
      return had;
    }

    function init(options) {
      options = options || {};
      ["request", "i18n", "context", "commands", "doc", "win"].forEach(function (name) {
        if (options[name] !== undefined) deps[name] = options[name];
      });
      return api;
    }

    var api = {
      init: init,
      openPicker: openPicker,
      closePicker: closePicker,
      loadSnapshots: loadSnapshots,
      activate: activate,
      isActive: isActive,
      activeProjectId: activeProjectId,
      activeSnapshot: activeSnapshot,
      isExternalProjectId: isExternalProjectId,
      fetchGraph: fetchGraph,
      deactivate: deactivate
    };
    return api;
  }

  var singleton = createSource();
  window.ACPRphPSnapshotSource = singleton;
  ACPShell.rphPSnapshot = {
    create: createSource,
    source: singleton,
    DEFAULT_ROOT: DEFAULT_ROOT,
    PROJECT_PREFIX: PROJECT_PREFIX,
    DEPICTION_VERSION: DEPICTION_VERSION
  };
})();
