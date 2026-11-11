/* ACP 2.0 module test — config-workspace MODE (ACP3 A-PR9 / UI-06a, §13.16.8).
 *
 * Pinned behaviours (the slice's whole point):
 *   1. SIX authority regions render, each with an explicit authority, and the
 *      执行预检 region says 未接入 — it is never filled from the science preview;
 *   2. 推荐研究步骤 come from the compile-preview `plan` (two different plans →
 *      two different lists) and nothing hardcodes OPT→FREQ;
 *   3. the four capability states stay separate, and refusal / lowering gaps are
 *      first-class states of the composed preview;
 *   4. provenance: an explicit user value wins over IR/preset, an explicit IR
 *      Unknown is never replaced by a preset or by the parse defaults 0/1, and a
 *      method change marks the preview stale with the reason;
 *   5. the state machine reaches every named state, `ready-preview` never looks
 *      like `ready-submit`, and a stale fingerprint blocks the submit
 *      affordance from looking enabled;
 *   6. 提交计算 is DISABLED with the exact reason, performs no request and no
 *      navigation, and no queue/budget/price/job_id field appears anywhere on
 *      the surface;
 *   7. drawer geometry: 480px role-driven, full width when compact, and opening
 *      the mode disposes nothing (the network keeps running).
 */
"use strict";

const fs = require("fs");
const path = require("path");

module.exports.register = async function (h) {
  const { test, assert, assertEq, loadScript, makeSandbox } = h;

  const CONFIG_PATH = "js/modules/config-workspace/module.js";
  const PLAN_PATH = "js/modules/plan-preview/module.js";
  const DIAG_PATH = "js/modules/chemistry-diagnostics/module.js";
  const MODULE_FILE = path.resolve(__dirname, "..", "modules", "config-workspace", "module.js");
  const CSS_FILE = path.resolve(__dirname, "..", "..", "css", "modules", "config-workspace.css");
  const SCHEMA = "acp3.chemistry.plan-preview.v1";

  const flush = async (n = 14) => {
    for (let i = 0; i < n; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    for (let i = 0; i < 4; i++) await Promise.resolve();
  };

  /** Strip JS comments so a source guard never trips on documentation prose. */
  function codeOf(source) {
    return source
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1 ");
  }

  /* ── DOM harness (same shape the other panel tests use) ──────────────── */

  function makeDom() {
    const docListeners = new Map();
    function makeEl(tag) {
      const listeners = new Map();
      const node = {
        tagName: String(tag).toUpperCase(),
        children: [], parentNode: null, className: "", textContent: "", innerHTML: "",
        hidden: false, disabled: false, type: "", title: "", value: "", attrs: {}, listeners,
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
        removeAttribute(k) { delete this.attrs[k]; },
        appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
        replaceChildren(...nodes) {
          this.children.forEach((c) => { c.parentNode = null; });
          this.children = nodes.slice();
          nodes.forEach((n) => { n.parentNode = this; });
        },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
          if (listeners.has(type)) listeners.get(type).delete(fn);
        },
        fire(type, ev) {
          const set = listeners.get(type);
          if (set) [...set].forEach((fn) => fn(Object.assign({ type, target: node }, ev || {})));
        },
        focus() { this.focused = true; },
      };
      return node;
    }
    const document = {
      createElement: makeEl,
      addEventListener(type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        if (docListeners.has(type)) docListeners.get(type).delete(fn);
      },
      documentElement: makeEl("html"),
      listenerCount() {
        let total = 0;
        docListeners.forEach((set) => { total += set.size; });
        return total;
      },
    };
    return { document };
  }

  function walk(node, out = []) {
    (node.children || []).forEach((child) => { out.push(child); walk(child, out); });
    return out;
  }

  function text(node) {
    let out = node.textContent || "";
    (node.children || []).forEach((child) => { out += text(child); });
    return out;
  }

  function attrText(root) {
    return walk(root).map((n) => Object.keys(n.attrs || {}).map((k) => k + "=" + n.attrs[k]).join(" "))
      .join(" ");
  }

  function buttons(root) {
    return walk(root).filter((n) => n.tagName === "BUTTON");
  }

  function withAttr(root, attr, value) {
    return walk(root).filter((n) => {
      if (!n.getAttribute) return false;
      const actual = n.getAttribute(attr);
      if (actual === null) return false;
      return value === undefined ? true : actual === value;
    });
  }

  function region(root, id) {
    const found = withAttr(root, "data-config-region", id);
    return found[0] || null;
  }

  function makeContext(snapshot) {
    const subs = [];
    let current = Object.assign({
      projectId: "proj-a", structureRef: null, taskRef: null, objectFocus: null, questionRef: null, revision: 0,
    }, snapshot || {});
    return {
      getSnapshot: () => current,
      subscribe(fn) {
        subs.push(fn);
        return () => { const index = subs.indexOf(fn); if (index >= 0) subs.splice(index, 1); };
      },
      setFocus(patch) { current = Object.assign({}, current, patch); return current; },
      push(next) {
        current = Object.assign({}, current, next, { revision: current.revision + 1 });
        subs.forEach((fn) => fn(current));
      },
      count: () => subs.length,
    };
  }

  /* ── wire fixtures ───────────────────────────────────────────────────── */

  const IR_UNKNOWN = {
    kind: "molecular",
    payload: {
      schema_version: 1,
      revision: 2,
      source: {
        artifact_id: "asset-2",
        digest: "b".repeat(64),
        relative_path: "imports/asset-2.xyz",
        index_map: [{ atom_uid: "a1", source_index: 0 }],
      },
      // Explicit Unknown sentinels: they must survive as 未知（reason）.
      charge: { unknown_reason: "not_specified" },
      multiplicity: { unknown_reason: "not_specified" },
      atoms: [{ atom_uid: "a1", element: "C", formal_charge: { unknown_reason: "not_specified" } }],
      bonds: [],
      stereo: { status: "unknown", centers: [], double_bonds: [] },
    },
  };

  const IR_CHARGE_KNOWN = {
    kind: "molecular",
    payload: {
      schema_version: 1,
      revision: 3,
      source: { digest: "c".repeat(64), relative_path: "imports/asset-3.xyz" },
      charge: 0,
      multiplicity: { unknown_reason: "not_specified" },
      bonds: [],
    },
  };

  function sourceRef(options) {
    options = options || {};
    return {
      source: "structure-import",
      kind: "inline-xyz",
      text: "2\nH2\nH 0 0 0\nH 0 0 0.74",
      content: "CCO",
      format: "auto",
      filename: "",
      // The parse defaults live here (asset.charge = 0) and must NEVER be read
      // as a confirmed value when the IR says unknown.
      asset: { formula: "C2H6O", atom_count: 9, charge: 0, multiplicity: 1 },
      ir: options.ir === undefined ? IR_UNKNOWN : options.ir,
    };
  }

  const QUESTION = {
    questionId: "q-1",
    revision: 2,
    statement: "该反应的决速步是否为氢转移？",
    claimVersion: 4,
    evidence_requirement: ["优化后的过渡态几何", "相关虚频与 IRC 连通性"],
    reason: "服务端记录：需要驻点能量与频率才能判定该 claim。",
  };

  const OBJECT_FOCUS = { kind: "transition_state", id: "ts-9", revision: 3 };

  function previewPayload(options) {
    options = options || {};
    return {
      schema: SCHEMA,
      preview_only: true,
      ir_ref: { kind: "molecular_ir", ir_digest: "sha256:" + "c".repeat(64), revision: 4 },
      compiler_version: options.compiler || "cccp-chemc-0.1.0",
      rulepack: { rule_id: "chem.rulepack.molecular", version: "1.2.0" },
      plan_id: "sha256:" + "d".repeat(64),
      plan: {
        steps: options.steps || [
          {
            step_id: "step-1",
            intent: "确认分子几何",
            capability_id: "geom.optimize",
            depends_on: [],
            required_evidence: ["optimized_geometry"],
            diagnostic_only: false,
          },
          {
            step_id: "step-2",
            intent: "计算谐振频率",
            capability_id: "geom.frequency",
            depends_on: ["step-1"],
            diagnostic_only: false,
          },
        ],
      },
      diagnostics: [{ code: "chem.ir.stereo_center_unknown", severity: "warning" }],
      capability_view: [
        {
          capability_id: "geom.optimize", selectable: true, blocked_state: null,
          installed: true, enabled: true, runtime_available: true, scientifically_supported: true,
        },
        {
          capability_id: "geom.frequency", selectable: false, blocked_state: "capability_disabled",
          installed: true, enabled: false, runtime_available: false, scientifically_supported: null,
        },
      ],
      catalog: { snapshot_digest: "sha256:" + "e".repeat(64), source: "builtin-default", freshness: "unknown" },
      lowering: { ok: true, recipe: "recipe-abc", step_map: { "step-1": "opt" }, recipe_validation: { ok: true } },
      refusal: null,
      preview_fingerprint: options.fingerprint || "sha256:" + "f".repeat(64),
    };
  }

  const PLAN_A = previewPayload();
  const PLAN_B = previewPayload({
    fingerprint: "sha256:" + "3".repeat(64),
    steps: [
      { step_id: "ts-1", intent: "定位过渡态", capability_id: "ts.search", depends_on: [], diagnostic_only: false },
      { step_id: "ts-2", intent: "沿反应坐标做 IRC", capability_id: "irc.follow", depends_on: ["ts-1"], diagnostic_only: true },
    ],
  });
  const REFUSED = Object.assign(previewPayload(), {
    plan: null,
    lowering: null,
    refusal: {
      code: "chem.plan.refused.unsupported_route",
      message: "该研究类型不在当前规则包支持范围内。",
      where: "research.question.kind",
      context: { research_kind: "selectivity" },
    },
    preview_fingerprint: "sha256:" + "1".repeat(64),
  });
  const GAPS = Object.assign(previewPayload(), {
    lowering: {
      ok: false,
      gaps: [{ step_id: "step-2", capability_id: "geom.frequency", reason: "capability_disabled" }],
    },
    preview_fingerprint: "sha256:" + "4".repeat(64),
  });

  /* ── harness ─────────────────────────────────────────────────────────── */

  function load() {
    const dom = makeDom();
    const sandbox = makeSandbox({
      document: dom.document,
      setTimeout: (fn) => { fn(); return 1; },
      clearTimeout: () => {},
      navigator: {},
    });
    loadScript(PLAN_PATH, sandbox);
    loadScript(DIAG_PATH, sandbox);
    loadScript(CONFIG_PATH, sandbox);
    return { sandbox, dom };
  }

  /**
   * Mount the configuration mode with the REAL plan-preview and
   * chemistry-diagnostics panels composed inside it (that composition is the
   * slice under test), plus a stubbed task-wizard — its own suite owns it.
   */
  function mountConfig(sandbox, dom, options) {
    options = options || {};
    const calls = [];
    const diagnosticsCalls = [];
    const wizardMounts = [];
    const wizardDisposes = [];
    const specialMounts = [];
    const networkDisposes = [];
    let onWorkflowChange = null;
    const previewSource = {
      compilePreview(params) {
        calls.push(params);
        const payload = typeof options.payload === "function"
          ? options.payload(params, calls.length)
          : (options.payload || PLAN_A);
        return Promise.resolve({
          available: true, status: 200, route: "/chemistry/compile-preview", reason: null, payload: payload,
        });
      },
    };
    const catalogSource = {
      readCatalog(params) {
        calls.push({ catalog: true, params });
        return Promise.resolve({
          available: false, status: 404, route: "/chemistry/catalog", reason: "route_absent", payload: null,
        });
      },
    };
    const diagnosticsSource = {
      runDiagnostics(params) {
        diagnosticsCalls.push(params);
        return Promise.resolve({
          available: false, status: 404, route: "/chemistry/diagnostics", reason: "route_absent", payload: null,
        });
      },
    };
    const ctx = options.context || makeContext({
      structureRef: sourceRef(options.ref || {}),
      questionRef: options.question === undefined ? QUESTION : options.question,
      objectFocus: options.objectFocus === undefined ? OBJECT_FOCUS : options.objectFocus,
    });
    const modules = Object.assign({}, sandbox.ACPNextModules, {
      "task-wizard": {
        descriptor: { id: "task-wizard", interfaceVersion: 1, version: "0.1.0" },
        factory: (wizardDeps) => {
          onWorkflowChange = wizardDeps.onWorkflowChange;
          return {
            mount() { wizardMounts.push("wizard"); return Promise.resolve(); },
            updateContext() {}, suspend() {}, resume() {},
            dispose() { wizardDisposes.push("wizard"); },
            loadStructure() { return { ok: true }; },
          };
        },
      },
      // The dedicated editors are reused by reference, never copied.
      "s2-scan": {
        descriptor: { id: "s2-scan", interfaceVersion: 1, version: "0.1.0" },
        factory: () => ({
          mount() { specialMounts.push("s2-scan"); return Promise.resolve(); },
          updateContext() {}, suspend() {}, resume() {},
          dispose() { specialMounts.push("s2-scan:disposed"); },
        }),
      },
      // A live network module: opening the configuration must never dispose it.
      "reaction-network": {
        descriptor: { id: "reaction-network", interfaceVersion: 1, version: "0.1.0" },
        factory: () => ({
          mount() {}, updateContext() {}, suspend() {}, resume() {},
          dispose() { networkDisposes.push("network"); },
        }),
      },
    });
    const instance = sandbox.ACPNextModules["config-workspace"].factory({
      doc: dom.document,
      modules,
      context: ctx,
      commands: {},
      client: {},
      previewSource,
      catalogSource,
      diagnosticsSource,
      navigation: options.navigation || null,
      presetValues: options.presetValues || null,
      policyValues: options.policyValues || null,
      providerCapabilities: options.providerCapabilities || null,
      askFlush: options.askFlush || null,
    });
    const host = dom.document.createElement("div");
    if (options.width) host.clientWidth = options.width;
    return Promise.resolve(instance.mount(host)).then(() => ({
      instance, host, ctx, calls, diagnosticsCalls, wizardMounts, wizardDisposes, networkDisposes,
      specialMounts, root: host.children[0],
      workflowChange: (id) => onWorkflowChange && onWorkflowChange(id),
    }));
  }

  async function runPreview(panel) {
    const primary = buttons(panel.root).find((b) => b.getAttribute("data-config-action") === "preview");
    assert(!!primary, "the primary preview control exists");
    primary.fire("click");
    await flush();
    return panel.root;
  }

  /* ── 1. six regions with explicit authority ──────────────────────────── */

  await test("config-workspace: the SIX authority regions render, plus the reuse host", async function () {
    const { sandbox, dom } = load();
    const panel = await mountConfig(sandbox, dom);
    await flush();
    const root = panel.root;

    assertEq(sandbox.ACPNextConfigWorkspace.AUTHORITY_REGIONS,
      ["question", "steps", "system", "science", "preflight", "actions"],
      "exactly the six authority regions of the spec table");

    const regions = withAttr(root, "data-config-region");
    assertEq(regions.map((node) => node.getAttribute("data-config-region")),
      ["question", "steps", "system", "editor", "science", "preflight", "actions"],
      "reading order: six regions, with the reuse host between 化学体系 and 科学预览");

    const authority = {};
    regions.forEach((node) => {
      authority[node.getAttribute("data-config-region")] = node.getAttribute("data-config-authority");
    });
    assertEq(authority, {
      question: "question", // Chemical IR / Question / backend evidence requirement
      steps: "plan",        // the compile-preview plan
      system: "ir",         // the confirmed Chemical IR
      editor: "reuse",      // the existing editors, by reference
      science: "preview",   // compile-preview, read-only
      preflight: "unwired", // the execution-preflight API (absent)
      actions: "local",     // this surface's own controls
    });

    const editorRegion = region(root, "editor");
    assertEq(editorRegion.getAttribute("data-config-region-role"), "host",
      "the editor is a host, not a seventh region");
    assertEq(regions.filter((node) => node.getAttribute("data-config-region-role") === "authority").length, 6);

    // 执行预检 says 未接入 and carries none of the science preview's values.
    const preflight = region(root, "preflight");
    assertEq(preflight.getAttribute("data-config-preflight"), "unwired");
    assertEq(withAttr(preflight, "data-config-preflight-state", "unwired").length, 1);
    assert(text(preflight).indexOf("未接入") !== -1, "the region says 未接入");
    assert(text(preflight).indexOf("执行预检接口未接入") !== -1, "and repeats the reason");
    const unwiredValues = withAttr(preflight, "data-config-unwired-value");
    assertEq(unwiredValues.length, 3, "target resource / limits / expiry are all 未接入");
    unwiredValues.forEach((node) => assertEq(node.textContent, "未接入"));

    // Every region prints its own authority sentence — the point of the slice.
    regions.forEach((node) => {
      const note = withAttr(node, "data-config-authority-note")[0];
      assert(!!note && text(note).length > 0, node.getAttribute("data-config-region") + " states its authority");
    });

    // The wizard is mounted BY REFERENCE inside the host, exactly once.
    assertEq(panel.wizardMounts, ["wizard"]);
    assertEq(withAttr(editorRegion, "data-config-host", "task-wizard").length, 1,
      "the existing wizard owns the host");
    panel.instance.dispose();
  });

  /* ── 2. recommended steps come from the plan ─────────────────────────── */

  await test("config-workspace: 推荐研究步骤 come from the plan — two plans, two lists, no OPT→FREQ", async function () {
    const first = load();
    const a = await mountConfig(first.sandbox, first.dom, { payload: PLAN_A });
    await runPreview(a);
    const stepsA = region(a.root, "steps");
    assertEq(stepsA.getAttribute("data-config-steps-source"), "plan");
    assertEq(stepsA.getAttribute("data-config-steps-count"), "2");
    assertEq(withAttr(stepsA, "data-config-step").map((node) => node.getAttribute("data-config-step")),
      ["step-1", "step-2"]);
    assert(text(stepsA).indexOf("确认分子几何") !== -1);
    assert(text(stepsA).indexOf("计算谐振频率") !== -1);
    assert(text(stepsA).indexOf("geom.optimize") !== -1, "the capability comes from the plan too");

    const second = load();
    const b = await mountConfig(second.sandbox, second.dom, { payload: PLAN_B });
    await runPreview(b);
    const stepsB = region(b.root, "steps");
    assertEq(withAttr(stepsB, "data-config-step").map((node) => node.getAttribute("data-config-step")),
      ["ts-1", "ts-2"], "a different plan is a different list");
    const listB = text(withAttr(stepsB, "data-config-step")[0]) ;
    assert(listB.indexOf("定位过渡态") !== -1);
    const listText = withAttr(stepsB, "data-config-step").map((node) => text(node)).join(" ");
    assert(listText.indexOf("沿反应坐标做 IRC") !== -1);
    assert(listText.indexOf("确认分子几何") === -1, "nothing is carried over from the other plan");
    assert(listText.indexOf("FREQ") === -1 && listText.indexOf("OPT") === -1,
      "plan B contains neither word, so no step list invents one");
    assert(listText.indexOf("仅诊断") !== -1, "the diagnostic_only flag is printed from the payload");

    assertEq(withAttr(stepsB, "data-config-step-index").map((node) => node.getAttribute("data-config-step-index")),
      ["0", "1"], "step order follows the payload");

    // The step reader is the plan-preview module's own, by reference — the
    // assembler keeps no step vocabulary of its own.
    const source = codeOf(fs.readFileSync(MODULE_FILE, "utf8"));
    assert(source.indexOf("ACPNextPlanPreview") !== -1, "the assembler reads steps through plan-preview");
    assert(source.indexOf(".readSteps(") !== -1, "and calls its reader instead of copying it");
    ["\"opt\"", "'opt'", "\"freq\"", "'freq'"].forEach((token) => {
      assert(source.indexOf(token) === -1, token + " must not be a literal in the assembler");
    });
    a.instance.dispose();
    b.instance.dispose();
  });

  /* ── 3. science preview: four states, refusal, gaps ──────────────────── */

  await test("config-workspace: the science region keeps the four states apart; refusal and gaps are states", async function () {
    const loaded = load();
    const panel = await mountConfig(loaded.sandbox, loaded.dom, { payload: PLAN_A });
    await runPreview(panel);
    const science = region(panel.root, "science");

    // The composed plan-preview panel lives INSIDE the region (one assembler).
    const planPanel = withAttr(science, "data-module", "plan-preview")[0];
    assert(!!planPanel, "the science region hosts the real plan-preview panel");
    assertEq(planPanel.getAttribute("data-plan-embedded"), "true");

    // Four separate cells per capability — never collapsed into one dot.
    const cells = withAttr(science, "data-plan-state");
    assertEq(cells.length, 8, "two capabilities x four states");
    assertEq([...new Set(cells.map((node) => node.getAttribute("data-plan-state")))].sort(),
      ["enabled", "installed", "runtime_available", "scientifically_supported"]);
    const stateValues = new Set(cells.map((node) => node.getAttribute("data-plan-state-value")));
    assert(stateValues.has("true") && stateValues.has("false") && stateValues.has("unknown"),
      "yes / no / unknown are three different answers");
    cells.forEach((cell) => assert(text(cell).length > 0, "each state cell prints its own word"));

    assert(text(science).indexOf("1.2.0") !== -1, "rulepack version shown");
    assert(text(science).indexOf("cccp-chemc-0.1.0") !== -1, "compiler version shown");
    assertEq(withAttr(science, "data-config-fingerprint", PLAN_A.preview_fingerprint).length, 1,
      "the science fingerprint is printed verbatim");

    // read-only: no queue / budget / price / job id anywhere on this surface.
    const surface = text(panel.root) + " " + attrText(panel.root);
    ["queue", "budget", "price", "job_id"].forEach((token) => {
      assert(!new RegExp(token, "i").test(surface), token + " must not appear on the configuration surface");
    });
    panel.instance.dispose();

    // A refusal is its own state, above the plan.
    const refusedLoad = load();
    const refused = await mountConfig(refusedLoad.sandbox, refusedLoad.dom, { payload: REFUSED });
    await runPreview(refused);
    assertEq(refused.root.getAttribute("data-config-phase"), "refused");
    const refusedScience = region(refused.root, "science");
    assertEq(withAttr(refusedScience, "data-plan-refusal", "chem.plan.refused.unsupported_route").length, 1);
    assert(text(refused.root).indexOf("本次预览被拒绝") !== -1, "the status line never reads as success");
    refused.instance.dispose();

    // Lowering gaps are first-class too: a preview exists, execution does not.
    const gapLoad = load();
    const gaps = await mountConfig(gapLoad.sandbox, gapLoad.dom, { payload: GAPS });
    await runPreview(gaps);
    const gapsBlock = withAttr(region(gaps.root, "science"), "data-plan-gaps", "true")[0];
    assert(!!gapsBlock, "gaps are their own alert block");
    assertEq(gapsBlock.getAttribute("role"), "alert");
    assert(text(gapsBlock).indexOf("capability_disabled") !== -1, "the gap detail is printed verbatim");
    gaps.instance.dispose();
  });

  /* ── 4. provenance ───────────────────────────────────────────────────── */

  await test("config-workspace: provenance — a user value wins, an Unknown never becomes 0 or 1", async function () {
    const { sandbox, dom } = load();
    // Preset/policy values are LOWER authority than the IR, and never fill an
    // explicit Unknown.
    const panel = await mountConfig(sandbox, dom, {
      ref: { ir: IR_CHARGE_KNOWN },
      presetValues: { charge: 2, multiplicity: 2 },
      policyValues: { multiplicity: 1 },
    });
    await flush();
    const system = region(panel.root, "system");
    assertEq(system.getAttribute("data-config-ir"), "present");

    const charge = withAttr(system, "data-config-field", "charge")[0];
    assertEq(charge.getAttribute("data-config-field-prov"), "ir", "the IR value beats the preset");
    assertEq(charge.getAttribute("data-config-field-state"), "value");
    assertEq(withAttr(charge, "data-config-value", "known")[0].textContent, "0");

    // Explicit Unknown + preset + policy present → still unknown, with reason.
    const multiplicity = withAttr(system, "data-config-field", "multiplicity")[0];
    assertEq(multiplicity.getAttribute("data-config-field-state"), "unknown",
      "an explicit Unknown stays unknown");
    assertEq(multiplicity.getAttribute("data-config-field-prov"), "ir");
    assertEq(withAttr(multiplicity, "data-config-value", "unknown")[0].textContent, "未知（not_specified）",
      "未知（reason） keeps the server's reason; the preset never fills it");
    assertEq(withAttr(multiplicity, "data-config-value", "known").length, 0, "0/1 never appears as a value");
    // The fill affordance: a missing/unknown item is locatable AND fillable.
    assertEq(withAttr(multiplicity, "data-config-input", "multiplicity").length, 1);
    assertEq(withAttr(multiplicity, "data-config-fill", "multiplicity").length, 1);

    // A user value wins, and is labelled 用户确认.
    panel.instance.setUserValue("multiplicity", "2");
    await flush();
    const after = withAttr(region(panel.root, "system"), "data-config-field", "multiplicity")[0];
    assertEq(after.getAttribute("data-config-field-prov"), "user",
      "an explicit user value wins over IR/preset");
    assertEq(after.getAttribute("data-config-field-state"), "value");
    assertEq(withAttr(after, "data-config-value", "known")[0].textContent, "2");
    assert(text(after).indexOf("用户确认") !== -1);

    // The structure row is an IR fact with its own provenance.
    const structure = withAttr(region(panel.root, "system"), "data-config-field", "structure")[0];
    assertEq(structure.getAttribute("data-config-field-prov"), "ir");
    assert(text(structure).indexOf("C2H6O") !== -1);
    panel.instance.dispose();

    // No IR at all → 未就绪, and the structure still shows what was imported.
    const noIr = load();
    const blocked = await mountConfig(noIr.sandbox, noIr.dom, { ref: { ir: null } });
    await flush();
    const blockedSystem = region(blocked.root, "system");
    assertEq(blockedSystem.getAttribute("data-config-ir"), "missing");
    assert(text(blockedSystem).indexOf("未就绪") !== -1);
    blocked.instance.dispose();
  });

  await test("config-workspace: a method change marks the preview stale; a Provider change keeps constraints", async function () {
    const { sandbox, dom } = load();
    const panel = await mountConfig(sandbox, dom, { payload: PLAN_A });
    await runPreview(panel);
    assertEq(panel.root.getAttribute("data-config-phase"), "ready-preview");
    assertEq(panel.instance.model().fingerprint, PLAN_A.preview_fingerprint);

    const stale = panel.instance.setMethod({ functional: "wB97X-D4", basis: "def2-TZVPPD" });
    await flush();
    assertEq(stale.ok, true);
    assertEq(panel.root.getAttribute("data-config-stale"), "method", "the stale reason is explicit");
    assertEq(panel.root.getAttribute("data-config-phase"), "unchecked", "the preview must be recompiled");
    const notice = withAttr(region(panel.root, "science"), "data-config-stale-notice", "method")[0];
    assert(!!notice, "the science region explains the staleness");
    assert(text(notice).indexOf("方法已修改") !== -1);
    assert(panel.instance.model().blockers.map((item) => item.code).indexOf("stale") >= 0,
      "the stale preview is one of the submit blockers");
    assertEq(withAttr(region(panel.root, "science"), "data-config-method", "user").length, 1,
      "the method row records 用户确认");

    // Provider change: constraints are reported, never dropped.
    panel.instance.setConstraints({ solvent_model: "cpcm" });
    const changed = panel.instance.setProvider("xtb");
    await flush();
    assertEq(changed.ok, true);
    assertEq(panel.instance.model().provider, "xtb");
    assertEq(panel.instance.model().constraints, { solvent_model: { value: "cpcm", provenance: "user" } },
      "the user constraint survives the provider change");
    const noticeList = withAttr(region(panel.root, "science"), "data-config-provider-notice", "true")[0];
    assert(!!noticeList, "the provider change is reported");
    assert(text(noticeList).indexOf("Provider 能力未知") !== -1,
      "without a capability map it says so instead of guessing");
    assertEq(panel.root.getAttribute("data-config-stale"), "provider");

    // With a capability map, an unsupported constraint is named and kept.
    const mapped = load();
    const panelB = await mountConfig(mapped.sandbox, mapped.dom, {
      payload: PLAN_A,
      providerCapabilities: { orca: ["solvent_model"], xtb: [] },
    });
    await runPreview(panelB);
    panelB.instance.setConstraints({ solvent_model: "cpcm" });
    panelB.instance.setProvider("xtb");
    await flush();
    const unsupported = withAttr(region(panelB.root, "science"), "data-config-provider-notice", "true")[0];
    assert(text(unsupported).indexOf("solvent_model") !== -1, "the unsupported constraint is named");
    assertEq(panelB.instance.model().constraints.solvent_model.value, "cpcm", "and it is not deleted");
    panel.instance.dispose();
    panelB.instance.dispose();
  });

  /* ── 5. state machine ────────────────────────────────────────────────── */

  await test("config-workspace: every named state is reachable; ready-preview is not ready-submit", async function () {
    const { sandbox } = load();
    const master = sandbox.ACPNextConfigWorkspace;
    assertEq(master.STATES, [
      "unchecked", "previewing", "refused", "ready-preview", "execution-unavailable",
      "preflighting", "ready-submit", "submitting", "accepted", "unknown-outcome",
    ]);

    // The full legal walk with the execution seat available (what UI-06b wires).
    const ctx = { executionAvailable: true };
    let model = { phase: "unchecked" };
    const step = (type, expected) => {
      const result = master.reduce(model, { type }, ctx);
      assertEq(result.ok, true, type + " must be legal from " + model.phase);
      assertEq(result.phase, expected, type);
      model = { phase: result.phase };
    };
    step("request-preview", "previewing");
    step("preview-ready", "ready-preview");
    step("attempt-execution", "preflighting");
    step("preflight-ready", "ready-submit");
    step("request-submit", "submitting");
    step("submit-accepted", "accepted");

    // unknown-outcome is the lost-response branch of the same submit.
    const submitting = master.reduce({ phase: "ready-submit" }, { type: "request-submit" }, ctx);
    assertEq(submitting.phase, "submitting");
    assertEq(master.reduce(submitting, { type: "submit-unknown" }, ctx).phase, "unknown-outcome");

    // refused is its own branch off previewing.
    assertEq(master.reduce({ phase: "previewing" }, { type: "preview-refused" }, ctx).phase, "refused");

    // execution-unavailable is what the SHIPPED build reaches: no preflight API.
    const shipped = { executionAvailable: false };
    const degraded = master.reduce({ phase: "ready-preview" }, { type: "attempt-execution" }, shipped);
    assertEq(degraded.ok, true);
    assertEq(degraded.phase, "execution-unavailable");
    assertEq(degraded.reason, "execution-preflight-unwired");
    assertEq(degraded.degraded, true);
    // ...and it can never reach ready-submit / submitting without the seat.
    assertEq(master.reduce({ phase: "preflighting" }, { type: "preflight-ready" }, shipped).phase,
      "execution-unavailable");
    assertEq(master.reduce({ phase: "ready-submit" }, { type: "request-submit" }, shipped).ok, false);
    assertEq(master.reduce({ phase: "unchecked" }, { type: "request-submit" }, ctx).ok, false,
      "no skipping the machine");

    // Invalidation drops to unchecked with the reason; an in-flight submit stays.
    assertEq(master.reduce({ phase: "ready-preview" }, { type: "invalidate", reason: "method" }, shipped),
      { ok: true, phase: "unchecked", stale: "method" });
    const inFlight = master.reduce({ phase: "submitting" }, { type: "invalidate", reason: "input" }, shipped);
    assertEq(inFlight.ok, false);
    assertEq(inFlight.reason, "submit-in-flight");

    // ready-preview and ready-submit read differently, by word and by colour.
    assert(master.STATE_LABEL_KEYS["ready-preview"] !== master.STATE_LABEL_KEYS["ready-submit"]);
    const css = fs.readFileSync(CSS_FILE, "utf8");
    assert(/\[data-config-phase="ready-preview"\]/.test(css), "ready-preview has its own treatment");
    assert(/\[data-config-phase="ready-submit"\]/.test(css), "ready-submit has its own treatment");

    // The shipped affordance is disabled in every phase, with the reason.
    ["unchecked", "previewing", "refused", "ready-preview", "execution-unavailable", "ready-submit"]
      .forEach((phase) => {
        const affordance = master.submitAffordance({ phase, stale: "" }, shipped);
        assertEq(affordance.enabled, false, phase + " never enables submit");
        assertEq(affordance.blockers[0].code, "execution-preflight-unwired");
        assertEq(affordance.blockers[0].text, "执行预检接口未接入");
      });
  });

  await test("config-workspace: a stale fingerprint blocks the submit affordance from looking enabled", async function () {
    const { sandbox, dom } = load();
    const panel = await mountConfig(sandbox, dom, { payload: PLAN_A });
    await runPreview(panel);

    const submit = () => buttons(panel.root).find((b) => b.getAttribute("data-config-action") === "submit");
    assertEq(submit().getAttribute("data-config-submit"), "blocked");
    assertEq(submit().disabled, true);

    // A ready preview may not present an enabled submit (no preflight API).
    assertEq(panel.instance.model().phase, "ready-preview");
    assertEq(submit().getAttribute("data-config-submit-reason"), "execution-preflight-unwired");
    assertEq(submit().getAttribute("title"), "执行预检接口未接入");
    assertEq(panel.root.getAttribute("data-config-submit"), null,
      "the surface never flags itself submit-ready");

    // After a recompile-required change the same control carries the stale
    // blocker too — and is still not enabled.
    panel.instance.setMethod({ functional: "r2SCAN-3c" });
    await flush();
    const codes = panel.instance.model().blockers.map((item) => item.code);
    assert(codes.indexOf("execution-preflight-unwired") >= 0);
    assert(codes.indexOf("stale") >= 0, "stale is a blocking reason, not a decoration");
    const staleBlocker = withAttr(panel.root, "data-config-blocker", "stale")[0];
    assert(!!staleBlocker);
    assert(text(staleBlocker).indexOf("需要重新编译") !== -1);
    assertEq(submit().getAttribute("data-config-submit"), "blocked");
    assertEq(submit().disabled, true);
    panel.instance.dispose();
  });

  /* ── 6. the submit control ───────────────────────────────────────────── */

  await test("config-workspace: 提交计算 is disabled with the reason and performs no request or navigation", async function () {
    const { sandbox, dom } = load();
    const navigated = [];
    const panel = await mountConfig(sandbox, dom, {
      payload: PLAN_A,
      navigation: {
        registerDirtyProvider() { return () => {}; },
        askFlush() { return { ok: true, cancelled: false }; },
        returnToNetwork(options) { navigated.push(options); },
        openValidation(options) { navigated.push(options); },
      },
    });
    await runPreview(panel);
    const reads = () => panel.calls.filter((call) => !call.catalog).length;
    assertEq(reads(), 1, "exactly one compile-preview read");

    const submit = buttons(panel.root).find((b) => b.getAttribute("data-config-action") === "submit");
    assert(!!submit);
    assertEq(submit.getAttribute("data-config-submit"), "blocked");
    assertEq(submit.disabled, true, "the control is disabled, not merely styled");
    assertEq(submit.getAttribute("aria-disabled"), "true");
    assertEq(submit.getAttribute("title"), "执行预检接口未接入", "the reason is the exact copy");
    const blockers = withAttr(panel.root, "data-config-blocker");
    assertEq(blockers.map((node) => node.getAttribute("data-config-blocker")), ["execution-preflight-unwired"]);
    assertEq(blockers[0].textContent, "执行预检接口未接入");
    assert(text(panel.root).indexOf("不报告提交成功") !== -1,
      "the surface never claims a submit happened");

    // Even if the disabled control is activated, nothing leaves the surface.
    submit.fire("click");
    await flush();
    assertEq(reads(), 1, "no second request");
    assertEq(navigated, [], "no navigation");
    assertEq(panel.instance.model().phase, "execution-unavailable");
    assertEq(panel.root.getAttribute("data-config-phase"), "execution-unavailable");
    assert(text(panel.root).indexOf("执行不可用：执行预检接口未接入") !== -1);

    // The direct API behaves the same way.
    const outcome = panel.instance.attemptExecution();
    assertEq(outcome.ok, false);
    assertEq(outcome.code, "execution-preflight-unwired");
    assertEq(reads(), 1);
    panel.instance.dispose();
  });

  await test("config-workspace: no queue / budget / price / job_id on the surface or in its source", async function () {
    const { sandbox, dom } = load();
    const panel = await mountConfig(sandbox, dom, { payload: GAPS });
    await runPreview(panel);
    const surface = text(panel.root) + " " + attrText(panel.root);
    ["queue", "budget", "price", "job_id", "estimated_"].forEach((token) => {
      assert(!new RegExp(token, "i").test(surface), token + " must not appear on the configuration surface");
    });
    const source = codeOf(fs.readFileSync(MODULE_FILE, "utf8")).toLowerCase();
    ["budget", "cost", "queue", "job_id", "estimated_"].forEach((token) => {
      assert(source.indexOf(token) === -1, token + " must not appear in the assembler code");
    });
    panel.instance.dispose();
  });

  /* ── 7. drawer geometry + lifecycle ──────────────────────────────────── */

  await test("config-workspace: the drawer is role-driven and full width in the compact bucket", async function () {
    const { sandbox, dom } = load();
    const master = sandbox.ACPNextConfigWorkspace;
    // Pure geometry: roles, never literals.
    assertEq(master.widthBucketFor(1440), "wide");
    assertEq(master.widthBucketFor(1100), "mid");
    assertEq(master.widthBucketFor(900), "narrow");
    assertEq(master.widthBucketFor(420), "compact");
    assertEq(master.geometryFor("wide"), "drawer");
    assertEq(master.geometryFor("compact"), "full", "a container below 480px is full width");
    assertEq(master.geometryFor("wide", { special: true }), "full",
      "a scan/tsmode/job-edit editor expands inside the mode");

    const wide = await mountConfig(sandbox, dom, { width: 1440, payload: PLAN_A });
    await runPreview(wide);
    assertEq(wide.root.getAttribute("data-config-width"), "wide");
    assertEq(wide.root.getAttribute("data-config-geometry"), "drawer");
    assertEq(wide.instance.model().geometry, "drawer");

    // A dedicated editor (scan / tsmode / job-edit) expands INSIDE the mode and
    // returns to the same question with its parameters intact.
    wide.workflowChange("scan");
    await flush();
    assertEq(wide.specialMounts, ["s2-scan"], "the dedicated editor is mounted by reference");
    assertEq(wide.root.getAttribute("data-config-geometry"), "full", "the editor expands to full width");
    assertEq(wide.root.getAttribute("data-config-route"), "scan");
    assertEq(wide.instance.model().phase, "ready-preview", "the question's state is untouched");
    const back = buttons(wide.root).find((b) => b.getAttribute("data-config-action") === "back");
    assert(!!back && back.hidden === false, "a way back to the general configuration");
    back.fire("click");
    await flush();
    assertEq(wide.root.getAttribute("data-config-geometry"), "drawer", "back to the drawer geometry");
    assertEq(wide.root.getAttribute("data-config-route"), "general");
    assert(wide.specialMounts.indexOf("s2-scan:disposed") >= 0, "the editor was disposed on the way back");
    assertEq(wide.wizardDisposes, [], "the general wizard was only suspended, never disposed");

    const narrow = load();
    const compact = await mountConfig(narrow.sandbox, narrow.dom, { width: 400 });
    await flush();
    assertEq(compact.root.getAttribute("data-config-width"), "compact");
    assertEq(compact.root.getAttribute("data-config-geometry"), "full");

    // The CSS consumes the width ROLE, not a 480 literal, and both geometries
    // have their own treatment.
    const css = fs.readFileSync(CSS_FILE, "utf8");
    assert(css.indexOf("var(--next-config-w)") !== -1, "the drawer width comes from --next-config-w");
    assert(/\[data-config-geometry="drawer"\]/.test(css));
    assert(/\[data-config-geometry="full"\]/.test(css));
    const cssCode = css.replace(/\/\*[\s\S]*?\*\//g, " ");
    assert(!/(^|[^-a-z])width:\s*480px/.test(cssCode), "no hardcoded 480px width in the module CSS");
    wide.instance.dispose();
    compact.instance.dispose();
  });

  await test("config-workspace: opening disposes nothing; closing keeps the draft on the same object", async function () {
    const { sandbox, dom } = load();
    const flushCalls = [];
    const provider = { current: null };
    const navigation = {
      registerDirtyProvider(entry) { provider.current = entry; return () => { provider.current = null; }; },
      askFlush(info) { flushCalls.push(info); return { ok: true, cancelled: false }; },
    };
    const panel = await mountConfig(sandbox, dom, { payload: PLAN_A, navigation });
    await flush();

    // Opening the mode: the network module was never touched, and the wizard was
    // mounted (not re-created from a copy).
    assertEq(panel.networkDisposes, [], "opening the configuration never disposes the network");
    assertEq(panel.wizardMounts, ["wizard"]);
    assert(!!provider.current, "the drawer registers itself as a dirty provider");
    assertEq(provider.current.id, "config-workspace");

    await runPreview(panel);
    assertEq(panel.instance.model().phase, "ready-preview");
    assertEq(provider.current.dirty(), false, "a fresh preview is not dirty");
    panel.instance.setUserValue("charge", "-1");
    assertEq(provider.current.dirty(), true, "a user-confirmed value is dirty");
    assertEq(provider.current.decide(), "keep-draft");

    // Suspend must keep the parameters (no dispose, no reset).
    panel.instance.suspend();
    panel.instance.resume();
    await flush();
    assertEq(panel.instance.model().userValues, { charge: "-1" });
    assertEq(panel.networkDisposes, []);
    assertEq(panel.wizardDisposes, [], "suspend/resume never disposes the editor");

    // Closing asks the dirty gate FIRST and returns to the SAME object.
    const closed = panel.instance.close();
    assertEq(flushCalls.length, 1, "the dirty gate was asked before closing");
    assertEq(flushCalls[0].reason, "close-config");
    assertEq(closed.ok, true);
    assertEq(closed.returnToken.objectFocus, OBJECT_FOCUS, "same object focus");
    assertEq(closed.returnToken.questionRef, QUESTION, "same question");
    assertEq(closed.draft.userValues, { charge: "-1" }, "the draft is kept");
    assertEq(panel.instance.model().userValues, { charge: "-1" }, "closing does not clear the draft");

    // A cancelled gate keeps the page.
    const cancelled = load();
    const dirtyFlush = [];
    const panel2 = await mountConfig(cancelled.sandbox, cancelled.dom, {
      payload: PLAN_A,
      navigation: {
        registerDirtyProvider() { return () => {}; },
        askFlush(info) { dirtyFlush.push(info); return { ok: false, cancelled: true, decisions: [] }; },
      },
    });
    await flush();
    panel2.instance.setUserValue("charge", "-1");
    const refused = panel2.instance.close();
    assertEq(refused.ok, false);
    assertEq(refused.reason, "dirty-cancelled");
    assertEq(refused.draft.userValues, { charge: "-1" }, "the draft survives a cancelled close");
    assertEq(dirtyFlush.length, 1);

    // A project switch: the dirty gate already ran (the shell owns it), and the
    // surface keeps the draft aside instead of applying it to the new project.
    panel.ctx.push({ projectId: "proj-b", structureRef: sourceRef(), questionRef: null, objectFocus: null });
    await flush();
    assertEq(panel.root.getAttribute("data-config-stale"), "project", "a project switch invalidates the preview");
    assertEq(panel.instance.model().userValues, {}, "cross-project values are never applied");
    assertEq(panel.instance.model().keptDraft.userValues, { charge: "-1" }, "the draft itself is kept");
    assertEq(panel.networkDisposes, [], "and the network is still untouched");

    // Finally: the mode's own dispose releases its children and its context
    // subscription, and still never touches the network.
    panel.instance.dispose();
    assertEq(panel.ctx.count(), 0, "the context subscription was released");
    assertEq(panel.host.children.length, 0, "the host was cleared");
    assertEq(panel.networkDisposes, [], "the network survived the whole lifecycle");
    panel2.instance.dispose();
  });

  /* ── 8. the question banner never invents a gap ──────────────────────── */

  await test("config-workspace: the question banner shows recorded facts only — no invented gap", async function () {
    const { sandbox, dom } = load();
    const panel = await mountConfig(sandbox, dom, { payload: PLAN_A });
    await flush();
    const banner = region(panel.root, "question");
    assertEq(banner.getAttribute("data-config-authority"), "question");
    assertEq(withAttr(banner, "data-config-question-what", "true").length, 1);
    assertEq(withAttr(banner, "data-config-claim-version", "4").length, 1, "the claim version is shown");
    assertEq(withAttr(banner, "data-config-question-object", "transition_state").length, 1,
      "the wire object kind (the shell maps it to a label)");
    assert(text(banner).indexOf("该反应的决速步是否为氢转移？") !== -1, "what is validated");
    assert(text(banner).indexOf("ts-9@3") !== -1, "object id + revision");
    assert(text(banner).indexOf("优化后的过渡态几何") !== -1, "the evidence requirement is the reason");
    assertEq(withAttr(banner, "data-config-why")[0].getAttribute("data-config-why"), "provided");
    panel.instance.dispose();

    // A question with no recorded reason: the banner says so and manufactures no
    // gap from "there is no such task".
    const bare = load();
    const barePanel = await mountConfig(bare.sandbox, bare.dom, {
      payload: PLAN_A,
      question: { questionId: "q-2", revision: 1 },
    });
    await flush();
    const bareBanner = region(barePanel.root, "question");
    assertEq(withAttr(bareBanner, "data-config-why")[0].getAttribute("data-config-why"), "missing");
    assert(text(bareBanner).indexOf("平台未提供建议理由") !== -1);
    assert(text(bareBanner).indexOf("不自行推断化学缺口") !== -1);
    barePanel.instance.dispose();

    // No question at all: an honest empty state, still no invented gap.
    const none = load();
    const nonePanel = await mountConfig(none.sandbox, none.dom, {
      payload: PLAN_A, question: null, objectFocus: null,
    });
    await flush();
    const noneBanner = region(nonePanel.root, "question");
    assertEq(noneBanner.getAttribute("data-config-question-present"), "false");
    assert(text(noneBanner).indexOf("没有问题引用") !== -1);
    assert(text(noneBanner).indexOf("不自行推断化学缺口") !== -1);
    nonePanel.instance.dispose();
  });
  await test("config-workspace: duplicate and unrelated context updates preserve input nodes", async () => {
    const { sandbox, dom } = load();
    const run = await mountConfig(sandbox, dom);
    const root = run.host;
    const input = walk(root).find(n => n.tagName === "INPUT");
    assert(input, "editable field exists");
    input.value = "-1";
    run.instance.updateContext(run.ctx.getSnapshot());
    run.instance.updateContext(Object.assign({}, run.ctx.getSnapshot(), { revision: 99, networkNodeId: "other" }));
    assert(walk(root).find(n => n.tagName === "INPUT") === input, "same live input after unrelated updates");
    assertEq(input.value, "-1", "uncommitted typing is retained");
    run.instance.suspend();
    run.instance.updateContext(Object.assign({}, run.ctx.getSnapshot(), { objectFocus: { id: "changed", revision: 4 } }));
    assert(walk(root).find(n => n.tagName === "INPUT") === input, "hidden module defers rendering");
    run.instance.resume();
    assert(walk(root).find(n => n.tagName === "INPUT") !== input, "deferred change renders on resume");
    run.instance.dispose();
  });

};
