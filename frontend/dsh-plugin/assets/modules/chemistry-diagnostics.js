/* file: js/modules/chemistry-diagnostics/module.js */
/*
 * ACP Next — chemistry diagnostics panel (ACP3 A-PR7, read-only).
 *
 * WHAT THIS PANEL IS
 *   The middle step of 导入 → 诊断 → 计划预览. It shows the SERVER's semantic
 *   findings for the structure the user imported, grouped by severity, with the
 *   object/field locator, the cause and the action the user can take.
 *
 * SERVER-AUTHORITATIVE ONLY (ANTI-UI-02)
 *   This file contains no chemistry. It never computes valence, aromaticity,
 *   a supported/verified verdict or a severity; it never re-words a finding.
 *   `code`, `severity`, `cause`, `action`, `object_kind`, `object_uid`,
 *   `field_path`, `detail`, `counts` and every fingerprint are rendered exactly
 *   as the wire payload carries them. A field the server did not send is shown
 *   as 未提供 — never guessed, never defaulted to "ok".
 *
 * SOURCE
 *   POST /api/v2/chemistry/diagnostics through
 *   ACPClient.chemistryPreview (js/client/chemistry-preview-query.js), which
 *   owns the route, the 404/405/501 feature probe and the "absent route is not
 *   an error" rule. `deps.diagnosticsSource` replaces the HTTP read with the
 *   same wire payload (tests / host adapters) — no other seam.
 *
 * STATES (five, never conflated)
 *   未连接 / 不可用 (route absent) / 未检查 (no report yet) / 检查通过
 *   (0 findings) / 诊断失败 (+重试). 未检查 and 检查通过 are DIFFERENT panels of
 *   copy: "还没有运行" is not "everything is fine".
 *
 * STALENESS
 *   The report belongs to one input. The panel keeps a local change tag of the
 *   WorkspaceContext `structureRef` it ran on; when the context hands over a
 *   different structure (or a different project) the report is KEPT but shown
 *   stale, with the reason, and re-running is an explicit click. Nothing is ever
 *   auto-submitted here: there is no submit path at all.
 *
 * Shell wiring: descriptor provides `chemistry.diagnostics`, binds
 * `structureRef`; `loadSource(ref)` is the instance method a navigation command
 * (or structure-import) calls with the same source reference.
 *
 * COMPOSITION (ACP3 A-PR9 / UI-06a, §13.16.8)
 *   The task-configuration drawer hosts this panel inside its 化学体系 region, so
 *   `deps.embedded === true` marks the root for the denser drawer layout. The
 *   panel still owns its own request and its own states — embedding changes no
 *   fact and adds no read.
 */
(function () {
  "use strict";

  var MODULE_ID = "chemistry-diagnostics";
  var DIAGNOSTICS_SCHEMA = "acp3.chemistry.diagnostics.v1";
  var SEVERITIES = ["error", "warning", "info"];
  var SEVERITY_LABEL_KEYS = {
    error: "next.diag.severity.error",
    warning: "next.diag.severity.warning",
    info: "next.diag.severity.info",
  };
  var WIDTH_BUCKETS = [
    { min: 1200, name: "wide" },
    { min: 1024, name: "mid" },
    { min: 850, name: "narrow" },
    { min: 0, name: "compact" },
  ];

  var DESCRIPTOR = {
    id: MODULE_ID,
    interfaceVersion: 1,
    // 0.1.0: first ACP3 panel — server findings only, five distinct states,
    // stale-on-input-change, preview_only badge, keyboard + aria-live.
    version: "0.1.0",
    provides: ["chemistry.diagnostics"],
    binds: ["structureRef"],
    capabilities: { requires: [], provides: ["chemistry.diagnostics"] },
    hosts: ["acp-web"],
    supportedInstancing: "single",
    configSchemaVersion: 0,
    error: { titleKey: "next.diag.errorTitle", messageKey: "next.diag.errorMessage" },
  };

  // Standalone/test fallback. The shell dictionary (js/shell/i18n.js) carries the
  // same keys in zh-CN and en-US; t() prefers it when it is loaded.
  var ZH = {
    // Import notes share one vocabulary with plan-preview and structure-import.
    "next.ir.warnings.title": "导入提示",
    "next.ir.missing": "未提供",
    "next.ir.bonds.unperceived_body": "本次导入没有做键感知（{code}）：bonds 为空只表示“未感知到键”，不代表该物种没有键。",
    "next.ir.bonds.foundation_unavailable": "键感知不可用（{reason}）：bonds 为空只表示“未感知到键”，不代表该物种没有键。",
    "next.ir.bonds.empty": "该 IR 未包含任何键（服务端未报告键感知被跳过）。",
    "next.ir.diagnostics.count": "导入时诊断 {count} 条，明细见化学诊断",
    "next.ir.blocked.project": "未选择项目：导入需要 project_id，请先在顶栏选择项目。",
    "next.ir.blocked.format": "文档类型 {format} 还没有导入路径（当前支持 molfile / xyz / smiles）。",
    "next.ir.blocked.input": "没有可用于导入的原文。",
    "next.ir.blocked.unavailable": "导入接口不可用：HTTP {status}。服务端需要部署 /api/v2/chemistry/import。",
    "next.ir.blocked.rejected": "服务端拒绝了这次导入：{code}。",
    "next.ir.blocked.kind": "服务端返回的 IR 类型 {kind} 不在 molecular / reaction / research 之内。",
    "next.ir.blocked.unknown": "导入没有完成，原因未记录。",
    "next.diag.title": "化学诊断",
    "next.diag.preview_only": "仅预览",
    "next.diag.preview_hint": "服务端只读检查：不创建任务、不写库、不提交计算。",
    "next.diag.source.none": "尚未选择结构",
    "next.diag.source.label": "来源",
    "next.diag.source.imported": "结构导入 · {format}",
    "next.diag.source.meta": "{formula} · {atoms} 个原子",
    "next.diag.source.atoms": "{atoms} 个原子",
    "next.diag.source.changed": "输入已更换",
    "next.diag.state.idle": "选择一个结构后运行化学诊断。",
    "next.diag.state.blocked": "未就绪：导入结果还不是 Chemical IR，无法运行化学诊断。",
    "next.diag.blocked.title": "未就绪：缺少 Chemical IR",
    "next.diag.blocked.body": "化学诊断的请求体是一份 Chemical IR（ir: {kind, payload}），其中 source.digest、source.relative_path 与 bonds 必须由服务端在「导入 → Chemical IR」这一步生成。当前导入结果只有原子与坐标，客户端不会自行补造这些字段。",
    "next.diag.blocked.next": "这需要后端先提供「导入 → Chemical IR」；它是后端契约的后续步骤，前端不代劳。",
    "next.diag.input.title": "请求被拒绝：{code}",
    "next.diag.input.where": "规则：{rule} · 位置：{where}",
    "next.diag.input.hint": "服务端未接受这份 Chemical IR；修正输入或 IR 后重试。",
    "next.diag.state.unchecked": "未检查：还没有对该结构运行化学诊断。",
    "next.diag.state.unchecked_hint": "诊断只在你点击后运行，不会自动提交。",
    "next.diag.state.running": "正在运行化学诊断…",
    "next.diag.state.done": "诊断完成：{error} 个错误、{warning} 个警告、{info} 个提示。",
    "next.diag.state.passed": "检查通过：本次检查未发现问题（0 条）。",
    "next.diag.state.failed": "诊断失败：{message}",
    "next.diag.state.unavailable": "化学诊断不可用：{message}",
    "next.diag.state.disconnected": "未连接：{message}",
    "next.diag.unavailable.body": "当前服务端没有提供 {route}（HTTP {status}）。该面板需要后端部署化学预览端点，前端不会自行判断化学问题。",
    "next.diag.unavailable.schema": "当前服务端回答了 {route}，但返回内容不是 {schema}。按不可用处理，不显示任何推测结果。",
    "next.diag.unavailable.no_fake": "没有生成任何替代结果。",
    "next.diag.stale.title": "报告已过期：{reason}",
    "next.diag.stale.reason.input": "输入已更换",
    "next.diag.stale.reason.project": "项目已切换",
    "next.diag.stale.hint": "下方结果属于上一个输入，仅供参考；重新检查会覆盖它。",
    "next.diag.action.run": "运行化学诊断",
    "next.diag.action.rerun": "重新检查",
    "next.diag.action.retry": "重试",
    "next.diag.action.copy": "复制代码",
    "next.diag.action.copy_fingerprint": "复制报告标识",
    "next.diag.copied": "已复制：{value}",
    "next.diag.copy_failed": "复制失败：请手动选择文本。",
    "next.diag.counts.title": "统计",
    "next.diag.counts.error": "错误 {count}",
    "next.diag.counts.warning": "警告 {count}",
    "next.diag.counts.info": "提示 {count}",
    "next.diag.counts.total": "共 {count} 条",
    "next.diag.severity.error": "错误",
    "next.diag.severity.warning": "警告",
    "next.diag.severity.info": "提示",
    "next.diag.group.empty": "无",
    "next.diag.finding.object": "对象",
    "next.diag.finding.uid": "标识",
    "next.diag.finding.field": "字段",
    "next.diag.finding.cause": "原因",
    "next.diag.finding.action_label": "可采取动作",
    "next.diag.finding.detail": "证据",
    "next.diag.finding.retry_note": "重试不适用：这是输入问题，修改输入后重新检查。",
    "next.diag.finding.retryable": "服务端标记为可重试。",
    "next.diag.finding.missing": "未提供",
    "next.diag.prov.title": "报告来源",
    "next.diag.prov.ir_kind": "输入类型",
    "next.diag.prov.ir_digest": "输入摘要",
    "next.diag.prov.revision": "修订",
    "next.diag.prov.fingerprint": "报告指纹",
    "next.diag.prov.project": "项目",
    "next.diag.prov.counts_match": "与服务端统计一致",
    "next.diag.prov.counts_mismatch": "服务端统计与明细条数不一致，已按明细显示。",
    "next.diag.aria.panel": "化学诊断结果",
    "next.diag.aria.findings": "诊断条目",
    "next.diag.errorTitle": "化学诊断不可用",
    "next.diag.errorMessage": "chemistry-diagnostics 模块加载失败，请查看控制台。",
  };

  function t(key, vars) {
    var shell = typeof window !== "undefined" && window.ACPShell ? window.ACPShell.i18n : null;
    if (shell && typeof shell.t === "function") {
      var translated = shell.t(key, vars);
      if (translated && translated !== key) return translated;
    }
    var value = Object.prototype.hasOwnProperty.call(ZH, key) ? ZH[key] : key;
    if (vars) {
      Object.keys(vars).forEach(function (name) {
        value = value.split("{" + name + "}").join(String(vars[name]));
      });
    }
    return value;
  }

  function el(doc, tag, cls, text) {
    var node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function describeError(error) {
    if (!error) return "unknown error";
    var body = error.body;
    if (body && typeof body === "object") {
      var detail = body.detail;
      if (detail && typeof detail === "object" && detail.message) {
        return (detail.code ? detail.code + " — " : "") + detail.message;
      }
      if (typeof detail === "string") return detail;
      if (typeof body.message === "string" && body.message) return body.message;
    }
    return error.message ? String(error.message) : String(error);
  }

  function isDisconnected(error) {
    if (!error) return false;
    var status = error.status != null ? Number(error.status)
      : (error.body && error.body.status != null ? Number(error.body.status) : NaN);
    if (status !== status) return true; // NaN: no HTTP response at all
    if (status === 0 || status === 503) return true;
    var code = typeof error.code === "string" ? error.code : "";
    return code === "unavailable" || code === "ECONNREFUSED" || code === "ENOTFOUND";
  }

  /* ── pure helpers (exported for the module test) ─────────────────────── */

  function textOf(value) {
    if (value == null) return "";
    return String(value);
  }

  /**
   * Local change tag for a source reference. This is a cache key, NOT a
   * chemistry digest: it exists only so the panel can tell "same input" from
   * "different input". The server's `ir_digest` is the authoritative one and is
   * displayed verbatim.
   */
  function sourceTag(ref) {
    if (!ref || typeof ref !== "object") return "";
    var content = typeof ref.content === "string" ? ref.content
      : (typeof ref.text === "string" ? ref.text : "");
    var name = textOf(ref.filename);
    var raw = name + "\u0000" + content;
    var hash = 5381;
    for (var i = 0; i < raw.length; i += 1) {
      hash = ((hash << 5) + hash + raw.charCodeAt(i)) & 0xffffffff;
    }
    return "t" + (hash >>> 0).toString(16) + "-" + raw.length;
  }

  /** Stable identity of the report the panel is holding. */
  function reportTag(payload) {
    if (!payload || typeof payload !== "object") return "";
    if (typeof payload.report_fingerprint === "string" && payload.report_fingerprint) {
      return "fp:" + payload.report_fingerprint;
    }
    return "d:" + textOf(payload.ir_digest) + "@" + textOf(payload.revision);
  }

  /** Group findings by severity. Unknown severities are DROPPED, never guessed. */
  function groupFindings(payload) {
    var groups = { error: [], warning: [], info: [] };
    var dropped = 0;
    var list = payload && Array.isArray(payload.diagnostics) ? payload.diagnostics : [];
    list.forEach(function (entry) {
      if (!entry || typeof entry !== "object") { dropped += 1; return; }
      var severity = textOf(entry.severity).toLowerCase();
      if (SEVERITIES.indexOf(severity) < 0) { dropped += 1; return; }
      groups[severity].push(entry);
    });
    return { groups: groups, dropped: dropped, total: groups.error.length + groups.warning.length + groups.info.length };
  }

  /**
   * The server's counts are the reported truth; the detail list is what we can
   * show. Returns both so the panel can say plainly when they disagree instead
   * of silently picking one.
   */
  function readCounts(payload, grouped) {
    var raw = payload && payload.counts && typeof payload.counts === "object" ? payload.counts : null;
    var counts = { error: 0, warning: 0, info: 0 };
    var reported = false;
    if (raw) {
      SEVERITIES.forEach(function (key) {
        var value = Number(raw[key]);
        if (isFinite(value) && value >= 0) { counts[key] = Math.floor(value); reported = true; }
      });
    }
    var detail = { error: grouped.error.length, warning: grouped.warning.length, info: grouped.info.length };
    var matches = reported &&
      counts.error === detail.error && counts.warning === detail.warning && counts.info === detail.info;
    return {
      reported: reported,
      counts: reported ? counts : detail,
      detail: detail,
      matches: reported ? matches : true,
    };
  }

  /** `detail` is integer|string only on the wire; render it, never interpret it. */
  function detailPairs(detail) {
    var pairs = [];
    if (!detail || typeof detail !== "object" || Array.isArray(detail)) return pairs;
    Object.keys(detail).sort().forEach(function (key) {
      var value = detail[key];
      if (value == null) return;
      if (typeof value !== "string" && typeof value !== "number") return;
      pairs.push({ key: key, value: String(value) });
    });
    return pairs;
  }

  function isReportPayload(payload) {
    return !!payload && typeof payload === "object" && !Array.isArray(payload) &&
      payload.schema === DIAGNOSTICS_SCHEMA;
  }

  /**
   * The import provenance a source reference carries (UI-05b). Read-only: the
   * panel prints the server's warnings and its foundation answer, it never
   * re-derives them.
   */
  function readImport(ref) {
    var info = ref && typeof ref === "object" && ref.import && typeof ref.import === "object" ? ref.import : null;
    if (!info) return null;
    var source = info.source && typeof info.source === "object" ? info.source : null;
    var foundation = info.foundation && typeof info.foundation === "object" ? info.foundation : null;
    return {
      ir_digest: textOf(info.ir_digest),
      source_kind: source ? textOf(source.kind) : "",
      warnings: Array.isArray(info.warnings) ? info.warnings.map(textOf) : [],
      foundation: foundation
        ? { available: foundation.available === true, reason: textOf(foundation.reason) }
        : null,
      diagnostics_count: Number(info.diagnostics_count) > 0 ? Math.floor(Number(info.diagnostics_count)) : 0,
    };
  }

  /** Why a source reference has no IR (recorded by the import step, if it ran). */
  function readIrMissing(ref) {
    var missing = ref && typeof ref === "object" && ref.ir_missing && typeof ref.ir_missing === "object"
      ? ref.ir_missing : null;
    if (!missing) return null;
    return {
      reason: textOf(missing.reason),
      status: missing.status == null ? null : missing.status,
      code: textOf(missing.code),
      rule: textOf(missing.rule),
      where: textOf(missing.where),
      format: textOf(missing.format),
      kind: textOf(missing.kind),
    };
  }

  /**
   * The bond claim of an import, in the states that must read differently:
   *   "unperceived" — perception did not run, so an empty `bonds` means
   *                   「未感知到键」 (never "this species has no bonds");
   *   "empty"       — perception ran and the IR genuinely lists no bonds.
   * Returns null when the IR carries bonds (nothing to explain).
   */
  function bondClaim(info, ir) {
    if (!info) return null;
    if (info.foundation && info.foundation.available === false) {
      return { state: "unperceived", code: "", reason: info.foundation.reason };
    }
    var perception = "";
    info.warnings.forEach(function (code) {
      if (!perception && (code.indexOf("bond_perception_skipped") === 0 || code.indexOf("bond_perception_dropped") === 0)) {
        perception = code;
      }
    });
    if (perception) return { state: "unperceived", code: perception, reason: "" };
    var bonds = ir && ir.payload && Array.isArray(ir.payload.bonds) ? ir.payload.bonds : null;
    if (bonds && bonds.length === 0) return { state: "empty", code: "", reason: "" };
    return null;
  }

  /**
   * The Chemical IR a source reference carries, or null.
   *
   * The A-PR5 request body is an IR (`ir: {kind, payload}`) built server-side by
   * `POST /api/v2/chemistry/import`. This panel never synthesises one: `digest`,
   * `relative_path` and `bonds` are server facts (see the client facade header).
   * A reference without `ir` renders the explicit 未就绪 state, with the reason
   * the import step recorded.
   */
  function readIr(ref) {
    if (!ref || typeof ref !== "object") return null;
    var ir = ref.ir;
    if (!ir || typeof ir !== "object" || Array.isArray(ir)) return null;
    if (typeof ir.kind !== "string" || !ir.kind) return null;
    if (!ir.payload || typeof ir.payload !== "object" || Array.isArray(ir.payload)) return null;
    return { kind: ir.kind, payload: ir.payload };
  }

  /**
   * The frozen `422 input_invalid` envelope, read straight off the transport
   * error (`{detail:{code, message, params:{rule, where}, retryable}}`). This is
   * the actionable answer when the IR codec rejects a request.
   */
  function readInputError(error) {
    if (!error) return null;
    var body = error.body;
    var detail = body && typeof body === "object" ? body.detail : null;
    if (!detail || typeof detail !== "object" || Array.isArray(detail)) return null;
    if (typeof detail.code !== "string" || !detail.code) return null;
    var params = detail.params && typeof detail.params === "object" ? detail.params : {};
    return {
      code: detail.code,
      message: typeof detail.message === "string" ? detail.message : "",
      rule: params.rule == null ? "" : String(params.rule),
      where: params.where == null ? "" : String(params.where),
    };
  }

  /* ── module ──────────────────────────────────────────────────────────── */

  function createChemistryDiagnostics(deps) {
    deps = deps || {};
    var doc = deps.doc || (typeof document !== "undefined" ? document : null);
    var context = deps.context || null;
    // Optional seam: { runDiagnostics(params) } with the chemistryPreview result
    // envelope. Defaults to ACPClient.chemistryPreview when the shell is loaded.
    var diagnosticsSource = deps.diagnosticsSource || null;
    // Composition seam (UI-06a): the drawer host asks for the denser layout.
    var embedded = deps.embedded === true;

    var state = {
      mounted: false,
      disposed: false,
      suspended: false,
      hostEl: null,
      projectId: "",
      sourceRef: null,
      sourceTag: "",
      autoRunTag: "",
      // The Chemical IR this panel may read: {kind, payload} when the source
      // reference carries one. Never synthesised here (see the module header).
      ir: null,
      // Import provenance (warnings / foundation) and the reason an IR is absent.
      importInfo: null,
      irMissing: null,
      phase: "idle", // idle | blocked | unchecked | running | report | unavailable | error
      report: null,
      grouped: null,
      counts: null,
      stale: null, // { reason: "input"|"project" }
      unavailable: null, // { status, route, reason }
      failure: null, // { message, disconnected, input? }
      widthBucket: "wide",
      ui: {},
      token: 0,
      resizeObserver: null,
    };
    var cleanup = [];

    function on(node, type, handler) {
      if (!node || typeof node.addEventListener !== "function") return;
      node.addEventListener(type, handler);
      cleanup.push(function () {
        if (typeof node.removeEventListener === "function") node.removeEventListener(type, handler);
      });
    }

    /**
     * Listener for a node that is thrown away on the next render (action rows,
     * copy buttons). Deliberately NOT registered for teardown: the node owns the
     * handler, so a re-render cannot grow the cleanup list without bound.
     */
    function bindTransient(node, type, handler) {
      if (!node || typeof node.addEventListener !== "function") return;
      node.addEventListener(type, handler);
    }

    function readSource() {
      if (diagnosticsSource && typeof diagnosticsSource.runDiagnostics === "function") {
        return diagnosticsSource.runDiagnostics.bind(diagnosticsSource);
      }
      var client = typeof window !== "undefined" ? window.ACPClient : null;
      if (client && client.chemistryPreview && typeof client.chemistryPreview.runDiagnostics === "function") {
        return client.chemistryPreview.runDiagnostics.bind(client.chemistryPreview);
      }
      return null;
    }

    /* ── DOM ── */

    function buildDom() {
      var root = el(doc, "div", "acp-diag");
      root.setAttribute("data-module", MODULE_ID);
      root.setAttribute("data-acp-module-state", "empty");
      root.setAttribute("data-diag-width", state.widthBucket);
      root.setAttribute("data-diag-embedded", embedded ? "true" : "false");
      root.setAttribute("role", "group");
      root.setAttribute("aria-label", t("next.diag.aria.panel"));

      var head = el(doc, "header", "acp-diag-head");
      var sourceLine = el(doc, "p", "acp-diag-source", t("next.diag.source.none"));
      head.appendChild(sourceLine);
      // preview_only is a permanent property of the surface, not a per-run flag.
      var badge = el(doc, "span", "acp-diag-badge", t("next.diag.preview_only"));
      badge.setAttribute("data-diag-badge", "preview_only");
      badge.setAttribute("title", t("next.diag.preview_hint"));
      head.appendChild(badge);
      root.appendChild(head);

      var stateNode = el(doc, "p", "acp-diag-state", t("next.diag.state.idle"));
      stateNode.setAttribute("role", "status");
      stateNode.setAttribute("aria-live", "polite");
      stateNode.setAttribute("aria-atomic", "true");
      root.appendChild(stateNode);

      var notice = el(doc, "div", "acp-diag-notice");
      notice.hidden = true;
      root.appendChild(notice);

      // Import notes (warnings / bond perception): deliberately its own block,
      // never folded into the findings list.
      var importNotes = el(doc, "div", "acp-diag-import");
      importNotes.hidden = true;
      importNotes.setAttribute("data-diag-import", "notes");
      root.appendChild(importNotes);

      var actions = el(doc, "div", "acp-diag-actions");
      root.appendChild(actions);

      var counts = el(doc, "div", "acp-diag-counts");
      counts.hidden = true;
      root.appendChild(counts);

      var body = el(doc, "div", "acp-diag-body");
      body.setAttribute("aria-label", t("next.diag.aria.findings"));
      root.appendChild(body);

      var prov = el(doc, "dl", "acp-diag-prov");
      prov.hidden = true;
      root.appendChild(prov);

      var live = el(doc, "p", "acp-diag-copy-live acp-visually-hidden", "");
      live.setAttribute("role", "status");
      live.setAttribute("aria-live", "polite");
      root.appendChild(live);

      state.hostEl.replaceChildren(root);
      state.ui = {
        root: root, head: head, sourceLine: sourceLine, badge: badge,
        stateNode: stateNode, notice: notice, actions: actions, counts: counts,
        body: body, prov: prov, live: live, importNotes: importNotes,
      };
    }

    function setModuleState(name) {
      if (state.ui.root) state.ui.root.setAttribute("data-acp-module-state", name);
      if (state.ui.root) state.ui.root.setAttribute("data-diag-phase", state.phase);
    }

    function setPhase(phase) {
      state.phase = phase;
      setModuleState(phase === "report" ? "ready" : phase === "running" ? "loading" : phase === "error" || phase === "unavailable" ? "error" : "empty");
    }

    function announce(message) {
      if (state.ui.live) state.ui.live.textContent = message;
    }

    function copyText(value) {
      var payload = String(value == null ? "" : value);
      var nav = typeof window !== "undefined" ? window.navigator : null;
      var done = function (ok) {
        announce(ok ? t("next.diag.copied", { value: payload }) : t("next.diag.copy_failed"));
      };
      if (nav && nav.clipboard && typeof nav.clipboard.writeText === "function") {
        try {
          Promise.resolve(nav.clipboard.writeText(payload)).then(function () { done(true); }, function () { done(false); });
          return true;
        } catch (error) {
          done(false);
          return false;
        }
      }
      // No clipboard API (older host / tests): never fake success.
      done(false);
      return false;
    }

    /* ── render ── */

    function renderSource() {
      var ui = state.ui;
      if (!ui.sourceLine) return;
      var ref = state.sourceRef;
      if (!ref) {
        ui.sourceLine.textContent = t("next.diag.source.none");
        return;
      }
      var format = textOf(ref.format) || "auto";
      var label = t("next.diag.source.label") + "：" + t("next.diag.source.imported", { format: format });
      var asset = ref.asset && typeof ref.asset === "object" ? ref.asset : null;
      var bits = [];
      if (asset && asset.formula && asset.atom_count != null) {
        bits.push(t("next.diag.source.meta", { formula: textOf(asset.formula), atoms: asset.atom_count }));
      } else if (asset && asset.formula) {
        bits.push(textOf(asset.formula));
      } else if (asset && asset.atom_count != null) {
        bits.push(t("next.diag.source.atoms", { atoms: asset.atom_count }));
      }
      if (ref.filename) bits.push(textOf(ref.filename));
      ui.sourceLine.textContent = label + (bits.length ? " · " + bits.join(" · ") : "");
      ui.sourceLine.setAttribute("data-diag-source-tag", state.sourceTag);
    }

    function renderState() {
      var ui = state.ui;
      if (!ui.stateNode) return;
      var counts = state.counts || { counts: { error: 0, warning: 0, info: 0 } };
      if (state.phase === "idle") ui.stateNode.textContent = t("next.diag.state.idle");
      else if (state.phase === "blocked") ui.stateNode.textContent = t("next.diag.state.blocked");
      else if (state.phase === "unchecked") ui.stateNode.textContent = t("next.diag.state.unchecked");
      else if (state.phase === "running") ui.stateNode.textContent = t("next.diag.state.running");
      else if (state.phase === "unavailable") ui.stateNode.textContent = t("next.diag.state.unavailable", { message: state.unavailable && state.unavailable.message ? state.unavailable.message : "" });
      else if (state.phase === "error") ui.stateNode.textContent = t("next.diag.state.failed", { message: state.failure && state.failure.message ? state.failure.message : "" });
      else if (state.phase === "report") {
        var total = counts.counts.error + counts.counts.warning + counts.counts.info;
        ui.stateNode.textContent = total === 0
          ? t("next.diag.state.passed")
          : t("next.diag.state.done", counts.counts);
      } else ui.stateNode.textContent = t("next.diag.state.idle");
    }

    function actionButton(action, labelKey, extraClass) {
      var button = el(doc, "button", "acp-btn" + (extraClass ? " " + extraClass : ""), t(labelKey));
      button.type = "button";
      button.setAttribute("data-diag-action", action);
      button.setAttribute("aria-label", t(labelKey));
      bindTransient(button, "click", function () {
        if (action === "run" || action === "rerun" || action === "retry") runDiagnostics();
      });
      return button;
    }

    function renderActions() {
      var ui = state.ui;
      if (!ui.actions) return;
      ui.actions.replaceChildren();
      var canRun = !!state.ir && state.phase !== "running" &&
        state.phase !== "unavailable" && state.phase !== "blocked";
      var runLabel = state.phase === "report" || state.stale ? "next.diag.action.rerun" : "next.diag.action.run";
      var run = actionButton("run", runLabel, "acp-btn--primary");
      run.disabled = !canRun;
      if (!canRun && state.phase === "unavailable") {
        // An honest disabled control, with the reason next to it — never a
        // button that pretends it could run.
        run.setAttribute("title", t("next.diag.unavailable.no_fake"));
      } else if (state.phase === "blocked") {
        run.setAttribute("title", t("next.diag.blocked.next"));
        run.setAttribute("aria-disabled", "true");
      }
      ui.actions.appendChild(run);
      if (state.phase === "error") ui.actions.appendChild(actionButton("retry", "next.diag.action.retry"));
      if (state.report && state.report.report_fingerprint) {
        var copyFp = el(doc, "button", "acp-btn", t("next.diag.action.copy_fingerprint"));
        copyFp.type = "button";
        copyFp.setAttribute("data-diag-action", "copy-fingerprint");
        bindTransient(copyFp, "click", function () { copyText(state.report.report_fingerprint); });
        ui.actions.appendChild(copyFp);
      }
    }

    function renderNotice() {
      var ui = state.ui;
      if (!ui.notice) return;
      ui.notice.replaceChildren();
      ui.notice.hidden = true;
      ui.notice.removeAttribute("role");
      if (ui.root) {
        ui.root.setAttribute("data-diag-stale", state.stale ? "true" : "false");
        ui.root.setAttribute("data-diag-available", state.phase === "unavailable" ? "false" : "true");
      }
      if (state.phase === "blocked") {
        // 未就绪: the panel has a parsed structure but no Chemical IR. Say exactly
        // why (the import step's own reason when it recorded one), and never
        // invent the missing scientific fields.
        ui.notice.hidden = false;
        ui.notice.setAttribute("data-diag-notice", "blocked");
        ui.notice.appendChild(el(doc, "p", "acp-diag-notice-title", t("next.diag.blocked.title")));
        var why = blockedReason(state.irMissing);
        if (why) ui.notice.appendChild(el(doc, "p", "acp-diag-notice-body", why));
        else ui.notice.appendChild(el(doc, "p", "acp-diag-notice-body", t("next.diag.blocked.body")));
        ui.notice.appendChild(el(doc, "p", "acp-diag-notice-hint", t("next.diag.blocked.next")));
        return;
      }
      if (state.phase === "error" && state.failure && state.failure.input) {
        // 422 input_invalid: the IR codec named the rule and the field.
        var input = state.failure.input;
        ui.notice.hidden = false;
        ui.notice.setAttribute("data-diag-notice", "input");
        ui.notice.appendChild(el(doc, "p", "acp-diag-notice-title",
          t("next.diag.input.title", { code: input.code })));
        ui.notice.appendChild(el(doc, "p", "acp-diag-notice-body",
          t("next.diag.input.where", { rule: input.rule || t("next.diag.finding.missing"), where: input.where || t("next.diag.finding.missing") })));
        ui.notice.appendChild(el(doc, "p", "acp-diag-notice-hint", t("next.diag.input.hint")));
        return;
      }
      if (state.phase === "unavailable" && state.unavailable) {
        ui.notice.hidden = false;
        ui.notice.setAttribute("data-diag-notice", "unavailable");
        var info = state.unavailable;
        ui.notice.appendChild(el(doc, "p", "acp-diag-notice-title", t("next.diag.state.unavailable", { message: info.label || "" })));
        var route = textOf(info.route) || "/api/v2/chemistry/diagnostics";
        var bodyText = info.reason === "schema_mismatch"
          ? t("next.diag.unavailable.schema", { route: route, schema: DIAGNOSTICS_SCHEMA })
          : t("next.diag.unavailable.body", { route: route, status: info.status == null ? "?" : info.status });
        ui.notice.appendChild(el(doc, "p", "acp-diag-notice-body", bodyText));
        ui.notice.appendChild(el(doc, "p", "acp-diag-notice-hint", t("next.diag.unavailable.no_fake")));
        return;
      }
      if (state.stale) {
        ui.notice.hidden = false;
        ui.notice.setAttribute("data-diag-notice", "stale");
        ui.notice.setAttribute("role", "status");
        var reason = state.stale.reason === "project"
          ? t("next.diag.stale.reason.project")
          : t("next.diag.stale.reason.input");
        ui.notice.appendChild(el(doc, "p", "acp-diag-notice-title", t("next.diag.stale.title", { reason: reason })));
        ui.notice.appendChild(el(doc, "p", "acp-diag-notice-hint", t("next.diag.stale.hint")));
      }
    }

    /**
     * The 未就绪 reason, when the import step recorded one. Shared vocabulary
     * (`next.ir.blocked.*`) with plan-preview so both panels word it the same way.
     */
    function blockedReason(missing) {
      if (!missing) return "";
      if (missing.reason === "project") return t("next.ir.blocked.project");
      if (missing.reason === "format") return t("next.ir.blocked.format", { format: missing.format || "unknown" });
      if (missing.reason === "input") return t("next.ir.blocked.input");
      if (missing.reason === "unavailable") return t("next.ir.blocked.unavailable", { status: missing.status == null ? "?" : missing.status });
      if (missing.reason === "rejected") return t("next.ir.blocked.rejected", { code: missing.code || "input_invalid" });
      if (missing.reason === "kind") return t("next.ir.blocked.kind", { kind: missing.kind || "unknown" });
      return t("next.ir.blocked.unknown");
    }

    function renderCounts() {
      var ui = state.ui;
      if (!ui.counts) return;
      ui.counts.replaceChildren();
      var show = state.phase === "report" && state.counts;
      ui.counts.hidden = !show;
      if (!show) return;
      ui.counts.setAttribute("aria-label", t("next.diag.counts.title"));
      var counts = state.counts.counts;
      ui.counts.setAttribute("data-diag-total", String(counts.error + counts.warning + counts.info));
      SEVERITIES.forEach(function (key) {
        var cell = el(doc, "span", "acp-diag-count", t("next.diag.counts." + key, { count: counts[key] }));
        cell.setAttribute("data-diag-count", key);
        cell.setAttribute("data-diag-severity", key);
        ui.counts.appendChild(cell);
      });
      ui.counts.appendChild(el(doc, "span", "acp-diag-count-total",
        t("next.diag.counts.total", { count: counts.error + counts.warning + counts.info })));
    }

    function locatorRow(labelKey, value) {
      var row = el(doc, "p", "acp-diag-locator-row");
      row.appendChild(el(doc, "span", "acp-diag-locator-label", t(labelKey)));
      row.appendChild(el(doc, "code", "acp-diag-locator-value", value ? String(value) : t("next.diag.finding.missing")));
      return row;
    }

    function renderFinding(entry) {
      var severity = textOf(entry.severity).toLowerCase();
      var item = el(doc, "li", "acp-diag-finding");
      item.setAttribute("data-diag-severity", severity);

      var headRow = el(doc, "div", "acp-diag-finding-head");
      // Text, not colour alone: the severity word is always printed.
      headRow.appendChild(el(doc, "span", "acp-diag-severity", t(SEVERITY_LABEL_KEYS[severity])));
      var code = el(doc, "code", "acp-diag-code", textOf(entry.code) || t("next.diag.finding.missing"));
      headRow.appendChild(code);
      var copy = el(doc, "button", "acp-diag-copy", t("next.diag.action.copy"));
      copy.type = "button";
      copy.setAttribute("aria-label", t("next.diag.action.copy") + ": " + textOf(entry.code));
      bindTransient(copy, "click", function () { copyText(entry.code); });
      headRow.appendChild(copy);
      item.appendChild(headRow);

      var locator = el(doc, "div", "acp-diag-locator");
      locator.appendChild(locatorRow("next.diag.finding.object", textOf(entry.object_kind)));
      locator.appendChild(locatorRow("next.diag.finding.uid", textOf(entry.object_uid)));
      locator.appendChild(locatorRow("next.diag.finding.field", textOf(entry.field_path)));
      item.appendChild(locator);

      var cause = el(doc, "p", "acp-diag-cause");
      cause.appendChild(el(doc, "span", "acp-diag-cause-label", t("next.diag.finding.cause")));
      cause.appendChild(el(doc, "span", "acp-diag-cause-text", textOf(entry.cause) || t("next.diag.finding.missing")));
      item.appendChild(cause);

      var action = el(doc, "p", "acp-diag-fix");
      action.appendChild(el(doc, "span", "acp-diag-fix-label", t("next.diag.finding.action_label")));
      action.appendChild(el(doc, "span", "acp-diag-fix-text", textOf(entry.action) || t("next.diag.finding.missing")));
      item.appendChild(action);

      var pairs = detailPairs(entry.detail);
      if (pairs.length) {
        var detail = el(doc, "p", "acp-diag-detail");
        detail.appendChild(el(doc, "span", "acp-diag-detail-label", t("next.diag.finding.detail")));
        pairs.forEach(function (pair) {
          detail.appendChild(el(doc, "code", "acp-diag-detail-pair", pair.key + "=" + pair.value));
        });
        item.appendChild(detail);
      }

      item.appendChild(el(doc, "p", "acp-diag-retry",
        entry.retryable === true ? t("next.diag.finding.retryable") : t("next.diag.finding.retry_note")));
      return item;
    }

    function renderBody() {
      var ui = state.ui;
      if (!ui.body) return;
      ui.body.replaceChildren();
      if (state.phase === "unchecked" || state.phase === "idle") {
        var hint = el(doc, "p", "acp-diag-empty-hint", t("next.diag.state.unchecked_hint"));
        if (state.sourceRef) ui.body.appendChild(hint);
        return;
      }
      if (state.phase !== "report" || !state.grouped) return;
      if (state.grouped.total === 0) {
        // 检查通过 — deliberately different copy from 未检查.
        var passed = el(doc, "p", "acp-diag-passed", t("next.diag.state.passed"));
        passed.setAttribute("data-diag-empty", "passed");
        ui.body.appendChild(passed);
        return;
      }
      SEVERITIES.forEach(function (key) {
        var items = state.grouped.groups[key];
        if (!items.length) return;
        var section = el(doc, "section", "acp-diag-group");
        section.setAttribute("data-diag-group", key);
        var title = el(doc, "h3", "acp-diag-group-title");
        title.textContent = t(SEVERITY_LABEL_KEYS[key]) + " (" + items.length + ")";
        section.appendChild(title);
        var list = el(doc, "ul", "acp-diag-list");
        items.forEach(function (entry) { list.appendChild(renderFinding(entry)); });
        section.appendChild(list);
        ui.body.appendChild(section);
      });
      if (state.grouped.dropped > 0) {
        ui.body.appendChild(el(doc, "p", "acp-diag-dropped",
          t("next.diag.state.failed", { message: state.grouped.dropped + " × " + t("next.diag.finding.missing") })));
      }
    }

    function provRow(labelKey, value) {
      var row = doc.createElement("div");
      row.className = "acp-diag-prov-row";
      row.appendChild(el(doc, "dt", "acp-diag-prov-label", t(labelKey)));
      row.appendChild(el(doc, "dd", "acp-diag-prov-value", value ? String(value) : t("next.diag.finding.missing")));
      return row;
    }

    function renderProvenance() {
      var ui = state.ui;
      if (!ui.prov) return;
      ui.prov.replaceChildren();
      var report = state.report;
      ui.prov.hidden = !(state.phase === "report" && report);
      if (ui.prov.hidden) return;
      ui.prov.appendChild(el(doc, "p", "acp-diag-prov-title", t("next.diag.prov.title")));
      var mono = function (value) {
        return value == null || value === "" ? "" : String(value);
      };
      ui.prov.appendChild(provRow("next.diag.prov.ir_kind", mono(report.ir_kind)));
      ui.prov.appendChild(provRow("next.diag.prov.ir_digest", mono(report.ir_digest)));
      ui.prov.appendChild(provRow("next.diag.prov.revision", report.revision == null ? "" : report.revision));
      ui.prov.appendChild(provRow("next.diag.prov.project", mono(report.project_id)));
      ui.prov.appendChild(provRow("next.diag.prov.fingerprint", mono(report.report_fingerprint)));
      if (state.counts && !state.counts.matches) {
        ui.prov.appendChild(el(doc, "p", "acp-diag-counts-warn", t("next.diag.prov.counts_mismatch")));
      } else if (state.counts && state.counts.reported) {
        // A positive confirmation, so "the numbers agree" is stated rather than
        // left for the reader to check by counting rows.
        ui.prov.appendChild(el(doc, "p", "acp-diag-counts-ok", t("next.diag.prov.counts_match")));
      }
    }

    /**
     * Import notes — warnings and the bond-perception claim, in their own block.
     * They are NOT findings: they never appear in the diagnostic groups, never
     * change the counts, and an empty `bonds` list is worded as 「未感知到键」
     * (perception did not run) or 「该 IR 未包含任何键」 (it ran and found none).
     */
    function renderImportNotes() {
      var ui = state.ui;
      if (!ui.importNotes) return;
      ui.importNotes.replaceChildren();
      var info = state.importInfo;
      var claim = bondClaim(info, state.ir);
      var warnings = info ? info.warnings : [];
      var show = !!info && (!!claim || warnings.length > 0 || info.diagnostics_count > 0);
      ui.importNotes.hidden = !show;
      if (!show) return;
      ui.importNotes.setAttribute("aria-label", t("next.ir.warnings.title"));
      ui.importNotes.appendChild(el(doc, "p", "acp-diag-import-title", t("next.ir.warnings.title")));
      if (claim) {
        var line = claim.state !== "unperceived"
          ? t("next.ir.bonds.empty")
          : (claim.reason
            ? t("next.ir.bonds.foundation_unavailable", { reason: claim.reason || t("next.ir.missing") })
            : t("next.ir.bonds.unperceived_body", { code: claim.code || t("next.ir.missing") }));
        var node = el(doc, "p", "acp-diag-import-bonds", line);
        node.setAttribute("data-diag-bond-claim", claim.state);
        ui.importNotes.appendChild(node);
      }
      if (warnings.length) {
        var list = el(doc, "ul", "acp-diag-import-list");
        warnings.forEach(function (code) {
          var item = el(doc, "li", "", code);
          item.setAttribute("data-diag-warning", code);
          list.appendChild(item);
        });
        ui.importNotes.appendChild(list);
      }
      if (info.diagnostics_count > 0) {
        ui.importNotes.appendChild(el(doc, "p", "acp-diag-import-hint",
          t("next.ir.diagnostics.count", { count: info.diagnostics_count })));
      }
    }

    function render() {
      renderSource();
      renderState();
      renderNotice();
      renderImportNotes();
      renderActions();
      renderCounts();
      renderBody();
      renderProvenance();
    }

    /* ── responsive width (ResizeObserver, never window.innerWidth) ────── */

    function measureWidth() {
      var host = state.hostEl;
      if (!host) return 1440;
      var width = 0;
      if (typeof host.getBoundingClientRect === "function") {
        try { width = Number(host.getBoundingClientRect().width) || 0; } catch (error) { width = 0; }
      }
      if (!width && typeof host.clientWidth === "number") width = host.clientWidth;
      if (!width && host.parentNode && typeof host.parentNode.clientWidth === "number") {
        width = host.parentNode.clientWidth;
      }
      return width || 1440;
    }

    function widthBucketFor(width) {
      for (var index = 0; index < WIDTH_BUCKETS.length; index += 1) {
        if (width >= WIDTH_BUCKETS[index].min) return WIDTH_BUCKETS[index].name;
      }
      return "compact";
    }

    function applyWidth() {
      var bucket = widthBucketFor(measureWidth());
      if (bucket === state.widthBucket) return;
      state.widthBucket = bucket;
      if (state.ui.root) state.ui.root.setAttribute("data-diag-width", bucket);
    }

    function observeWidth() {
      applyWidth();
      if (typeof ResizeObserver === "function" && state.hostEl) {
        try {
          state.resizeObserver = new ResizeObserver(function () { applyWidth(); });
          state.resizeObserver.observe(state.hostEl);
        } catch (error) {
          state.resizeObserver = null;
        }
        return;
      }
      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        var handler = function () { applyWidth(); };
        window.addEventListener("resize", handler);
        cleanup.push(function () {
          if (typeof window.removeEventListener === "function") window.removeEventListener("resize", handler);
        });
      }
    }

    /* ── behaviour ── */

    function clearReport() {
      state.report = null;
      state.grouped = null;
      state.counts = null;
      state.stale = null;
    }

    /** Accept a source reference (structure-import or a navigation command). */
    function loadSource(ref) {
      if (state.disposed || !state.mounted) return;
      if (!ref || typeof ref !== "object") return;
      var ir = readIr(ref);
      // The change key includes IR presence: gaining (or losing) an IR for the
      // same imported text must re-render, not be swallowed by the content tag.
      var tag = sourceTag(ref) + (ir ? "|ir" : "");
      if (tag === state.sourceTag && state.sourceRef) return;
      state.sourceRef = ref;
      state.sourceTag = tag;
      state.ir = ir;
      state.importInfo = readImport(ref);
      state.irMissing = readIrMissing(ref);
      state.unavailable = null;
      state.failure = null;
      // A report belongs to one input: keep it, but mark it stale instead of
      // pretending it still describes what the user is looking at.
      if (state.report) state.stale = { reason: "input" };
      setPhase(state.report ? "report" : (ir ? "unchecked" : "blocked"));
      render();
      // 「用该结构做化学诊断」 IS the explicit click: run ONE read for THIS input
      // and never again for the same tag (a context echo cannot loop it). A
      // reference without an IR stays 未就绪 instead of sending a fabricated one.
      if (ref.action === "diagnose" && state.autoRunTag !== tag) {
        state.autoRunTag = tag;
        if (state.ir) runDiagnostics();
      }
    }

    function runDiagnostics() {
      if (state.disposed || !state.mounted) return Promise.resolve({ ok: false, code: "E_DISPOSED", message: "panel disposed" });
      if (!state.sourceRef) return Promise.resolve({ ok: false, code: "E_NO_SOURCE", message: "no structure selected" });
      if (!state.ir) {
        // 未就绪 is a state, not an error: nothing is sent and nothing is invented.
        setPhase("blocked");
        render();
        return Promise.resolve({ ok: false, code: "E_IR_NOT_PROVIDED", message: "no Chemical IR on the source reference" });
      }
      var run = readSource();
      if (!run) {
        setPhase("error");
        state.failure = { message: "ACPClient.chemistryPreview is not available" };
        render();
        return Promise.resolve({ ok: false, code: "E_CLIENT", message: state.failure.message });
      }
      var token = state.token + 1;
      state.token = token;
      state.failure = null;
      state.unavailable = null;
      setPhase("running");
      render();
      // The authoritative A-PR5 body: an IR envelope, never free text.
      var params = {
        projectId: state.projectId || state.sourceRef.projectId || null,
        ir: state.ir,
        includeFoundation: false,
      };
      return Promise.resolve(run(params)).then(function (result) {
        if (state.disposed || !state.mounted || state.token !== token) return { ok: true, stale: true };
        if (!result || result.available !== true) {
          clearReport();
          state.unavailable = {
            status: result ? result.status : null,
            route: result ? result.route : "/chemistry/diagnostics",
            reason: result ? result.reason : "route_absent",
            label: result && result.status != null ? "HTTP " + result.status : "",
          };
          setPhase("unavailable");
          render();
          return { ok: false, code: "E_UNAVAILABLE", message: "diagnostics route absent" };
        }
        var payload = result.payload;
        state.report = payload;
        state.grouped = groupFindings(payload);
        state.counts = readCounts(payload, state.grouped.groups);
        state.stale = null;
        state.phase = "report";
        setModuleState("ready");
        render();
        var total = state.counts.counts.error + state.counts.counts.warning + state.counts.counts.info;
        // The status line is the aria-live region: writing it IS the
        // "诊断完成/失败" announcement (no second, duplicate speech).
        if (state.ui.stateNode) {
          state.ui.stateNode.textContent = total === 0
            ? t("next.diag.state.passed")
            : t("next.diag.state.done", state.counts.counts);
        }
        return { ok: true, report: payload, tag: reportTag(payload) };
      }).catch(function (error) {
        if (state.disposed || !state.mounted || state.token !== token) return { ok: false, code: "E_STALE", message: "superseded" };
        clearReport();
        // A 422 `input_invalid` carries the IR rule + field path: render them.
        state.failure = {
          message: describeError(error),
          disconnected: isDisconnected(error),
          input: readInputError(error),
        };
        setPhase("error");
        render();
        if (state.ui.stateNode) {
          state.ui.stateNode.textContent = isDisconnected(error)
            ? t("next.diag.state.disconnected", { message: state.failure.message })
            : t("next.diag.state.failed", { message: state.failure.message });
        }
        return { ok: false, code: "E_DIAGNOSTICS", message: state.failure.message };
      });
    }

    function applySnapshot(snapshot) {
      var projectId = snapshot && snapshot.projectId ? String(snapshot.projectId) : "";
      var projectChanged = projectId !== state.projectId;
      state.projectId = projectId;
      if (projectChanged && state.report) {
        // Reports are project-scoped server facts: never silently reuse them.
        state.stale = { reason: "project" };
      }
      var ref = snapshot && snapshot.structureRef ? snapshot.structureRef : null;
      if (projectChanged && !ref) {
        clearReport();
        state.sourceRef = null;
        state.sourceTag = "";
        setPhase("idle");
        render();
        return;
      }
      if (ref) loadSource(ref);
      // A project switch is its own stale reason and must reach the notice even
      // when the structure reference itself did not change.
      if (projectChanged) render();
    }

    function mount(hostEl, api) {
      api = api || {};
      hostEl = hostEl || (api.panel && api.panel.bodyEl);
      if (!hostEl) throw new Error("chemistry-diagnostics: mount host missing");
      if (!doc) throw new Error("chemistry-diagnostics: document missing");
      state.hostEl = hostEl;
      state.mounted = true;
      state.disposed = false;
      var ctx = api.context || context;
      buildDom();
      observeWidth();
      setPhase("idle");
      render();
      if (ctx && typeof ctx.getSnapshot === "function") applySnapshot(ctx.getSnapshot());
      if (ctx && typeof ctx.subscribe === "function") {
        var unsubscribe = ctx.subscribe(function (snapshot) {
          if (state.disposed) return;
          applySnapshot(snapshot);
        });
        cleanup.push(unsubscribe);
      }
      var langHandler = function () {
        if (state.disposed) return;
        render();
      };
      if (doc.addEventListener) {
        doc.addEventListener("acp:langchange", langHandler);
        cleanup.push(function () { doc.removeEventListener("acp:langchange", langHandler); });
      }
      return Promise.resolve();
    }

    function updateContext(snapshot) {
      if (state.disposed || !state.mounted) return;
      applySnapshot(snapshot);
    }

    function suspend() { state.suspended = true; }

    function resume() { state.suspended = false; }

    function dispose() {
      if (state.disposed) return;
      state.disposed = true;
      state.mounted = false;
      state.token += 1;
      if (state.resizeObserver) {
        try { state.resizeObserver.disconnect(); } catch (error) { /* observer already gone */ }
        state.resizeObserver = null;
      }
      cleanup.splice(0).forEach(function (fn) {
        try { fn(); } catch (error) { /* listener already gone */ }
      });
      if (state.hostEl && typeof state.hostEl.replaceChildren === "function") {
        try { state.hostEl.replaceChildren(); } catch (error) { /* host gone */ }
      }
      state.hostEl = null;
      state.ui = {};
      clearReport();
    }

    return {
      mount: mount,
      updateContext: updateContext,
      loadSource: loadSource,
      runDiagnostics: runDiagnostics,
      suspend: suspend,
      resume: resume,
      dispose: dispose,
    };
  }

  window.ACPNextChemistryDiagnostics = {
    MODULE_ID: MODULE_ID,
    DIAGNOSTICS_SCHEMA: DIAGNOSTICS_SCHEMA,
    SEVERITIES: SEVERITIES,
    DESCRIPTOR: DESCRIPTOR,
    sourceTag: sourceTag,
    reportTag: reportTag,
    groupFindings: groupFindings,
    readCounts: readCounts,
    detailPairs: detailPairs,
    isReportPayload: isReportPayload,
    // UI-05b: import provenance, the 未就绪 reason, and the bond claim.
    readImport: readImport,
    readIrMissing: readIrMissing,
    readIr: readIr,
    bondClaim: bondClaim,
    widthBucketFor: function (width) {
      for (var index = 0; index < WIDTH_BUCKETS.length; index += 1) {
        if (width >= WIDTH_BUCKETS[index].min) return WIDTH_BUCKETS[index].name;
      }
      return "compact";
    },
  };

  window.ACPNextModules = window.ACPNextModules || {};
  window.ACPNextModules[MODULE_ID] = {
    descriptor: DESCRIPTOR,
    factory: createChemistryDiagnostics,
  };
})();

