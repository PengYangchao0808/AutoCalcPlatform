/* ACP 2.0 module test — plan-preview (ACP3 A-PR7 / A-PR9, read-only).
 *
 * Pinned:
 *   - registration: descriptor id/provides/binds/interfaceVersion, factory
 *     exposes {mount, updateContext, loadSource, runPreview, suspend, resume,
 *     dispose};
 *   - TWO LEVELS, kept apart: 科学计划 (steps + provenance) and 执行可用性
 *     (per-capability four states + catalog) are separate sections, in that order;
 *   - the four capability states are shown SEPARATELY with words
 *     (是 / 否 / 未知), never collapsed into one indicator, and a missing field is
 *     未知 rather than "ok";
 *   - a `builtin-default` / unknown catalog prints the runtime-unknown sentence
 *     and "执行未确认" — the panel never upgrades 已安装 to 可运行;
 *   - refusal and `lowering.ok === false` are first-class states: the closed code,
 *     the where/context and the gaps are shown, the status line never reads as
 *     success, and NO state of the panel offers an execution affordance;
 *   - absent route (404) degrades honestly with no invented plan;
 *   - nothing is invented that the response does not carry: no budget, cost,
 *     queue or host field appears in the module source or the rendered text;
 *   - read-only: the only request is the injected compile-preview read.
 */
"use strict";

const fs = require("fs");
const path = require("path");

module.exports.register = async function (h) {
  const { test, assert, assertEq, loadScript, makeSandbox } = h;
  const MODULE_PATH = "js/modules/plan-preview/module.js";
  const SCHEMA = "acp3.chemistry.plan-preview.v1";

  const flush = async (n = 14) => {
    for (let i = 0; i < n; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    for (let i = 0; i < 4; i++) await Promise.resolve();
  };

  function makeDom() {
    const docListeners = new Map();
    function makeEl(tag) {
      const listeners = new Map();
      return {
        tagName: String(tag).toUpperCase(),
        children: [], parentNode: null, className: "", textContent: "", innerHTML: "",
        hidden: false, disabled: false, type: "", title: "", attrs: {}, listeners,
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
          if (set) [...set].forEach((fn) => fn(Object.assign({ type, target: this }, ev || {})));
        },
      };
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
        let n = 0;
        docListeners.forEach((s) => { n += s.size; });
        return n;
      },
    };
    return { document };
  }

  function walk(node, out = []) {
    (node.children || []).forEach((c) => { out.push(c); walk(c, out); });
    return out;
  }

  function byAttr(root, attr, value) {
    return walk(root).filter((n) => n.getAttribute && n.getAttribute(attr) === value);
  }

  function text(node) {
    let out = node.textContent || "";
    (node.children || []).forEach((c) => { out += text(c); });
    return out;
  }

  function buttons(root) {
    return walk(root).filter((n) => n.tagName === "BUTTON");
  }

  function makeContext(snapshot) {
    const subs = [];
    let current = Object.assign({ projectId: "proj-a", structureRef: null, taskRef: null, revision: 0 }, snapshot || {});
    return {
      getSnapshot: () => current,
      subscribe(fn) { subs.push(fn); return () => { const i = subs.indexOf(fn); if (i >= 0) subs.splice(i, 1); }; },
      setFocus(patch) { current = Object.assign({}, current, patch); return current; },
      push(next) {
        current = Object.assign({}, current, next, { revision: current.revision + 1 });
        subs.forEach((fn) => fn(current));
      },
      count: () => subs.length,
    };
  }

  /** A minimal `molecular` IR envelope as the A-PR5 request carries it. */
  const IR = {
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
      charge: { unknown_reason: "not_specified" },
      multiplicity: { unknown_reason: "not_specified" },
      atoms: [{ atom_uid: "a1", element: "C", isotope: { unknown_reason: "not_specified" }, formal_charge: { unknown_reason: "not_specified" }, radical_electrons: { unknown_reason: "not_specified" } }],
      bonds: [],
      stereo: { status: "unknown", centers: [], double_bonds: [] },
    },
  };

  function sourceRef(content) {
    return {
      source: "structure-import",
      kind: "inline-xyz",
      text: "2\nH2\nH 0 0 0\nH 0 0 0.74",
      content: content == null ? "CCO" : content,
      format: "auto",
      filename: "",
      asset: { formula: "C2H6O", atom_count: 9 },
      ir: IR,
    };
  }

  const PREVIEW = {
    schema: SCHEMA,
    preview_only: true,
    ir_ref: { kind: "molecular_ir", ir_digest: "sha256:" + "c".repeat(64), revision: 4 },
    compiler_version: "cccp-chemc-0.1.0",
    rulepack: { rule_id: "chem.rulepack.molecular", version: "1.2.0" },
    plan_id: "sha256:" + "d".repeat(64),
    plan: {
      steps: [
        {
          step_id: "step-1",
          intent: "确认分子几何",
          capability_id: "geom.optimize",
          depends_on: [],
          required_evidence: ["optimized_geometry"],
          quality_gates: ["gradient_norm"],
          diagnostic_only: false,
        },
        {
          step_id: "step-2",
          intent: "计算单点能",
          capability: { capability_id: "energy.single_point" },
          depends_on: ["step-1", { step_id: "step-0" }],
          required_evidence_types: ["total_energy"],
          gates: [{ gate_id: "scf_converged" }],
          diagnostic_only: false,
        },
        {
          step_id: "step-3",
          intent: "检查自旋污染",
          capability_id: "diag.spin_contamination",
          depends_on: ["step-1"],
          diagnostic_only: true,
        },
      ],
    },
    diagnostics: [{ code: "chem.ir.stereo_center_unknown", severity: "warning" }],
    capability_view: [
      {
        capability_id: "geom.optimize",
        selectable: true,
        blocked_state: null,
        installed: true,
        enabled: true,
        runtime_available: true,
        scientifically_supported: true,
      },
      {
        capability_id: "energy.single_point",
        selectable: false,
        blocked_state: "capability_disabled",
        installed: true,
        enabled: false,
        runtime_available: false,
        scientifically_supported: null,
      },
    ],
    catalog: { snapshot_digest: "sha256:" + "e".repeat(64), source: "builtin-default", freshness: "unknown" },
    lowering: {
      ok: true,
      recipe: "recipe-abc",
      step_map: { "step-1": "opt", "step-2": "sp", "step-3": "diag" },
      recipe_validation: { ok: true },
    },
    refusal: null,
    preview_fingerprint: "sha256:" + "f".repeat(64),
  };

  const REFUSED = Object.assign({}, PREVIEW, {
    plan: null,
    plan_id: "sha256:" + "d".repeat(64),
    lowering: null,
    refusal: {
      code: "chem.plan.refused.unsupported_route",
      message: "该研究类型不在当前规则包支持范围内。",
      where: "research.question.kind",
      context: { research_kind: "selectivity", rulepack: "1.2.0" },
    },
    preview_fingerprint: "sha256:" + "1".repeat(64),
  });

  const GAPS = Object.assign({}, PREVIEW, {
    lowering: {
      ok: false,
      gaps: [
        { step_id: "step-2", capability_id: "energy.single_point", reason: "capability_disabled" },
        "step-3: diagnostic capability not installed",
      ],
    },
    preview_fingerprint: "sha256:" + "2".repeat(64),
  });

  function load() {
    const dom = makeDom();
    const sandbox = makeSandbox({ document: dom.document, setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {} });
    loadScript(MODULE_PATH, sandbox);
    return { sandbox, dom };
  }

  function mountPanel(sandbox, dom, options) {
    options = options || {};
    const calls = [];
    const previewSource = {
      compilePreview(params) {
        calls.push(params);
        if (options.run) return options.run(params, calls.length);
        return Promise.resolve({ available: true, status: 200, route: "/chemistry/compile-preview", reason: null, payload: PREVIEW });
      },
    };
    const catalogSource = {
      readCatalog(params) {
        calls.push({ catalog: true, params: params });
        if (options.catalog) return options.catalog();
        return Promise.resolve({ available: false, status: 404, route: "/chemistry/catalog", reason: "route_absent", payload: null });
      },
    };
    const ctx = options.context || makeContext({ structureRef: options.ref || sourceRef() });
    const instance = sandbox.ACPNextModules["plan-preview"].factory({
      doc: dom.document,
      previewSource: previewSource,
      catalogSource: catalogSource,
      context: ctx,
    });
    const host = dom.document.createElement("div");
    return Promise.resolve(instance.mount(host, { context: ctx })).then(() => ({ instance, host, ctx, calls }));
  }

  async function runTo(panel) {
    const root = panel.host.children[0];
    const run = buttons(root).find((b) => b.getAttribute("data-plan-action") === "run");
    assert(!!run, "a preview control exists");
    run.fire("click");
    await flush();
    return root;
  }

  await test("plan-preview: descriptor provides chemistry.plan and binds structureRef", function () {
    const { sandbox } = load();
    const entry = sandbox.ACPNextModules["plan-preview"];
    assert(!!entry, "module registered");
    assertEq(entry.descriptor.id, "plan-preview");
    assertEq(entry.descriptor.interfaceVersion, 1);
    assertEq(entry.descriptor.version, "0.1.0");
    assertEq(entry.descriptor.provides, ["chemistry.plan"]);
    assertEq(entry.descriptor.binds, ["structureRef"]);
    assertEq(entry.descriptor.hosts, ["acp-web"]);
    assertEq(sandbox.ACPNextPlanPreview.PLAN_SCHEMA, SCHEMA);
    assertEq(sandbox.ACPNextPlanPreview.CAPABILITY_STATES,
      ["installed", "enabled", "runtime_available", "scientifically_supported"]);
    const instance = entry.factory({});
    ["mount", "updateContext", "loadSource", "runPreview", "suspend", "resume", "dispose"].forEach((name) => {
      assertEq(typeof instance[name], "function", name + " is part of the instance contract");
    });
  });

  await test("plan-preview: steps are read tolerantly and a missing field stays missing", function () {
    const { sandbox } = load();
    const pure = sandbox.ACPNextPlanPreview;
    const steps = pure.readSteps(PREVIEW.plan);
    assertEq(steps.length, 3);
    assertEq(steps[0].step_id, "step-1");
    assertEq(steps[0].capabilities, ["geom.optimize"]);
    assertEq(steps[0].evidence, ["optimized_geometry"]);
    assertEq(steps[0].gates, ["gradient_norm"]);
    assertEq(steps[1].capabilities, ["energy.single_point"], "an object capability resolves to its id");
    assertEq(steps[1].depends_on, ["step-1", "step-0"], "string and object dependencies both survive");
    assertEq(steps[1].gates, ["scf_converged"]);
    assertEq(steps[2].diagnostic_only, true);
    assertEq(steps[2].evidence, [], "a missing evidence list is empty, never guessed");
    const bare = pure.readSteps({ steps: [{ step_id: "s" }] });
    assertEq(bare[0].intent, "");
    assertEq(bare[0].capabilities, []);
    assertEq(pure.readSteps(null), []);
    assertEq(pure.readSteps([{ step_id: "x" }]).length, 1, "a bare array is accepted as the step list");
  });

  await test("plan-preview: the four capability states are separate and a missing field is 未知", function () {
    const { sandbox } = load();
    const pure = sandbox.ACPNextPlanPreview;
    const caps = pure.readCapabilities(PREVIEW);
    assertEq(caps.length, 2);
    assertEq(caps[0].states, {
      installed: "true", enabled: "true", runtime_available: "true", scientifically_supported: "true",
    });
    assertEq(caps[1].states, {
      installed: "true", enabled: "false", runtime_available: "false", scientifically_supported: "unknown",
    }, "a null verdict is 未知, never false and never true");
    assertEq(caps[1].selectable, "false");
    assertEq(caps[1].blocked_state, "capability_disabled");
    assertEq(pure.triState(undefined), "unknown");
    assertEq(pure.triState(false), "false");
    assertEq(pure.triState(true), "true");
  });

  await test("plan-preview: a builtin-default or unknown catalog means runtime availability is unknown", function () {
    const { sandbox } = load();
    const pure = sandbox.ACPNextPlanPreview;
    assertEq(pure.runtimeUnknown(pure.readCatalog(PREVIEW)), true, "builtin-default cannot confirm runtime");
    assertEq(pure.runtimeUnknown(pure.readCatalog({ catalog: { source: "unknown", freshness: "stale" } })), true);
    assertEq(pure.runtimeUnknown(pure.readCatalog({ catalog: { source: "project-store", freshness: "fresh" } })), false);
    assertEq(pure.runtimeUnknown(null), true, "no catalog at all is unknown, not fine");
  });

  await test("plan-preview: lowering gaps and refusal are read as real states", function () {
    const { sandbox } = load();
    const pure = sandbox.ACPNextPlanPreview;
    const ok = pure.readLowering(PREVIEW);
    assertEq(ok.ok, true);
    assertEq(ok.recipe, "recipe-abc");
    assertEq(pure.stepMapCount(ok.step_map), 3);
    const gaps = pure.readLowering(GAPS);
    assertEq(gaps.ok, false);
    assertEq(gaps.gaps.length, 2, "object and string gaps both survive");
    assertEq(pure.readLowering({}).present, false, "an absent lowering block is not a failure");
    const refusal = pure.readRefusal(REFUSED);
    assertEq(refusal.code, "chem.plan.refused.unsupported_route");
    assertEq(refusal.where, "research.question.kind");
    assertEq(refusal.context, { research_kind: "selectivity", rulepack: "1.2.0" });
    assertEq(pure.readRefusal(PREVIEW), null);
  });

  await test("plan-preview: the plan level shows steps and provenance; the availability level follows it", async function () {
    const { sandbox, dom } = load();
    const panel = await mountPanel(sandbox, dom);
    const root = await runTo(panel);
    assertEq(root.getAttribute("data-plan-phase"), "ready");
    assert(byAttr(root, "data-plan-badge", "preview_only").length === 1, "the preview-only badge is always present");
    assert(text(byAttr(root, "data-plan-badge", "preview_only")[0]).indexOf("仅预览") !== -1);

    const levels = byAttr(root, "data-plan-level", "plan").concat(byAttr(root, "data-plan-level", "availability"));
    assertEq(levels.length, 2, "both levels exist");
    const body = byAttr(root, "data-plan-level", "plan")[0].parentNode;
    assertEq(body.children[0].getAttribute("data-plan-level"), "plan", "the plan comes first");
    assertEq(body.children[1].getAttribute("data-plan-level"), "availability", "availability second");
    assert(text(body.children[0]).indexOf("科学计划") !== -1);
    assert(text(body.children[1]).indexOf("执行可用性") !== -1);

    const planText = text(body.children[0]);
    assert(planText.indexOf("cccp-chemc-0.1.0") !== -1, "compiler_version");
    assert(planText.indexOf("chem.rulepack.molecular@1.2.0") !== -1, "rulepack id@version");
    assert(planText.indexOf(PREVIEW.plan_id) !== -1, "plan_id");
    assert(planText.indexOf(PREVIEW.preview_fingerprint) !== -1, "preview fingerprint");
    assert(planText.indexOf(PREVIEW.ir_ref.ir_digest) !== -1, "ir_ref digest");
    assert(planText.indexOf("step-1") !== -1);
    assert(planText.indexOf("确认分子几何") !== -1);
    assert(planText.indexOf("geom.optimize") !== -1, "capability requirement");
    assert(planText.indexOf("optimized_geometry") !== -1, "required evidence");
    assert(planText.indexOf("gradient_norm") !== -1, "quality gate");
    assert(planText.indexOf("step-0") !== -1, "dependency");

    const diag = byAttr(root, "data-plan-diagnostic-only", "true");
    assertEq(diag.length, 1, "diagnostic_only is marked once");
    assert(text(diag[0]).indexOf("仅诊断步骤") !== -1);
    assertEq(byAttr(root, "data-plan-step", "step-3").length, 1);
    panel.instance.dispose();
  });

  await test("plan-preview: each capability prints four separate states and its blocked_state", async function () {
    const { sandbox, dom } = load();
    const panel = await mountPanel(sandbox, dom);
    const root = await runTo(panel);
    const cap = byAttr(root, "data-plan-cap", "energy.single_point")[0];
    assert(!!cap, "the capability row exists");
    const cells = walk(cap).filter((n) => n.getAttribute && n.getAttribute("data-plan-state") !== null);
    assertEq(cells.map((c) => c.getAttribute("data-plan-state")),
      ["installed", "enabled", "runtime_available", "scientifically_supported"],
      "four independent cells, in a fixed order");
    assertEq(cells.map((c) => c.getAttribute("data-plan-state-value")), ["true", "false", "false", "unknown"]);
    assertEq(text(cells[0]), "已安装是");
    assertEq(text(cells[1]), "已启用否");
    assertEq(text(cells[2]), "运行时可用否");
    assertEq(text(cells[3]), "科学支持未知", "a missing verdict prints 未知, not 否");

    assert(text(cap).indexOf("capability_disabled") !== -1, "blocked_state is spelled out");
    assert(text(cap).indexOf("不可选择") !== -1, "selectable:false is stated in words");
    assertEq(cap.getAttribute("data-plan-selectable"), "false");
    const free = byAttr(root, "data-plan-cap", "geom.optimize")[0];
    assert(text(free).indexOf("可选择") !== -1);
    panel.instance.dispose();
  });

  await test("plan-preview: a builtin-default catalog says execution is not confirmed", async function () {
    const { sandbox, dom } = load();
    const panel = await mountPanel(sandbox, dom);
    const root = await runTo(panel);
    const unknown = byAttr(root, "data-plan-runtime-unknown", "true");
    assertEq(unknown.length, 1, "the runtime-unknown sentence is rendered");
    const copy = text(unknown[0]);
    assert(copy.indexOf("运行时可用性未知") !== -1, "it names the state");
    assert(copy.indexOf("builtin-default") !== -1, "it names the catalog source");
    assert(copy.indexOf("执行未确认") !== -1, "and states that execution is not confirmed");

    const availability = byAttr(root, "data-plan-level", "availability")[0];
    const availabilityText = text(availability);
    assert(availabilityText.indexOf("目录来源") !== -1, "catalog.source is displayed");
    assert(availabilityText.indexOf("数据新鲜度") !== -1, "catalog.freshness is displayed");
    assert(availabilityText.indexOf("builtin-default") !== -1);
    assert(availabilityText.indexOf("unknown") !== -1);

    // A project catalog with fresh data does not claim the runtime either, but it
    // does not print the unknown sentence.
    const fresh = await mountPanel(sandbox, dom, {
      run: () => Promise.resolve({
        available: true, status: 200, route: "/chemistry/compile-preview", reason: null,
        payload: Object.assign({}, PREVIEW, { catalog: { snapshot_digest: "sha256:" + "9".repeat(64), source: "project-store", freshness: "fresh" } }),
      }),
    });
    const freshRoot = await runTo(fresh);
    assertEq(byAttr(freshRoot, "data-plan-runtime-unknown", "true").length, 0,
      "a real catalog does not render the unknown sentence");
    assert(text(byAttr(freshRoot, "data-plan-level", "availability")[0]).indexOf("project-store") !== -1);
    panel.instance.dispose();
    fresh.instance.dispose();
  });

  await test("plan-preview: a refusal is its own alert state and never reads as success", async function () {
    const { sandbox, dom } = load();
    const panel = await mountPanel(sandbox, dom, {
      run: () => Promise.resolve({ available: true, status: 200, route: "/chemistry/compile-preview", reason: null, payload: REFUSED }),
    });
    const root = await runTo(panel);
    assertEq(root.getAttribute("data-plan-refused"), "true");
    const refusal = byAttr(root, "data-plan-refusal", "chem.plan.refused.unsupported_route")[0];
    assert(!!refusal, "the refusal block is keyed by the closed code");
    assertEq(refusal.getAttribute("role"), "alert");
    assertEq(refusal.hidden, false);
    assertEq(byAttr(root, "data-plan-refusal-code", "chem.plan.refused.unsupported_route").length, 1);
    const refusalText = text(refusal);
    assert(refusalText.indexOf("计划被拒绝") !== -1);
    assert(refusalText.indexOf("该研究类型不在当前规则包支持范围内。") !== -1, "the server message is verbatim");
    assert(refusalText.indexOf("research.question.kind") !== -1, "where");
    assert(refusalText.indexOf("research_kind=selectivity") !== -1, "context key/value");
    assert(refusalText.indexOf("被拒绝的计划不是成功") !== -1);

    const status = walk(root).find((n) => n.getAttribute && n.getAttribute("aria-live") === "polite" && n.getAttribute("role") === "status");
    assert(!!status, "the status line is a live region");
    assert(text(status).indexOf("被拒绝") !== -1, "the status line says refused");
    assert(text(status).indexOf("已生成") === -1, "it never says the preview was generated");
    assertEq(byAttr(root, "data-plan-receipt", "ok").length, 0, "a refused plan has no recipe receipt");
    panel.instance.dispose();
  });

  await test("plan-preview: lowering gaps are a first-class state with no execution affordance", async function () {
    const { sandbox, dom } = load();
    const panel = await mountPanel(sandbox, dom, {
      run: () => Promise.resolve({ available: true, status: 200, route: "/chemistry/compile-preview", reason: null, payload: GAPS }),
    });
    const root = await runTo(panel);
    assertEq(root.getAttribute("data-plan-lowering"), "gaps");
    const gaps = byAttr(root, "data-plan-gaps", "true")[0];
    assert(!!gaps, "the gaps block exists");
    assertEq(gaps.getAttribute("role"), "alert");
    const gapsText = text(gaps);
    assert(gapsText.indexOf("执行配方缺口") !== -1);
    assert(gapsText.indexOf("capability_disabled") !== -1, "structured gap evidence");
    assert(gapsText.indexOf("diagnostic capability not installed") !== -1, "string gap evidence");
    assertEq(byAttr(root, "data-plan-gap", "0").length, 1);
    assertEq(byAttr(root, "data-plan-receipt", "ok").length, 0, "no receipt when lowering failed");

    // No affordance anywhere: the only controls are the (read-only) preview
    // trigger. There is no run/execute button and no "executable" copy.
    const labels = buttons(root).map((b) => text(b));
    assertEq(labels.filter((label) => /立即运行|可执行|运行计划|提交计算/.test(label)), [],
      "no execution affordance is offered");
    assertEq(walk(root).filter((n) => n.getAttribute && n.getAttribute("data-plan-action") === "execute").length, 0);
    panel.instance.dispose();
  });

  await test("plan-preview: a successful lowering shows the recipe receipt and still offers no execution", async function () {
    const { sandbox, dom } = load();
    const panel = await mountPanel(sandbox, dom);
    const root = await runTo(panel);
    assertEq(root.getAttribute("data-plan-lowering"), "ok");
    const receipt = byAttr(root, "data-plan-receipt", "ok")[0];
    assert(!!receipt, "the recipe receipt is shown as a preview artifact");
    const receiptText = text(receipt);
    assert(receiptText.indexOf("recipe-abc") !== -1);
    assert(receiptText.indexOf("已映射步骤") !== -1);
    assert(receiptText.indexOf("配方校验") !== -1);
    assert(receiptText.indexOf("本面板不提供执行入口") !== -1, "the receipt says it is not an execution entry point");
    assertEq(buttons(root).map((b) => b.getAttribute("data-plan-action")).sort(), ["run"],
      "the preview trigger is the only control");
    panel.instance.dispose();
  });

  await test("plan-preview: an absent route degrades honestly — no invented plan", async function () {
    const { sandbox, dom } = load();
    const panel = await mountPanel(sandbox, dom, {
      run: () => Promise.resolve({ available: false, status: 404, route: "/chemistry/compile-preview", reason: "route_absent", payload: null }),
    });
    const root = await runTo(panel);
    assertEq(root.getAttribute("data-plan-phase"), "unavailable");
    const notice = byAttr(root, "data-plan-notice", "unavailable")[0];
    assert(!!notice, "the unavailable notice is rendered");
    assert(text(notice).indexOf("/chemistry/compile-preview") !== -1, "the missing route is named");
    assert(text(notice).indexOf("404") !== -1, "the status is named");
    assert(text(notice).indexOf("没有生成任何替代计划") !== -1);
    assertEq(byAttr(root, "data-plan-level", "plan").length, 0, "no plan level was invented");
    assertEq(byAttr(root, "data-plan-level", "availability").length, 0, "no availability level was invented");
    const run = buttons(root).find((b) => b.getAttribute("data-plan-action") === "run");
    assertEq(run.disabled, true, "the preview control is disabled while the endpoint is absent");
    panel.instance.dispose();
  });

  await test("plan-preview: a changed input keeps the preview but marks it stale", async function () {
    const { sandbox, dom } = load();
    const panel = await mountPanel(sandbox, dom);
    const root = await runTo(panel);
    assertEq(root.getAttribute("data-plan-stale"), "false");

    panel.ctx.push({ structureRef: sourceRef("CCO") });
    await flush();
    assertEq(root.getAttribute("data-plan-stale"), "false", "the same input does not invalidate the preview");

    panel.ctx.push({ structureRef: sourceRef("CCN") });
    await flush();
    assertEq(root.getAttribute("data-plan-stale"), "true");
    const notice = byAttr(root, "data-plan-notice", "stale")[0];
    assert(!!notice, "a stale notice explains why");
    assert(text(notice).indexOf("输入已更换") !== -1);
    assertEq(byAttr(root, "data-plan-level", "plan").length, 1, "the old plan stays readable");
    assertEq(panel.calls.filter((c) => !c.catalog).length, 1, "becoming stale never fires a read");
    panel.instance.dispose();
  });

  await test("plan-preview: the module invents no budget, cost, queue or host field", function () {
    const raw = fs.readFileSync(path.resolve(__dirname, "..", "modules", "plan-preview", "module.js"), "utf8");
    // Scan CODE, not prose: the header comment legitimately explains that these
    // fields are absent from the response.
    const source = raw
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1 ");
    ["budget", "cost", "queue", "host_id", "estimated_", "confidence"].forEach((token) => {
      assert(source.toLowerCase().indexOf(token) === -1, token + " must not appear: the response carries no such field");
    });
  });

  await test("plan-preview: the request carries the IR envelope, and 未就绪 sends nothing", async function () {
    const { sandbox, dom } = load();
    // With an IR: the authoritative A-PR5 body.
    const ready = await mountPanel(sandbox, dom);
    const root = await runTo(ready);
    assertEq(ready.calls.filter((c) => !c.catalog).length, 1);
    const sent = ready.calls.find((c) => !c.catalog);
    assertEq(sent.ir.kind, "molecular", "the request carries the Chemical IR");
    assertEq(sent.ir.payload.revision, 2);
    assertEq(sent.projectId, "proj-a");
    assertEq(sent.content, undefined, "no text-content field is sent");
    assertEq(sent.format, undefined);
    assertEq(sent.rulepackId, null, "rulepack_id defaults to null (server default)");
    assertEq(sent.includeLowering, true);
    assert(!!root);

    // Without an IR (exactly what /structures/parse answers today): 未就绪.
    const blocked = await mountPanel(sandbox, dom, {
      context: makeContext({ structureRef: Object.assign(sourceRef("CCO"), { ir: null, action: "preview" }) }),
    });
    await flush();
    const blockedRoot = blocked.host.children[0];
    assertEq(blockedRoot.getAttribute("data-plan-phase"), "blocked");
    assertEq(blocked.calls.length, 0, "nothing is sent without an IR");
    const notice = byAttr(blockedRoot, "data-plan-notice", "blocked")[0];
    assert(!!notice, "the not-ready notice is rendered");
    assert(text(notice).indexOf("缺少 Chemical IR") !== -1);
    assert(text(notice).indexOf("source.digest") !== -1, "the server-produced fields are named");
    const run = buttons(blockedRoot).find((b) => b.getAttribute("data-plan-action") === "run");
    assertEq(run.disabled, true, "no run control without an IR");
    assertEq(byAttr(blockedRoot, "data-plan-level", "plan").length, 0, "no plan level is invented");
    ready.instance.dispose();
    blocked.instance.dispose();
  });

  await test("plan-preview: import notes are their own block and 未感知到键 differs from a bond-less IR", async function () {
    const { sandbox, dom } = load();
    const pure = sandbox.ACPNextPlanPreview;

    // (a) an XYZ import: perception did not run.
    const xyz = await mountPanel(sandbox, dom, {
      context: makeContext({
        structureRef: Object.assign(sourceRef("CCO"), {
          import: {
            ir_digest: "v2:abc",
            source: { kind: "xyz" },
            warnings: ["bond_perception_skipped:source_format_not_perceived"],
            foundation: { available: false, reason: "format_not_supported" },
            diagnostics_count: 1,
          },
        }),
      }),
    });
    const root = await runTo(xyz);
    const notes = byAttr(root, "data-plan-import", "notes")[0];
    assert(!!notes, "the import-notes block exists");
    assertEq(notes.hidden, false);
    const bonds = byAttr(root, "data-plan-bond-claim", "unperceived")[0];
    assert(!!bonds, "the bond claim is marked unperceived");
    assert(text(bonds).indexOf("未感知到键") !== -1, "the phrase 未感知到键 is used");
    assert(text(bonds).indexOf("不代表该物种没有键") !== -1, "it refuses the other reading");
    assert(text(notes).indexOf("bond_perception_skipped:source_format_not_perceived") !== -1,
      "the raw warning is listed verbatim");
    assert(text(notes).indexOf("导入时诊断 1 条") !== -1, "diagnostics stay a count, not a findings list");
    // The notes never leak into the plan or the capability level.
    assertEq(byAttr(root, "data-plan-step", "step-1").length, 1, "the plan is unaffected");
    assertEq(byAttr(root, "data-plan-level", "plan").length, 1);
    xyz.instance.dispose();

    // (b) perception ran, the IR genuinely lists no bonds → the other sentence.
    const empty = await mountPanel(sandbox, dom, {
      context: makeContext({
        structureRef: Object.assign(sourceRef("CCN"), {
          ir: { kind: "molecular", payload: Object.assign({}, IR.payload, { bonds: [] }) },
          import: {
            ir_digest: "v2:def",
            source: { kind: "molfile" },
            warnings: [],
            foundation: { available: true, reason: null },
            diagnostics_count: 0,
          },
        }),
      }),
    });
    const emptyRoot = await runTo(empty);
    const emptyBonds = byAttr(emptyRoot, "data-plan-bond-claim", "empty")[0];
    assert(!!emptyBonds, "the genuinely bond-less case has its own state");
    assert(text(emptyBonds).indexOf("该 IR 未包含任何键") !== -1);
    assert(text(emptyBonds).indexOf("未感知到键") === -1, "it must NOT claim perception was skipped");

    // (c) the pure rule behind it.
    assertEq(pure.bondClaim(null, { payload: { bonds: [] } }), null);
    assertEq(pure.bondClaim({ warnings: [], foundation: { available: true, reason: "" } }, { payload: { bonds: [] } }),
      { state: "empty", code: "", reason: "" });
    assertEq(pure.bondClaim({ warnings: [], foundation: { available: false, reason: "no_provider" } }, { payload: { bonds: [] } }),
      { state: "unperceived", code: "", reason: "no_provider" });
    assertEq(pure.bondClaim({ warnings: [], foundation: { available: true, reason: "" } }, { payload: { bonds: [{}, {}] } }), null,
      "bonds present → nothing to explain");
    assertEq(pure.readImport({ import: { warnings: ["w"], foundation: { available: true }, diagnostics_count: 0 } }).warnings, ["w"]);
    assertEq(pure.readIrMissing({ ir_missing: { reason: "unavailable", status: 404 } }).status, 404);
    empty.instance.dispose();
  });

  await test("plan-preview: a 422 input_invalid shows the IR rule and field path", async function () {
    const { sandbox, dom } = load();
    const panel = await mountPanel(sandbox, dom, {
      run: () => {
        const error = new Error("HTTP 422");
        error.status = 422;
        error.body = {
          detail: {
            code: "input_invalid",
            message: "ir.kind: unknown Chemical IR kind",
            params: { rule: "ir_kind_unknown", where: "ir" },
            retryable: false,
          },
        };
        return Promise.reject(error);
      },
    });
    const root = await runTo(panel);
    assertEq(root.getAttribute("data-plan-phase"), "error");
    const notice = byAttr(root, "data-plan-notice", "input")[0];
    assert(!!notice, "the input-rejection notice is rendered");
    assert(text(notice).indexOf("input_invalid") !== -1, "the closed code is named");
    assert(text(notice).indexOf("ir_kind_unknown") !== -1, "params.rule is shown");
    assert(text(notice).indexOf("位置：ir") !== -1, "params.where is shown");
    assertEq(byAttr(root, "data-plan-level", "plan").length, 0, "no plan was invented");
    assert(!!buttons(root).find((b) => b.getAttribute("data-plan-action") === "retry"), "retry is offered");
    panel.instance.dispose();
  });

  await test("plan-preview: dispose unsubscribes and clears the host", async function () {
    const { sandbox, dom } = load();
    const panel = await mountPanel(sandbox, dom);
    const root = await runTo(panel);
    assert(!!root);
    assert(panel.ctx.count() === 1, "the panel subscribes to the workspace context");
    panel.instance.dispose();
    assertEq(panel.host.children.length, 0);
    assertEq(panel.ctx.count(), 0);
  });
};
