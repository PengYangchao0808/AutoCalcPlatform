/* file: js/modules/config-workspace/module.js */
/*
 * ACP Next — task configuration mode (ACP3 A-PR9 / UI-06a, plan §13.16.8).
 *
 * WHAT THIS IS
 *   The ONE configuration assembler. It keeps the existing editors (task-wizard,
 *   tsmode-editor, s2-scan, job-edit) and the two chemistry panels
 *   (chemistry-diagnostics, plan-preview) but mounts them BY REFERENCE inside a
 *   480px drawer container — it never copies their logic and never builds a
 *   second wizard.
 *
 * THE SIX AUTHORITY REGIONS (§13.16.8 table)
 *   问题横幅   question  what is being validated, which object/conformer/claim
 *                        version, and why computation is suggested. Source:
 *                        WorkspaceContext `questionRef` + `objectFocus` + the
 *                        imported Chemical IR. The surface NEVER invents a
 *                        science gap (no "you have no FREQ task, so…").
 *   推荐研究步骤 steps     the ACTUAL planned steps from the compile-preview
 *                        `plan` (structural prep / OPT / FREQ / TS+IRC …), read
 *                        through plan-preview's own readers. No OPT→FREQ is
 *                        hardcoded anywhere: a different plan is a different
 *                        list.
 *   化学体系   system    charge / multiplicity / structure + source, read from
 *                        the confirmed Chemical IR. A missing item is locatable
 *                        and fillable; an explicit `unknown` stays
 *                        未知（reason） and is NEVER replaced by the parse
 *                        defaults 0/1 or by a preset.
 *   科学预览   science   method/constraints, the four capability states,
 *                        rulepack/compiler versions, refusal, lowering gaps and
 *                        `preview_fingerprint` — rendered by the real
 *                        plan-preview panel (one read, no second request). No
 *                        queue/budget/price/job-id field exists here.
 *   执行预检   preflight 未接入, with the reason. Never filled from the science
 *                        preview.
 *   主操作区   actions   只读阶段「更新科学计划预览」; 「提交计算」 is DISABLED
 *                        with the reason (执行预检接口未接入) because there is no
 *                        execution-preflight API and no AB-01 wiring. The only
 *                        legal submit path stays the existing expert wizard /
 *                        POST /jobs — this surface adds no write side effect.
 *   Plus the reuse host 计算参数 (region role "host"): the existing editors.
 *
 * PROVENANCE
 *   Every auto-filled field carries who filled it: 用户确认 / IR 来源 /
 *   版本化预设 / 平台策略. An explicit user value always wins. A method change
 *   invalidates the preview (it must be recompiled); a Provider change never
 *   silently drops a user constraint — an unsupported constraint is REPORTED
 *   and kept.
 *
 * STATE MACHINE (§13.16.8)
 *   unchecked → previewing → refused | ready-preview → execution-unavailable |
 *   preflighting → ready-submit → submitting → accepted | unknown-outcome.
 *   The science fingerprint (`preview_fingerprint`) and the execution-preflight
 *   token are stored separately, and `ready-preview` never looks like
 *   `ready-submit` (different word, different attribute, different actions).
 *
 * LIFECYCLE (§13.16.9)
 *   Opening config disposes nothing: this module only owns its own children.
 *   Closing returns to the same object and KEEPS the draft; a project switch
 *   goes through the shell dirty gate first (`askFlush`), which this module
 *   registers itself as a provider for.
 *
 * ANTI-UI-02: no chemistry, no severity, no capability verdict and no
 * fingerprint is computed here. Everything is read from the server payload or
 * printed as 未提供 / 未知 / 未接入.
 */
(function () {
  "use strict";

  var MODULE_ID = "config-workspace";
  var WIZARD_MODULE = "task-wizard";
  var PLAN_MODULE = "plan-preview";
  var DIAGNOSTICS_MODULE = "chemistry-diagnostics";

  // Dedicated editors that may expand to full width inside the mode and return
  // to the same question with the parameters intact.
  var SPECIAL = { tsmode: "tsmode-editor", scan: "s2-scan", edit: "job-edit" };
  var SPECIAL_NOTE = {
    scan: "当前工作流使用专用扫描配置；通用向导内容保留，返回后回同一问题。",
    tsmode: "当前工作流使用 TS Mode 专用配置；通用向导内容保留，返回后回同一问题。",
    edit: "从当前任务加载冻结配置；修改后走既有编辑重算链。",
  };

  /*
   * The 480px drawer geometry (§13.16.4 container buckets + the --next-config-w
   * role). Widths here are ROLES, never literals: `drawer` means "capped by
   * --next-config-w", `full` means "the container decides". The module reports
   * the bucket; the CSS file consumes it.
   */
  var WIDTH_BUCKETS = [
    { min: 1200, name: "wide" },
    { min: 1024, name: "mid" },
    { min: 850, name: "narrow" },
    { min: 0, name: "compact" },
  ];
  // A special editor expands to full width; the compact bucket is full width.
  var COMPACT_BUCKET = "compact";

  // The six authority regions, in reading order (§13.16.8). `editor` is the
  // reuse host for the existing editors — not a seventh authority region.
  var REGIONS = [
    { id: "question", labelKey: "next.config.region.question", authority: "question", role: "authority" },
    { id: "steps", labelKey: "next.config.region.steps", authority: "plan", role: "authority" },
    { id: "system", labelKey: "next.config.region.system", authority: "ir", role: "authority" },
    { id: "editor", labelKey: "next.config.region.editor", authority: "reuse", role: "host" },
    { id: "science", labelKey: "next.config.region.science", authority: "preview", role: "authority" },
    { id: "preflight", labelKey: "next.config.region.preflight", authority: "unwired", role: "authority" },
    { id: "actions", labelKey: "next.config.region.actions", authority: "local", role: "authority" },
  ];
  var REGION_ORDER = ["question", "steps", "system", "editor", "science", "preflight", "actions"];
  var AUTHORITY_REGIONS = REGIONS.filter(function (r) { return r.role === "authority"; })
    .map(function (r) { return r.id; });
  var REGION_AUTHORITY = {};
  REGIONS.forEach(function (r) { REGION_AUTHORITY[r.id] = r.authority; });

  var AUTHORITY_NOTE_KEYS = {
    question: "next.config.authority.question",
    plan: "next.config.authority.steps",
    ir: "next.config.authority.system",
    reuse: "next.config.authority.editor",
    preview: "next.config.authority.science",
    unwired: "next.config.authority.preflight",
    local: "next.config.authority.actions",
  };

  // §13.16.8 state machine, exactly the named states.
  var STATES = [
    "unchecked",
    "previewing",
    "refused",
    "ready-preview",
    "execution-unavailable",
    "preflighting",
    "ready-submit",
    "submitting",
    "accepted",
    "unknown-outcome",
  ];
  var STATE_LABEL_KEYS = {
    unchecked: "next.config.state.unchecked",
    previewing: "next.config.state.previewing",
    refused: "next.config.state.refused",
    "ready-preview": "next.config.state.ready_preview",
    "execution-unavailable": "next.config.state.execution_unavailable",
    preflighting: "next.config.state.preflighting",
    "ready-submit": "next.config.state.ready_submit",
    submitting: "next.config.state.submitting",
    accepted: "next.config.state.accepted",
    "unknown-outcome": "next.config.state.unknown_outcome",
  };
  // The visual split that the UI must never blur: a science preview is not an
  // execution-ready task.
  var PREVIEW_STATES = ["ready-preview"];
  var SUBMIT_STATES = ["ready-submit", "submitting", "accepted", "unknown-outcome"];

  /*
   * The execution-preflight seat. UI-06b owns the wiring; there is no client in
   * this build, so `available` stays false and every path that would need it
   * degrades to `execution-unavailable` with this reason. Nothing here writes.
   */
  var EXECUTION_PREFLIGHT = {
    available: false,
    reasonKey: "next.config.preflight.reason",
  };

  // Provenance, highest authority first (§13.16.8). An explicit user value wins.
  var PROVENANCE_ORDER = ["user", "ir", "preset", "policy"];
  var PROVENANCE_LABEL_KEYS = {
    user: "next.config.prov.user",
    ir: "next.config.prov.ir",
    preset: "next.config.prov.preset",
    policy: "next.config.prov.policy",
  };
  var PROVENANCE_MISSING_KEY = "next.config.prov.missing";

  // A value the server (or a caller) explicitly marked as unknown. These are
  // never "filled in" from a preset or a parse default.
  var UNKNOWN_WORDS = ["unknown", "unspecified", "unconfirmed", "not_specified", "undetermined", "未知", "不确定"];

  var DESCRIPTOR = {
    id: MODULE_ID,
    interfaceVersion: 1,
    // UI-06a: the config mode drawer. The interface version stays 1 so an older
    // host keeps mounting it; the composition seams are additive deps.
    version: "0.1.0",
    provides: ["task.wizard"],
    binds: [],
    capabilities: { requires: [], provides: ["task.wizard"] },
    hosts: ["acp-web"],
    supportedInstancing: "single",
    configSchemaVersion: 0,
    error: { titleKey: "next.config.errorTitle", messageKey: "next.config.errorMessage" },
  };

  // Standalone/test fallback; js/shell/i18n.js carries the same keys in zh + en.
  var ZH = {
    "next.config.title": "任务配置",
    "next.config.mode_badge": "配置模式 · 480px 抽屉",
    "next.config.mode_hint": "打开配置不会替换化学网络；关闭后回到同一对象，草稿保留。",
    "next.config.action.close": "返回网络",
    "next.config.action.back": "返回通用配置",
    "next.config.action.preview": "更新科学计划预览",
    "next.config.action.preview_first": "生成科学计划预览",
    "next.config.action.submit": "提交计算",
    "next.config.action.fill": "填写",
    "next.config.region.question": "问题横幅",
    "next.config.region.steps": "推荐研究步骤",
    "next.config.region.system": "化学体系",
    "next.config.region.editor": "计算参数",
    "next.config.region.science": "科学预览",
    "next.config.region.preflight": "执行预检（后续）",
    "next.config.region.actions": "主操作",
    "next.config.authority.question": "来源：Chemical IR / Question / 后端证据需求；界面不自创化学缺口",
    "next.config.authority.steps": "来源：编译预览的 plan；不硬编码 OPT→FREQ",
    "next.config.authority.system": "来源：已确认的 Chemical IR；未知保持未知",
    "next.config.authority.editor": "复用既有任务向导与专用编辑器，不复制第二份向导",
    "next.config.authority.science": "来源：compile-preview（只读）",
    "next.config.authority.preflight": "来源：执行预检接口（尚未接入）",
    "next.config.authority.actions": "只读阶段只更新预览；提交路径尚未接入",
    "next.config.question.what": "验证什么",
    "next.config.question.object": "对象 / 构象",
    "next.config.question.claim": "claim 版本",
    "next.config.question.why": "为什么建议计算",
    "next.config.question.none": "没有问题引用：配置模式可以在没有问题时打开，横幅只显示已有事实。",
    "next.config.question.why_missing": "平台未提供建议理由。",
    "next.config.question.no_invent": "本界面不自行推断化学缺口：不会因为“缺少某类任务”就宣布缺口。",
    "next.config.question.id": "问题标识",
    "next.config.question.missing": "未提供",
    "next.config.steps.empty": "服务端 plan 未返回步骤。",
    "next.config.steps.hint": "步骤顺序与依赖均由本次编译预览响应给出。",
    "next.config.steps.unavailable": "未注册 plan-preview 模块：无法读取计划步骤（不在此复制其逻辑）。",
    "next.config.steps.depends": "依赖",
    "next.config.steps.capability": "所需能力",
    "next.config.steps.diagnostic_only": "仅诊断",
    "next.config.steps.count": "共 {count} 步",
    "next.config.system.charge": "电荷",
    "next.config.system.multiplicity": "多重度",
    "next.config.system.structure": "结构",
    "next.config.system.source": "结构来源",
    "next.config.system.missing": "缺失（可填写）",
    "next.config.system.unknown": "未知（{reason}）",
    "next.config.system.unknown_plain": "未知",
    "next.config.system.unknown_note": "服务端把该项标记为未知；这里保留未知，不填 0/1，也不套用预设。",
    "next.config.system.fill_hint": "填写后按「用户确认」记录，并使科学预览过期。",
    "next.config.system.no_ir": "未就绪：没有可读取的 Chemical IR，化学体系只能显示已导入的结构。",
    "next.config.system.diagnostics": "结构诊断",
    "next.config.system.atoms": "{atoms} 个原子",
    "next.config.prov.user": "用户确认",
    "next.config.prov.ir": "IR 来源",
    "next.config.prov.preset": "版本化预设",
    "next.config.prov.policy": "平台策略",
    "next.config.prov.missing": "缺失",
    "next.config.prov.legend": "自动填值都标明来源；显式用户值优先。",
    "next.config.science.method": "方法 / 约束",
    "next.config.science.method_missing": "未提供（本次预览未返回方法）",
    "next.config.science.provider": "Provider",
    "next.config.science.provider_kept": "Provider 已更换：用户约束全部保留（{keys}），需要重新编译。",
    "next.config.science.provider_unsupported": "Provider 不支持以下用户约束：{keys}；约束未被删除，需要重新编译。",
    "next.config.science.provider_unknown": "Provider 能力未知：没有改动任何用户约束。",
    "next.config.science.readonly": "科学预览只读：不含队列、预算、价格或作业标识。",
    "next.config.science.note_panel": "结构与计划来自下面的既有面板；本区域不再发第二次请求。",
    "next.config.science.panel_missing": "未注册 plan-preview 模块：科学预览不可用。",
    "next.config.science.fingerprint": "科学指纹",
    "next.config.science.rulepack": "规则包 / 编译器",
    "next.config.science.refusal": "拒绝",
    "next.config.science.gaps": "执行配方缺口",
    "next.config.science.stale": "预览已过期：{reason}（需要重新编译）",
    "next.config.science.stale_hint": "过期预览只作参考；下方仍是上一次的结果。",
    "next.config.stale.reason.method": "方法已修改",
    "next.config.stale.reason.provider": "Provider 已更换",
    "next.config.stale.reason.input": "输入已更换",
    "next.config.stale.reason.revision": "对象或 claim 修订已变化",
    "next.config.stale.reason.project": "项目已切换",
    "next.config.stale.reason.catalog": "能力目录已变化",
    "next.config.stale.reason.auth": "授权已过期",
    "next.config.stale.reason.unknown": "输入已变化",
    "next.config.preflight.title": "执行预检（后续）",
    "next.config.preflight.unwired": "未接入",
    "next.config.preflight.reason": "执行预检接口未接入：目标资源与软件环境、限额与授权、数据可用性、有效期都要由服务端的执行预检返回。本版本没有该 API，也不从科学预览取值。",
    "next.config.preflight.unreachable": "提交只走既有合法入口（专家向导 / POST /jobs）；本界面不新增写入。",
    "next.config.preflight.resource": "目标资源 / 软件环境",
    "next.config.preflight.limits": "限额 / 授权 / 数据可用性",
    "next.config.preflight.expiry": "有效期",
    "next.config.preflight.token": "执行预检 token",
    "next.config.preflight.token_missing": "尚未获取（与科学指纹分开保存）",
    "next.config.state.unchecked": "未检查：还没有生成科学计划预览。",
    "next.config.state.previewing": "正在生成科学计划预览…",
    "next.config.state.refused": "本次预览被拒绝：{code}",
    "next.config.state.ready_preview": "科学预览就绪（只读）。执行预检未接入，因此还不能提交。",
    "next.config.state.execution_unavailable": "执行不可用：执行预检接口未接入。",
    "next.config.state.preflighting": "正在执行预检…",
    "next.config.state.ready_submit": "执行预检通过，可以提交。",
    "next.config.state.submitting": "正在提交…",
    "next.config.state.accepted": "提交已被接受。",
    "next.config.state.unknown_outcome": "提交结果待确认（回包丢失，按同一意图对账）。",
    "next.config.submit.blocked": "提交不可用",
    "next.config.submit.reason_unwired": "执行预检接口未接入",
    "next.config.submit.reason_stale": "预览已过期（{reason}），需要重新编译",
    "next.config.submit.reason_none": "还没有可提交的科学预览",
    "next.config.submit.reason_refused": "预览被拒绝，不能提交",
    "next.config.submit.never_claims": "本界面不报告提交成功、不写库、不排队。",
    "next.config.dirty.kept": "草稿保留：{what}",
    "next.config.dirty.cancelled": "已取消关闭：草稿未保存，留在配置。",
    "next.config.errorTitle": "任务配置不可用",
    "next.config.errorMessage": "config-workspace 模块加载失败，请查看控制台。",
    "next.config.error.wizard": "任务向导模块未注册：{module}",
    "next.config.error.special": "专用配置模块未注册：{module}",
    "next.config.aria.panel": "任务配置",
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

  function textOf(value) {
    if (value == null) return "";
    return String(value);
  }

  function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  /* ── pure readers (exported for the module test) ─────────────────────── */

  function widthBucketFor(width) {
    for (var index = 0; index < WIDTH_BUCKETS.length; index += 1) {
      if (width >= WIDTH_BUCKETS[index].min) return WIDTH_BUCKETS[index].name;
    }
    return COMPACT_BUCKET;
  }

  /**
   * The drawer geometry for a bucket. `drawer` = capped by --next-config-w;
   * `full` = the container decides (the compact bucket: "小于480px则全宽").
   */
  function geometryFor(bucket, options) {
    options = options || {};
    if (options.special === true) return "full";
    return bucket === COMPACT_BUCKET ? "full" : "drawer";
  }

  function isUnknownWord(value) {
    var word = textOf(value).trim().toLowerCase();
    if (!word) return false;
    return UNKNOWN_WORDS.indexOf(word) >= 0;
  }

  /**
   * One server value, in the three states that must never be conflated:
   *   { state: "value",   value }        a real value
   *   { state: "unknown", reason }       an EXPLICIT unknown (keep it as 未知)
   *   { state: "missing" }               the payload does not carry it
   * The parse defaults 0/1 are never substituted: this reader only looks at the
   * field it was handed.
   */
  function readKnown(raw, field, unknownFields, unknownReasons) {
    var hidden = Array.isArray(unknownFields) ? unknownFields : [];
    if (field && hidden.indexOf(field) >= 0) {
      var listed = isObject(unknownReasons) ? textOf(unknownReasons[field]) : "";
      return { state: "unknown", reason: listed };
    }
    if (raw === undefined || raw === null) return { state: "missing" };
    if (typeof raw === "number") return isFinite(raw) ? { state: "value", value: raw } : { state: "unknown", reason: "" };
    if (typeof raw === "boolean") return { state: "value", value: raw };
    if (typeof raw === "string") {
      var trimmed = raw.trim();
      if (!trimmed) return { state: "missing" };
      if (isUnknownWord(trimmed)) return { state: "unknown", reason: "" };
      return { state: "value", value: trimmed };
    }
    if (isObject(raw)) {
      // The wire's explicit-unknown shapes (a frozen `{unknown_reason}` is the
      // documented one; the others are tolerated, never interpreted away).
      if ("unknown_reason" in raw) return { state: "unknown", reason: textOf(raw.unknown_reason) };
      if (raw.unknown === true) return { state: "unknown", reason: textOf(raw.reason) };
      if (raw.known === false) return { state: "unknown", reason: textOf(raw.reason) || textOf(raw.unknown_reason) };
      if (typeof raw.status === "string" && isUnknownWord(raw.status)) {
        return { state: "unknown", reason: textOf(raw.reason) };
      }
      if ("value" in raw) {
        if (raw.value === null || raw.value === undefined) return { state: "missing" };
        if (typeof raw.value === "number" || typeof raw.value === "string" || typeof raw.value === "boolean") {
          return { state: "value", value: raw.value };
        }
        return { state: "missing" };
      }
      return { state: "missing" };
    }
    return { state: "missing" };
  }

  /**
   * Merge the four provenance sources for ONE field, highest authority first.
   *
   * The rule that matters (§13.16.8): an explicit Unknown in the IR is a
   * recorded fact, so a preset/policy value may NOT overwrite it. A preset can
   * only fill a field the IR simply does not carry.
   */
  function resolveField(field, candidates) {
    candidates = candidates || {};
    var user = candidates.user;
    if (user && user.state === "value") {
      return { key: field, state: "value", value: user.value, provenance: "user" };
    }
    var ir = candidates.ir || { state: "missing" };
    if (ir.state === "unknown") return { key: field, state: "unknown", reason: ir.reason || "", provenance: "ir" };
    if (ir.state === "value") return { key: field, state: "value", value: ir.value, provenance: "ir" };
    var preset = candidates.preset || { state: "missing" };
    if (preset.state === "value") return { key: field, state: "value", value: preset.value, provenance: "preset" };
    var policy = candidates.policy || { state: "missing" };
    if (policy.state === "value") return { key: field, state: "value", value: policy.value, provenance: "policy" };
    return { key: field, state: "missing", provenance: "" };
  }

  /**
   * The Chemical IR a source reference carries (shared reader with
   * chemistry-diagnostics / plan-preview — read by reference, not copied).
   */
  function readIr(ref) {
    var diagnostics = typeof window !== "undefined" ? window.ACPNextChemistryDiagnostics : null;
    if (diagnostics && typeof diagnostics.readIr === "function") return diagnostics.readIr(ref);
    if (!ref || typeof ref !== "object") return null;
    var ir = ref.ir;
    if (!isObject(ir) || typeof ir.kind !== "string" || !ir.kind) return null;
    if (!isObject(ir.payload)) return null;
    return { kind: ir.kind, payload: ir.payload };
  }

  /** Structure + source facts (display only; the digest is the server's). */
  function readStructure(ref, ir) {
    var asset = ref && isObject(ref.asset) ? ref.asset : null;
    var source = ir && isObject(ir.payload) && isObject(ir.payload.source) ? ir.payload.source : null;
    return {
      formula: asset && asset.formula ? textOf(asset.formula) : "",
      atoms: asset && asset.atom_count != null ? asset.atom_count : null,
      format: ref && ref.format ? textOf(ref.format) : "",
      filename: ref && ref.filename ? textOf(ref.filename) : "",
      kind: ir ? textOf(ir.kind) : "",
      digest: source && source.digest ? textOf(source.digest) : "",
      relative_path: source && source.relative_path ? textOf(source.relative_path) : "",
      revision: ir && isObject(ir.payload) && ir.payload.revision != null ? ir.payload.revision : null,
    };
  }

  /**
   * 化学体系: charge / multiplicity / structure, each with its provenance.
   * Unknown stays unknown; a missing item is marked fillable.
   */
  function readChemicalSystem(ref, sources) {
    sources = sources || {};
    var user = isObject(sources.user) ? sources.user : {};
    var preset = isObject(sources.preset) ? sources.preset : {};
    var policy = isObject(sources.policy) ? sources.policy : {};
    var ir = readIr(ref);
    var payload = ir ? ir.payload : null;
    var unknownFields = payload && Array.isArray(payload.unknown_fields) ? payload.unknown_fields : [];
    var unknownReasons = payload && isObject(payload.unknown_reasons) ? payload.unknown_reasons : null;
    var structure = readStructure(ref, ir);
    var fields = [
      { key: "charge", labelKey: "next.config.system.charge" },
      { key: "multiplicity", labelKey: "next.config.system.multiplicity" },
    ].map(function (field) {
      var candidates = {
        user: readKnown(user[field.key], field.key),
        ir: payload ? readKnown(payload[field.key], field.key, unknownFields, unknownReasons) : { state: "missing" },
        preset: readKnown(preset[field.key], field.key),
        policy: readKnown(policy[field.key], field.key),
      };
      var resolved = resolveField(field.key, candidates);
      resolved.labelKey = field.labelKey;
      resolved.fillable = resolved.state !== "value";
      return resolved;
    });
    // 结构 itself: a confirmed IR fact, never a computed identity.
    fields.push({
      key: "structure",
      labelKey: "next.config.system.structure",
      state: structure.formula || structure.atoms != null ? "value" : "missing",
      value: structure.formula || (structure.atoms != null ? t("next.config.system.atoms", { atoms: structure.atoms }) : ""),
      provenance: structure.formula || structure.atoms != null ? "ir" : "",
      fillable: false,
    });
    return {
      ready: !!ir,
      ir_missing: !ir,
      fields: fields,
      structure: structure,
      source: {
        digest: structure.digest,
        relative_path: structure.relative_path,
        revision: structure.revision,
        kind: structure.kind,
      },
    };
  }

  function objectKindLabel(kind) {
    var ctx = typeof window !== "undefined" && window.ACPShell ? window.ACPShell.context : null;
    if (ctx && typeof ctx.objectFocusLabel === "function") return ctx.objectFocusLabel(kind);
    return textOf(kind);
  }

  /**
   * 问题横幅: what is being validated, for which object/claim version, and why
   * computation is suggested — strictly from what the Question / IR already
   * carries. `why` is EMPTY when nobody recorded a reason: this surface never
   * derives a gap from "the user has no X task".
   */
  function readQuestion(snapshot) {
    snapshot = snapshot || {};
    var q = isObject(snapshot.questionRef) ? snapshot.questionRef : null;
    var focus = isObject(snapshot.objectFocus) ? snapshot.objectFocus : null;
    var ref = isObject(snapshot.structureRef) ? snapshot.structureRef : null;
    var ir = readIr(ref);
    var what = q ? firstText([q.statement, q.title, q.text, q.prompt, q.question, q.label]) : "";
    var id = q ? firstText([q.questionId, q.question_id, q.id]) : "";
    var claim = "";
    if (q) {
      if (q.claimVersion != null) claim = textOf(q.claimVersion);
      else if (q.claim_version != null) claim = textOf(q.claim_version);
      else if (isObject(q.claim) && q.claim.version != null) claim = textOf(q.claim.version);
      else if (q.claimVersionId != null) claim = textOf(q.claimVersionId);
    }
    var object = null;
    if (focus) {
      object = {
        kind: textOf(focus.kind),
        label: objectKindLabel(focus.kind),
        id: textOf(focus.id),
        revision: focus.revision == null ? null : focus.revision,
        source: "objectFocus",
      };
    } else if (ref) {
      var structure = readStructure(ref, ir);
      object = {
        kind: ir ? "structure" : "structure",
        label: objectKindLabel("structure"),
        id: structure.formula || structure.filename || "",
        revision: structure.revision,
        source: "structureRef",
      };
    }
    var why = [];
    if (q) {
      var requirement = q.evidence_requirement || q.evidence_requirements || q.required_evidence || null;
      var list = Array.isArray(requirement) ? requirement : (requirement ? [requirement] : []);
      list.forEach(function (item) {
        if (item == null) return;
        if (typeof item === "string") { if (item) why.push({ text: item, kind: "evidence" }); return; }
        if (isObject(item)) {
          var text = firstText([item.text, item.code, item.label, item.evidence_type, item.type, item.id]);
          if (text) why.push({ text: text, kind: "evidence" });
        }
      });
      var reason = firstText([q.reason, q.rationale, q.why, q.suggestion_reason]);
      if (reason) why.push({ text: reason, kind: "reason" });
    }
    return {
      present: !!q,
      what: what,
      id: id,
      claimVersion: claim,
      object: object,
      why: why,
      whyMissing: why.length === 0,
    };
  }

  function firstText(values) {
    for (var index = 0; index < values.length; index += 1) {
      var value = values[index];
      if (value == null) continue;
      var text = textOf(value).trim();
      if (text) return text;
    }
    return "";
  }

  /**
   * 推荐研究步骤: the plan-preview module's OWN step reader. Returns null when
   * that module is not present, so the region can say so instead of guessing.
   */
  function readPlanSteps(payload) {
    var reader = typeof window !== "undefined" ? window.ACPNextPlanPreview : null;
    if (!reader || typeof reader.readSteps !== "function") return null;
    return reader.readSteps(payload && payload.plan);
  }

  /* ── state machine (§13.16.8) ─────────────────────────────────────────── */

  var TRANSITIONS = {
    "request-preview": {
      from: ["unchecked", "ready-preview", "refused", "execution-unavailable", "accepted", "unknown-outcome"],
      to: "previewing",
    },
    "preview-ready": { from: ["previewing"], to: "ready-preview" },
    "preview-refused": { from: ["previewing"], to: "refused" },
    "preview-failed": { from: ["previewing"], to: "unchecked" },
    // These three need the execution-preflight API. Without it they degrade to
    // `execution-unavailable` (or are refused) — never to a fake ready state.
    // `execution-unavailable` is a legal start point so a retry after the seat
    // is wired is the same intent, not a new one.
    "attempt-execution": {
      from: ["ready-preview", "execution-unavailable"], to: "preflighting",
      needsExecution: true, fallback: "execution-unavailable",
    },
    "preflight-ready": { from: ["preflighting"], to: "ready-submit", needsExecution: true, fallback: "execution-unavailable" },
    "request-submit": { from: ["ready-submit"], to: "submitting", needsExecution: true },
    "submit-accepted": { from: ["submitting"], to: "accepted" },
    "submit-unknown": { from: ["submitting"], to: "unknown-outcome" },
    reset: { from: STATES, to: "unchecked" },
  };

  /**
   * Pure reducer. `ctx.executionAvailable` is wired to EXECUTION_PREFLIGHT, so
   * the live UI cannot reach preflighting/ready-submit/submitting — but the
   * transitions themselves are declared and testable, which is what UI-06b
   * needs. `invalidate` is the stale rule: any input / object-revision /
   * catalog-lock / auth-expiry change drops the preview back to unchecked with
   * the reason recorded; an in-flight submit is never silently dropped.
   */
  function reduce(model, event, ctx) {
    model = model || {};
    ctx = ctx || {};
    var from = model.phase && STATES.indexOf(model.phase) >= 0 ? model.phase : "unchecked";
    var type = event && event.type ? String(event.type) : "";
    if (type === "invalidate") {
      if (from === "submitting") {
        return { ok: false, phase: from, reason: "submit-in-flight", stale: textOf(event.reason) };
      }
      return { ok: true, phase: "unchecked", stale: textOf(event.reason) };
    }
    var rule = TRANSITIONS[type];
    if (!rule) return { ok: false, phase: from, reason: "unknown-event" };
    if (rule.from.indexOf(from) < 0) return { ok: false, phase: from, reason: "illegal-transition" };
    if (rule.needsExecution && ctx.executionAvailable !== true) {
      if (rule.fallback) {
        return { ok: true, phase: rule.fallback, reason: "execution-preflight-unwired", degraded: true };
      }
      return { ok: false, phase: from, reason: "execution-preflight-unwired" };
    }
    return { ok: true, phase: rule.to };
  }

  /**
   * The submit affordance. `enabled` is ALWAYS false in this build: the legal
   * submit path is the existing expert wizard / POST /jobs, and this surface
   * has no execution preflight to satisfy. The blockers are the reason list the
   * UI prints next to the disabled control.
   */
  function submitAffordance(model, ctx) {
    ctx = ctx || {};
    model = model || {};
    var phase = model.phase || "unchecked";
    var blockers = [{
      code: "execution-preflight-unwired",
      textKey: "next.config.submit.reason_unwired",
      text: t("next.config.submit.reason_unwired"),
    }];
    if (model.stale) {
      blockers.push({
        code: "stale",
        params: { reason: staleReasonText(model.stale) },
        textKey: "next.config.submit.reason_stale",
        text: t("next.config.submit.reason_stale", { reason: staleReasonText(model.stale) }),
      });
    }
    if (phase === "refused") {
      blockers.push({ code: "refused", textKey: "next.config.submit.reason_refused", text: t("next.config.submit.reason_refused") });
    } else if (PREVIEW_STATES.indexOf(phase) < 0 && SUBMIT_STATES.indexOf(phase) < 0) {
      blockers.push({ code: "no-preview", textKey: "next.config.submit.reason_none", text: t("next.config.submit.reason_none") });
    }
    return {
      enabled: false,
      executionAvailable: ctx.executionAvailable === true,
      labelKey: "next.config.action.submit",
      reason: blockers[0].text,
      blockers: blockers,
    };
  }

  function staleReasonText(reason) {
    var key = "next.config.stale.reason." + (reason || "unknown");
    var text = t(key);
    return text === key ? t("next.config.stale.reason.unknown") : text;
  }

  /**
   * The identity of the CURRENT request intent (method + provider + constraint
   * keys). It is NOT a server fingerprint: `preview_fingerprint` comes from the
   * server and is stored separately (see `state.fingerprint`). This tag only
   * answers "did the user change the science input since the preview ran".
   */
  function methodTagOf(method, provider, constraints) {
    var model = isObject(method) ? method : {};
    var keys = isObject(constraints) ? Object.keys(constraints).sort() : [];
    var parts = [textOf(model.workflow), textOf(model.functional), textOf(model.basis), textOf(model.profile), textOf(model.engine), textOf(provider)];
    keys.forEach(function (key) { parts.push(key + "=" + textOf(constraints[key] && constraints[key].value != null ? constraints[key].value : constraints[key])); });
    return parts.join("|");
  }

  /* ── module ──────────────────────────────────────────────────────────── */

  function createWorkspace(deps) {
    deps = deps || {};
    var doc = deps.doc || (typeof document !== "undefined" ? document : null);
    var context = deps.context || null;
    // The composition root forwards updates to every child. Letting those
    // children also subscribe delivers the same event a second time.
    var childContext = context ? Object.create(context) : null;
    if (childContext) childContext.subscribe = function () { return function () {}; };
    var modules = deps.modules || (typeof window !== "undefined" && window.ACPNextModules) || {};

    var state = {
      mounted: false,
      disposed: false,
      suspended: false,
      host: null,
      root: null,
      ui: {},
      snapshot: {},
      projectId: "",
      questionRef: null,
      objectFocus: null,
      questionTag: "",
      revisionTag: "",
      phase: "unchecked",
      stale: "",
      failure: null,
      report: null,
      steps: null,
      stepsMissing: false,
      method: null,
      methodTag: "",
      previewMethodTag: "",
      provider: "",
      providerProvenance: "",
      providerNotice: [],
      constraints: {},
      userValues: {},
      fingerprint: "",
      executionToken: null,
      route: "general",
      workflow: "",
      // A draft parked when the project changed: kept for the caller, never
      // applied to the new project's object.
      keptDraft: null,
      widthBucket: "wide",
      geometry: "drawer",
      specialOpen: false,
      closeNotice: "",
      generation: 0,
      token: 0,
      resizeObserver: null,
      unregisterDirty: null,
    };
    var general = null, special = null;
    var cleanup = [];
    var snapshotTag = null;
    var pendingRender = false;

    /* ── small helpers ── */

    function on(node, type, handler) {
      if (!node || typeof node.addEventListener !== "function") return;
      node.addEventListener(type, handler);
      cleanup.push(function () {
        if (typeof node.removeEventListener === "function") node.removeEventListener(type, handler);
      });
    }

    function bindTransient(node, type, handler) {
      if (!node || typeof node.addEventListener !== "function") return;
      node.addEventListener(type, handler);
    }

    function announce(message) {
      if (state.ui.live) state.ui.live.textContent = message;
    }

    function applyEvent(event) {
      var result = reduce({ phase: state.phase }, event, { executionAvailable: EXECUTION_PREFLIGHT.available });
      if (result.ok) {
        state.phase = result.phase;
        if (result.stale !== undefined) state.stale = result.stale;
        if (result.stale === "") state.stale = "";
      }
      return result;
    }

    /* ── provenance ── */

    function provenanceChip(prov) {
      var chip = el(doc, "span", "acp-config-prov");
      chip.setAttribute("data-config-prov", prov || "missing");
      chip.textContent = prov
        ? t(PROVENANCE_LABEL_KEYS[prov] || PROVENANCE_MISSING_KEY)
        : t(PROVENANCE_MISSING_KEY);
      return chip;
    }

    function valueStateText(field) {
      if (field.state === "value") return textOf(field.value);
      if (field.state === "unknown") {
        return field.reason
          ? t("next.config.system.unknown", { reason: field.reason })
          : t("next.config.system.unknown_plain");
      }
      return t("next.config.system.missing");
    }

    /* ── DOM ── */

    function regionSection(id) {
      var meta = null;
      REGIONS.forEach(function (entry) { if (entry.id === id) meta = entry; });
      var section = el(doc, "section", "acp-config-region");
      section.setAttribute("data-config-region", id);
      section.setAttribute("data-config-region-role", meta ? meta.role : "authority");
      section.setAttribute("data-config-authority", REGION_AUTHORITY[id] || "");
      section.setAttribute("role", "group");
      section.setAttribute("aria-label", t(meta ? meta.labelKey : id));
      var head = el(doc, "header", "acp-config-region-head");
      var title = el(doc, "h3", "acp-config-region-title", t(meta ? meta.labelKey : id));
      head.appendChild(title);
      var authority = el(doc, "p", "acp-config-region-authority",
        t(AUTHORITY_NOTE_KEYS[REGION_AUTHORITY[id]] || "next.config.authority.local"));
      authority.setAttribute("data-config-authority-note", REGION_AUTHORITY[id] || "");
      head.appendChild(authority);
      section.appendChild(head);
      return section;
    }

    function buildDom() {
      var root = el(doc, "div", "acp-config-workspace");
      root.setAttribute("data-module", MODULE_ID);
      root.setAttribute("data-config-mode", "config");
      root.setAttribute("data-config-phase", state.phase);
      root.setAttribute("data-config-geometry", state.geometry);
      root.setAttribute("data-config-width", state.widthBucket);
      root.setAttribute("data-acp-module-state", "empty");
      root.setAttribute("role", "group");
      root.setAttribute("aria-label", t("next.config.aria.panel"));

      var head = el(doc, "header", "acp-config-head");
      var title = el(doc, "h2", "acp-config-title", t("next.config.title"));
      head.appendChild(title);
      var badge = el(doc, "span", "acp-config-badge", t("next.config.mode_badge"));
      badge.setAttribute("data-config-badge", "drawer");
      badge.setAttribute("title", t("next.config.mode_hint"));
      head.appendChild(badge);
      var closeButton = el(doc, "button", "acp-config-close", t("next.config.action.close"));
      closeButton.type = "button";
      closeButton.setAttribute("data-config-action", "close");
      bindTransient(closeButton, "click", function () { close(); });
      head.appendChild(closeButton);
      root.appendChild(head);

      var stateLine = el(doc, "p", "acp-config-state", t(STATE_LABEL_KEYS[state.phase] || "next.config.state.unchecked"));
      stateLine.setAttribute("role", "status");
      stateLine.setAttribute("aria-live", "polite");
      stateLine.setAttribute("aria-atomic", "true");
      root.appendChild(stateLine);

      var scroll = el(doc, "div", "acp-config-scroll");
      root.appendChild(scroll);

      var sections = {};
      REGION_ORDER.forEach(function (id) {
        var section = regionSection(id);
        sections[id] = section;
        scroll.appendChild(section);
      });

      // 1 问题横幅
      var questionBody = el(doc, "div", "acp-config-question");
      questionBody.setAttribute("data-config-body", "question");
      sections.question.appendChild(questionBody);

      // 2 推荐研究步骤
      var stepsBody = el(doc, "div", "acp-config-steps");
      stepsBody.setAttribute("data-config-body", "steps");
      sections.steps.appendChild(stepsBody);

      // 3 化学体系 (+ the existing diagnostics panel, by reference)
      var systemBody = el(doc, "div", "acp-config-system");
      systemBody.setAttribute("data-config-body", "system");
      sections.system.appendChild(systemBody);
      var diagnosticsHost = el(doc, "div", "acp-config-diagnostics");
      diagnosticsHost.setAttribute("data-config-host", DIAGNOSTICS_MODULE);
      sections.system.appendChild(el(doc, "h4", "acp-config-subtitle", t("next.config.system.diagnostics")));
      sections.system.appendChild(diagnosticsHost);

      // 4 host: the EXISTING editors (never a second wizard)
      var generalHost = el(doc, "div", "acp-config-general");
      generalHost.setAttribute("data-acp-config-route", "general");
      generalHost.setAttribute("data-config-host", WIZARD_MODULE);
      var specialHost = el(doc, "div", "acp-config-special");
      specialHost.setAttribute("data-acp-config-route", "special");
      specialHost.hidden = true;
      var specialBar = el(doc, "div", "acp-config-routebar");
      var specialNote = el(doc, "p", "acp-config-route-note", "");
      var backButton = el(doc, "button", "acp-config-back", t("next.config.action.back"));
      backButton.type = "button";
      backButton.hidden = true;
      backButton.setAttribute("data-config-action", "back");
      bindTransient(backButton, "click", function () { routeGeneral(true); });
      specialBar.appendChild(specialNote);
      specialBar.appendChild(backButton);
      sections.editor.appendChild(specialBar);
      sections.editor.appendChild(generalHost);
      sections.editor.appendChild(specialHost);

      // 5 科学预览 (the existing plan-preview panel, by reference)
      var scienceBody = el(doc, "div", "acp-config-science");
      scienceBody.setAttribute("data-config-body", "science");
      sections.science.appendChild(scienceBody);
      var scienceHost = el(doc, "div", "acp-config-plan");
      scienceHost.setAttribute("data-config-host", PLAN_MODULE);
      sections.science.appendChild(scienceHost);

      // 6 执行预检（后续） — always 未接入
      var preflightBody = el(doc, "div", "acp-config-preflight");
      preflightBody.setAttribute("data-config-body", "preflight");
      sections.preflight.appendChild(preflightBody);

      // 7 主操作区
      var actions = el(doc, "div", "acp-config-actions");
      actions.setAttribute("data-config-body", "actions");
      sections.actions.appendChild(actions);

      var live = el(doc, "p", "acp-config-live acp-visually-hidden", "");
      live.setAttribute("role", "status");
      live.setAttribute("aria-live", "polite");
      root.appendChild(live);

      state.host.replaceChildren(root);
      state.root = root;
      state.ui = {
        root: root,
        head: head,
        stateLine: stateLine,
        scroll: scroll,
        sections: sections,
        questionBody: questionBody,
        stepsBody: stepsBody,
        systemBody: systemBody,
        diagnosticsHost: diagnosticsHost,
        generalHost: generalHost,
        specialHost: specialHost,
        specialBar: specialBar,
        specialNote: specialNote,
        backButton: backButton,
        scienceBody: scienceBody,
        scienceHost: scienceHost,
        preflightBody: preflightBody,
        actions: actions,
        live: live,
      };
    }

    function setChrome() {
      var root = state.ui.root;
      if (!root) return;
      root.setAttribute("data-config-phase", state.phase);
      root.setAttribute("data-config-width", state.widthBucket);
      root.setAttribute("data-config-geometry", state.geometry);
      root.setAttribute("data-config-stale", state.stale || "");
      root.setAttribute("data-config-route", state.route);
      root.setAttribute("data-acp-module-state",
        state.phase === "previewing" ? "loading"
          : state.phase === "unchecked" && state.failure ? "error"
            : state.phase === "unchecked" ? "empty" : "ready");
      if (state.ui.stateLine) {
        state.ui.stateLine.textContent = t(STATE_LABEL_KEYS[state.phase] || "next.config.state.unchecked", {
          code: state.report && state.report.refusal && state.report.refusal.code ? state.report.refusal.code : "",
        });
      }
    }

    /* ── render: 问题横幅 ── */

    function renderQuestion() {
      var body = state.ui.questionBody;
      if (!body) return;
      body.replaceChildren();
      var section = state.ui.sections.question;
      var question = readQuestion(state.snapshot);
      body.setAttribute("data-config-question-source", "context");
      if (section) section.setAttribute("data-config-question-source", "context");
      if (!question.present) {
        body.setAttribute("data-config-question-present", "false");
        if (section) section.setAttribute("data-config-question-present", "false");
        body.appendChild(el(doc, "p", "acp-config-note", t("next.config.question.none")));
        body.appendChild(el(doc, "p", "acp-config-note", t("next.config.question.no_invent")));
        return;
      }
      body.setAttribute("data-config-question-present", "true");
      if (section) section.setAttribute("data-config-question-present", "true");
      var dl = doc.createElement("dl");
      dl.className = "acp-config-facts";
      dl.appendChild(factRow("next.config.question.what", question.what || t("next.config.question.missing"),
        { attr: "data-config-question-what", value: "true" }));
      var objectText = question.object
        ? [
          question.object.label,
          textOf(question.object.id) + (question.object.revision == null ? "" : "@" + textOf(question.object.revision)),
        ].filter(function (part) { return part !== ""; }).join(" · ")
        : t("next.config.question.missing");
      dl.appendChild(factRow("next.config.question.object", objectText, {
        attr: "data-config-question-object",
        value: question.object ? question.object.kind || "structure" : "none",
      }));
      dl.appendChild(factRow("next.config.question.claim", question.claimVersion || t("next.config.question.missing"), {
        attr: "data-config-claim-version",
        value: question.claimVersion || "missing",
      }));
      if (question.id) dl.appendChild(factRow("next.config.question.id", question.id, { attr: "data-config-question-id", value: question.id }));
      body.appendChild(dl);

      var whyTitle = el(doc, "p", "acp-config-subtitle", t("next.config.question.why"));
      body.appendChild(whyTitle);
      var whyList = el(doc, "ul", "acp-config-why");
      whyList.setAttribute("data-config-why", question.whyMissing ? "missing" : "provided");
      if (question.whyMissing) {
        // The honest answer: nobody recorded a reason. The surface does not
        // manufacture one from a missing task type.
        whyList.appendChild(el(doc, "li", "acp-config-why-missing", t("next.config.question.why_missing")));
      } else {
        question.why.forEach(function (entry) {
          var item = el(doc, "li", "acp-config-why-item", entry.text);
          item.setAttribute("data-config-why-kind", entry.kind);
          whyList.appendChild(item);
        });
      }
      body.appendChild(whyList);
      body.appendChild(el(doc, "p", "acp-config-note", t("next.config.question.no_invent")));
    }

    function factRow(labelKey, value, opts) {
      var row = el(doc, "div", "acp-config-fact");
      row.appendChild(el(doc, "dt", "acp-config-fact-label", t(labelKey)));
      var dd = el(doc, "dd", "acp-config-fact-value", value);
      if (opts && opts.attr) dd.setAttribute(opts.attr, opts.value);
      if (opts && opts.prov) dd.appendChild(provenanceChip(opts.prov));
      row.appendChild(dd);
      return row;
    }

    /* ── render: 推荐研究步骤 ── */

    function renderSteps() {
      var body = state.ui.stepsBody;
      if (!body) return;
      body.replaceChildren();
      var section = state.ui.sections.steps;
      if (state.stepsMissing) {
        body.setAttribute("data-config-steps-source", "unavailable");
        if (section) section.setAttribute("data-config-steps-source", "unavailable");
        body.appendChild(el(doc, "p", "acp-config-note", t("next.config.steps.unavailable")));
        return;
      }
      body.setAttribute("data-config-steps-source", "plan");
      if (section) section.setAttribute("data-config-steps-source", "plan");
      var steps = state.steps || [];
      if (!steps.length) {
        body.setAttribute("data-config-steps-count", "0");
        if (section) section.setAttribute("data-config-steps-count", "0");
        body.appendChild(el(doc, "p", "acp-config-note", t("next.config.steps.empty")));
        body.appendChild(el(doc, "p", "acp-config-hint", t("next.config.steps.hint")));
        return;
      }
      body.setAttribute("data-config-steps-count", String(steps.length));
      if (section) section.setAttribute("data-config-steps-count", String(steps.length));
      body.appendChild(el(doc, "p", "acp-config-hint", t("next.config.steps.count", { count: steps.length })));
      var list = el(doc, "ol", "acp-config-step-list");
      steps.forEach(function (step, index) {
        var item = el(doc, "li", "acp-config-step");
        item.setAttribute("data-config-step", step.step_id || String(index));
        item.setAttribute("data-config-step-index", String(index));
        var head = el(doc, "div", "acp-config-step-head");
        head.appendChild(el(doc, "code", "acp-config-step-id", step.step_id || t("next.config.question.missing")));
        head.appendChild(el(doc, "span", "acp-config-step-intent", step.intent || t("next.config.question.missing")));
        if (step.diagnostic_only) {
          var badge = el(doc, "span", "acp-config-step-diag", t("next.config.steps.diagnostic_only"));
          badge.setAttribute("data-config-step-diagnostic-only", "true");
          head.appendChild(badge);
        }
        item.appendChild(head);
        if (step.capabilities.length) {
          var caps = el(doc, "p", "acp-config-step-row");
          caps.appendChild(el(doc, "span", "acp-config-step-label", t("next.config.steps.capability")));
          step.capabilities.forEach(function (cap) { caps.appendChild(el(doc, "code", "acp-config-chip", cap)); });
          item.appendChild(caps);
        }
        if (step.depends_on.length) {
          var depsRow = el(doc, "p", "acp-config-step-row");
          depsRow.appendChild(el(doc, "span", "acp-config-step-label", t("next.config.steps.depends")));
          step.depends_on.forEach(function (dep) { depsRow.appendChild(el(doc, "code", "acp-config-chip", dep)); });
          item.appendChild(depsRow);
        }
        list.appendChild(item);
      });
      body.appendChild(list);
      body.appendChild(el(doc, "p", "acp-config-hint", t("next.config.steps.hint")));
    }

    /* ── render: 化学体系 ── */

    function renderSystem() {
      var body = state.ui.systemBody;
      if (!body) return;
      body.replaceChildren();
      var system = readChemicalSystem(state.snapshot.structureRef, {
        user: state.userValues,
        preset: deps.presetValues || null,
        policy: deps.policyValues || null,
      });
      body.setAttribute("data-config-ir", system.ready ? "present" : "missing");
      if (state.ui.sections.system) {
        state.ui.sections.system.setAttribute("data-config-ir", system.ready ? "present" : "missing");
      }
      if (!system.ready) body.appendChild(el(doc, "p", "acp-config-note", t("next.config.system.no_ir")));
      var dl = doc.createElement("dl");
      dl.className = "acp-config-facts";
      system.fields.forEach(function (field) {
        dl.appendChild(fieldRow(field));
      });
      body.appendChild(dl);
      if (system.source.digest || system.source.relative_path) {
        var sourceLine = el(doc, "p", "acp-config-source");
        sourceLine.setAttribute("data-config-source", "ir");
        sourceLine.textContent = t("next.config.system.source") + "：" +
          [system.source.kind, system.source.relative_path, system.source.digest,
            system.source.revision == null ? "" : "@" + textOf(system.source.revision)]
            .filter(function (part) { return part !== "" && part != null; }).join(" · ");
        body.appendChild(sourceLine);
      }
      body.appendChild(el(doc, "p", "acp-config-legend", t("next.config.prov.legend")));
    }

    function fieldRow(field) {
      var row = el(doc, "div", "acp-config-field");
      row.setAttribute("data-config-field", field.key);
      row.setAttribute("data-config-field-state", field.state);
      row.setAttribute("data-config-field-prov", field.provenance || "missing");
      row.appendChild(el(doc, "dt", "acp-config-field-label", t(field.labelKey)));
      var dd = el(doc, "dd", "acp-config-field-value");
      var value = el(doc, "span", "acp-config-field-text", valueStateText(field));
      value.setAttribute("data-config-value", field.state === "value" ? "known" : field.state);
      dd.appendChild(value);
      dd.appendChild(provenanceChip(field.provenance));
      if (field.state === "unknown") {
        value.setAttribute("data-config-unknown-reason", field.reason || "");
        dd.appendChild(el(doc, "span", "acp-config-unknown-note", t("next.config.system.unknown_note")));
      }
      if (field.fillable) {
        // A missing/unknown item is locatable AND fillable — filling it records
        // a user confirmation and makes the preview stale.
        var input = el(doc, "input", "acp-config-input");
        input.type = "text";
        input.value = "";
        input.setAttribute("data-config-input", field.key);
        input.setAttribute("aria-label", t(field.labelKey));
        input.setAttribute("placeholder", t("next.config.system.missing"));
        bindTransient(input, "change", function () { setUserValue(field.key, input.value); });
        dd.appendChild(input);
        var fill = el(doc, "button", "acp-btn acp-config-fill", t("next.config.action.fill"));
        fill.type = "button";
        fill.setAttribute("data-config-fill", field.key);
        bindTransient(fill, "click", function () { setUserValue(field.key, input.value); });
        dd.appendChild(fill);
        dd.appendChild(el(doc, "span", "acp-config-hint", t("next.config.system.fill_hint")));
      }
      row.appendChild(dd);
      return row;
    }

    /* ── render: 科学预览 meta (the panel renders the rest) ── */

    function renderScienceMeta() {
      var body = state.ui.scienceBody;
      if (!body) return;
      body.replaceChildren();
      body.setAttribute("data-config-science", state.phase);
      if (state.ui.sections.science) state.ui.sections.science.setAttribute("data-config-science", state.phase);
      if (state.stepsMissing) body.appendChild(el(doc, "p", "acp-config-note", t("next.config.science.panel_missing")));

      if (state.stale) {
        var stale = el(doc, "p", "acp-config-stale", t("next.config.science.stale", { reason: staleReasonText(state.stale) }));
        stale.setAttribute("data-config-stale-notice", state.stale);
        stale.setAttribute("role", "status");
        body.appendChild(stale);
        body.appendChild(el(doc, "p", "acp-config-hint", t("next.config.science.stale_hint")));
      }

      var payload = state.report ? state.report.payload : null;
      var dl = doc.createElement("dl");
      dl.className = "acp-config-facts";
      var methodText = readMethodText(payload);
      dl.appendChild(factRow("next.config.science.method", methodText.text || t("next.config.science.method_missing"), {
        attr: "data-config-method",
        value: methodText.provenance || "missing",
        prov: methodText.provenance || "",
      }));
      dl.appendChild(factRow("next.config.science.provider",
        state.provider || t("next.config.question.missing"), {
          attr: "data-config-provider",
          value: state.providerProvenance || "missing",
          prov: state.providerProvenance || "",
        }));
      var rulepack = payload && isObject(payload.rulepack)
        ? textOf(payload.rulepack.rule_id) + (payload.rulepack.version ? "@" + textOf(payload.rulepack.version) : "")
        : "";
      var compiler = payload && payload.compiler_version ? textOf(payload.compiler_version) : "";
      dl.appendChild(factRow("next.config.science.rulepack", [compiler, rulepack].filter(Boolean).join(" · ")
        || t("next.config.question.missing"), { attr: "data-config-compiler", value: compiler ? "present" : "missing" }));
      dl.appendChild(factRow("next.config.science.fingerprint", state.fingerprint || t("next.config.question.missing"), {
        attr: "data-config-fingerprint",
        value: state.fingerprint || "missing",
      }));
      dl.appendChild(factRow("next.config.preflight.token", state.executionToken || t("next.config.preflight.token_missing"), {
        attr: "data-config-execution-token",
        value: state.executionToken ? "present" : "missing",
      }));
      body.appendChild(dl);

      if (state.providerNotice.length) {
        var notice = el(doc, "ul", "acp-config-provider-notice");
        notice.setAttribute("data-config-provider-notice", "true");
        state.providerNotice.forEach(function (entry) {
          var item = el(doc, "li", "", entry.text);
          item.setAttribute("data-config-provider-notice-kind", entry.kind);
          notice.appendChild(item);
        });
        body.appendChild(notice);
      }
      body.appendChild(el(doc, "p", "acp-config-legend", t("next.config.science.readonly")));
      body.appendChild(el(doc, "p", "acp-config-hint", t("next.config.science.note_panel")));
    }

    function readMethodText(payload) {
      var fromPayload = payload && isObject(payload.method) ? payload.method : null;
      if (fromPayload) {
        var bits = [];
        ["functional", "basis", "engine", "profile_id", "protocol"].forEach(function (key) {
          if (fromPayload[key] != null && textOf(fromPayload[key])) bits.push(textOf(fromPayload[key]));
        });
        if (bits.length) return { text: bits.join(" · "), provenance: "ir" };
      }
      if (state.method) {
        var parts = [];
        ["workflow", "functional", "basis", "engine", "profile"].forEach(function (key) {
          if (state.method[key]) parts.push(textOf(state.method[key]));
        });
        if (parts.length) return { text: parts.join(" · "), provenance: state.method.provenance || "preset" };
      }
      return { text: "", provenance: "" };
    }

    /* ── render: 执行预检（后续） ── */

    function renderPreflight() {
      var body = state.ui.preflightBody;
      if (!body) return;
      body.replaceChildren();
      body.setAttribute("data-config-preflight", "unwired");
      if (state.ui.sections.preflight) state.ui.sections.preflight.setAttribute("data-config-preflight", "unwired");
      var badge = el(doc, "span", "acp-config-unwired", t("next.config.preflight.unwired"));
      badge.setAttribute("data-config-preflight-state", "unwired");
      body.appendChild(badge);
      body.appendChild(el(doc, "p", "acp-config-note", t(EXECUTION_PREFLIGHT.reasonKey)));
      var rows = [
        "next.config.preflight.resource",
        "next.config.preflight.limits",
        "next.config.preflight.expiry",
      ];
      var dl = doc.createElement("dl");
      dl.className = "acp-config-facts";
      rows.forEach(function (key) {
        var row = el(doc, "div", "acp-config-fact");
        row.setAttribute("data-config-preflight-row", key.split(".").pop());
        row.appendChild(el(doc, "dt", "acp-config-fact-label", t(key)));
        var dd = el(doc, "dd", "acp-config-fact-value", t("next.config.preflight.unwired"));
        dd.setAttribute("data-config-unwired-value", "true");
        row.appendChild(dd);
        dl.appendChild(row);
      });
      body.appendChild(dl);
      body.appendChild(el(doc, "p", "acp-config-hint", t("next.config.preflight.unreachable")));
    }

    /* ── render: 主操作区 ── */

    function renderActions() {
      var body = state.ui.actions;
      if (!body) return;
      body.replaceChildren();
      var affordance = submitAffordance({ phase: state.phase, stale: state.stale }, {
        executionAvailable: EXECUTION_PREFLIGHT.available,
      });
      var primary = el(doc, "button", "acp-btn acp-btn--primary acp-config-preview",
        t(state.report ? "next.config.action.preview" : "next.config.action.preview_first"));
      primary.type = "button";
      primary.setAttribute("data-config-action", "preview");
      primary.disabled = state.phase === "previewing";
      if (primary.disabled) primary.setAttribute("aria-disabled", "true");
      bindTransient(primary, "click", function () { requestPreview(); });
      body.appendChild(primary);

      // 「提交计算」 — DISABLED with the reason. It never claims a submit.
      var submit = el(doc, "button", "acp-btn acp-config-submit", t(affordance.labelKey));
      submit.type = "button";
      submit.setAttribute("data-config-action", "submit");
      submit.setAttribute("data-config-submit", "blocked");
      submit.setAttribute("data-config-submit-reason", affordance.blockers[0].code);
      submit.setAttribute("title", affordance.reason);
      submit.setAttribute("aria-label", affordance.labelKey + "：" + affordance.reason);
      submit.disabled = true;
      submit.setAttribute("aria-disabled", "true");
      // The control is disabled, so a real browser never dispatches this. If a
      // host/AT does activate it, the only legal outcome is the honest
      // `execution-unavailable` — never a request and never a submit.
      bindTransient(submit, "click", function () { attemptExecution(); });
      body.appendChild(submit);

      var reasons = el(doc, "ul", "acp-config-blockers");
      reasons.setAttribute("data-config-blockers", String(affordance.blockers.length));
      affordance.blockers.forEach(function (blocker) {
        var item = el(doc, "li", "acp-config-blocker", blocker.text);
        item.setAttribute("data-config-blocker", blocker.code);
        reasons.appendChild(item);
      });
      body.appendChild(reasons);
      body.appendChild(el(doc, "p", "acp-config-hint", t("next.config.submit.never_claims")));
    }

    function renderAll() {
      if (!state.mounted || state.disposed) return;
      if (state.suspended) { pendingRender = true; return; }
      pendingRender = false;
      setChrome();
      renderQuestion();
      renderSteps();
      renderSystem();
      renderScienceMeta();
      renderPreflight();
      renderActions();
    }

    /* ── geometry: 480px drawer, full width when compact / expanded ──── */

    function measureWidth() {
      var host = state.host;
      if (!host) return 1440;
      var width = 0;
      if (typeof host.getBoundingClientRect === "function") {
        try { width = Number(host.getBoundingClientRect().width) || 0; } catch (error) { width = 0; }
      }
      if (!width && typeof host.clientWidth === "number") width = host.clientWidth;
      if (!width && host.parentNode && typeof host.parentNode.clientWidth === "number") width = host.parentNode.clientWidth;
      return width || 1440;
    }

    function applyGeometry() {
      state.widthBucket = widthBucketFor(measureWidth());
      state.geometry = geometryFor(state.widthBucket, { special: state.specialOpen });
      if (state.ui.root) {
        if (state.ui.root.getAttribute("data-config-width") !== state.widthBucket) state.ui.root.setAttribute("data-config-width", state.widthBucket);
        if (state.ui.root.getAttribute("data-config-geometry") !== state.geometry) state.ui.root.setAttribute("data-config-geometry", state.geometry);
      }
    }

    function observeGeometry() {
      applyGeometry();
      if (typeof ResizeObserver === "function" && state.host) {
        try {
          state.resizeObserver = new ResizeObserver(function () { applyGeometry(); });
          state.resizeObserver.observe(state.host);
        } catch (error) {
          state.resizeObserver = null;
        }
        return;
      }
      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        var handler = function () { applyGeometry(); };
        window.addEventListener("resize", handler);
        cleanup.push(function () {
          if (typeof window.removeEventListener === "function") window.removeEventListener("resize", handler);
        });
      }
    }

    /* ── editors (by reference) ──────────────────────────────────────── */

    function moduleDeps(host, extra) {
      return Object.assign({
        doc: doc,
        context: childContext,
        commands: deps.commands,
        i18n: deps.i18n,
        client: deps.client || (typeof window !== "undefined" ? window.ACPClient : null),
        panel: panelApi(host),
      }, extra || {});
    }

    function panelApi(host) {
      return {
        setState: function (value) { if (host) host.setAttribute("data-acp-module-state", value || "ready"); },
        reportError: function (error) {
          if (!host) return;
          host.setAttribute("data-acp-module-state", "error");
          var p = el(doc, "p", "acp-next-error", (error && error.message) || String(error));
          p.setAttribute("role", "alert");
          host.replaceChildren(p);
        },
        el: host,
        bodyEl: host,
        statusEl: null,
      };
    }

    function disposeSpecial() {
      if (special && special.dispose) special.dispose();
      special = null;
      if (state.ui.specialHost) state.ui.specialHost.replaceChildren();
    }

    function routeGeneral(focus) {
      state.route = "general";
      state.specialOpen = false;
      state.geometry = geometryFor(state.widthBucket, { special: false });
      if (state.ui.specialHost) state.ui.specialHost.hidden = true;
      if (state.ui.generalHost) state.ui.generalHost.hidden = false;
      if (state.ui.backButton) state.ui.backButton.hidden = true;
      if (state.ui.specialNote) state.ui.specialNote.textContent = "";
      disposeSpecial();
      if (general && general.resume) general.resume();
      if (state.ui.root) {
        state.ui.root.setAttribute("data-config-geometry", state.geometry);
        state.ui.root.setAttribute("data-config-route", state.route);
      }
      if (focus && state.ui.generalHost) state.ui.generalHost.focus();
    }

    function routeSpecial(id) {
      if (!SPECIAL[id]) { routeGeneral(); return; }
      state.route = id;
      state.specialOpen = true;
      state.geometry = geometryFor(state.widthBucket, { special: true });
      var moduleId = SPECIAL[id];
      var entry = modules[moduleId];
      if (general && general.suspend) general.suspend();
      if (state.ui.generalHost) state.ui.generalHost.hidden = true;
      if (state.ui.specialHost) state.ui.specialHost.hidden = false;
      if (state.ui.specialHost) state.ui.specialHost.replaceChildren();
      if (state.ui.backButton) state.ui.backButton.hidden = false;
      if (state.ui.specialNote) state.ui.specialNote.textContent = SPECIAL_NOTE[id] || "";
      disposeSpecial();
      if (state.ui.root) {
        state.ui.root.setAttribute("data-config-geometry", state.geometry);
        state.ui.root.setAttribute("data-config-route", state.route);
      }
      if (!entry || typeof entry.factory !== "function") {
        panelApi(state.ui.specialHost).reportError(new Error(t("next.config.error.special", { module: moduleId })));
        return;
      }
      var generation = ++state.generation;
      try {
        special = entry.factory(moduleDeps(state.ui.specialHost));
        Promise.resolve(special.mount(state.ui.specialHost, state.snapshot)).then(function () {
          if (state.disposed || generation !== state.generation) return;
          if (special && special.updateContext) special.updateContext(state.snapshot);
        }).catch(function (error) {
          if (generation === state.generation) panelApi(state.ui.specialHost).reportError(error);
        });
      } catch (error) {
        panelApi(state.ui.specialHost).reportError(error);
      }
    }

    function onChange(id) {
      if (state.disposed) return;
      state.workflow = String(id || "");
      if (SPECIAL[state.workflow]) routeSpecial(state.workflow);
      else routeGeneral();
    }

    function mountEditors() {
      var entry = modules[WIZARD_MODULE];
      if (!entry || typeof entry.factory !== "function") {
        panelApi(state.ui.generalHost).reportError(new Error(t("next.config.error.wizard", { module: WIZARD_MODULE })));
        return;
      }
      try {
        general = entry.factory(moduleDeps(state.ui.generalHost, { onWorkflowChange: onChange }));
        Promise.resolve(general.mount(state.ui.generalHost, state.snapshot)).then(function () {
          if (state.disposed) return;
          if (general && general.updateContext) general.updateContext(state.snapshot);
        }).catch(function (error) {
          if (!state.disposed) panelApi(state.ui.generalHost).reportError(error);
        });
      } catch (error) {
        panelApi(state.ui.generalHost).reportError(error);
      }
    }

    /* ── composed panels (by reference, one read each) ───────────────── */

    var planPanel = null, diagnosticsPanel = null;

    /**
     * The plan-preview panel's report drives this surface, but every step goes
     * through `reduce()` — the state machine has one authority.
     */
    function onPlanReport(report) {
      if (state.disposed || !report) return;
      state.report = report;
      var steps = report.payload ? readPlanSteps(report.payload) : [];
      state.stepsMissing = steps === null;
      state.steps = steps || [];
      if (report.phase === "running") {
        applyEvent({ type: "request-preview" });
      } else if (report.phase === "ready") {
        // A preview the panel itself already marked stale (its input changed) is
        // not a ready preview for this surface either.
        if (!applyableReport(report) && !report.refusal) {
          applyEvent({ type: "invalidate", reason: report.stale && report.stale.reason ? report.stale.reason : "input" });
        } else {
          if (report.refusal) {
            advanceTo("preview-refused");
            state.fingerprint = "";
          } else {
            advanceTo("preview-ready");
            state.fingerprint = report.fingerprint || "";
            state.previewMethodTag = methodTagOf(state.method, state.provider, state.constraints);
            state.failure = null;
          }
        }
      } else if (report.phase === "unavailable" || report.phase === "error") {
        applyEvent({ type: "preview-failed" });
        state.fingerprint = "";
        state.failure = { message: report.failure ? report.failure.message : "" };
      } else if (state.phase !== "ready-preview" && state.phase !== "refused" && state.phase !== "execution-unavailable") {
        applyEvent({ type: "reset" });
      }
      renderAll();
    }

    /** Reach a preview outcome even if the intermediate "running" was skipped. */
    function advanceTo(event) {
      if (state.phase !== "previewing") applyEvent({ type: "request-preview" });
      return applyEvent({ type: event });
    }


    function applyableReport(report) {
      // A preview that the panel already marked stale (its own input changed) is
      // NOT a ready preview for this surface either.
      return !report.stale;
    }

    function mountPanels() {
      var planEntry = modules[PLAN_MODULE];
      if (planEntry && typeof planEntry.factory === "function") {
        try {
          planPanel = planEntry.factory(moduleDeps(state.ui.scienceHost, {
            embedded: true,
            previewSource: deps.previewSource || null,
            catalogSource: deps.catalogSource || null,
            onPreview: onPlanReport,
          }));
          Promise.resolve(planPanel.mount(state.ui.scienceHost, { context: context })).then(function () {
            if (state.disposed) return;
            if (planPanel && planPanel.updateContext) planPanel.updateContext(state.snapshot);
          }).catch(function (error) {
            if (!state.disposed) panelApi(state.ui.scienceHost).reportError(error);
          });
        } catch (error) {
          panelApi(state.ui.scienceHost).reportError(error);
        }
      } else {
        state.stepsMissing = true;
      }
      var diagnosticsEntry = modules[DIAGNOSTICS_MODULE];
      if (diagnosticsEntry && typeof diagnosticsEntry.factory === "function") {
        try {
          diagnosticsPanel = diagnosticsEntry.factory(moduleDeps(state.ui.diagnosticsHost, {
            embedded: true,
            diagnosticsSource: deps.diagnosticsSource || null,
          }));
          Promise.resolve(diagnosticsPanel.mount(state.ui.diagnosticsHost, { context: context })).then(function () {
            if (state.disposed) return;
            if (diagnosticsPanel && diagnosticsPanel.updateContext) diagnosticsPanel.updateContext(state.snapshot);
          }).catch(function (error) {
            if (!state.disposed) panelApi(state.ui.diagnosticsHost).reportError(error);
          });
        } catch (error) {
          panelApi(state.ui.diagnosticsHost).reportError(error);
        }
      }
    }

    /* ── behaviour ── */

    function requestPreview() {
      if (state.disposed || !state.mounted) return Promise.resolve({ ok: false, code: "E_DISPOSED" });
      var result = applyEvent({ type: "request-preview" });
      if (!result.ok) return Promise.resolve({ ok: false, code: "E_STATE", reason: result.reason });
      // An explicit re-compile clears the stale tag: the fingerprint captured
      // from the response belongs to THIS request.
      state.stale = "";
      renderAll();
      if (!planPanel || typeof planPanel.runPreview !== "function") {
        state.phase = "unchecked";
        state.failure = { message: t("next.config.science.panel_missing") };
        renderAll();
        return Promise.resolve({ ok: false, code: "E_PANEL" });
      }
      var token = ++state.token;
      return Promise.resolve(planPanel.runPreview()).then(function (outcome) {
        if (state.disposed || token !== state.token) return { ok: false, code: "E_STALE" };
        return outcome;
      });
    }

    /** A method change MUST invalidate the compiled preview (recompile required). */
    function setMethod(patch) {
      if (!isObject(patch)) return { ok: false, code: "E_INPUT" };
      var next = Object.assign({}, state.method || {}, patch);
      next.provenance = "user"; // an explicit edit is a user confirmation
      state.method = next;
      state.methodTag = methodTagOf(state.method, state.provider, state.constraints);
      return invalidate("method");
    }

    /**
     * A Provider change never drops a user constraint: unsupported constraints
     * are reported and KEPT, and the preview must be recompiled.
     */
    function setProvider(provider) {
      var id = textOf(provider);
      if (!id) return { ok: false, code: "E_INPUT" };
      state.provider = id;
      state.providerProvenance = "user"; // an explicit choice, recorded as such
      state.providerNotice = [];
      var keys = Object.keys(state.constraints);
      var capabilities = deps.providerCapabilities;
      if (!keys.length) {
        // Nothing to lose; still a recompile.
        return invalidate("provider");
      }
      if (!isObject(capabilities) || !Array.isArray(capabilities[id])) {
        state.providerNotice.push({
          kind: "unknown",
          text: t("next.config.science.provider_unknown"),
        });
        return invalidate("provider");
      }
      var supported = capabilities[id];
      var unsupported = keys.filter(function (key) { return supported.indexOf(key) < 0; });
      if (!unsupported.length) {
        state.providerNotice.push({
          kind: "kept",
          text: t("next.config.science.provider_kept", { keys: keys.join(", ") }),
        });
      } else {
        state.providerNotice.push({
          kind: "unsupported",
          text: t("next.config.science.provider_unsupported", { keys: unsupported.join(", ") }),
        });
      }
      return invalidate("provider");
    }

    /** Record a user-confirmed value for one 化学体系 field. */
    function setUserValue(field, value) {
      var key = textOf(field);
      if (!key) return { ok: false, code: "E_INPUT" };
      var text = textOf(value).trim();
      if (!text) {
        delete state.userValues[key];
      } else {
        state.userValues[key] = text;
      }
      renderSystem();
      return invalidate("input");
    }

    function setConstraints(patch) {
      if (!isObject(patch)) return { ok: false, code: "E_INPUT" };
      Object.keys(patch).forEach(function (key) {
        state.constraints[key] = { value: patch[key], provenance: "user" };
      });
      return invalidate("input");
    }

    /** The stale rule: drop the preview, keep the last payload readable. */
    function invalidate(reason) {
      var result = applyEvent({ type: "invalidate", reason: reason });
      if (result.ok) {
        state.phase = "unchecked";
        state.stale = textOf(reason);
        state.executionToken = null;
      }
      renderAll();
      return { ok: result.ok, code: result.ok ? "STALE" : "E_STATE", reason: textOf(reason), phase: state.phase };
    }

    /**
     * 执行预检 attempt. There is no API, so this lands in
     * `execution-unavailable` with the reason and performs no request. From a
     * state that has no preview at all the machine refuses (and says why).
     */
    function attemptExecution() {
      var result = applyEvent({ type: "attempt-execution" });
      renderAll();
      announce(result.ok ? t("next.config.submit.reason_unwired") : t("next.config.submit.reason_none"));
      return {
        ok: false,
        code: result.ok ? "execution-preflight-unwired" : (result.reason || "E_STATE"),
        phase: state.phase,
        degraded: !!result.degraded,
      };
    }

    function isDirty() {
      if (Object.keys(state.userValues).length) return true;
      if (state.method && state.method.provenance === "user") return true;
      if (state.provider) return true;
      return Object.keys(state.constraints).length > 0;
    }

    function draftView() {
      return {
        projectId: state.projectId,
        questionRef: state.questionRef ? Object.assign({}, state.questionRef) : null,
        objectFocus: state.objectFocus ? Object.assign({}, state.objectFocus) : null,
        method: state.method ? Object.assign({}, state.method) : null,
        provider: state.provider,
        constraints: Object.assign({}, state.constraints),
        userValues: Object.assign({}, state.userValues),
        phase: state.phase,
        // The science fingerprint and the execution token are stored apart; the
        // draft carries both verbatim (never one derived from the other).
        fingerprint: state.fingerprint,
        executionToken: state.executionToken,
      };
    }

    function navigationApi() {
      if (deps.navigation) return deps.navigation;
      return typeof window !== "undefined" && window.ACPShell ? window.ACPShell.researchNavigation : null;
    }

    function registerDirty() {
      var nav = navigationApi();
      if (!nav || typeof nav.registerDirtyProvider !== "function") return;
      state.unregisterDirty = nav.registerDirtyProvider({
        id: MODULE_ID,
        dirty: function () { return isDirty(); },
        decide: function () { return "keep-draft"; },
        flush: function (decision) {
          if (decision === "discard") {
            state.userValues = {};
            state.constraints = {};
            state.method = null;
            state.provider = "";
            renderAll();
          }
        },
      });
    }

    /**
     * Close the mode. §13.16.9: the dirty gate is asked FIRST, the draft is
     * KEPT, and the caller returns to the same object (this module never
     * disposes the network or any other surface).
     */
    function close(options) {
      options = options || {};
      var nav = navigationApi();
      var flush = typeof deps.askFlush === "function" ? deps.askFlush
        : (nav && typeof nav.askFlush === "function" ? function (info) { return nav.askFlush(info); } : null);
      var draft = draftView();
      if (flush && options.force !== true) {
        var answer = null;
        try {
          answer = flush({ reason: "close-config", source: MODULE_ID, draft: isDirty() });
        } catch (error) {
          answer = { ok: false, cancelled: true };
        }
        if (answer && answer.cancelled === true) {
          state.closeNotice = t("next.config.dirty.cancelled");
          announce(state.closeNotice);
          renderAll();
          return { ok: false, reason: "dirty-cancelled", draft: draft };
        }
      }
      return {
        ok: true,
        closed: true,
        // What the shell navigates back to: the SAME object, same question.
        returnToken: {
          projectId: state.projectId,
          objectFocus: draft.objectFocus,
          questionRef: draft.questionRef,
        },
        draft: draft,
      };
    }

    /* ── lifecycle ── */

    /**
     * A project switch is gated by the shell FIRST (§13.16.9). Whatever the user
     * chose, the cross-project rule still holds: a value confirmed against one
     * project's object is never applied to another project's object. The draft
     * is KEPT (as an artifact the caller can still save) and every applied value
     * is dropped, so the surface cannot show a stale charge/method as a fact of
     * the new project.
     */
    function dropAppliedValues() {
      state.userValues = {};
      state.constraints = {};
      state.method = null;
      state.methodTag = "";
      state.previewMethodTag = "";
      state.provider = "";
      state.providerProvenance = "";
      state.providerNotice = [];
    }

    function applySnapshot(snapshot) {
      snapshot = snapshot || {};
      // Host delivery and direct subscribers can see the same snapshot. Ignore
      // duplicate/unrelated updates without replacing focused input elements.
      var nextTag = JSON.stringify([snapshot.projectId, snapshot.questionRef, snapshot.objectFocus,
        snapshot.structureRef, snapshot.taskRef, snapshot.editRef]);
      state.snapshot = snapshot;
      if (snapshotTag === nextTag) return false;
      snapshotTag = nextTag;
      var projectId = snapshot.projectId ? String(snapshot.projectId) : "";
      var projectChanged = projectId !== state.projectId;
      state.projectId = projectId;
      var question = isObject(snapshot.questionRef) ? snapshot.questionRef : null;
      var questionTag = question ? [textOf(question.questionId || question.question_id || question.id), textOf(question.revision)].join("@") : "";
      var questionChanged = questionTag !== state.questionTag;
      state.questionTag = questionTag;
      state.questionRef = question;
      state.objectFocus = isObject(snapshot.objectFocus) ? snapshot.objectFocus : null;
      var revisionTag = state.objectFocus ? [textOf(state.objectFocus.id), textOf(state.objectFocus.revision)].join("@") : "";
      var revisionChanged = revisionTag !== state.revisionTag;
      state.revisionTag = revisionTag;
      state.snapshot = snapshot;

      if (projectChanged && (state.report || isDirty())) {
        state.keptDraft = draftView();
        dropAppliedValues();
        invalidate("project");
      } else if (questionChanged && state.phase !== "unchecked") {
        invalidate("revision");
      } else if (revisionChanged && state.phase !== "unchecked") {
        invalidate("revision");
      }
      renderAll();
      return true;
    }

    function updateContext(snapshot) {
      if (state.disposed) return;
      if (!applySnapshot(snapshot)) return;
      if (general && general.updateContext) general.updateContext(state.snapshot);
      if (special && special.updateContext) special.updateContext(state.snapshot);
      if (planPanel && planPanel.updateContext) planPanel.updateContext(state.snapshot);
      if (diagnosticsPanel && diagnosticsPanel.updateContext) diagnosticsPanel.updateContext(state.snapshot);
    }

    function mount(host) {
      if (!host || typeof host.appendChild !== "function") {
        return Promise.reject(new TypeError("config-workspace: mount host missing"));
      }
      if (!doc || typeof doc.createElement !== "function") {
        return Promise.reject(new TypeError("config-workspace: document missing"));
      }
      state.host = host;
      snapshotTag = null;
      state.mounted = true;
      state.disposed = false;
      state.suspended = false;
      applyGeometry();
      buildDom();
      observeGeometry();
      registerDirty();
      if (context && typeof context.getSnapshot === "function") applySnapshot(context.getSnapshot());
      if (context && typeof context.subscribe === "function") {
        var unsubscribe = context.subscribe(function (snapshot) {
          if (state.disposed) return;
          if (!applySnapshot(snapshot)) return;
          if (general && general.updateContext) general.updateContext(snapshot);
          if (special && special.updateContext) special.updateContext(snapshot);
          if (planPanel && planPanel.updateContext) planPanel.updateContext(snapshot);
          if (diagnosticsPanel && diagnosticsPanel.updateContext) diagnosticsPanel.updateContext(snapshot);
        });
        if (typeof unsubscribe === "function") cleanup.push(unsubscribe);
      }
      mountEditors();
      mountPanels();
      renderAll();
      var langHandler = function () { if (!state.disposed) renderAll(); };
      if (doc.addEventListener) on(doc, "acp:langchange", langHandler);
      return Promise.resolve();
    }

    function suspend() {
      state.suspended = true;
      // Suspend the children, never dispose them: the draft and the parameters
      // must survive a mode switch.
      if (state.route === "general" && general && general.suspend) general.suspend();
      else if (special && special.suspend) special.suspend();
    }

    function resume() {
      if (state.disposed) return;
      state.suspended = false;
      if (state.route === "general" && general && general.resume) general.resume();
      else if (special && special.resume) special.resume();
      if (pendingRender) renderAll();
    }

    function dispose() {
      if (state.disposed) return;
      state.disposed = true;
      state.mounted = false;
      state.generation += 1;
      state.token += 1;
      if (state.resizeObserver) {
        try { state.resizeObserver.disconnect(); } catch (error) { /* gone */ }
        state.resizeObserver = null;
      }
      cleanup.splice(0).forEach(function (fn) {
        try { fn(); } catch (error) { /* listener already gone */ }
      });
      if (typeof state.unregisterDirty === "function") {
        try { state.unregisterDirty(); } catch (error) { /* provider already gone */ }
        state.unregisterDirty = null;
      }
      if (general && general.dispose) general.dispose();
      general = null;
      disposeSpecial();
      if (planPanel && planPanel.dispose) planPanel.dispose();
      planPanel = null;
      if (diagnosticsPanel && diagnosticsPanel.dispose) diagnosticsPanel.dispose();
      diagnosticsPanel = null;
      // This module owns NO other surface: the network / viewer are not touched.
      if (state.host) state.host.replaceChildren();
      state.ui = {};
      state.root = null;
      state.host = null;
    }

    function loadStructure(ref) {
      routeGeneral();
      if (general && typeof general.loadStructure === "function") return general.loadStructure(ref);
      return { ok: false };
    }

    function openJobEdit() {
      if (state.route !== "edit") routeSpecial("edit");
    }

    function model() {
      return {
        phase: state.phase,
        stale: state.stale,
        fingerprint: state.fingerprint,
        executionToken: state.executionToken,
        method: state.method ? Object.assign({}, state.method) : null,
        methodTag: state.methodTag,
        previewMethodTag: state.previewMethodTag,
        provider: state.provider,
        providerNotice: state.providerNotice.slice(),
        constraints: Object.assign({}, state.constraints),
        userValues: Object.assign({}, state.userValues),
        steps: (state.steps || []).slice(),
        geometry: state.geometry,
        widthBucket: state.widthBucket,
        route: state.route,
        dirty: isDirty(),
        keptDraft: state.keptDraft,
        blockers: submitAffordance({ phase: state.phase, stale: state.stale }, {
          executionAvailable: EXECUTION_PREFLIGHT.available,
        }).blockers,
      };
    }

    return {
      mount: mount,
      loadStructure: loadStructure,
      openJobEdit: openJobEdit,
      updateContext: updateContext,
      suspend: suspend,
      resume: resume,
      dispose: dispose,
      // UI-06a surface API
      requestPreview: requestPreview,
      setMethod: setMethod,
      setProvider: setProvider,
      setUserValue: setUserValue,
      setConstraints: setConstraints,
      attemptExecution: attemptExecution,
      close: close,
      model: model,
      refresh: renderAll,
      _internals: { SPECIAL: SPECIAL, WIDTH_BUCKETS: WIDTH_BUCKETS },
    };
  }

  window.ACPNextConfigWorkspace = {
    MODULE_ID: MODULE_ID,
    DESCRIPTOR: DESCRIPTOR,
    STATES: STATES.slice(),
    STATE_LABEL_KEYS: STATE_LABEL_KEYS,
    REGIONS: REGIONS.slice(),
    REGION_ORDER: REGION_ORDER.slice(),
    AUTHORITY_REGIONS: AUTHORITY_REGIONS.slice(),
    PROVENANCE_ORDER: PROVENANCE_ORDER.slice(),
    EXECUTION_PREFLIGHT: EXECUTION_PREFLIGHT,
    SPECIAL: SPECIAL,
    widthBucketFor: widthBucketFor,
    geometryFor: geometryFor,
    readKnown: readKnown,
    resolveField: resolveField,
    readChemicalSystem: readChemicalSystem,
    readQuestion: readQuestion,
    readPlanSteps: readPlanSteps,
    readIr: readIr,
    methodTagOf: methodTagOf,
    reduce: reduce,
    submitAffordance: submitAffordance,
  };

  window.ACPNextModules = window.ACPNextModules || {};
  window.ACPNextModules[MODULE_ID] = {
    descriptor: DESCRIPTOR,
    factory: createWorkspace,
    _internals: { SPECIAL: SPECIAL, STATES: STATES.slice(), REGION_ORDER: REGION_ORDER.slice() },
  };
})();

