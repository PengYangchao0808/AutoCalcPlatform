/* file: js/modules/plan-preview/module.js */
/*
 * ACP Next — plan preview panel (ACP3 A-PR7 / A-PR9, read-only).
 *
 * WHAT THIS PANEL IS
 *   The last step of 导入 → 诊断 → 计划预览, and the product point of A-PR9: it
 *   keeps TWO levels visibly apart instead of collapsing them into one list.
 *
 *   LEVEL 1 科学计划 — what the compiler derived from the IR: the ordered steps
 *     (id, intent, capability requirement, dependencies, required evidence,
 *     quality gates, `diagnostic_only`), plus provenance (`compiler_version`,
 *     `rulepack`, `plan_id`, `ir_ref`, `preview_fingerprint`) and the
 *     `preview_only` badge. It is a PLAN, not a run.
 *
 *   LEVEL 2 执行可用性 — whether this machine could actually run any of it:
 *     per capability the FOUR states are shown SEPARATELY
 *     (`installed` / `enabled` / `runtime_available` /
 *     `scientifically_supported`), plus the spelled-out `blocked_state` and the
 *     catalog's `source` / `freshness`. When the catalog is `builtin-default`
 *     or `unknown` the panel says plainly that runtime availability is unknown
 *     and therefore execution is not confirmed — it never upgrades
 *     "installed" to "runnable".
 *
 *   FIRST-CLASS FAILURES — `refusal` (a closed code + where + context) and
 *   `lowering.ok === false` (the step→recipe gaps) are their own UI states.
 *   A refusal never looks like success, and no state of this panel offers a
 *   "run" affordance: there is no submit path, no budget, no cost, no queue and
 *   no host field, because the response has none (they are NOT invented here).
 *
 * SOURCE
 *   POST /api/v2/chemistry/compile-preview and the optional
 *   GET /api/v2/chemistry/catalog through ACPClient.chemistryPreview
 *   (js/client/chemistry-preview-query.js), which owns the routes, the
 *   404/405/501 probe and the "absent route is not an error" rule.
 *   `deps.previewSource` / `deps.catalogSource` replace the HTTP reads with the
 *   same wire payload (tests / host adapters) — no other seam.
 *
 * ANTI-UI-02: no chemistry and no verdict is computed here. The four capability
 * states, `scientifically_supported`, `selectable` and `blocked_state` are read
 * from the payload and printed; a missing field prints 未知.
 *
 * Shell wiring: descriptor provides `chemistry.plan`, binds `structureRef`;
 * `loadSource(ref)` is the instance method a navigation command (or
 * structure-import) calls with the same source reference.
 *
 * COMPOSITION (ACP3 A-PR9 / UI-06a, §13.16.8)
 *   The task-configuration drawer hosts this panel and must NOT ask the server
 *   a second time. Two seams exist for that, and nothing else:
 *     - `deps.onPreview(report)` is called whenever the phase or the payload
 *       changes, with the same read-only object `instance.preview()` returns;
 *     - `deps.embedded === true` marks the root so the host CSS can flatten the
 *       panel chrome inside a 480px column.
 *   A report is a VIEW of this panel's state, never a copy: consumers read
 *   `steps` / `refusal` / `lowering` / `fingerprint` from it instead of
 *   re-reading the wire themselves.
 */
(function () {
  "use strict";

  var MODULE_ID = "plan-preview";
  var PLAN_SCHEMA = "acp3.chemistry.plan-preview.v1";
  // The four capability states, in the order the reader must see them. They are
  // NEVER collapsed into one dot: each is its own column with its own word.
  // Positional label keys (not an object keyed by the state name) so this file
  // never defines a state — it only repeats the server's own words.
  var CAPABILITY_STATES = ["installed", "enabled", "runtime_available", "scientifically_supported"];
  var STATE_LABEL_KEYS = [
    "next.plan.state.installed",
    "next.plan.state.enabled",
    "next.plan.state.runtime_available",
    "next.plan.state.scientifically_supported",
  ];
  // Catalog sources that cannot answer "can this machine run it".
  var UNKNOWN_RUNTIME_SOURCES = ["builtin-default", "builtin_default", "unknown", ""];
  var WIDTH_BUCKETS = [
    { min: 1200, name: "wide" },
    { min: 1024, name: "mid" },
    { min: 850, name: "narrow" },
    { min: 0, name: "compact" },
  ];

  var DESCRIPTOR = {
    id: MODULE_ID,
    interfaceVersion: 1,
    // 0.1.0: first two-level compile-preview panel — scientific plan and
    // execution availability kept apart, refusal/gaps as real states,
    // preview_only badge, no run affordance.
    version: "0.1.0",
    provides: ["chemistry.plan"],
    binds: ["structureRef"],
    capabilities: { requires: [], provides: ["chemistry.plan"] },
    hosts: ["acp-web"],
    supportedInstancing: "single",
    configSchemaVersion: 0,
    error: { titleKey: "next.plan.errorTitle", messageKey: "next.plan.errorMessage" },
  };

  // Standalone/test fallback; js/shell/i18n.js carries the same keys in zh + en.
  var ZH = {
    // Import notes share one vocabulary with chemistry-diagnostics and intake.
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
    "next.plan.title": "科学计划预览",
    "next.plan.preview_only": "仅预览",
    "next.plan.preview_hint": "编译预览只读：不创建任务、不写库、不提交计算。",
    "next.plan.source.none": "尚未选择结构",
    "next.plan.source.label": "来源",
    "next.plan.source.imported": "结构导入 · {format}",
    "next.plan.state.idle": "选择一个结构后生成科学计划预览。",
    "next.plan.state.blocked": "未就绪：导入结果还不是 Chemical IR，无法生成计划预览。",
    "next.plan.blocked.title": "未就绪：缺少 Chemical IR",
    "next.plan.blocked.body": "计划预览的请求体是一份 Chemical IR（ir: {kind, payload}），其中 source.digest、source.relative_path 与 bonds 必须由服务端在「导入 → Chemical IR」这一步生成。当前导入结果只有原子与坐标，客户端不会自行补造这些字段。",
    "next.plan.blocked.next": "这需要后端先提供「导入 → Chemical IR」；它是后端契约的后续步骤，前端不代劳。",
    "next.plan.input.title": "请求被拒绝：{code}",
    "next.plan.input.where": "规则：{rule} · 位置：{where}",
    "next.plan.input.hint": "服务端未接受这份 Chemical IR；修正输入或 IR 后重试。",
    "next.plan.state.unchecked": "未生成：还没有为该结构生成计划预览。",
    "next.plan.state.unchecked_hint": "预览只在你点击后生成，不会自动提交。",
    "next.plan.state.running": "正在生成计划预览…",
    "next.plan.state.ready": "计划预览已生成：{steps} 个步骤、{capabilities} 项能力。",
    "next.plan.state.refused": "本次预览被拒绝：{code}",
    "next.plan.state.gaps": "执行配方未生成：{count} 处缺口。",
    "next.plan.state.failed": "计划预览失败：{message}",
    "next.plan.state.unavailable": "计划预览不可用：{message}",
    "next.plan.state.disconnected": "未连接：{message}",
    "next.plan.unavailable.body": "当前服务端没有提供 {route}（HTTP {status}）。该面板需要后端部署化学预览端点；前端不会自行推断计划或能力。",
    "next.plan.unavailable.schema": "当前服务端回答了 {route}，但返回内容不是 {schema}。按不可用处理，不显示任何推测结果。",
    "next.plan.unavailable.no_fake": "没有生成任何替代计划。",
    "next.plan.stale.title": "预览已过期：{reason}",
    "next.plan.stale.reason.input": "输入已更换",
    "next.plan.stale.reason.project": "项目已切换",
    "next.plan.stale.hint": "下方结果属于上一个输入，仅供参考；重新生成会覆盖它。",
    "next.plan.action.run": "生成科学计划预览",
    "next.plan.action.rerun": "重新生成预览",
    "next.plan.action.retry": "重试",
    "next.plan.action.copy": "复制",
    "next.plan.copied": "已复制：{value}",
    "next.plan.copy_failed": "复制失败：请手动选择文本。",
    "next.plan.level.plan": "科学计划",
    "next.plan.level.plan_note": "来自编译器的步骤与依赖；这是计划，不是运行。",
    "next.plan.level.availability": "执行可用性",
    "next.plan.level.availability_note": "四态分列显示，任一为「否」或「未知」都不代表可以运行。",
    "next.plan.prov.title": "计划来源",
    "next.plan.prov.compiler": "编译器版本",
    "next.plan.prov.rulepack": "规则包",
    "next.plan.prov.plan_id": "计划标识",
    "next.plan.prov.ir_kind": "输入类型",
    "next.plan.prov.ir_digest": "输入摘要",
    "next.plan.prov.revision": "修订",
    "next.plan.prov.fingerprint": "预览指纹",
    "next.plan.prov.diagnostics": "随预览返回的诊断",
    "next.plan.prov.missing": "未提供",
    "next.plan.prov.ir_note": "应与化学诊断报告的输入摘要一致；不一致说明输入已更换。",
    "next.plan.steps.title": "步骤",
    "next.plan.steps.empty": "服务端未返回步骤（plan 为空）。",
    "next.plan.step.id": "步骤标识",
    "next.plan.step.intent": "意图",
    "next.plan.step.capability": "所需能力",
    "next.plan.step.depends": "依赖",
    "next.plan.step.evidence": "所需证据",
    "next.plan.step.gates": "质量门",
    "next.plan.step.diagnostic_only": "仅诊断步骤",
    "next.plan.step.diagnostic_only_note": "该步骤只做诊断，不产出终态结构或能量。",
    "next.plan.step.none": "无",
    "next.plan.step.missing": "未提供",
    "next.plan.catalog.title": "能力目录",
    "next.plan.catalog.source": "目录来源",
    "next.plan.catalog.freshness": "数据新鲜度",
    "next.plan.catalog.snapshot": "目录快照",
    "next.plan.catalog.unavailable": "能力目录不可用：本面板只能使用编译预览随附的能力视图。",
    "next.plan.catalog.unknown_runtime": "运行时可用性未知：目录来源为 {source}，因此无法确认这些能力在本机是否具备运行条件。执行未确认。",
    "next.plan.catalog.unknown_freshness": "数据新鲜度未知：{freshness}。",
    "next.plan.caps.title": "能力四态",
    "next.plan.caps.empty": "服务端未返回能力视图。",
    "next.plan.caps.legend": "已安装 / 已启用 / 运行时可用 / 科学支持 分列判定；「未知」表示服务端未提供该字段。",
    "next.plan.caps.selectable": "可选择",
    "next.plan.caps.not_selectable": "不可选择",
    "next.plan.caps.blocked": "阻塞状态",
    "next.plan.caps.blocked_missing": "未提供",
    "next.plan.caps.id": "能力标识",
    "next.plan.state.installed": "已安装",
    "next.plan.state.enabled": "已启用",
    "next.plan.state.runtime_available": "运行时可用",
    "next.plan.state.scientifically_supported": "科学支持",
    "next.plan.value.true": "是",
    "next.plan.value.false": "否",
    "next.plan.value.unknown": "未知",
    "next.plan.refusal.title": "计划被拒绝",
    "next.plan.refusal.code": "原因代码",
    "next.plan.refusal.message": "说明",
    "next.plan.refusal.where": "位置",
    "next.plan.refusal.context": "上下文",
    "next.plan.refusal.note": "被拒绝的计划不是成功：没有步骤可用，也没有任何可运行入口。",
    "next.plan.gaps.title": "执行配方缺口",
    "next.plan.gaps.note": "以下缺口使执行配方无法生成；补齐前本计划不可进入执行。",
    "next.plan.gaps.empty": "服务端未列出缺口明细。",
    "next.plan.gaps.item": "缺口",
    "next.plan.receipt.title": "执行配方（预览）",
    "next.plan.receipt.recipe": "配方标识",
    "next.plan.receipt.steps": "已映射步骤",
    "next.plan.receipt.validation": "配方校验",
    "next.plan.receipt.note": "配方只是预览产物；实际执行需要在任务配置中选择工作流并显式提交，本面板不提供执行入口。",
    "next.plan.receipt.none": "服务端未返回执行配方（lowering 为空）。",
    "next.plan.aria.panel": "科学计划预览",
    "next.plan.aria.steps": "计划步骤",
    "next.plan.aria.caps": "能力四态列表",
    "next.plan.errorTitle": "计划预览不可用",
    "next.plan.errorMessage": "plan-preview 模块加载失败，请查看控制台。",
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
    if (status !== status) return true;
    if (status === 0 || status === 503) return true;
    var code = typeof error.code === "string" ? error.code : "";
    return code === "unavailable" || code === "ECONNREFUSED" || code === "ENOTFOUND";
  }

  /* ── pure readers (exported for the module test) ─────────────────────── */

  function textOf(value) {
    if (value == null) return "";
    return String(value);
  }

  function isPlanPayload(payload) {
    return !!payload && typeof payload === "object" && !Array.isArray(payload) &&
      payload.schema === PLAN_SCHEMA;
  }

  /**
   * Local change tag of a source reference — a cache key only, never a
   * chemistry digest. The server's `ir_digest` is authoritative and displayed
   * verbatim.
   */
  function sourceTag(ref) {
    if (!ref || typeof ref !== "object") return "";
    var content = typeof ref.content === "string" ? ref.content
      : (typeof ref.text === "string" ? ref.text : "");
    var raw = textOf(ref.filename) + "\u0000" + content;
    var hash = 5381;
    for (var i = 0; i < raw.length; i += 1) {
      hash = ((hash << 5) + hash + raw.charCodeAt(i)) & 0xffffffff;
    }
    return "t" + (hash >>> 0).toString(16) + "-" + raw.length;
  }

  /** Accept a string, `{id|capability_id|gate_id}`, or an array of either. */
  function namesOf(value) {
    var out = [];
    var list = Array.isArray(value) ? value : (value == null ? [] : [value]);
    list.forEach(function (item) {
      if (item == null) return;
      if (typeof item === "string") { if (item) out.push(item); return; }
      if (typeof item === "object") {
        var name = item.id || item.capability_id || item.gate_id || item.step_id ||
          item.name || item.code || item.uuid;
        if (name) out.push(String(name));
      }
    });
    return out;
  }

  /**
   * One plan step, normalised for display. Every field falls back to "" (which
   * the renderer prints as 未提供) — nothing is inferred.
   */
  function readStep(step, index) {
    step = step && typeof step === "object" ? step : {};
    var capability = step.capability_id || step.capability || step.requires || null;
    var capabilityList = namesOf(capability);
    var evidence = step.required_evidence || step.evidence_types ||
      step.required_evidence_types || step.evidence || null;
    var gates = step.quality_gates || step.gates || null;
    return {
      index: index,
      step_id: textOf(step.step_id || step.id || step.name || ""),
      intent: textOf(step.intent || step.title || step.description || ""),
      capabilities: capabilityList,
      depends_on: namesOf(step.depends_on || step.dependencies || step.depends || null),
      evidence: namesOf(evidence),
      gates: namesOf(gates),
      diagnostic_only: step.diagnostic_only === true,
    };
  }

  function readSteps(plan) {
    var raw = plan && typeof plan === "object" && Array.isArray(plan.steps) ? plan.steps
      : (Array.isArray(plan) ? plan : []);
    return raw.map(readStep);
  }

  /** `true` / `false` / `"unknown"` (field absent) — three distinct answers. */
  function triState(value) {
    if (value === true) return "true";
    if (value === false) return "false";
    return "unknown";
  }

  function readCapabilities(payload) {
    var raw = payload && Array.isArray(payload.capability_view) ? payload.capability_view : [];
    return raw.filter(function (entry) {
      return entry && typeof entry === "object";
    }).map(function (entry) {
      var states = {};
      CAPABILITY_STATES.forEach(function (key) { states[key] = triState(entry[key]); });
      return {
        capability_id: textOf(entry.capability_id || entry.id || ""),
        selectable: triState(entry.selectable),
        blocked_state: entry.blocked_state == null ? "" : textOf(entry.blocked_state),
        states: states,
        raw: entry,
      };
    });
  }

  function readCatalog(payload) {
    var catalog = payload && payload.catalog && typeof payload.catalog === "object" ? payload.catalog : null;
    return {
      present: !!catalog,
      source: catalog ? textOf(catalog.source) : "",
      freshness: catalog ? textOf(catalog.freshness) : "",
      snapshot_digest: catalog ? textOf(catalog.snapshot_digest) : "",
    };
  }

  /**
   * "This catalog cannot tell us whether the tool actually runs here."
   * Pure predicate over the server's own `source` word.
   */
  function runtimeUnknown(catalog) {
    if (!catalog || !catalog.present) return true;
    var source = textOf(catalog.source).toLowerCase();
    return UNKNOWN_RUNTIME_SOURCES.indexOf(source) >= 0;
  }

  function readLowering(payload) {
    var lowering = payload && payload.lowering && typeof payload.lowering === "object" ? payload.lowering : null;
    if (!lowering) return { present: false, ok: null, recipe: "", step_map: null, validation: null, gaps: [] };
    var gaps = [];
    if (Array.isArray(lowering.gaps)) {
      lowering.gaps.forEach(function (gap) {
        if (gap == null) return;
        if (typeof gap === "string") { if (gap) gaps.push({ text: gap }); return; }
        if (typeof gap === "object") gaps.push(gap);
      });
    }
    return {
      present: true,
      ok: lowering.ok === true,
      recipe: textOf(lowering.recipe || (lowering.recipe_id || "")),
      step_map: lowering.step_map && typeof lowering.step_map === "object" ? lowering.step_map : null,
      validation: lowering.recipe_validation == null ? null : lowering.recipe_validation,
      gaps: gaps,
    };
  }

  function readRefusal(payload) {
    var refusal = payload && payload.refusal && typeof payload.refusal === "object" ? payload.refusal : null;
    if (!refusal) return null;
    return {
      code: textOf(refusal.code) || "未提供",
      message: textOf(refusal.message),
      where: textOf(refusal.where),
      context: refusal.context && typeof refusal.context === "object" && !Array.isArray(refusal.context)
        ? refusal.context : null,
    };
  }

  function stepMapCount(stepMap) {
    if (!stepMap) return 0;
    if (Array.isArray(stepMap)) return stepMap.length;
    return Object.keys(stepMap).length;
  }

  function validationText(validation) {
    if (validation == null) return "";
    if (typeof validation === "string") return validation;
    if (typeof validation === "boolean") return validation ? t("next.plan.value.true") : t("next.plan.value.false");
    if (typeof validation === "object") {
      var ok = validation.ok;
      var bits = [];
      if (ok === true) bits.push(t("next.plan.value.true"));
      else if (ok === false) bits.push(t("next.plan.value.false"));
      if (Array.isArray(validation.problems)) {
        validation.problems.forEach(function (problem) {
          if (problem != null && textOf(problem)) bits.push(textOf(problem));
        });
      }
      if (validation.code) bits.push(textOf(validation.code));
      return bits.join(" · ");
    }
    return String(validation);
  }

  /**
   * The Chemical IR a source reference carries, or null. The A-PR5 request body
   * is an IR built server-side by `POST /api/v2/chemistry/import`; this panel
   * never synthesises one (see the client facade header) and shows 未就绪 instead.
   */
  function readIr(ref) {
    if (!ref || typeof ref !== "object") return null;
    var ir = ref.ir;
    if (!ir || typeof ir !== "object" || Array.isArray(ir)) return null;
    if (typeof ir.kind !== "string" || !ir.kind) return null;
    if (!ir.payload || typeof ir.payload !== "object" || Array.isArray(ir.payload)) return null;
    return { kind: ir.kind, payload: ir.payload };
  }

  /** Import provenance the intake step recorded (UI-05b). Read-only. */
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

  /** Why a source reference has no IR (recorded by the import step). */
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
   * The bond claim of an import: "unperceived" (perception did not run, so an
   * empty `bonds` means 「未感知到键」) vs "empty" (it ran and found none).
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

  /** The frozen `422 input_invalid` envelope off the transport error. */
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

  function createPlanPreview(deps) {
    deps = deps || {};
    var doc = deps.doc || (typeof document !== "undefined" ? document : null);
    var context = deps.context || null;
    var previewSource = deps.previewSource || null;
    var catalogSource = deps.catalogSource || null;
    // Composition seams (UI-06a): a host may observe the report and ask for a
    // denser layout. Neither one adds a request.
    var onPreview = typeof deps.onPreview === "function" ? deps.onPreview : null;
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
      ir: null,
      // Import provenance (warnings / foundation) and the reason an IR is absent.
      importInfo: null,
      irMissing: null,
      phase: "idle", // idle | blocked | unchecked | running | ready | unavailable | error
      payload: null,
      steps: [],
      capabilities: [],
      catalog: null,
      catalogUnavailable: false,
      lowering: null,
      refusal: null,
      stale: null,
      unavailable: null,
      failure: null,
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
     * Listener for a node that is thrown away on the next render. Not registered
     * for teardown: the node owns the handler, so re-rendering cannot grow the
     * cleanup list without bound.
     */
    function bindTransient(node, type, handler) {
      if (!node || typeof node.addEventListener !== "function") return;
      node.addEventListener(type, handler);
    }

    function clientApi() {
      return typeof window !== "undefined" && window.ACPClient ? window.ACPClient.chemistryPreview : null;
    }

    function runPreview() {
      if (previewSource && typeof previewSource.compilePreview === "function") {
        return previewSource.compilePreview.bind(previewSource);
      }
      var api = clientApi();
      return api && typeof api.compilePreview === "function" ? api.compilePreview.bind(api) : null;
    }

    function runCatalog() {
      if (catalogSource && typeof catalogSource.readCatalog === "function") {
        return catalogSource.readCatalog.bind(catalogSource);
      }
      var api = clientApi();
      return api && typeof api.readCatalog === "function" ? api.readCatalog.bind(api) : null;
    }

    /* ── DOM ── */

    function buildDom() {
      var root = el(doc, "div", "acp-plan");
      root.setAttribute("data-module", MODULE_ID);
      root.setAttribute("data-acp-module-state", "empty");
      root.setAttribute("data-plan-width", state.widthBucket);
      root.setAttribute("data-plan-embedded", embedded ? "true" : "false");
      root.setAttribute("role", "group");
      root.setAttribute("aria-label", t("next.plan.aria.panel"));

      var head = el(doc, "header", "acp-plan-head");
      var sourceLine = el(doc, "p", "acp-plan-source", t("next.plan.source.none"));
      head.appendChild(sourceLine);
      var badge = el(doc, "span", "acp-plan-badge", t("next.plan.preview_only"));
      badge.setAttribute("data-plan-badge", "preview_only");
      badge.setAttribute("title", t("next.plan.preview_hint"));
      head.appendChild(badge);
      root.appendChild(head);

      var stateNode = el(doc, "p", "acp-plan-state", t("next.plan.state.idle"));
      stateNode.setAttribute("role", "status");
      stateNode.setAttribute("aria-live", "polite");
      stateNode.setAttribute("aria-atomic", "true");
      root.appendChild(stateNode);

      var notice = el(doc, "div", "acp-plan-notice");
      notice.hidden = true;
      root.appendChild(notice);

      // Import notes (warnings / bond perception): its own block, never folded
      // into the plan, the capability view or the refusal.
      var importNotes = el(doc, "div", "acp-plan-import");
      importNotes.hidden = true;
      importNotes.setAttribute("data-plan-import", "notes");
      root.appendChild(importNotes);

      var actions = el(doc, "div", "acp-plan-actions");
      root.appendChild(actions);

      // Refusal sits ABOVE the plan: it must never read as a successful plan.
      var refusal = el(doc, "section", "acp-plan-refusal");
      refusal.hidden = true;
      refusal.setAttribute("role", "alert");
      root.appendChild(refusal);

      var body = el(doc, "div", "acp-plan-body");
      root.appendChild(body);

      var live = el(doc, "p", "acp-plan-live acp-visually-hidden", "");
      live.setAttribute("role", "status");
      live.setAttribute("aria-live", "polite");
      root.appendChild(live);

      state.hostEl.replaceChildren(root);
      state.ui = {
        root: root, head: head, sourceLine: sourceLine, badge: badge,
        stateNode: stateNode, notice: notice, actions: actions,
        refusal: refusal, body: body, live: live, importNotes: importNotes,
      };
    }

    function setPhase(phase) {
      state.phase = phase;
      if (!state.ui.root) return;
      state.ui.root.setAttribute("data-plan-phase", phase);
      state.ui.root.setAttribute("data-acp-module-state",
        phase === "ready" ? "ready" : phase === "running" ? "loading" : phase === "error" || phase === "unavailable" ? "error" : "empty");
      publish();
    }

    /** The server's own plan fingerprint, verbatim (never derived here). */
    function fingerprintOf(payload) {
      if (!payload || typeof payload !== "object") return "";
      return typeof payload.preview_fingerprint === "string" ? payload.preview_fingerprint : "";
    }

    /**
     * Read-only report of what this panel is showing. A consumer (the task
     * configuration drawer) reads one object instead of repeating the wire
     * readers — there is exactly one compile-preview read per input.
     */
    function previewReport() {
      return {
        phase: state.phase,
        payload: state.payload,
        steps: state.steps,
        capabilities: state.capabilities,
        catalog: state.catalog,
        lowering: state.lowering,
        refusal: state.refusal,
        stale: state.stale,
        unavailable: state.unavailable,
        failure: state.failure,
        fingerprint: fingerprintOf(state.payload),
        plan_id: state.payload && typeof state.payload.plan_id === "string" ? state.payload.plan_id : "",
        compiler_version: state.payload && typeof state.payload.compiler_version === "string" ? state.payload.compiler_version : "",
      };
    }

    /** Notify the host. A throwing consumer never breaks this panel. */
    function publish() {
      if (!onPreview) return;
      try { onPreview(previewReport()); } catch (error) { /* host callback is advisory */ }
    }

    function announce(message) {
      if (state.ui.live) state.ui.live.textContent = message;
    }

    function copyText(value) {
      var payload = String(value == null ? "" : value);
      var nav = typeof window !== "undefined" ? window.navigator : null;
      var done = function (ok) {
        announce(ok ? t("next.plan.copied", { value: payload }) : t("next.plan.copy_failed"));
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
      done(false);
      return false;
    }

    /* ── render ── */

    function renderSource() {
      var ui = state.ui;
      if (!ui.sourceLine) return;
      var ref = state.sourceRef;
      if (!ref) { ui.sourceLine.textContent = t("next.plan.source.none"); return; }
      var format = textOf(ref.format) || "auto";
      var label = t("next.plan.source.label") + "：" + t("next.plan.source.imported", { format: format });
      var bits = [];
      var asset = ref.asset && typeof ref.asset === "object" ? ref.asset : null;
      // The formula identifies the sheet; the bare atom count is not added here
      // (the plan panel has no unit-free slot for it — 未提供 beats a stray number).
      if (asset && asset.formula) bits.push(textOf(asset.formula));
      if (ref.filename) bits.push(textOf(ref.filename));
      ui.sourceLine.textContent = label + (bits.length ? " · " + bits.join(" · ") : "");
    }

    function renderState() {
      var ui = state.ui;
      if (!ui.stateNode) return;
      var stepCount = state.steps.length;
      var capCount = state.capabilities.length;
      if (state.phase === "idle") ui.stateNode.textContent = t("next.plan.state.idle");
      else if (state.phase === "blocked") ui.stateNode.textContent = t("next.plan.state.blocked");
      else if (state.phase === "unchecked") ui.stateNode.textContent = t("next.plan.state.unchecked");
      else if (state.phase === "running") ui.stateNode.textContent = t("next.plan.state.running");
      else if (state.phase === "unavailable") {
        ui.stateNode.textContent = t("next.plan.state.unavailable", {
          message: state.unavailable && state.unavailable.label ? state.unavailable.label : "",
        });
      }
      else if (state.phase === "error") ui.stateNode.textContent = t("next.plan.state.failed", { message: state.failure && state.failure.message ? state.failure.message : "" });
      else if (state.phase === "ready") {
        if (state.refusal) ui.stateNode.textContent = t("next.plan.state.refused", { code: state.refusal.code });
        else if (state.lowering && state.lowering.present && state.lowering.ok === false) {
          ui.stateNode.textContent = t("next.plan.state.gaps", { count: state.lowering.gaps.length });
        } else ui.stateNode.textContent = t("next.plan.state.ready", { steps: stepCount, capabilities: capCount });
      } else ui.stateNode.textContent = t("next.plan.state.idle");
    }

    function actionButton(action, labelKey, extraClass) {
      var button = el(doc, "button", "acp-btn" + (extraClass ? " " + extraClass : ""), t(labelKey));
      button.type = "button";
      button.setAttribute("data-plan-action", action);
      button.setAttribute("aria-label", t(labelKey));
      bindTransient(button, "click", function () {
        if (action === "run" || action === "retry") run();
      });
      return button;
    }

    function renderActions() {
      var ui = state.ui;
      if (!ui.actions) return;
      ui.actions.replaceChildren();
      var canRun = !!state.ir && state.phase !== "running" &&
        state.phase !== "unavailable" && state.phase !== "blocked";
      var run = actionButton("run", state.payload ? "next.plan.action.rerun" : "next.plan.action.run", "acp-btn--primary");
      run.disabled = !canRun;
      if (!canRun && state.phase === "unavailable") run.setAttribute("title", t("next.plan.unavailable.no_fake"));
      if (state.phase === "blocked") {
        run.setAttribute("title", t("next.plan.blocked.next"));
        run.setAttribute("aria-disabled", "true");
      }
      ui.actions.appendChild(run);
      if (state.phase === "error") ui.actions.appendChild(actionButton("retry", "next.plan.action.retry"));
    }

    function renderNotice() {
      var ui = state.ui;
      if (!ui.notice) return;
      ui.notice.replaceChildren();
      ui.notice.hidden = true;
      ui.notice.removeAttribute("role");
      if (ui.root) {
        ui.root.setAttribute("data-plan-stale", state.stale ? "true" : "false");
        ui.root.setAttribute("data-plan-refused", state.refusal ? "true" : "false");
        ui.root.setAttribute("data-plan-lowering", state.lowering && state.lowering.present
          ? (state.lowering.ok ? "ok" : "gaps") : "absent");
      }
      if (state.phase === "blocked") {
        // 未就绪: no Chemical IR on the source reference. Explain precisely and
        // never fabricate the server-produced IR fields.
        ui.notice.hidden = false;
        ui.notice.setAttribute("data-plan-notice", "blocked");
        ui.notice.appendChild(el(doc, "p", "acp-plan-notice-title", t("next.plan.blocked.title")));
        var why = blockedReason(state.irMissing);
        if (why) ui.notice.appendChild(el(doc, "p", "acp-plan-notice-body", why));
        else ui.notice.appendChild(el(doc, "p", "acp-plan-notice-body", t("next.plan.blocked.body")));
        ui.notice.appendChild(el(doc, "p", "acp-plan-notice-hint", t("next.plan.blocked.next")));
        return;
      }
      if (state.phase === "error" && state.failure && state.failure.input) {
        // 422 input_invalid: the IR codec named the rule and the field.
        var input = state.failure.input;
        ui.notice.hidden = false;
        ui.notice.setAttribute("data-plan-notice", "input");
        ui.notice.appendChild(el(doc, "p", "acp-plan-notice-title",
          t("next.plan.input.title", { code: input.code })));
        ui.notice.appendChild(el(doc, "p", "acp-plan-notice-body",
          t("next.plan.input.where", { rule: input.rule || t("next.plan.step.missing"), where: input.where || t("next.plan.step.missing") })));
        ui.notice.appendChild(el(doc, "p", "acp-plan-notice-hint", t("next.plan.input.hint")));
        return;
      }
      if (state.phase === "unavailable" && state.unavailable) {
        var info = state.unavailable;
        ui.notice.hidden = false;
        ui.notice.setAttribute("data-plan-notice", "unavailable");
        var route = textOf(info.route) || "/api/v2/chemistry/compile-preview";
        ui.notice.appendChild(el(doc, "p", "acp-plan-notice-title", t("next.plan.state.unavailable", { message: info.label || "" })));
        ui.notice.appendChild(el(doc, "p", "acp-plan-notice-body", info.reason === "schema_mismatch"
          ? t("next.plan.unavailable.schema", { route: route, schema: PLAN_SCHEMA })
          : t("next.plan.unavailable.body", { route: route, status: info.status == null ? "?" : info.status })));
        ui.notice.appendChild(el(doc, "p", "acp-plan-notice-hint", t("next.plan.unavailable.no_fake")));
        return;
      }
      if (state.stale) {
        ui.notice.hidden = false;
        ui.notice.setAttribute("data-plan-notice", "stale");
        ui.notice.setAttribute("role", "status");
        var reason = state.stale.reason === "project"
          ? t("next.plan.stale.reason.project")
          : t("next.plan.stale.reason.input");
        ui.notice.appendChild(el(doc, "p", "acp-plan-notice-title", t("next.plan.stale.title", { reason: reason })));
        ui.notice.appendChild(el(doc, "p", "acp-plan-notice-hint", t("next.plan.stale.hint")));
      }
    }

    function provRow(labelKey, value, mono) {
      var row = doc.createElement("div");
      row.className = "acp-plan-prov-row";
      row.appendChild(el(doc, "dt", "acp-plan-prov-label", t(labelKey)));
      var dd = el(doc, "dd", "acp-plan-prov-value" + (mono ? " mono" : ""),
        value == null || value === "" ? t("next.plan.prov.missing") : String(value));
      row.appendChild(dd);
      return row;
    }

    function renderRefusal() {
      var ui = state.ui;
      if (!ui.refusal) return;
      ui.refusal.replaceChildren();
      ui.refusal.hidden = !state.refusal;
      if (!state.refusal) return;
      ui.refusal.setAttribute("data-plan-refusal", state.refusal.code);
      ui.refusal.appendChild(el(doc, "h3", "acp-plan-refusal-title", t("next.plan.refusal.title")));
      var dl = doc.createElement("dl");
      dl.className = "acp-plan-refusal-list";
      var codeRow = doc.createElement("div");
      codeRow.className = "acp-plan-prov-row";
      codeRow.appendChild(el(doc, "dt", "acp-plan-prov-label", t("next.plan.refusal.code")));
      var codeDd = el(doc, "dd", "acp-plan-prov-value mono", state.refusal.code);
      codeDd.setAttribute("data-plan-refusal-code", state.refusal.code);
      codeRow.appendChild(codeDd);
      dl.appendChild(codeRow);
      dl.appendChild(provRow("next.plan.refusal.message", state.refusal.message, false));
      dl.appendChild(provRow("next.plan.refusal.where", state.refusal.where, true));
      ui.refusal.appendChild(dl);
      if (state.refusal.context) {
        var context = el(doc, "p", "acp-plan-refusal-context");
        context.appendChild(el(doc, "span", "acp-plan-prov-label", t("next.plan.refusal.context")));
        Object.keys(state.refusal.context).sort().forEach(function (key) {
          var value = state.refusal.context[key];
          if (value == null) return;
          if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return;
          context.appendChild(el(doc, "code", "acp-plan-chip", key + "=" + String(value)));
        });
        ui.refusal.appendChild(context);
      }
      ui.refusal.appendChild(el(doc, "p", "acp-plan-refusal-note", t("next.plan.refusal.note")));
    }

    function chipList(labelKey, values) {
      var row = el(doc, "p", "acp-plan-step-row");
      row.appendChild(el(doc, "span", "acp-plan-step-label", t(labelKey)));
      if (!values.length) {
        row.appendChild(el(doc, "span", "acp-plan-step-none", t("next.plan.step.none")));
        return row;
      }
      values.forEach(function (value) {
        row.appendChild(el(doc, "code", "acp-plan-chip", value));
      });
      return row;
    }

    function renderStep(step) {
      var item = el(doc, "li", "acp-plan-step");
      item.setAttribute("data-plan-step", step.step_id || String(step.index));
      var head = el(doc, "div", "acp-plan-step-head");
      head.appendChild(el(doc, "code", "acp-plan-step-id", step.step_id || t("next.plan.step.missing")));
      var intent = el(doc, "p", "acp-plan-step-intent", step.intent || t("next.plan.step.missing"));
      head.appendChild(intent);
      if (step.diagnostic_only) {
        var badge = el(doc, "span", "acp-plan-step-diag", t("next.plan.step.diagnostic_only"));
        badge.setAttribute("data-plan-diagnostic-only", "true");
        badge.setAttribute("title", t("next.plan.step.diagnostic_only_note"));
        head.appendChild(badge);
      }
      item.appendChild(head);
      item.appendChild(chipList("next.plan.step.capability", step.capabilities));
      item.appendChild(chipList("next.plan.step.depends", step.depends_on));
      item.appendChild(chipList("next.plan.step.evidence", step.evidence));
      item.appendChild(chipList("next.plan.step.gates", step.gates));
      if (step.diagnostic_only) {
        item.appendChild(el(doc, "p", "acp-plan-step-diag-note", t("next.plan.step.diagnostic_only_note")));
      }
      return item;
    }

    function renderGaps() {
      if (!state.lowering || !state.lowering.present || state.lowering.ok !== false) return null;
      var section = el(doc, "section", "acp-plan-gaps");
      section.setAttribute("data-plan-gaps", "true");
      section.setAttribute("role", "alert");
      section.appendChild(el(doc, "h4", "acp-plan-gaps-title", t("next.plan.gaps.title")));
      section.appendChild(el(doc, "p", "acp-plan-gaps-note", t("next.plan.gaps.note")));
      if (!state.lowering.gaps.length) {
        section.appendChild(el(doc, "p", "acp-plan-gaps-empty", t("next.plan.gaps.empty")));
        return section;
      }
      var list = el(doc, "ul", "acp-plan-gaps-list");
      state.lowering.gaps.forEach(function (gap, index) {
        var item = el(doc, "li", "acp-plan-gap");
        item.setAttribute("data-plan-gap", String(index));
        if (typeof gap === "string") {
          item.appendChild(el(doc, "code", "acp-plan-chip", gap));
        } else {
          var used = false;
          Object.keys(gap).sort().forEach(function (key) {
            var value = gap[key];
            if (value == null) return;
            if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return;
            used = true;
            item.appendChild(el(doc, "code", "acp-plan-chip", key + "=" + String(value)));
          });
          if (!used) item.appendChild(el(doc, "span", "acp-plan-step-none", t("next.plan.step.missing")));
        }
        list.appendChild(item);
      });
      section.appendChild(list);
      return section;
    }

    function renderReceipt() {
      if (!state.lowering || !state.lowering.present || state.lowering.ok !== true) return null;
      var section = el(doc, "section", "acp-plan-receipt");
      section.setAttribute("data-plan-receipt", "ok");
      section.appendChild(el(doc, "h4", "acp-plan-receipt-title", t("next.plan.receipt.title")));
      var dl = doc.createElement("dl");
      dl.className = "acp-plan-receipt-list";
      dl.appendChild(provRow("next.plan.receipt.recipe", state.lowering.recipe, true));
      dl.appendChild(provRow("next.plan.receipt.steps", String(stepMapCount(state.lowering.step_map)), true));
      dl.appendChild(provRow("next.plan.receipt.validation", validationText(state.lowering.validation), false));
      section.appendChild(dl);
      section.appendChild(el(doc, "p", "acp-plan-receipt-note", t("next.plan.receipt.note")));
      return section;
    }

    function renderCapability(cap) {
      var item = el(doc, "li", "acp-plan-cap");
      item.setAttribute("data-plan-cap", cap.capability_id);
      item.setAttribute("data-plan-selectable", cap.selectable);
      var head = el(doc, "div", "acp-plan-cap-head");
      head.appendChild(el(doc, "code", "acp-plan-cap-id", cap.capability_id || t("next.plan.step.missing")));
      var selectable = el(doc, "span", "acp-plan-cap-selectable");
      selectable.setAttribute("data-plan-selectable-badge", cap.selectable);
      selectable.textContent = cap.selectable === "true"
        ? t("next.plan.caps.selectable")
        : cap.selectable === "false"
          ? t("next.plan.caps.not_selectable")
          : t("next.plan.caps.selectable") + "：" + t("next.plan.value.unknown");
      head.appendChild(selectable);
      item.appendChild(head);

      // Four separate cells — never one collapsed dot.
      var states = el(doc, "ul", "acp-plan-cap-states");
      CAPABILITY_STATES.forEach(function (key, index) {
        var value = cap.states[key];
        var cell = el(doc, "li", "acp-plan-cap-state");
        cell.setAttribute("data-plan-state", key);
        cell.setAttribute("data-plan-state-value", value);
        cell.appendChild(el(doc, "span", "acp-plan-cap-state-label", t(STATE_LABEL_KEYS[index])));
        cell.appendChild(el(doc, "span", "acp-plan-cap-state-value",
          value === "true" ? t("next.plan.value.true")
            : value === "false" ? t("next.plan.value.false")
              : t("next.plan.value.unknown")));
        states.appendChild(cell);
      });
      item.appendChild(states);

      var blocked = el(doc, "p", "acp-plan-cap-blocked");
      blocked.appendChild(el(doc, "span", "acp-plan-step-label", t("next.plan.caps.blocked")));
      blocked.appendChild(el(doc, "code", "acp-plan-chip",
        cap.blocked_state ? cap.blocked_state : t("next.plan.caps.blocked_missing")));
      item.appendChild(blocked);
      return item;
    }

    function renderLevels() {
      var ui = state.ui;
      if (!ui.body) return;
      ui.body.replaceChildren();
      if (state.phase !== "ready") {
        if (state.phase === "unchecked" || state.phase === "idle") {
          if (state.sourceRef) ui.body.appendChild(el(doc, "p", "acp-plan-empty-hint", t("next.plan.state.unchecked_hint")));
        }
        return;
      }
      var payload = state.payload || {};

      // ── LEVEL 1: 科学计划 ──
      var planLevel = el(doc, "section", "acp-plan-level");
      planLevel.setAttribute("data-plan-level", "plan");
      planLevel.appendChild(el(doc, "h3", "acp-plan-level-title", t("next.plan.level.plan")));
      planLevel.appendChild(el(doc, "p", "acp-plan-level-note", t("next.plan.level.plan_note")));

      var prov = doc.createElement("dl");
      prov.className = "acp-plan-prov";
      prov.appendChild(el(doc, "p", "acp-plan-prov-title", t("next.plan.prov.title")));
      var rulepack = payload.rulepack && typeof payload.rulepack === "object"
        ? textOf(payload.rulepack.rule_id) + (payload.rulepack.version ? "@" + textOf(payload.rulepack.version) : "")
        : "";
      var irRef = payload.ir_ref && typeof payload.ir_ref === "object" ? payload.ir_ref : null;
      prov.appendChild(provRow("next.plan.prov.compiler", payload.compiler_version, true));
      prov.appendChild(provRow("next.plan.prov.rulepack", rulepack, true));
      prov.appendChild(provRow("next.plan.prov.plan_id", payload.plan_id, true));
      prov.appendChild(provRow("next.plan.prov.ir_kind", irRef ? irRef.kind : "", true));
      prov.appendChild(provRow("next.plan.prov.ir_digest", irRef ? irRef.ir_digest : "", true));
      prov.appendChild(provRow("next.plan.prov.revision", irRef && irRef.revision != null ? irRef.revision : "", true));
      prov.appendChild(provRow("next.plan.prov.fingerprint", payload.preview_fingerprint, true));
      prov.appendChild(provRow("next.plan.prov.diagnostics",
        Array.isArray(payload.diagnostics) ? String(payload.diagnostics.length) : "", true));
      planLevel.appendChild(prov);
      planLevel.appendChild(el(doc, "p", "acp-plan-prov-note", t("next.plan.prov.ir_note")));

      planLevel.appendChild(el(doc, "h4", "acp-plan-steps-title", t("next.plan.steps.title")));
      if (!state.steps.length) {
        planLevel.appendChild(el(doc, "p", "acp-plan-steps-empty", t("next.plan.steps.empty")));
      } else {
        var list = el(doc, "ol", "acp-plan-steps");
        list.setAttribute("aria-label", t("next.plan.aria.steps"));
        state.steps.forEach(function (step) { list.appendChild(renderStep(step)); });
        planLevel.appendChild(list);
      }
      var gaps = renderGaps();
      if (gaps) planLevel.appendChild(gaps);
      var receipt = renderReceipt();
      if (receipt) planLevel.appendChild(receipt);
      if (!state.lowering || !state.lowering.present) {
        // The response carried no lowering block at all — say that instead of
        // leaving the reader to wonder whether the recipe was simply omitted.
        planLevel.appendChild(el(doc, "p", "acp-plan-receipt-note", t("next.plan.receipt.none")));
      }
      ui.body.appendChild(planLevel);

      // ── LEVEL 2: 执行可用性 ──
      var capLevel = el(doc, "section", "acp-plan-level");
      capLevel.setAttribute("data-plan-level", "availability");
      capLevel.appendChild(el(doc, "h3", "acp-plan-level-title", t("next.plan.level.availability")));
      capLevel.appendChild(el(doc, "p", "acp-plan-level-note", t("next.plan.level.availability_note")));

      var catalog = state.catalog || { present: false, source: "", freshness: "", snapshot_digest: "" };
      var catalogDl = doc.createElement("dl");
      catalogDl.className = "acp-plan-catalog";
      catalogDl.appendChild(el(doc, "p", "acp-plan-catalog-title", t("next.plan.catalog.title")));
      catalogDl.appendChild(provRow("next.plan.catalog.source", catalog.source, true));
      catalogDl.appendChild(provRow("next.plan.catalog.freshness", catalog.freshness, true));
      catalogDl.appendChild(provRow("next.plan.catalog.snapshot", catalog.snapshot_digest, true));
      capLevel.appendChild(catalogDl);
      if (state.catalogUnavailable) {
        capLevel.appendChild(el(doc, "p", "acp-plan-catalog-note", t("next.plan.catalog.unavailable")));
      }
      if (runtimeUnknown(catalog)) {
        // The honest sentence: unknown means unknown, not "fine".
        var unknown = el(doc, "p", "acp-plan-catalog-unknown",
          t("next.plan.catalog.unknown_runtime", { source: catalog.source || t("next.plan.value.unknown") }));
        unknown.setAttribute("data-plan-runtime-unknown", "true");
        capLevel.appendChild(unknown);
      } else if (!catalog.freshness) {
        capLevel.appendChild(el(doc, "p", "acp-plan-catalog-note",
          t("next.plan.catalog.unknown_freshness", { freshness: t("next.plan.value.unknown") })));
      }

      capLevel.appendChild(el(doc, "h4", "acp-plan-caps-title", t("next.plan.caps.title")));
      capLevel.appendChild(el(doc, "p", "acp-plan-caps-legend", t("next.plan.caps.legend")));
      if (!state.capabilities.length) {
        capLevel.appendChild(el(doc, "p", "acp-plan-caps-empty", t("next.plan.caps.empty")));
      } else {
        var caps = el(doc, "ul", "acp-plan-caps");
        caps.setAttribute("aria-label", t("next.plan.aria.caps"));
        state.capabilities.forEach(function (cap) { caps.appendChild(renderCapability(cap)); });
        capLevel.appendChild(caps);
      }
      ui.body.appendChild(capLevel);
    }

    /**
     * The 未就绪 reason recorded by the import step (shared `next.ir.blocked.*`
     * vocabulary with chemistry-diagnostics, so both panels word it the same).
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

    /**
     * Import notes: the server's warnings and its bond-perception claim, in their
     * own block. They are NOT findings and NOT steps, and an empty `bonds` list is
     * worded as 「未感知到键」 (perception did not run) or 「该 IR 未包含任何键」
     * (it ran and found none) — two different claims.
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
      ui.importNotes.appendChild(el(doc, "p", "acp-plan-import-title", t("next.ir.warnings.title")));
      if (claim) {
        var line = claim.state !== "unperceived"
          ? t("next.ir.bonds.empty")
          : (claim.reason
            ? t("next.ir.bonds.foundation_unavailable", { reason: claim.reason || t("next.ir.missing") })
            : t("next.ir.bonds.unperceived_body", { code: claim.code || t("next.ir.missing") }));
        var node = el(doc, "p", "acp-plan-import-bonds", line);
        node.setAttribute("data-plan-bond-claim", claim.state);
        ui.importNotes.appendChild(node);
      }
      if (warnings.length) {
        var list = el(doc, "ul", "acp-plan-import-list");
        warnings.forEach(function (code) {
          var item = el(doc, "li", "", code);
          item.setAttribute("data-plan-warning", code);
          list.appendChild(item);
        });
        ui.importNotes.appendChild(list);
      }
      if (info.diagnostics_count > 0) {
        ui.importNotes.appendChild(el(doc, "p", "acp-plan-import-hint",
          t("next.ir.diagnostics.count", { count: info.diagnostics_count })));
      }
    }

    function render() {
      renderSource();
      renderState();
      renderNotice();
      renderImportNotes();
      renderActions();
      renderRefusal();
      renderLevels();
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
      if (state.ui.root) state.ui.root.setAttribute("data-plan-width", bucket);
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

    function clearPreview() {
      state.payload = null;
      state.steps = [];
      state.capabilities = [];
      state.catalog = null;
      state.catalogUnavailable = false;
      state.lowering = null;
      state.refusal = null;
      state.stale = null;
    }

    function applyPayload(payload) {
      state.payload = payload;
      state.steps = readSteps(payload.plan);
      state.capabilities = readCapabilities(payload);
      state.catalog = readCatalog(payload);
      state.lowering = readLowering(payload);
      state.refusal = readRefusal(payload);
    }

    /** Optional catalog read: it can only ADD the catalog block, never a plan. */
    function loadCatalog(token) {
      var read = runCatalog();
      if (!read) { state.catalogUnavailable = true; return Promise.resolve(); }
      return Promise.resolve(read({ projectId: state.projectId || null })).then(function (result) {
        if (state.disposed || !state.mounted || state.token !== token) return;
        if (!result || result.available !== true) { state.catalogUnavailable = true; return; }
        var payload = result.payload || {};
        // compile-preview's own catalog wins when both are present (same
        // request, same server) — the extra read only fills a gap.
        if (!state.catalog || !state.catalog.present) state.catalog = readCatalog(payload);
        state.catalogUnavailable = false;
        if (!state.capabilities.length) state.capabilities = readCapabilities(payload);
      }).catch(function () {
        if (state.disposed || !state.mounted || state.token !== token) return;
        state.catalogUnavailable = true;
      });
    }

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
      if (state.payload) state.stale = { reason: "input" };
      setPhase(state.payload ? "ready" : (ir ? "unchecked" : "blocked"));
      render();
      // 「生成科学计划预览」 IS the explicit click: one read per input, no loop.
      // Without an IR the panel stays 未就绪 instead of sending a fabricated one.
      if (ref.action === "preview" && state.autoRunTag !== tag) {
        state.autoRunTag = tag;
        if (state.ir) run();
      }
    }

    function run() {
      if (state.disposed || !state.mounted) return Promise.resolve({ ok: false, code: "E_DISPOSED", message: "panel disposed" });
      if (!state.sourceRef) return Promise.resolve({ ok: false, code: "E_NO_SOURCE", message: "no structure selected" });
      if (!state.ir) {
        setPhase("blocked");
        render();
        return Promise.resolve({ ok: false, code: "E_IR_NOT_PROVIDED", message: "no Chemical IR on the source reference" });
      }
      var preview = runPreview();
      if (!preview) {
        state.failure = { message: "ACPClient.chemistryPreview is not available" };
        setPhase("error");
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
        rulepackId: null,
        includeLowering: true,
      };
      return Promise.resolve(preview(params)).then(function (result) {
        if (state.disposed || !state.mounted || state.token !== token) return { ok: true, stale: true };
        if (!result || result.available !== true) {
          clearPreview();
          state.unavailable = {
            status: result ? result.status : null,
            route: result ? result.route : "/chemistry/compile-preview",
            reason: result ? result.reason : "route_absent",
            label: result && result.status != null ? "HTTP " + result.status : "",
          };
          setPhase("unavailable");
          render();
          return { ok: false, code: "E_UNAVAILABLE", message: "compile-preview route absent" };
        }
        applyPayload(result.payload);
        state.stale = null;
        state.phase = "ready";
        if (state.ui.root) {
          state.ui.root.setAttribute("data-plan-phase", "ready");
          state.ui.root.setAttribute("data-acp-module-state", "ready");
          state.ui.root.setAttribute("data-plan-refused", state.refusal ? "true" : "false");
          state.ui.root.setAttribute("data-plan-lowering", state.lowering && state.lowering.present
            ? (state.lowering.ok ? "ok" : "gaps") : "absent");
        }
        publish();
        render();
        return loadCatalog(token).then(function () {
          if (state.disposed || !state.mounted || state.token !== token) return { ok: true, stale: true };
          render();
          if (state.ui.stateNode) {
            state.ui.stateNode.textContent = state.refusal
              ? t("next.plan.state.refused", { code: state.refusal.code })
              : (state.lowering && state.lowering.present && state.lowering.ok === false
                ? t("next.plan.state.gaps", { count: state.lowering.gaps.length })
                : t("next.plan.state.ready", { steps: state.steps.length, capabilities: state.capabilities.length }));
          }
          return { ok: true, payload: result.payload };
        });
      }).catch(function (error) {
        if (state.disposed || !state.mounted || state.token !== token) return { ok: false, code: "E_STALE", message: "superseded" };
        clearPreview();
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
            ? t("next.plan.state.disconnected", { message: state.failure.message })
            : t("next.plan.state.failed", { message: state.failure.message });
        }
        return { ok: false, code: "E_PREVIEW", message: state.failure.message };
      });
    }

    function applySnapshot(snapshot) {
      var projectId = snapshot && snapshot.projectId ? String(snapshot.projectId) : "";
      var projectChanged = projectId !== state.projectId;
      state.projectId = projectId;
      if (projectChanged && state.payload) state.stale = { reason: "project" };
      var ref = snapshot && snapshot.structureRef ? snapshot.structureRef : null;
      if (projectChanged && !ref) {
        clearPreview();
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
      if (!hostEl) throw new Error("plan-preview: mount host missing");
      if (!doc) throw new Error("plan-preview: document missing");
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
      clearPreview();
    }

    return {
      mount: mount,
      updateContext: updateContext,
      loadSource: loadSource,
      runPreview: run,
      // UI-06a composition: the host reads this instead of re-asking the wire.
      preview: previewReport,
      suspend: suspend,
      resume: resume,
      dispose: dispose,
    };
  }

  window.ACPNextPlanPreview = {
    MODULE_ID: MODULE_ID,
    PLAN_SCHEMA: PLAN_SCHEMA,
    CAPABILITY_STATES: CAPABILITY_STATES,
    DESCRIPTOR: DESCRIPTOR,
    sourceTag: sourceTag,
    isPlanPayload: isPlanPayload,
    namesOf: namesOf,
    readStep: readStep,
    readSteps: readSteps,
    triState: triState,
    readCapabilities: readCapabilities,
    readCatalog: readCatalog,
    runtimeUnknown: runtimeUnknown,
    readLowering: readLowering,
    readRefusal: readRefusal,
    stepMapCount: stepMapCount,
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
    factory: createPlanPreview,
  };
})();

