/* file: js/modules/research-canvas/module.js */
/*
 * ACP3 A-PR7 / UI-05a — Research Canvas shell.
 *
 * Authority: ACP_Frontend_DSH_Pluginization_Plan_20261102.md
 *   §13.16.5  Canvas 外壳接入现有 structure-import: the BROWSER keeps only the
 *             edit document, the undo history, the layout and the dirty flag;
 *             「解析研究内容」 asks the SERVER for the authoritative
 *             import → Chemical IR result and displays it; a project-less draft
 *             stays local (save / export) because the preview API requires a
 *             real project_id and a placeholder id must never be sent; the
 *             object-save protocol (ChemicalDocument) is a C0 open item, so
 *             「保存到项目」/「确认并进入网络」 stay DISABLED with the reason
 *             and the UI never claims the project network was updated;
 *             the semantic confirmation panel is 540px wide (never wider than
 *             the container − 24px), at most 80% tall, with a summary row, a
 *             scrollable diagnostics region and a ≥60px action area; rows
 *             auto-height; closing keeps the draft; a 422 shows the field
 *             locator from `params.where` and a 409 keeps the local edits and
 *             asks for a re-read; unknown values may be KEPT AS HYPOTHESES
 *             (only computations depending on them are blocked) and several
 *             competing hypotheses may coexist — no either/or arbitration.
 *   §13.16.2  the Canvas is the `drawing` surface route, hosting the existing
 *             structure-import panel (no Ketcher, nothing faked).
 *
 * WHAT THIS MODULE DELIBERATELY DOES NOT DO (ANTI-UI-02)
 *   - it never recomputes molecule identity: kind, digest, bonds, index map and
 *     provenance are the server's answer, rendered as received;
 *   - it never treats "no bonds perceived" as "no bonds": the two sentences the
 *     import / diagnostics panels already ship are REUSED by dictionary key;
 *   - it never reads the parse response's default `charge 0 / multiplicity 1`
 *     as facts — those rows come from the IR the server built, and an unknown
 *     stays an unknown (`{unknown_reason}`);
 *   - it never calls the preview/import facade without a real project;
 *   - it never writes to the project: 保存到项目 and 确认并进入网络 are disabled
 *     while `ChemicalDocument` is undelivered, and no navigation is performed;
 *   - the closed parse → import `source.kind` mapping is NOT re-implemented
 *     here: it is delegated to the hosted structure-import panel's own
 *     `_importSource` seam, and the IR scalar reader to its `_readIrFact`, so
 *     there is exactly one implementation of each.
 */
(function () {
  "use strict";

  var MODULE_ID = "research-canvas";
  var DRAFT_KEY = "acp-next-canvas-draft-v1";
  var HOST_MODULE_ID = "structure-import";
  var TEXT_INPUT_ID = "acp-structure-import-text";
  var UNDO_LIMIT = 50;
  // Roles whose unknown value blocks only the computations that depend on it.
  var HYPOTHESIS_ROLES = ["charge", "multiplicity", "mechanism"];

  var DESCRIPTOR = {
    id: MODULE_ID,
    interfaceVersion: 1,
    version: "0.5.0",
    provides: ["structure.import", "research.canvas"],
    binds: [],
    hosts: ["acp-web"],
    supportedInstancing: "single",
    error: { titleKey: "next.canvas.errorTitle", messageKey: "next.canvas.errorMessage" }
  };

  var ROLE_KEYS = {
    charge: "next.ir.facts.charge",
    multiplicity: "next.ir.facts.multiplicity",
    mechanism: "next.confirm.role.mechanism"
  };

  // Fallback copy for the keys this module adds. Every key above already exists
  // in js/shell/i18n.js (zh-CN + en-US, same batch); this table only keeps an
  // isolated panel readable.
  var ZH = {
    "next.canvas.kicker": "机理绘图 · 本地草稿",
    "next.canvas.title": "记录结构与假设",
    "next.canvas.lead": "导入分子结构，或整理已有计算文件。解析不会启动计算。",
    "next.canvas.doc.clean": "草稿未修改",
    "next.canvas.doc.dirty": "草稿已修改（尚未保存到本地）",
    "next.canvas.action.analyse": "解析研究内容",
    "next.canvas.action.undo": "撤销上一处编辑",
    "next.canvas.action.save_local": "保存本地草稿",
    "next.canvas.action.export": "导出草稿",
    "next.canvas.action.save_project": "保存到项目",
    "next.canvas.action.confirm_network": "确认并进入网络",
    "next.canvas.state.parsing": "正在由服务端解析结构…",
    "next.canvas.state.importing": "正在由服务端生成 Chemical IR…",
    "next.canvas.state.ready": "服务端已返回权威结果：IR 摘要、诊断与来源见语义确认面板。",
    "next.canvas.state.saved": "草稿已保存在本地。",
    "next.canvas.state.exported": "已导出草稿文件。",
    "next.canvas.state.export_failed": "导出失败：当前浏览器不支持下载；草稿仍在编辑器中。",
    "next.canvas.state.kept": "导航前保留了本地草稿。",
    "next.canvas.blocked.project": "未选择项目：草稿只保存在本地（保存/导出）。服务端解析与 IR 需要真实的 project_id，界面不会用占位项目发送请求。",
    "next.canvas.blocked.no_document": "还没有可解析的内容：先粘贴或导入结构。",
    "next.canvas.blocked.save_project": "当前可保存本地草稿或导出；暂不支持将草稿加入网络。",
    "next.canvas.blocked.confirm_network": "草稿尚未加入项目网络，请先保存到本地。",
    "next.canvas.blocked.unavailable": "导入接口不可用：HTTP {status}。草稿仍保存在本地。",
    "next.canvas.blocked.failed": "解析/导入失败：{message}。草稿仍保存在本地。",
    "next.canvas.blocked.module": "结构导入面板不可用：模块未注册。草稿仍可保存/导出。",
    "next.canvas.hosted_label": "真实结构导入（现有面板）",
    "next.canvas.question": "预置问题：{text}（没有选择路径，也没有预填机理）",
    "next.canvas.reasons_title": "为什么这两个动作是禁用的",
    "next.confirm.title": "语义确认",
    "next.confirm.subtitle": "服务端返回的研究对象、诊断与来源；浏览器不重算分子身份。",
    "next.confirm.summary.kind": "导入类型 {kind}",
    "next.confirm.summary.digest": "IR 摘要 {digest}",
    "next.confirm.summary.diagnostics": "诊断 {count} 条",
    "next.confirm.summary.pending": "待确认 {count} 项",
    "next.confirm.section.facts": "服务端 IR 事实",
    "next.confirm.section.source": "来源与可追溯性",
    "next.confirm.section.index": "来源索引映射（{count}）",
    "next.confirm.section.diagnostics": "诊断与提示",
    "next.confirm.section.hypotheses": "未知值与假设",
    "next.confirm.fact.relative_path": "相对路径",
    "next.confirm.index.row": "{uid} → 源索引 {index}",
    "next.confirm.diagnostics.none": "服务端没有返回诊断。",
    "next.confirm.diagnostics.field": "位置：{field}",
    "next.confirm.role.mechanism": "机理候选",
    "next.confirm.hypothesis.keep": "记为假设",
    "next.confirm.hypothesis.value_label": "假设值",
    "next.confirm.hypothesis.note": "未知值可以保留为假设：只有依赖它的计算被阻塞。可以同时保留多个竞争假设，界面不替你二选一。",
    "next.confirm.hypothesis.none": "暂无假设：{role} 仍是未知。",
    "next.confirm.hypothesis.added": "已记为假设：{role} = {value}（未确认）",
    "next.confirm.hypothesis.remove": "移除该假设",
    "next.confirm.blocked.compute": "依赖这些未确认字段的计算被阻塞：{roles}",
    "next.confirm.blocked.none": "没有因未知值被阻塞的计算。",
    "next.confirm.error.title": "服务端未接受这次结果：{code}",
    "next.confirm.error.locator": "字段定位：{where}",
    "next.confirm.action.retry": "修正后重新解析",
    "next.confirm.conflict.body": "服务端对象版本已变化（409）：本地修改已保留，请重新读取后再保存。",
    "next.confirm.conflict.hint": "本地修改已保留；重新读取不会覆盖它。",
    "next.confirm.conflict.reload": "重新读取服务端对象",
    "next.confirm.action.close": "关闭（保留草稿）",
    "next.confirm.action.kept": "已关闭确认面板：草稿仍然保留。",
    "next.confirm.readonly": "保存接口尚未交付：这里只显示服务端的只读结果。",
    "next.confirm.not_updated": "项目网络没有被更新。",
    "next.canvas.errorTitle": "机理绘图外壳不可用",
    "next.canvas.errorMessage": "研究绘图外壳加载失败；请查看控制台。"
  };

  function create(deps) {
    deps = deps || {};
    var disposed = false;
    var generation = 0;
    var root = null;
    var ui = { actions: [] };
    var docRef = null;
    var hosted = null;
    var hostedHostEl = null;
    var unregisterDirty = null;
    var lastProjectId = null;

    /*
     * Browser state ONLY: the edit document, its undo history, the layout and
     * the dirty flag. `result` is the server's receipt (displayed, never
     * recomputed) and `error` is a transport/server answer.
     */
    var state = {
      projectId: "",
      questionRef: null,
      document: "",
      filename: "",
      format: "",
      parseInfo: null,        // {formula, atomCount} exactly as the parse reported
      undo: [],
      dirty: false,
      phase: "idle",          // idle | blocked | parsing | importing | ready | unavailable | failed | conflict
      result: null,           // server receipt for display
      error: null,            // {status, code, rule, where, message}
      unavailable: null,      // {status, route}
      hypotheses: { charge: [], multiplicity: [], mechanism: [] },
      confirmOpen: false,
      decide: "keep-draft",   // dirty/flush answer (a cancel is never invented)
      status: "",
      statusKey: null,
      lastAction: null,
      token: 0
    };

    /* ── environment helpers ────────────────────────────────────────────── */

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

    function i18nNode(tag, cls, key, vars) {
      var node = el(tag, cls, t(key, vars));
      node.setAttribute("data-i18n", key);
      return node;
    }

    function request(path, options) {
      if (typeof deps.request === "function") return deps.request(path, options);
      var base = window.ACPShell && window.ACPShell.env ? ACPShell.env.apiBase() : "/api/v1";
      return window.ACPClient.transport.request(base + path, options);
    }

    function client() { return window.ACPClient || null; }

    function previewClient() {
      var c = client();
      return c && c.chemistryPreview ? c.chemistryPreview : null;
    }

    function importApi() {
      if (deps.irSource && typeof deps.irSource.importIr === "function") return deps.irSource.importIr.bind(deps.irSource);
      var preview = previewClient();
      if (preview && typeof preview.importIr === "function") return preview.importIr.bind(preview);
      return null;
    }

    /** The frozen `422 input_invalid` envelope reader — the facade's, not ours. */
    function describeError(error) {
      var preview = previewClient();
      if (preview && typeof preview.describeInputError === "function") {
        var described = preview.describeInputError(error);
        if (described) return described;
      }
      return null;
    }

    function statusOf(error) {
      if (!error) return null;
      if (error.status != null && error.status !== "") return Number(error.status);
      if (error.body && error.body.status != null) return Number(error.body.status);
      return null;
    }

    function commands() {
      if (deps.commands) return deps.commands;
      return (window.ACPShell && window.ACPShell.commands) || null;
    }

    function navigation() {
      return (window.ACPShell && window.ACPShell.researchNavigation) || null;
    }

    function storage() {
      var env = window.ACPShell && window.ACPShell.env;
      return env && env.storage ? env.storage : null;
    }

    /* ── the hosted structure-import panel ──────────────────────────────── */

    function hostModule() {
      var table = window.ACPNextModules;
      var entry = table && table[HOST_MODULE_ID];
      return entry && typeof entry.factory === "function" ? entry : null;
    }

    /**
     * The edit document lives in the hosted panel's textarea — the canvas keeps
     * a mirror for the dirty flag and the undo history, and reads the live value
     * again at action time so a keystroke can never be lost.
     */
    function readTextInput() {
      var d = doc();
      var input = d && d.getElementById ? d.getElementById(TEXT_INPUT_ID) : null;
      return input && typeof input.value === "string" ? input.value : null;
    }

    function currentDocument() {
      var live = readTextInput();
      if (live != null) return live;
      return state.document || "";
    }

    function hasDraft() { return !!String(currentDocument()).trim(); }

    function noteDocument(text) {
      var next = String(text == null ? "" : text);
      if (next === state.document) return false;
      state.undo.push({ text: state.document, at: Date.now() });
      if (state.undo.length > UNDO_LIMIT) state.undo.shift();
      state.document = next;
      state.dirty = true;
      renderBar();
      return true;
    }

    function undoDocument() {
      if (!state.undo.length) return { ok: false, code: "E_NO_HISTORY" };
      var previous = state.undo.pop();
      state.document = previous.text;
      var input = doc().getElementById ? doc().getElementById(TEXT_INPUT_ID) : null;
      if (input) input.value = previous.text;
      state.dirty = true;
      renderBar();
      return { ok: true, text: previous.text, remaining: state.undo.length };
    }

    /** Mount the real import panel. Without it the canvas still saves/exports. */
    function mountHosted() {
      if (hosted || !ui.host) return hosted;
      var entry = hostModule();
      if (!entry) {
        state.statusKey = "next.canvas.blocked.module";
        setStatus(t("next.canvas.blocked.module"));
        return null;
      }
      try {
        hosted = entry.factory({
          context: deps.context || (window.ACPShell && ACPShell.context) || null,
          i18n: deps.i18n || (window.ACPShell && ACPShell.i18n) || null,
          request: deps.request || undefined,
          commands: commands()
        });
        if (hosted && typeof hosted.mount === "function") hosted.mount(ui.host);
      } catch (error) {
        hosted = null;
        setStatus(t("next.canvas.blocked.module"));
        return null;
      }
      applyHostedContext();
      bindHostedInput();
      return hosted;
    }

    function applyHostedContext() {
      if (!hosted || typeof hosted.updateContext !== "function") return;
      try {
        hosted.updateContext({ projectId: state.projectId || null, structureRef: null, taskRef: null });
      } catch (error) { /* the panel is gone; the draft is unaffected */ }
    }

    function bindHostedInput() {
      var input = doc().getElementById ? doc().getElementById(TEXT_INPUT_ID) : null;
      if (!input || typeof input.addEventListener !== "function" || input.__acpCanvasBound) return;
      input.__acpCanvasBound = true;
      input.addEventListener("input", function () { noteDocument(input.value); });
      input.addEventListener("change", function () { noteDocument(input.value); });
    }

    /** The closed parse → import `source.kind` mapping: ONE implementation. */
    function importSource(asset, inputText, detectedFormat) {
      if (hosted && typeof hosted._importSource === "function") {
        return hosted._importSource(asset, inputText, detectedFormat);
      }
      // No hosted panel: the mapping is NOT re-implemented here (that would be
      // a second closed-kind authority). The canvas reports it as unavailable.
      return { ok: false, reason: "module-missing" };
    }

    /** One IR scalar in the frozen integer-or-unknown shape — the panel's reader. */
    function readFact(value) {
      if (hosted && typeof hosted._readIrFact === "function") return hosted._readIrFact(value);
      return { state: "missing", text: t("next.ir.missing"), value: null };
    }

    function shortDigest(digest) {
      if (hosted && typeof hosted._shortDigest === "function") return hosted._shortDigest(digest);
      return String(digest == null ? "" : digest);
    }

    /* ── status line ────────────────────────────────────────────────────── */

    function setStatus(text, key) {
      state.status = text == null ? "" : String(text);
      state.statusKey = key || null;
      if (ui.status) {
        ui.status.textContent = state.status;
        ui.status.hidden = !state.status;
      }
      return state.status;
    }

    /* ── the authoritative import → IR flow ─────────────────────────────── */

    /**
     * 「解析研究内容」. SERVER authority only:
     *   POST /structures/parse  (the same seam structure-import uses)
     *   → the hosted panel's `_importSource` maps the document to the closed
     *     `source.kind`
     *   → POST /api/v2/chemistry/import via the existing facade
     * A project-less draft never reaches the second call: no placeholder
     * project id is ever sent.
     */
    function analyse() {
      if (disposed) return Promise.resolve({ ok: false, code: "E_DISPOSED" });
      var text = String(currentDocument() || "");
      noteDocument(text);
      if (!text.trim()) {
        state.phase = "blocked";
        state.lastAction = "analyse-blocked-empty";
        setStatus(t("next.canvas.blocked.no_document"));
        renderBar();
        return Promise.resolve({ ok: false, code: "E_NO_DOCUMENT" });
      }
      if (!state.projectId) {
        // Draft-only path: no project, no preview call, no invented id.
        state.phase = "blocked";
        state.lastAction = "analyse-blocked-project";
        setStatus(t("next.canvas.blocked.project"));
        renderBar();
        return Promise.resolve({ ok: false, code: "E_PROJECT" });
      }
      var run = importApi();
      if (!run) {
        state.phase = "failed";
        setStatus(t("next.canvas.blocked.module"));
        renderBar();
        return Promise.resolve({ ok: false, code: "E_CLIENT" });
      }
      state.error = null;
      state.unavailable = null;
      state.phase = "parsing";
      state.lastAction = "analyse";
      setStatus(t("next.canvas.state.parsing"));
      renderBar();
      var token = state.token + 1;
      state.token = token;
      return Promise.resolve(request("/structures/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: text, format: "auto", filename: state.filename || "" }),
        timeoutMs: 0
      })).then(function (body) {
        if (disposed || token !== state.token) return { ok: false, code: "E_STALE" };
        var asset = body && Array.isArray(body.structures) && body.structures.length ? body.structures[0] : null;
        if (!asset || !asset.xyz) {
          state.phase = "failed";
          setStatus(t("next.canvas.blocked.failed", { message: firstError(body) || t("next.ir.blocked.unknown") }));
          renderBar();
          return { ok: false, code: "E_PARSE" };
        }
        state.format = typeof body.detected_format === "string" ? body.detected_format : "";
        state.parseInfo = { formula: asset.formula || null, atomCount: asset.atom_count == null ? null : asset.atom_count };
        var source = importSource(asset, text, state.format);
        if (!source.ok) {
          state.phase = "failed";
          setStatus(t("next.canvas.blocked.failed", {
            message: source.reason === "format"
              ? fill(t("next.ir.blocked.format"), { format: source.format || "unknown" })
              : t("next.ir.blocked.input")
          }));
          renderBar();
          return { ok: false, code: "E_IMPORT_SOURCE" };
        }
        state.phase = "importing";
        setStatus(t("next.canvas.state.importing"));
        renderBar();
        // charge / multiplicity are sent as null: the parse response's 0/1 are
        // silent defaults, and only the server may state them.
        return run({
          projectId: state.projectId,
          source: { kind: source.kind, value: source.value, relativePath: null, charge: null, multiplicity: null },
          formatHint: null
        });
      }).then(function (result) {
        if (disposed || token !== state.token) return { ok: false, code: "E_STALE" };
        if (!result || result.ok === false) return result;
        return applyImport(result, token);
      }).catch(function (error) {
        if (disposed || token !== state.token) return { ok: false, code: "E_STALE" };
        return applyServerError(error);
      });
    }

    function firstError(body) {
      if (body && Array.isArray(body.errors) && body.errors.length) {
        var first = body.errors[0];
        return typeof first === "string" ? first : (first && first.message ? String(first.message) : "");
      }
      return "";
    }

    function applyImport(result, token) {
      if (!result || result.available !== true) {
        state.phase = "unavailable";
        state.unavailable = { status: result ? result.status : null, route: result ? result.route : null };
        setStatus(t("next.canvas.blocked.unavailable", { status: result && result.status != null ? result.status : "?" }));
        renderBar();
        return { ok: false, code: "E_UNAVAILABLE" };
      }
      var payload = result.payload || {};
      var ir = payload.ir && typeof payload.ir === "object" ? payload.ir : null;
      if (!ir || typeof ir.kind !== "string" || !ir.payload || typeof ir.payload !== "object") {
        // A 200 without a usable IR is 未就绪, never a guess.
        state.phase = "failed";
        setStatus(t("next.canvas.blocked.failed", { message: t("next.ir.blocked.unknown") }));
        renderBar();
        return { ok: false, code: "E_IMPORT_NO_IR" };
      }
      state.result = projectImport(payload);
      state.error = null;
      state.phase = "ready";
      state.confirmOpen = true;
      setStatus(t("next.canvas.state.ready"));
      render();
      return { ok: true, token: token, result: state.result };
    }

    /**
     * The displayed receipt. Every field is the server's; nothing is derived.
     * `charge` / `multiplicity` are rendered through the integer-or-unknown
     * reader, so an unknown stays `未知（reason）` and a missing value stays
     * 未提供 — the parse defaults never appear here.
     */
    function projectImport(payload) {
      var ir = payload.ir || {};
      var body = ir.payload && typeof ir.payload === "object" ? ir.payload : {};
      var source = body.source && typeof body.source === "object" ? body.source : {};
      var envelopeSource = payload.source && typeof payload.source === "object" ? payload.source : {};
      var indexMap = Array.isArray(source.index_map) ? source.index_map.slice() : [];
      return {
        schema: payload.schema || "",
        kind: typeof ir.kind === "string" ? ir.kind : "",
        irDigest: payload.ir_digest ? String(payload.ir_digest) : "",
        revision: payload.revision == null ? null : payload.revision,
        sourceDigest: typeof source.digest === "string" ? source.digest : "",
        relativePath: typeof source.relative_path === "string" ? source.relative_path : "",
        sourceKind: typeof envelopeSource.kind === "string" ? envelopeSource.kind : (typeof source.kind === "string" ? source.kind : ""),
        indexMap: indexMap,
        charge: readFact(body.charge),
        multiplicity: readFact(body.multiplicity),
        diagnostics: Array.isArray(payload.diagnostics) ? payload.diagnostics.slice() : [],
        warnings: Array.isArray(payload.warnings) ? payload.warnings.slice() : [],
        foundation: payload.foundation && typeof payload.foundation === "object" ? payload.foundation : null,
        formula: state.parseInfo ? state.parseInfo.formula : null,
        atomCount: state.parseInfo ? state.parseInfo.atomCount : null,
        format: state.format || ""
      };
    }

    /**
     * A rejection from the server. 422 → the field locator from `params.where`;
     * 409 → KEEP the local edits and ask for a re-read; anything else → the
     * message. A rejected answer never marks the draft saved and never clears it.
     */
    function applyServerError(error) {
      var described = describeError(error);
      var status = described && described.status != null ? Number(described.status) : statusOf(error);
      state.error = {
        status: status == null || isNaN(status) ? null : status,
        code: described && described.code ? String(described.code) : "",
        rule: described && described.rule ? String(described.rule) : "",
        where: described && described.where ? String(described.where) : "",
        message: described && described.message
          ? String(described.message)
          : (error && error.message ? String(error.message) : "")
      };
      state.lastAction = "server-rejected";
      if (state.error.status === 409) {
        state.phase = "conflict";
        state.confirmOpen = true;
        setStatus(t("next.confirm.conflict.body"));
      } else if (state.error.status === 422) {
        state.phase = "failed";
        state.confirmOpen = true;
        setStatus(t("next.canvas.blocked.failed", { message: state.error.code || state.error.message || "422" }));
      } else {
        state.phase = "failed";
        setStatus(t("next.canvas.blocked.failed", {
          message: state.error.message || t("next.ir.blocked.unknown")
        }));
      }
      // The draft is a local object: a failed request cannot change its flags.
      render();
      return { ok: false, code: state.error.code || "E_SERVER", status: state.error.status, error: state.error };
    }

    /* ── hypotheses (unknown values may be KEPT, never arbitrated) ──────── */

    function addHypothesis(role, value) {
      var key = String(role || "");
      if (HYPOTHESIS_ROLES.indexOf(key) < 0) return { ok: false, code: "E_ROLE" };
      var text = String(value == null ? "" : value).trim();
      if (!text) return { ok: false, code: "E_VALUE" };
      var list = state.hypotheses[key];
      list.push({ id: key + "-h" + (list.length + 1), role: key, value: text, confirmed: false, source: "user-hypothesis" });
      state.dirty = true;
      setStatus(t("next.confirm.hypothesis.added", { role: t(ROLE_KEYS[key]), value: text }));
      render();
      return { ok: true, count: list.length, hypotheses: list.slice() };
    }

    function removeHypothesis(role, id) {
      var key = String(role || "");
      if (HYPOTHESIS_ROLES.indexOf(key) < 0) return { ok: false, code: "E_ROLE" };
      var list = state.hypotheses[key];
      var index = -1;
      for (var i = 0; i < list.length; i += 1) if (list[i].id === id) index = i;
      if (index < 0) return { ok: false, code: "E_NOT_FOUND" };
      list.splice(index, 1);
      render();
      return { ok: true, count: list.length };
    }

    /**
     * Which computations are blocked. ONLY the fields the user has neither a
     * server-known value for nor a confirmed value: a hypothesis never blocks
     * anything else, and several competing hypotheses never resolve each other.
     */
    function blockedComputations() {
      var blocked = [];
      if (!state.result) return blocked;
      ["charge", "multiplicity"].forEach(function (role) {
        var fact = state.result[role];
        if (fact && fact.state === "known") return;
        blocked.push({ role: role, label: t(ROLE_KEYS[role]), hypotheses: state.hypotheses[role].length });
      });
      return blocked;
    }

    /* ── draft-only actions ─────────────────────────────────────────────── */

    function saveLocalDraft() {
      var text = currentDocument();
      noteDocument(text);
      state.dirty = false;
      var store = storage();
      var saved = false;
      if (store && typeof store.set === "function") {
        store.set(DRAFT_KEY, JSON.stringify({
          text: text,
          format: state.format || "",
          filename: state.filename || "",
          savedAt: Date.now(),
          source: "research-canvas"
        }));
        saved = true;
      }
      setStatus(t("next.canvas.state.saved"));
      renderBar();
      return { ok: true, saved: saved, draftOnly: true, networkUpdated: false };
    }

    function exportDraft() {
      var text = currentDocument();
      noteDocument(text);
      var ok = false;
      try {
        var d = doc();
        var anchor = d.createElement("a");
        anchor.setAttribute("href", "data:text/plain;charset=utf-8," + encodeURIComponent(text));
        anchor.setAttribute("download", draftFilename());
        if (typeof anchor.click === "function") { anchor.click(); ok = true; }
      } catch (error) {
        ok = false;
      }
      setStatus(ok ? t("next.canvas.state.exported") : t("next.canvas.state.export_failed"));
      renderBar();
      return { ok: ok, draftOnly: true };
    }

    function draftFilename() {
      var stamp = new Date(Date.now()).toISOString().slice(0, 10);
      return "acp-research-draft-" + stamp + ".txt";
    }

    /**
     * 「保存到项目」 — DISABLED by construction. `ChemicalDocument` / the
     * object-save protocol is a C0 open item, so nothing is written, no request
     * is made, and the copy says the project network was NOT updated.
     */
    function saveToProject() {
      state.lastAction = "save-project-blocked";
      setStatus(t("next.canvas.blocked.save_project"));
      return { ok: false, code: "E_PROTOCOL_NOT_DELIVERED", networkUpdated: false, navigated: false };
    }

    /** 「确认并进入网络」 — also disabled: it may only SAVE objects, not compute. */
    function confirmAndEnterNetwork() {
      state.lastAction = "confirm-network-blocked";
      setStatus(t("next.canvas.blocked.confirm_network"));
      return { ok: false, code: "E_PROTOCOL_NOT_DELIVERED", networkUpdated: false, navigated: false };
    }

    /* ── the semantic confirmation panel ───────────────────────────────── */

    function openConfirm() {
      state.confirmOpen = true;
      render();
      return { ok: true, open: true };
    }

    /** Closing NEVER drops the draft: it is a local object until save exists. */
    function closeConfirm() {
      state.confirmOpen = false;
      state.lastAction = "confirm-closed";
      setStatus(t("next.confirm.action.kept"));
      render();
      return { ok: true, draftKept: true, dirty: state.dirty };
    }

    function actionButton(id, labelKey, variant, describedBy) {
      var node = el("button", "acp-canvas-action" + (variant ? " acp-canvas-action--" + variant : ""), t(labelKey));
      node.type = "button";
      node.setAttribute("data-i18n", labelKey);
      node.setAttribute("data-canvas-action", id);
      if (describedBy) node.setAttribute("aria-describedby", describedBy);
      ui.actions.push({ id: id, node: node });
      return node;
    }

    function build() {
      root = el("div", "acp-canvas", null);
      root.setAttribute("data-canvas-module", MODULE_ID);

      var bar = el("div", "acp-canvas-bar", null);
      var head = el("div", "acp-canvas-head", null);
      head.appendChild(i18nNode("p", "acp-canvas-kicker", "next.canvas.kicker"));
      head.appendChild(i18nNode("h2", "acp-canvas-title", "next.canvas.title"));
      head.appendChild(i18nNode("p", "acp-canvas-lead", "next.canvas.lead"));

      var actions = el("div", "acp-canvas-actions", null);
      actions.setAttribute("role", "group");
      actions.appendChild(actionButton("analyse", "next.canvas.action.analyse", "primary"));
      actions.appendChild(actionButton("undo", "next.canvas.action.undo", "ghost"));
      actions.appendChild(actionButton("save-local", "next.canvas.action.save_local", "secondary"));
      actions.appendChild(actionButton("export", "next.canvas.action.export", "secondary"));
      // Disabled actions name what is missing right beside them (§13.16.4).
      actions.appendChild(actionButton("save-project", "next.canvas.action.save_project", "secondary", "acp-canvas-reason-save"));
      actions.appendChild(actionButton("confirm-network", "next.canvas.action.confirm_network", "secondary", "acp-canvas-reason-confirm"));
      head.appendChild(actions);

      var docState = el("p", "acp-canvas-doc-state", t("next.canvas.doc.clean"));
      docState.setAttribute("role", "status");
      docState.setAttribute("aria-live", "polite");
      head.appendChild(docState);

      var reasons = el("ul", "acp-canvas-reasons", null);
      reasons.setAttribute("aria-label", t("next.canvas.reasons_title"));
      reasons.setAttribute("data-i18n-aria", "next.canvas.reasons_title");
      var reasonSave = i18nNode("li", null, "next.canvas.blocked.save_project");
      reasonSave.setAttribute("id", "acp-canvas-reason-save");
      reasonSave.setAttribute("data-canvas-reason", "save-project");
      var reasonConfirm = i18nNode("li", null, "next.canvas.blocked.confirm_network");
      reasonConfirm.setAttribute("id", "acp-canvas-reason-confirm");
      reasonConfirm.setAttribute("data-canvas-reason", "confirm-network");
      reasons.appendChild(reasonSave);
      reasons.appendChild(reasonConfirm);
      head.appendChild(reasons);

      var question = el("p", "acp-canvas-question", "");
      question.hidden = true;
      head.appendChild(question);

      var status = el("p", "acp-canvas-status", "");
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      status.hidden = true;
      head.appendChild(status);

      bar.appendChild(head);
      root.appendChild(bar);
      var intake = el("section", "acp-canvas-intake"), entries = el("div", "acp-segmented acp-canvas-modes");
      entries.setAttribute("role", "group"); entries.setAttribute("aria-label", "节点来源");
      var structures = el("button", "", "分子结构 / 绘制"), results = el("button", "", "导入计算任务节点");
      structures.type = results.type = "button";
      structures.setAttribute("aria-pressed", "true"); results.setAttribute("aria-pressed", "false");
      var inventory = el("section", "acp-result-inventory"); inventory.hidden = true;
      var queue = el("div", "acp-result-queue"), drop = el("button", "acp-file-drop", "选择或拖入计算文件"), pick = el("input");
      pick.type = "file"; pick.multiple = true; pick.hidden = true; pick.accept = ".out,.hess,.log,.fchk,.xyz,.xtb,.engrad"; pick.setAttribute("aria-label", "选择已有计算结果文件");
      drop.type = "button"; drop.appendChild(el("small", "", "ORCA · Gaussian · xTB · XYZ / 每个文件最多 20 MiB"));
      var table = el("div", "acp-result-inventory-list"), notice = el("p", "acp-result-note", "文件清单仅保留在本页。驻点性质、能量与网络关联需完成结果解析后确认。");
      queue.appendChild(drop); queue.appendChild(pick); queue.appendChild(notice); queue.appendChild(table);
      var preview = el("aside", "acp-result-preview"); preview.appendChild(el("h3", "", "构型与网络挂载")); preview.appendChild(el("div", "acp-result-empty", "尚无可预览构型")); preview.appendChild(el("p", "", "当前支持整理文件清单。计算结果解析与入网暂不可用；结构坐标可通过分子结构入口解析并查看三维构型。"));
      var confirm = el("button", "acp-primary", "引入选中节点至化学网络"); confirm.type = "button"; confirm.disabled = true; confirm.title = "请等待计算结果解析与入网功能可用"; preview.appendChild(confirm);
      inventory.appendChild(queue); inventory.appendChild(preview);
      function setMode(resultMode) { inventory.hidden = !resultMode; bodyWrap.hidden = resultMode; structures.setAttribute("aria-pressed", String(!resultMode)); results.setAttribute("aria-pressed", String(resultMode)); root.setAttribute("data-intake-mode", resultMode ? "results" : "structure"); }
      results.addEventListener("click", function() { setMode(true); }); structures.addEventListener("click", function() { setMode(false); });
      drop.addEventListener("click", function() { pick.click(); });
      function addFiles(files) {
        Array.prototype.forEach.call(files || [], function(file) {
          var row = el("article", "acp-result-inventory-row"); row.appendChild(el("strong", "", file.name));
          var summary = el("p", "", "正在识别来源…"), badge = el("span", "acp-badge", "待解析"); row.appendChild(badge); row.appendChild(summary); table.appendChild(row);
          if (file.size > 20 * 1024 * 1024) { summary.textContent = "文件超过 20 MiB，请选择更小的文件。"; return; }
          file.text().then(function(text) {
            if (disposed) return;
            var software = /O\s+R\s+C\s+A|ORCA TERMINATED|Program Version.*ORCA/i.test(text) ? "ORCA" : /Gaussian, Inc|Entering Gaussian System|Gaussian \d+|Normal termination of Gaussian/i.test(text) ? "Gaussian" : /xtb version|x T B|GFN[12]-xTB/i.test(text) ? "xTB" : /\.xyz$/i.test(file.name) ? "XYZ" : "未知来源";
            summary.textContent = software + " · " + (file.size / 1024).toFixed(1) + " KB · 尚未上传";
          }).catch(function(err) { summary.textContent = "读取失败：" + err.message; });
        });
      }
      pick.addEventListener("change", function() { addFiles(pick.files); pick.value = ""; });
      drop.addEventListener("dragover", function(e) { e.preventDefault(); drop.classList.add("is-dragging"); });
      drop.addEventListener("dragleave", function() { drop.classList.remove("is-dragging"); });
      drop.addEventListener("drop", function(e) { e.preventDefault(); drop.classList.remove("is-dragging"); addFiles(e.dataTransfer.files); });
      entries.appendChild(structures); entries.appendChild(results); intake.appendChild(entries); intake.appendChild(inventory); root.appendChild(intake);

      var bodyWrap = el("div", "acp-canvas-body", null);
      var host = el("div", "acp-canvas-host", null);
      host.setAttribute("role", "region");
      host.setAttribute("aria-label", t("next.canvas.hosted_label"));
      host.setAttribute("data-i18n-aria", "next.canvas.hosted_label");
      bodyWrap.appendChild(host);
      root.appendChild(bodyWrap);

      var panel = el("section", "acp-canvas-confirm", null);
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-modal", "false");
      panel.setAttribute("aria-labelledby", "acp-canvas-confirm-title");
      panel.hidden = true;

      var summary = el("header", "acp-canvas-confirm-summary", null);
      var summaryTitle = i18nNode("h2", "acp-canvas-confirm-title", "next.confirm.title");
      summaryTitle.setAttribute("id", "acp-canvas-confirm-title");
      summary.appendChild(summaryTitle);
      summary.appendChild(i18nNode("p", "acp-canvas-confirm-sub", "next.confirm.subtitle"));
      var counts = el("p", "acp-canvas-confirm-counts", "");
      summary.appendChild(counts);
      panel.appendChild(summary);

      var panelBody = el("div", "acp-canvas-confirm-body", null);
      panelBody.setAttribute("tabindex", "0");
      panelBody.setAttribute("role", "region");
      panelBody.setAttribute("aria-label", t("next.confirm.section.diagnostics"));
      panelBody.setAttribute("data-i18n-aria", "next.confirm.section.diagnostics");
      panel.appendChild(panelBody);

      var footer = el("footer", "acp-canvas-confirm-actions", null);
      footer.setAttribute("role", "group");
      footer.appendChild(actionButton("save-project", "next.canvas.action.save_project", "secondary", "acp-canvas-reason-save"));
      footer.appendChild(actionButton("confirm-network", "next.canvas.action.confirm_network", "secondary", "acp-canvas-reason-confirm"));
      footer.appendChild(actionButton("save-local", "next.canvas.action.save_local", "secondary"));
      footer.appendChild(actionButton("export", "next.canvas.action.export", "secondary"));
      footer.appendChild(actionButton("close", "next.confirm.action.close", "ghost"));
      panel.appendChild(footer);
      root.appendChild(panel);

      ui = {
        root: root, bar: bar, actions: ui.actions, host: host, status: status,
        docState: docState, reasons: reasons, question: question,
        panel: panel, summary: summary, counts: counts, panelBody: panelBody, footer: footer
      };

      // One delegated handler: the panel and the bar share action ids.
      root.addEventListener("click", function (event) {
        var node = event && event.target;
        while (node && node !== root && !(node.getAttribute && node.getAttribute("data-canvas-action"))) node = node.parentNode;
        if (!node || node === root) return;
        var id = node.getAttribute("data-canvas-action");
        if (node.disabled) return;                       // disabled is disabled
        if (id === "analyse" || id === "retry") analyse();
        else if (id === "undo") undoDocument();
        else if (id === "save-local") saveLocalDraft();
        else if (id === "export") exportDraft();
        else if (id === "close") closeConfirm();
        // save-project / confirm-network are disabled and never reach here; if a
        // test forces the click they still only report, never write or navigate.
        else if (id === "save-project") saveToProject();
        else if (id === "confirm-network") confirmAndEnterNetwork();
      });
    }

    /* ── rendering ─────────────────────────────────────────────────────── */

    function renderBar() {
      if (!root || disposed) return;
      root.setAttribute("data-canvas-phase", state.phase);
      root.setAttribute("data-canvas-dirty", state.dirty ? "true" : "false");
      if (ui.docState) {
        ui.docState.textContent = state.dirty ? t("next.canvas.doc.dirty") : t("next.canvas.doc.clean");
        ui.docState.setAttribute("data-canvas-doc-state", state.dirty ? "dirty" : "clean");
      }
      if (ui.question) {
        var seed = state.questionRef && typeof state.questionRef === "object" ? state.questionRef : null;
        var seedText = seed && typeof seed.text === "string" ? seed.text : "";
        ui.question.hidden = !seedText;
        if (seedText) ui.question.textContent = t("next.canvas.question", { text: seedText });
      }
      syncActions();
    }

    function syncActions() {
      var busy = state.phase === "parsing" || state.phase === "importing";
      var draft = hasDraft();
      ui.actions.forEach(function (action) {
        var disabled = false;
        if (action.id === "analyse") disabled = busy || !draft;
        else if (action.id === "undo") disabled = !state.undo.length;
        else if (action.id === "save-local" || action.id === "export") disabled = !draft;
        // C0: the object-save protocol is not delivered → these stay disabled,
        // and the reason sits next to them (aria-describedby).
        else if (action.id === "save-project" || action.id === "confirm-network") disabled = true;
        action.node.disabled = disabled;
        action.node.setAttribute("aria-disabled", disabled ? "true" : "false");
      });
    }

    function render() {
      renderBar();
      renderPanel();
    }

    function renderPanel() {
      if (!ui.panel) return;
      ui.panel.hidden = !state.confirmOpen;
      if (!state.confirmOpen) return;
      ui.panel.setAttribute("data-confirm-status", state.error && state.error.status ? String(state.error.status) : (state.result ? "result" : "empty"));
      renderCounts();
      var body = ui.panelBody;
      body.replaceChildren();
      if (state.error && (state.error.status === 422 || state.error.status === 409)) {
        body.appendChild(errorBlock());
      }
      if (state.result) {
        body.appendChild(factsBlock());
        body.appendChild(sourceBlock());
        body.appendChild(indexBlock());
        body.appendChild(bondsBlock());
        body.appendChild(diagnosticsBlock());
        body.appendChild(hypothesisBlock());
      } else if (!state.error) {
        body.appendChild(el("p", "acp-canvas-confirm-note", t("next.confirm.subtitle")));
      }
      body.appendChild(el("p", "acp-canvas-confirm-readonly", t("next.confirm.readonly")));
      body.appendChild(el("p", "acp-canvas-confirm-not-updated", t("next.confirm.not_updated")));
    }

    function renderCounts() {
      if (!ui.counts) return;
      ui.counts.replaceChildren();
      if (!state.result) return;
      var pending = 0;
      ["charge", "multiplicity"].forEach(function (role) {
        var fact = state.result[role];
        if (!fact || fact.state !== "known") pending += 1;
      });
      [
        t("next.confirm.summary.kind", { kind: state.result.kind || t("next.ir.missing") }),
        t("next.confirm.summary.digest", { digest: shortDigest(state.result.irDigest) || t("next.ir.missing") }),
        t("next.confirm.summary.diagnostics", { count: state.result.diagnostics.length }),
        t("next.confirm.summary.pending", { count: pending })
      ].forEach(function (text) {
        ui.counts.appendChild(el("span", "acp-canvas-confirm-count", text));
      });
    }

    /**
     * A section heading. Only the variant WITHOUT variables carries `data-i18n`:
     * a language switch must never replace "来源索引映射（2）" with the raw
     * `{count}` template.
     */
    function sectionTitle(key, vars) {
      if (!vars) return i18nNode("h3", "acp-canvas-confirm-section", key);
      return el("h3", "acp-canvas-confirm-section", t(key, vars));
    }

    function factRow(id, labelKey, text, extra) {
      var row = el("div", "acp-canvas-confirm-row", null);
      row.setAttribute("data-confirm-row", id);
      if (extra) row.setAttribute("data-confirm-row-state", extra);
      row.appendChild(el("dt", null, labelKey == null ? "" : labelKey));
      row.appendChild(el("dd", null, text));
      return row;
    }

    function factsBlock() {
      var wrap = el("section", "acp-canvas-confirm-block", null);
      wrap.setAttribute("data-confirm-block", "facts");
      wrap.appendChild(sectionTitle("next.confirm.section.facts"));
      var list = el("dl", "acp-canvas-confirm-facts", null);
      list.appendChild(factRow("ir-digest", t("next.ir.digest"), shortDigest(state.result.irDigest) || t("next.ir.missing")));
      list.appendChild(factRow("source-kind", t("next.ir.source_kind"), state.result.sourceKind || t("next.ir.missing")));
      list.appendChild(factRow("revision", t("next.ir.facts.revision"), state.result.revision == null ? t("next.ir.missing") : String(state.result.revision)));
      ["charge", "multiplicity"].forEach(function (role) {
        var fact = state.result[role];
        var row = factRow(role, t(ROLE_KEYS[role]), fact.text, fact.state);
        var tag = el("span", "acp-canvas-confirm-provenance", t("next.ir.provenance.server_ir"));
        row.appendChild(tag);
        list.appendChild(row);
      });
      wrap.appendChild(list);
      return wrap;
    }

    function sourceBlock() {
      var wrap = el("section", "acp-canvas-confirm-block", null);
      wrap.setAttribute("data-confirm-block", "source");
      wrap.appendChild(sectionTitle("next.confirm.section.source"));
      var list = el("dl", "acp-canvas-confirm-facts", null);
      list.appendChild(factRow("source-digest", t("next.ir.source.short"), state.result.sourceDigest || t("next.ir.missing")));
      list.appendChild(factRow("relative-path", t("next.confirm.fact.relative_path"), state.result.relativePath || t("next.ir.missing")));
      if (state.result.irDigest) {
        var code = el("code", "acp-canvas-confirm-digest", state.result.irDigest);
        code.setAttribute("data-confirm-digest", state.result.irDigest);
        list.appendChild(code);
      }
      wrap.appendChild(list);
      return wrap;
    }

    function indexBlock() {
      var wrap = el("section", "acp-canvas-confirm-block", null);
      wrap.setAttribute("data-confirm-block", "index-map");
      wrap.appendChild(sectionTitle("next.confirm.section.index", { count: state.result.indexMap.length }));
      if (!state.result.indexMap.length) {
        wrap.appendChild(el("p", "acp-canvas-confirm-note", t("next.ir.missing")));
        return wrap;
      }
      var list = el("ul", "acp-canvas-confirm-index", null);
      state.result.indexMap.forEach(function (entry) {
        var uid = entry && entry.atom_uid != null ? String(entry.atom_uid) : t("next.ir.missing");
        var index = entry && entry.source_index != null ? String(entry.source_index) : t("next.ir.missing");
        var item = el("li", null, t("next.confirm.index.row", { uid: uid, index: index }));
        item.setAttribute("data-confirm-index-entry", uid);
        list.appendChild(item);
      });
      wrap.appendChild(list);
      return wrap;
    }

    /**
     * 「未感知到键」≠「没有键」. The two sentences live in the import /
     * diagnostics vocabulary; this panel reuses the SAME dictionary keys so the
     * three surfaces cannot drift.
     */
    function bondsBlock() {
      var wrap = el("section", "acp-canvas-confirm-block", null);
      wrap.setAttribute("data-confirm-block", "bonds");
      var foundation = state.result.foundation;
      if (foundation && foundation.available === false) {
        wrap.appendChild(el("p", "acp-canvas-confirm-warn",
          t("next.ir.bonds.foundation_unavailable", { reason: foundation.reason || t("next.ir.missing") })));
        return wrap;
      }
      var perception = null;
      state.result.warnings.forEach(function (code) {
        var text = String(code);
        if (!perception && (text.indexOf("bond_perception_skipped") === 0 || text.indexOf("bond_perception_dropped") === 0)) perception = text;
      });
      if (perception) {
        wrap.appendChild(el("p", "acp-canvas-confirm-warn", t("next.ir.bonds.unperceived_body", { code: perception })));
      } else if (foundation && foundation.available === true) {
        wrap.appendChild(el("p", "acp-canvas-confirm-ok", t("next.ir.bonds.perceived")));
      } else {
        wrap.appendChild(el("p", "acp-canvas-confirm-note", t("next.ir.bonds.empty")));
      }
      return wrap;
    }

    function diagnosticsBlock() {
      var wrap = el("section", "acp-canvas-confirm-block", null);
      wrap.setAttribute("data-confirm-block", "diagnostics");
      wrap.appendChild(sectionTitle("next.confirm.section.diagnostics"));
      if (!state.result.diagnostics.length && !state.result.warnings.length) {
        wrap.appendChild(el("p", "acp-canvas-confirm-note", t("next.confirm.diagnostics.none")));
        return wrap;
      }
      if (state.result.warnings.length) {
        var notesTitle = i18nNode("p", "acp-canvas-confirm-notes-title", "next.ir.warnings.title");
        wrap.appendChild(notesTitle);
        var notes = el("ul", "acp-canvas-confirm-notes", null);
        state.result.warnings.forEach(function (code) {
          var item = el("li", null, String(code));
          item.setAttribute("data-confirm-warning", String(code));
          notes.appendChild(item);
        });
        wrap.appendChild(notes);
      }
      var list = el("ul", "acp-canvas-confirm-diagnostics", null);
      state.result.diagnostics.forEach(function (entry) {
        var item = el("li", "acp-canvas-confirm-diagnostic", null);
        item.setAttribute("data-confirm-diagnostic", entry && entry.code ? String(entry.code) : "unknown");
        if (entry && entry.severity) item.setAttribute("data-severity", String(entry.severity));
        var head = el("p", "acp-canvas-confirm-diagnostic-head", null);
        var severityKey = entry && entry.severity === "error" ? "next.diag.severity.error"
          : entry && entry.severity === "warning" ? "next.diag.severity.warning" : "next.diag.severity.info";
        head.appendChild(el("span", "acp-canvas-confirm-severity", t(severityKey)));
        head.appendChild(el("code", null, entry && entry.code ? String(entry.code) : "unknown"));
        item.appendChild(head);
        if (entry && entry.field_path) {
          item.appendChild(el("p", "acp-canvas-confirm-diagnostic-field", t("next.confirm.diagnostics.field", { field: String(entry.field_path) })));
        }
        if (entry && entry.cause) item.appendChild(el("p", "acp-canvas-confirm-diagnostic-cause", String(entry.cause)));
        if (entry && entry.action) item.appendChild(el("p", "acp-canvas-confirm-diagnostic-action", String(entry.action)));
        list.appendChild(item);
      });
      wrap.appendChild(list);
      return wrap;
    }

    /**
     * Unknown values may be KEPT AS HYPOTHESES. Every entry is a separate
     * record; nothing is confirmed, nothing is merged, and the UI never picks
     * between competing hypotheses.
     */
    function hypothesisBlock() {
      var wrap = el("section", "acp-canvas-confirm-block", null);
      wrap.setAttribute("data-confirm-block", "hypotheses");
      wrap.appendChild(sectionTitle("next.confirm.section.hypotheses"));
      wrap.appendChild(el("p", "acp-canvas-confirm-note", t("next.confirm.hypothesis.note")));

      ["charge", "multiplicity", "mechanism"].forEach(function (role) {
        var fact = role === "mechanism" ? null : state.result[role];
        if (fact && fact.state === "known") return;
        var group = el("div", "acp-canvas-hypothesis", null);
        group.setAttribute("data-hypothesis-role", role);
        group.appendChild(el("p", "acp-canvas-hypothesis-label", t(ROLE_KEYS[role])));

        var list = state.hypotheses[role];
        if (!list.length) {
          group.appendChild(el("p", "acp-canvas-hypothesis-none", t("next.confirm.hypothesis.none", { role: t(ROLE_KEYS[role]) })));
        } else {
          var chips = el("ul", "acp-canvas-hypothesis-list", null);
          list.forEach(function (entry) {
            var chip = el("li", "acp-canvas-hypothesis-chip", t(entry.value));
            chip.setAttribute("data-hypothesis-id", entry.id);
            chip.setAttribute("data-hypothesis-confirmed", "false");
            var remove = el("button", "acp-canvas-hypothesis-remove", "×");
            remove.type = "button";
            remove.setAttribute("aria-label", t("next.confirm.hypothesis.remove"));
            remove.setAttribute("aria-describedby", "acp-canvas-hypothesis-note");
            remove.setAttribute("data-hypothesis-remove", entry.id);
            remove.addEventListener("click", function (event) {
              if (event && event.preventDefault) event.preventDefault();
              removeHypothesis(role, entry.id);
            });
            chip.appendChild(remove);
            chips.appendChild(chip);
          });
          group.appendChild(chips);
        }

        var form = el("div", "acp-canvas-hypothesis-form", null);
        var label = el("label", "acp-canvas-hypothesis-field", t("next.confirm.hypothesis.value_label"));
        var input = doc().createElement("input");
        input.setAttribute("type", "text");
        input.setAttribute("data-hypothesis-input", role);
        input.setAttribute("aria-label", t("next.confirm.hypothesis.value_label") + " · " + t(ROLE_KEYS[role]));
        label.appendChild(input);
        var add = el("button", "acp-canvas-hypothesis-add", t("next.confirm.hypothesis.keep"));
        add.type = "button";
        add.setAttribute("data-hypothesis-add", role);
        add.addEventListener("click", function (event) {
          if (event && event.preventDefault) event.preventDefault();
          addHypothesis(role, input && input.value != null ? input.value : "");
          if (input) input.value = "";
        });
        form.appendChild(label);
        form.appendChild(add);
        group.appendChild(form);
        wrap.appendChild(group);
      });

      var blocked = blockedComputations();
      var note = el("p", "acp-canvas-confirm-blocked", blocked.length
        ? t("next.confirm.blocked.compute", { roles: blocked.map(function (b) { return b.label; }).join(" · ") })
        : t("next.confirm.blocked.none"));
      note.setAttribute("data-confirm-blocked", blocked.length ? blocked.map(function (b) { return b.role; }).join(",") : "");
      wrap.appendChild(note);
      return wrap;
    }

    /**
     * 422 → the field locator from `params.where`; 409 → local edits kept plus
     * an explicit re-read prompt. Never a silent overwrite in either case.
     */
    function errorBlock() {
      var error = state.error || {};
      var wrap = el("section", "acp-canvas-confirm-block acp-canvas-confirm-error", null);
      wrap.setAttribute("role", "alert");
      wrap.setAttribute("data-confirm-error", String(error.status || ""));
      wrap.appendChild(el("p", "acp-canvas-confirm-error-title",
        t("next.confirm.error.title", { code: error.code || t("next.ir.missing") })));
      if (error.where || error.rule) {
        wrap.appendChild(el("p", "acp-canvas-confirm-error-where",
          t("next.ir.error.where", { rule: error.rule || t("next.ir.missing"), where: error.where || t("next.ir.missing") })));
      }
      if (error.where) {
        var locator = el("code", "acp-canvas-confirm-locator", t("next.confirm.error.locator", { where: error.where }));
        locator.setAttribute("data-confirm-field-locator", error.where);
        wrap.appendChild(locator);
      }
      if (error.message) wrap.appendChild(el("p", "acp-canvas-confirm-error-message", error.message));
      if (error.status === 409) {
        wrap.appendChild(el("p", "acp-canvas-confirm-conflict", t("next.confirm.conflict.body")));
        wrap.appendChild(el("p", "acp-canvas-confirm-conflict-hint", t("next.confirm.conflict.hint")));
        var reread = el("button", "acp-canvas-action acp-canvas-action--secondary", t("next.confirm.conflict.reload"));
        reread.type = "button";
        reread.setAttribute("data-confirm-action", "reload");
        reread.addEventListener("click", function (event) {
          if (event && event.preventDefault) event.preventDefault();
          // A re-read is an explicit user action; until it runs the local edits
          // stay exactly where they are.
          setStatus(t("next.confirm.conflict.hint"));
        });
        wrap.appendChild(reread);
      } else {
        var retry = el("button", "acp-canvas-action acp-canvas-action--ghost", t("next.confirm.action.retry"));
        retry.type = "button";
        retry.setAttribute("data-confirm-action", "retry");
        retry.addEventListener("click", function (event) {
          if (event && event.preventDefault) event.preventDefault();
          analyse();
        });
        wrap.appendChild(retry);
      }
      return wrap;
    }

    /* ── lifecycle ─────────────────────────────────────────────────────── */

    function mount(host) {
      var target = host || (deps.panel && deps.panel.bodyEl) || doc().createElement("div");
      if (!target || disposed) return null;
      build();
      target.appendChild(root);
      mountHosted();
      registerDirty();
      applyContext(deps.context ? deps.context.getSnapshot() : null, true);
      render();
      return { ok: true, moduleId: MODULE_ID, hosted: !!hosted };
    }

    function registerDirty() {
      var nav = deps.navigation || navigation();
      if (unregisterDirty || !nav || typeof nav.registerDirtyProvider !== "function") return;
      unregisterDirty = nav.registerDirtyProvider({
        id: MODULE_ID,
        dirty: function () { return hasDraft(); },
        // A draft is a local object: the default answer keeps it, and a test (or
        // a future dialog) may ask for a "cancel" instead.
        decide: function () { return state.decide; },
        flush: function (decision) {
          if (decision === "save-copy") { saveLocalDraft(); return; }
          if (decision === "discard") {
            state.undo = [];
            state.document = "";
            var input = doc().getElementById ? doc().getElementById(TEXT_INPUT_ID) : null;
            if (input) input.value = "";
            state.dirty = false;
            renderBar();
            return;
          }
          setStatus(t("next.canvas.state.kept"));
        }
      });
    }

    function applyContext(snapshot, initial) {
      var previous = state.projectId;
      state.projectId = snapshot && snapshot.projectId ? String(snapshot.projectId) : "";
      state.questionRef = snapshot && snapshot.questionRef ? snapshot.questionRef : null;
      if (!initial && previous && previous !== state.projectId) {
        // §13.16.9: leave no old answer behind and cancel what is in flight.
        state.token += 1;
        state.result = null;
        state.error = null;
        state.unavailable = null;
        state.phase = "idle";
        state.confirmOpen = false;
      }
      lastProjectId = state.projectId;
      applyHostedContext();
      render();
    }

    function updateContext(snapshot) {
      if (disposed) return;
      applyContext(snapshot || null, false);
    }

    function dispose() {
      disposed = true;
      generation += 1;
      state.token += 1;
      if (typeof unregisterDirty === "function") {
        try { unregisterDirty(); } catch (error) { /* provider already gone */ }
      }
      unregisterDirty = null;
      if (hosted && typeof hosted.dispose === "function") {
        try { hosted.dispose(); } catch (error) { /* panel already gone */ }
      }
      hosted = null;
      if (root && root.parentNode && root.parentNode.removeChild) {
        try { root.parentNode.removeChild(root); } catch (error) { /* host already gone */ }
      }
      ui = { actions: [] };
      root = null;
    }

    return {
      mount: mount,
      updateContext: updateContext,
      suspend: function () { /* the draft and its history survive a hidden panel */ },
      resume: function () { render(); },
      dispose: dispose,
      // Test seams. Every one of them is a pure read or an explicit user action.
      _state: function () { return state; },
      _ui: function () { return ui; },
      _status: function () { return state.status; },
      _analyse: analyse,
      _undo: undoDocument,
      _saveLocalDraft: saveLocalDraft,
      _exportDraft: exportDraft,
      _saveToProject: saveToProject,
      _confirmAndEnterNetwork: confirmAndEnterNetwork,
      _applyServerError: applyServerError,
      _applyImport: applyImport,
      _openConfirm: openConfirm,
      _closeConfirm: closeConfirm,
      _addHypothesis: addHypothesis,
      _removeHypothesis: removeHypothesis,
      _blockedComputations: blockedComputations,
      _importSource: importSource,
      _readFact: readFact,
      _shortDigest: shortDigest,
      _noteDocument: noteDocument,
      _setDecision: function (decision) { state.decide = String(decision || "keep-draft"); return state.decide; },
      _setProject: function (projectId) { applyContext({ projectId: projectId || null, questionRef: state.questionRef }, false); return state.projectId; },
      _projectImport: projectImport
    };
  }

  window.ACPNextModules = window.ACPNextModules || {};
  window.ACPNextModules[MODULE_ID] = { descriptor: DESCRIPTOR, factory: create };
})();

