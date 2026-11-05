/* file: js/modules/structure-import/module.js */
/* B view: real structure import only. No drawing surface or implied Ketcher capability.
 *
 * ACP3 A-PR7 extension — the intake half of 导入 → 诊断 → 计划预览:
 *   - a successful server parse now offers two EXPLICIT next actions,
 *     「用该结构做化学诊断」 and 「生成科学计划预览」, carrying the SAME source
 *     reference into the diagnostics / plan-preview panels;
 *   - nothing is submitted automatically, here or there: the next action only
 *     performs a zero-side-effect read (POST /api/v2/chemistry/{diagnostics,
 *     compile-preview}) and never creates a task or a draft;
 *   - the existing honest notice stays: the 2D drawing surface is NOT integrated
 *     and this module never pretends otherwise.
 *
 * Cross-panel state: the WorkspaceContext `structureRef` field is the single
 * carrier (ACPShell.context.setFocus). The panel hop reuses the shell's own
 * resolution primitive (`ACPShell.layout.findPanelFor`, the same lookup
 * commands.js:43 uses) and the panel's `loadSource(ref)` instance method — no
 * second state store, no second navigation table, and no new command surface.
 */
(function () {
  "use strict";
  function create(deps) {
    var doc = document, disposed = false, generation = 0, parsed = null, lastFilename = "", lastInput = "";
    function el(tag, cls, text) { var n = doc.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
    function request(path, options) {
      var base = window.ACPShell.env ? window.ACPShell.env.apiBase() : "/api/v1";
      return window.ACPClient.transport.request(base + path, options);
    }
    function shell() { return window.ACPShell || null; }

    /**
     * Shell dictionary first, then the zh literal beside it. The strings that
     * already shipped here stay zh-only on purpose; only the A-PR7 additions are
     * bilingual (keys under next.import.*).
     */
    function t(key, fallback) {
      var s = shell();
      var i18n = s && s.i18n;
      if (i18n && typeof i18n.t === "function") {
        var value = i18n.t(key);
        if (value && value !== key) return value;
      }
      return fallback == null ? key : fallback;
    }

    /** The source reference handed to every downstream chemistry panel. */
    function sourceRef(action) {
      if (!parsed) return null;
      return {
        // `kind`/`text` keep the reference readable by the existing
        // structure-render and configuration hops.
        source: "structure-import",
        kind: "inline-xyz",
        text: parsed.xyz || "",
        // `content` is what the user imported, verbatim — the preview endpoints
        // parse it server-side (the UI never parses chemistry itself).
        content: lastInput,
        format: "auto",
        filename: lastFilename,
        asset: {
          formula: parsed.formula || null,
          atom_count: parsed.atom_count == null ? null : parsed.atom_count,
          charge: parsed.charge == null ? null : parsed.charge,
          multiplicity: parsed.multiplicity == null ? null : parsed.multiplicity,
        },
        // The user's click is the explicit instruction; each panel runs ONE
        // zero-side-effect read for it and never again for the same input.
        action: action,
      };
    }

    /** Publish the reference, then let the shell focus the owning panel. */
    function handOff(action, providesTag) {
      var ref = sourceRef(action);
      if (!ref) return false;
      var s = shell();
      if (s && s.context && typeof s.context.setFocus === "function") {
        s.context.setFocus({ structureRef: ref }, "structure-import:" + action);
      }
      var target = s && s.layout && typeof s.layout.findPanelFor === "function"
        ? s.layout.findPanelFor("structureRef", providesTag)
        : null;
      if (target && s.layout && typeof s.layout.switchWorkspace === "function" && target.workspaceId) {
        s.layout.switchWorkspace(target.workspaceId, { focusTarget: target.instanceId });
      }
      // A mounted instance gets the reference immediately; one that mounts from
      // the switch above reads it from the context snapshot.
      if (target && target.instance && typeof target.instance.loadSource === "function") {
        try { target.instance.loadSource(ref); } catch (error) { /* panel is gone; context still carries it */ }
      }
      // The context write always happened; the return value says whether a panel
      // of THIS layout is there to receive it (the caller says so plainly).
      return !!target;
    }

    function mount(host) {
      var page = el("div", "acp-import-page");
      var notice = el("div", "acp-import-notice"); notice.innerHTML = "<strong>二维绘制器尚未集成</strong><span>当前可使用真实 SMILES / XYZ / SDF / MOL / GJF / ORCA 导入。导入不会提交计算。</span>"; page.appendChild(notice);
      var work = el("div", "acp-import-work");
      var tools = el("aside", "acp-import-tools"); tools.setAttribute("aria-label", "绘制工具可用性");
      ["选择", "单键 / 双键", "环与元素", "立体化学"].forEach(function (label) { var b = el("button", "", label + " · 待集成"); b.type = "button"; b.disabled = true; tools.appendChild(b); }); work.appendChild(tools);
      var paper = el("div", "acp-import-paper"); var title = el("h2", "", "导入结构"); var hint = el("p", "", "粘贴结构文本或选择文件；服务端解析成功后可做化学诊断、查看科学计划预览，或进入三维结构与任务配置。");
      var label = el("label", "", "结构内容"); var textarea = doc.createElement("textarea"); textarea.id = "acp-structure-import-text"; textarea.setAttribute("aria-label", "结构内容"); textarea.placeholder = "例如：CCO，或粘贴 XYZ 坐标…"; label.appendChild(textarea);
      var file = doc.createElement("input"); file.type = "file"; file.setAttribute("aria-label", "选择结构文件"); file.accept = ".xyz,.sdf,.mol,.gjf,.com,.inp,.txt";
      var actions = el("div", "acp-import-actions"); var parse = el("button", "acp-btn acp-btn--primary", "解析结构"); parse.type = "button"; var view = el("button", "acp-btn", "进入三维结构"); view.type = "button"; view.disabled = true; var configure = el("button", "acp-btn", "为此结构配置任务"); configure.type = "button"; configure.disabled = true; actions.appendChild(parse); actions.appendChild(view); actions.appendChild(configure);
      var status = el("p", "acp-import-status", "尚未导入结构"); status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
      paper.appendChild(title); paper.appendChild(hint); paper.appendChild(label); paper.appendChild(file); paper.appendChild(actions); paper.appendChild(status);

      // ── ACP3 next actions (only after a successful parse) ──
      var next = el("section", "acp-import-next");
      next.setAttribute("aria-label", "化学诊断与计划预览");
      next.hidden = true;
      var nextTitle = el("h3", "", t("next.import.next_title", "下一步：化学诊断与计划预览"));
      var nextHint = el("p", "acp-import-next-hint", t("next.import.next_hint", "两者都是只读预览：只在点击后读取服务端结果，不创建任务、不提交计算。"));
      var nextActions = el("div", "acp-import-next-actions");
      var diagnose = el("button", "acp-btn", t("next.import.action.diagnostics", "用该结构做化学诊断")); diagnose.type = "button";
      diagnose.setAttribute("data-import-next", "diagnostics");
      diagnose.disabled = true;
      var preview = el("button", "acp-btn", t("next.import.action.preview", "生成科学计划预览")); preview.type = "button";
      preview.setAttribute("data-import-next", "plan-preview");
      preview.disabled = true;
      nextActions.appendChild(diagnose); nextActions.appendChild(preview);
      next.appendChild(nextTitle); next.appendChild(nextHint); next.appendChild(nextActions);
      var nextStatus = el("p", "acp-import-next-status", "");
      nextStatus.setAttribute("role", "status"); nextStatus.setAttribute("aria-live", "polite");
      next.appendChild(nextStatus);
      paper.appendChild(next);

      work.appendChild(paper); page.appendChild(work); host.appendChild(page);

      function setReady(asset) { parsed = asset; view.disabled = !(asset && asset.xyz); configure.disabled = !(asset && asset.xyz); next.hidden = !(asset && asset.xyz); diagnose.disabled = !(asset && asset.xyz); preview.disabled = !(asset && asset.xyz); var bits = []; if (asset.formula) bits.push(asset.formula); if (asset.atom_count != null) bits.push(asset.atom_count + " 个原子"); if (asset.charge != null) bits.push("电荷 " + asset.charge); if (asset.multiplicity != null) bits.push("自旋 " + asset.multiplicity); status.textContent = "解析成功" + (bits.length ? " · " + bits.join(" · ") : ""); }
      function run() {
        var content = textarea.value.trim(); if (!content) { status.textContent = "请先粘贴结构文本或选择文件。"; textarea.focus(); return; }
        var gen = ++generation; parsed = null; view.disabled = configure.disabled = true; parse.disabled = true; parse.textContent = "解析中…"; status.textContent = "正在由服务端解析结构…";
        // A new input invalidates the previous next-action target immediately.
        next.hidden = true; diagnose.disabled = true; preview.disabled = true; nextStatus.textContent = "";
        lastInput = content;
        request("/structures/parse", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: content, format: "auto", filename: lastFilename }), timeoutMs: 0 }).then(function (body) {
          if (disposed || gen !== generation) return;
          if (!body || body.ok === false || !Array.isArray(body.structures) || !body.structures.length || !body.structures[0].xyz) throw new Error(body && body.errors && body.errors[0] || "未解析到可显示的三维结构");
          setReady(body.structures[0]);
        }).catch(function (e) { if (!disposed && gen === generation) status.textContent = "结构解析失败：" + ((e && e.message) || String(e)); }).then(function () { if (!disposed && gen === generation) { parse.disabled = false; parse.textContent = "解析结构"; } });
      }
      function open(ref, config) { if (!parsed || !parsed.xyz) return; var payload = { kind: "inline-xyz", text: parsed.xyz, frameIndex: 0, source: "structure-import" }; if (config) { deps.commands.openConfiguration(payload); } else { deps.commands.openStructure(payload); } }
      parse.addEventListener("click", run); view.addEventListener("click", function () { open(parsed, false); }); configure.addEventListener("click", function () { open(parsed, true); });
      diagnose.addEventListener("click", function () {
        if (!parsed) return;
        var moved = handOff("diagnose", "chemistry.diagnostics");
        nextStatus.textContent = moved
          ? t("next.import.moved.diagnostics", "已把该结构交给化学诊断面板（只读检查，未提交任何任务）。")
          : t("next.import.no_panel.diagnostics", "当前布局没有化学诊断面板：可在「配置布局」中把 chemistry-diagnostics 放到任一位置。");
      });
      preview.addEventListener("click", function () {
        if (!parsed) return;
        var moved = handOff("preview", "chemistry.plan");
        nextStatus.textContent = moved
          ? t("next.import.moved.preview", "已把该结构交给计划预览面板（只读预览，未提交任何任务）。")
          : t("next.import.no_panel.preview", "当前布局没有计划预览面板：可在「配置布局」中把 plan-preview 放到任一位置。");
      });
      file.addEventListener("change", function () { var f = file.files && file.files[0]; if (!f) return; lastFilename = f.name || ""; f.text().then(function (text) { if (!disposed) { textarea.value = text; run(); } }).catch(function (e) { status.textContent = "文件读取失败：" + e.message; }); });
    }
    return { mount: mount, updateContext: function () {}, dispose: function () { disposed = true; generation += 1; } };
  }
  window.ACPNextModules = window.ACPNextModules || {};
  window.ACPNextModules["structure-import"] = { descriptor: { id: "structure-import", interfaceVersion: 1, version: "0.2.0", provides: ["structure.import"], binds: [], hosts: ["acp-web"], supportedInstancing: "single" }, factory: create };
})();

