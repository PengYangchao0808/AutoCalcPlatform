/* ACP 2.0 module test — chemistry-diagnostics (ACP3 A-PR7, read-only).
 *
 * Pinned:
 *   - registration: descriptor id/provides/binds/interfaceVersion, factory
 *     exposes {mount, updateContext, loadSource, runDiagnostics, suspend,
 *     resume, dispose};
 *   - SERVER-AUTHORITATIVE (ANTI-UI-02): severity/code/cause/action/counts are
 *     rendered from the payload; an unknown severity is dropped and counted,
 *     never guessed into a group; a counts/detail disagreement is reported
 *     instead of silently picking one;
 *   - five states, never conflated: 未检查 (no report yet) ≠ 检查通过 (0 findings)
 *     ≠ 诊断完成 (n findings) ≠ 不可用 (route absent) ≠ 失败 (+retry);
 *   - 不可用 offers no fake plan and no enabled run control (degradation when
 *     /api/v2/chemistry/diagnostics is not deployed);
 *   - staleness: a different input keeps the report but marks it stale with the
 *     reason; the same input does not;
 *   - a11y: the status line is an aria-live region, the preview_only badge is
 *     always present, long codes are real text (wrappable), copy is a button;
 *   - read-only: the panel's only request is the injected diagnostics read — no
 *     task/journal call, no polling;
 *   - dispose clears the host and ignores a late response.
 */
"use strict";

module.exports.register = async function (h) {
  const { test, assert, assertEq, loadScript, makeSandbox } = h;
  const MODULE_PATH = "js/modules/chemistry-diagnostics/module.js";
  const SCHEMA = "acp3.chemistry.diagnostics.v1";

  const flush = async (n = 12) => {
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

  /** First non-null value of `name` on the root or any descendant. */
  function attrValue(root, name) {
    const hit = [root].concat(walk(root)).find((n) => n.getAttribute && n.getAttribute(name) !== null);
    return hit ? hit.getAttribute(name) : null;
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
      revision: 1,
      source: {
        artifact_id: "asset-1",
        digest: "a".repeat(64),
        relative_path: "imports/asset-1.xyz",
        index_map: [{ atom_uid: "a1", source_index: 0 }],
      },
      charge: { unknown_reason: "not_specified" },
      multiplicity: { unknown_reason: "not_specified" },
      atoms: [{ atom_uid: "a1", element: "C", isotope: { unknown_reason: "not_specified" }, formal_charge: { unknown_reason: "not_specified" }, radical_electrons: { unknown_reason: "not_specified" } }],
      bonds: [],
      stereo: { status: "unknown", centers: [], double_bonds: [] },
    },
  };

  function sourceRef(content, extra) {
    return Object.assign({
      source: "structure-import",
      kind: "inline-xyz",
      text: "2\nH2\nH 0 0 0\nH 0 0 0.74",
      content: content == null ? "CCO" : content,
      format: "auto",
      filename: "",
      asset: { formula: "C2H6O", atom_count: 9 },
      ir: IR,
    }, extra || {});
  }

  const REPORT = {
    schema: SCHEMA,
    preview_only: true,
    project_id: "proj-a",
    ir_kind: "molecular_ir",
    ir_digest: "sha256:" + "a".repeat(64),
    revision: 3,
    counts: { error: 2, warning: 1, info: 1 },
    diagnostics: [
      {
        code: "chem.ir.duplicate_atom_uid",
        severity: "error",
        object_kind: "atom",
        object_uid: "a7",
        field_path: "molecules[0].atoms[7].uid",
        cause: "两个原子使用了同一个 uid。",
        action: "把其中一个原子改成唯一 uid。",
        retryable: false,
        detail: { index: 7, uid: "a7", weight: 1.5, nested: { x: 1 } },
      },
      {
        code: "chem.ir.charge_multiplicity_parity",
        severity: "error",
        object_kind: "molecular_ir",
        object_uid: "mol-0",
        field_path: "molecules[0].charge",
        cause: "电荷与多重度奇偶性不一致。",
        action: "调整电荷或多重度，使二者奇偶性一致。",
        retryable: false,
        detail: { charge: 1, multiplicity: 2 },
      },
      {
        code: "chem.ir.stereo_center_unknown",
        severity: "warning",
        object_kind: "atom",
        object_uid: "a3",
        field_path: "molecules[0].atoms[3].stereo",
        cause: "该手性中心未标注构型。",
        action: "补标 R/S，或声明该中心未知。",
        retryable: false,
        detail: {},
      },
      {
        code: "chem.research.empty_hypotheses",
        severity: "info",
        object_kind: "research_ir",
        object_uid: "research-0",
        field_path: "research.hypotheses",
        cause: "研究计划没有假设列表。",
        action: "补充假设，或明确说明这是探索性研究。",
        retryable: false,
        detail: {},
      },
      {
        code: "chem.future.unknown_code",
        severity: "critical",
        object_kind: "atom",
        object_uid: "a9",
        field_path: "molecules[0].atoms[9]",
        cause: "未知严重级。",
        action: "无。",
        retryable: false,
        detail: {},
      },
    ],
    report_fingerprint: "sha256:" + "b".repeat(64),
  };

  function load() {
    const dom = makeDom();
    const sandbox = makeSandbox({ document: dom.document, setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {} });
    loadScript(MODULE_PATH, sandbox);
    return { sandbox, dom };
  }

  function mountPanel(sandbox, dom, options) {
    options = options || {};
    const calls = [];
    const source = {
      runDiagnostics(params) {
        calls.push(params);
        if (options.run) return options.run(params, calls.length);
        return Promise.resolve({ available: true, status: 200, route: "/chemistry/diagnostics", reason: null, payload: REPORT });
      },
    };
    const ctx = options.context || makeContext({ structureRef: options.ref === null ? null : (options.ref || sourceRef()) });
    const instance = sandbox.ACPNextModules["chemistry-diagnostics"].factory({
      doc: dom.document,
      diagnosticsSource: source,
      context: ctx,
    });
    const host = dom.document.createElement("div");
    return Promise.resolve(instance.mount(host, { context: ctx })).then(() => ({ instance, host, ctx, calls }));
  }

  await test("chemistry-diagnostics: descriptor provides chemistry.diagnostics and binds structureRef", function () {
    const { sandbox } = load();
    const entry = sandbox.ACPNextModules["chemistry-diagnostics"];
    assert(!!entry, "module registered");
    assertEq(entry.descriptor.id, "chemistry-diagnostics");
    assertEq(entry.descriptor.interfaceVersion, 1);
    assertEq(entry.descriptor.version, "0.1.0");
    assertEq(entry.descriptor.provides, ["chemistry.diagnostics"]);
    assertEq(entry.descriptor.binds, ["structureRef"]);
    assertEq(entry.descriptor.hosts, ["acp-web"]);
    assertEq(typeof entry.factory, "function");
    assertEq(sandbox.ACPNextChemistryDiagnostics.DIAGNOSTICS_SCHEMA, SCHEMA);
    const instance = entry.factory({});
    ["mount", "updateContext", "loadSource", "runDiagnostics", "suspend", "resume", "dispose"].forEach((name) => {
      assertEq(typeof instance[name], "function", name + " is part of the instance contract");
    });
  });

  await test("chemistry-diagnostics: findings are grouped by severity and an unknown severity is dropped, never guessed", function () {
    const { sandbox } = load();
    const pure = sandbox.ACPNextChemistryDiagnostics;
    const grouped = pure.groupFindings(REPORT);
    assertEq(grouped.groups.error.length, 2);
    assertEq(grouped.groups.warning.length, 1);
    assertEq(grouped.groups.info.length, 1);
    assertEq(grouped.total, 4);
    assertEq(grouped.dropped, 1, "the unknown severity is counted as dropped");

    const counts = pure.readCounts(REPORT, grouped.groups);
    assertEq(counts.reported, true);
    assertEq(counts.detail, { error: 2, warning: 1, info: 1 });
    // The server counted 2/1/1 and the detail list holds the same 2/1/1 usable
    // entries, so the two agree; the dropped severity is reported separately.
    assertEq(counts.matches, true);
    assertEq(counts.counts, { error: 2, warning: 1, info: 1 });

    const noCounts = pure.readCounts({ diagnostics: [] }, { error: [], warning: [], info: [] });
    assertEq(noCounts.reported, false);
    assertEq(noCounts.matches, true, "absent counts fall back to the detail list without a warning");

    const mismatch = pure.readCounts({ counts: { error: 5, warning: 0, info: 0 }, diagnostics: [] }, { error: [], warning: [], info: [] });
    assertEq(mismatch.matches, false, "a real disagreement is surfaced, not resolved silently");
  });

  await test("chemistry-diagnostics: detail pairs keep only scalars, and the source change tag is stable per input", function () {
    const { sandbox } = load();
    const pure = sandbox.ACPNextChemistryDiagnostics;
    const pairs = pure.detailPairs(REPORT.diagnostics[0].detail);
    // The wire schema allows integer|string only, so whatever scalar the server
    // sends is rendered verbatim; a nested object is not evidence and is skipped.
    assertEq(pairs, [
      { key: "index", value: "7" },
      { key: "uid", value: "a7" },
      { key: "weight", value: "1.5" },
    ], "nested objects are not rendered as evidence");
    assertEq(pure.detailPairs(null), []);

    const a = pure.sourceTag(sourceRef("CCO"));
    const b = pure.sourceTag(sourceRef("CCO"));
    const c = pure.sourceTag(sourceRef("CCN"));
    assertEq(a, b, "the same input yields the same tag");
    assert(a !== c, "a different input yields a different tag");
    assertEq(pure.sourceTag(null), "");
    assertEq(pure.isReportPayload(REPORT), true);
    assertEq(pure.isReportPayload({ schema: "acp3.chemistry.plan-preview.v1" }), false);
  });

  await test("chemistry-diagnostics: 未检查 and 检查通过 are different states, and the preview badge is always visible", async function () {
    const { sandbox, dom } = load();
    const first = await mountPanel(sandbox, dom, {
      run: () => Promise.resolve({
        available: true, status: 200, route: "/chemistry/diagnostics", reason: null,
        payload: Object.assign({}, REPORT, { counts: { error: 0, warning: 0, info: 0 }, diagnostics: [] }),
      }),
    });
    const root = first.host.children[0];
    assertEq(root.getAttribute("data-diag-phase"), "unchecked", "no report yet is 未检查, not 检查通过");
    assertEq(text(byAttr(root, "data-diag-badge", "preview_only")[0]).indexOf("仅预览") >= 0, true);
    const state = walk(root).find((n) => n.getAttribute && n.getAttribute("aria-live") === "polite");
    assert(!!state, "the status line is a live region");
    assert(text(root).indexOf("未检查") !== -1);
    assert(text(root).indexOf("检查通过") === -1, "未检查 must not be phrased as a pass");

    const run = buttons(root).find((b) => b.getAttribute("data-diag-action") === "run");
    assert(!!run, "a run control exists");
    assertEq(run.disabled, false, "it is enabled once a structure is present");
    run.fire("click");
    await flush();

    assertEq(root.getAttribute("data-diag-phase"), "report");
    assert(text(root).indexOf("检查通过") !== -1, "0 findings is 检查通过");
    assertEq(attrValue(root, "data-diag-total"), "0");
    first.instance.dispose();
    assertEq(first.host.children.length, 0, "dispose clears the host");
  });

  await test("chemistry-diagnostics: a report renders counts, code, locator, cause and action per finding", async function () {
    const { sandbox, dom } = load();
    const panel = await mountPanel(sandbox, dom);
    const root = panel.host.children[0];
    buttons(root).find((b) => b.getAttribute("data-diag-action") === "run").fire("click");
    await flush();

    assertEq(root.getAttribute("data-diag-phase"), "report");
    assertEq(attrValue(root, "data-diag-total"), "4", "four usable findings");
    const groups = byAttr(root, "data-diag-group", "error");
    assertEq(groups.length, 1, "the error group exists");
    assert(text(groups[0]).indexOf("错误 (2)") !== -1, "the group heading prints the word AND the count");
    assert(text(root).indexOf("警告 (1)") !== -1, "warning group heading");
    assert(text(root).indexOf("提示 (1)") !== -1, "info group heading");

    const codes = walk(root).filter((n) => String(n.className).indexOf("acp-diag-code") !== -1);
    assertEq(codes.length, 4);
    assertEq(codes[0].textContent, "chem.ir.duplicate_atom_uid", "the code is rendered verbatim");
    assert(text(root).indexOf("molecules[0].atoms[7].uid") !== -1, "field locator");
    assert(text(root).indexOf("a7") !== -1, "object uid");
    assert(text(root).indexOf("两个原子使用了同一个 uid。") !== -1, "cause");
    assert(text(root).indexOf("把其中一个原子改成唯一 uid。") !== -1, "action");
    assert(text(root).indexOf("重试不适用") !== -1, "retryable:false is stated, not implied");

    const copies = buttons(root).filter((b) => String(b.className).indexOf("acp-diag-copy") !== -1);
    assertEq(copies.length, 4, "every code has a copy control");
    assert(copies[0].getAttribute("aria-label").indexOf("chem.ir.duplicate_atom_uid") !== -1, "the copy control names its code");

    // The counts summary is at the top, as words.
    const counts = byAttr(root, "data-diag-count", "error")[0];
    assertEq(text(counts), "错误 2");

    // Provenance is what the server sent, verbatim.
    assert(text(root).indexOf(REPORT.ir_digest) !== -1, "ir_digest is shown verbatim");
    assert(text(root).indexOf(REPORT.report_fingerprint) !== -1, "report fingerprint is shown verbatim");

    // Read-only: exactly one diagnostics read carrying the IR envelope, no
    // task/journal request.
    assertEq(panel.calls.length, 1);
    assertEq(panel.calls[0].ir.kind, "molecular", "the request carries the Chemical IR, not free text");
    assertEq(panel.calls[0].ir.payload.revision, 1);
    assertEq(panel.calls[0].projectId, "proj-a");
    assertEq(panel.calls[0].content, undefined, "no text-content field is sent");
    panel.instance.dispose();
  });

  await test("chemistry-diagnostics: an absent route degrades honestly — no fake report, no enabled run control", async function () {
    const { sandbox, dom } = load();
    const panel = await mountPanel(sandbox, dom, {
      run: () => Promise.resolve({ available: false, status: 404, route: "/chemistry/diagnostics", reason: "route_absent", payload: null }),
    });
    const root = panel.host.children[0];
    buttons(root).find((b) => b.getAttribute("data-diag-action") === "run").fire("click");
    await flush();

    assertEq(root.getAttribute("data-diag-phase"), "unavailable");
    assertEq(root.getAttribute("data-diag-available"), "false");
    const notice = byAttr(root, "data-diag-notice", "unavailable")[0];
    assert(!!notice, "the unavailable notice is rendered");
    assert(text(notice).indexOf("/chemistry/diagnostics") !== -1, "the exact missing route is named");
    assert(text(notice).indexOf("404") !== -1, "the HTTP status is named");
    assert(text(notice).indexOf("没有生成任何替代结果") !== -1, "the notice states no substitute was made");
    assertEq(byAttr(root, "data-diag-group", "error").length, 0, "no findings were invented");
    assertEq(attrValue(root, "data-diag-total"), null, "no counts were invented");
    const run = buttons(root).find((b) => b.getAttribute("data-diag-action") === "run");
    assertEq(run.disabled, true, "the run control is disabled while the endpoint is absent");
    panel.instance.dispose();
  });

  await test("chemistry-diagnostics: a schema-mismatched 2xx body is treated as unavailable", async function () {
    const { sandbox, dom } = load();
    const panel = await mountPanel(sandbox, dom, {
      run: () => Promise.resolve({ available: false, status: 200, route: "/chemistry/diagnostics", reason: "schema_mismatch", payload: null }),
    });
    const root = panel.host.children[0];
    buttons(root).find((b) => b.getAttribute("data-diag-action") === "run").fire("click");
    await flush();
    assertEq(root.getAttribute("data-diag-phase"), "unavailable");
    assert(text(root).indexOf("不是 acp3.chemistry.diagnostics.v1") !== -1, "the schema mismatch is named");
    panel.instance.dispose();
  });

  await test("chemistry-diagnostics: a real failure is 诊断失败 + retry, and is never shown as an empty pass", async function () {
    const { sandbox, dom } = load();
    let attempt = 0;
    const panel = await mountPanel(sandbox, dom, {
      run: () => {
        attempt += 1;
        if (attempt === 1) {
          const error = new Error("HTTP 500");
          error.status = 500;
          return Promise.reject(error);
        }
        return Promise.resolve({ available: true, status: 200, route: "/chemistry/diagnostics", reason: null, payload: REPORT });
      },
    });
    const root = panel.host.children[0];
    buttons(root).find((b) => b.getAttribute("data-diag-action") === "run").fire("click");
    await flush();
    assertEq(root.getAttribute("data-diag-phase"), "error");
    assert(text(root).indexOf("诊断失败") !== -1, "the failure is named");
    assert(text(root).indexOf("检查通过") === -1, "a failure never reads as a pass");
    const retry = buttons(root).find((b) => b.getAttribute("data-diag-action") === "retry");
    assert(!!retry, "retry is offered");
    retry.fire("click");
    await flush();
    assertEq(root.getAttribute("data-diag-phase"), "report");
    assertEq(attempt, 2);
    panel.instance.dispose();
  });

  await test("chemistry-diagnostics: a changed input keeps the report but marks it stale with the reason", async function () {
    const { sandbox, dom } = load();
    const panel = await mountPanel(sandbox, dom);
    const root = panel.host.children[0];
    buttons(root).find((b) => b.getAttribute("data-diag-action") === "run").fire("click");
    await flush();
    assertEq(root.getAttribute("data-diag-phase"), "report");
    assertEq(root.getAttribute("data-diag-stale"), "false");

    // Same input echoed back by the context: still fresh, no extra read.
    panel.ctx.push({ structureRef: sourceRef("CCO") });
    await flush();
    assertEq(root.getAttribute("data-diag-stale"), "false", "the same input does not invalidate the report");
    assertEq(panel.calls.length, 1);

    // A different structure: the report is kept, dimmed, and explained.
    panel.ctx.push({ structureRef: sourceRef("CCN") });
    await flush();
    assertEq(root.getAttribute("data-diag-phase"), "report", "the report is not thrown away on navigation");
    assertEq(root.getAttribute("data-diag-stale"), "true");
    const notice = byAttr(root, "data-diag-notice", "stale")[0];
    assert(!!notice, "a stale notice explains why");
    assert(text(notice).indexOf("输入已更换") !== -1, "the stale reason is the changed input");
    assert(text(root).indexOf("chem.ir.duplicate_atom_uid") !== -1, "the old findings are still readable");
    assertEq(panel.calls.length, 1, "becoming stale does not fire a read");

    // A project switch is its own reason.
    panel.ctx.push({ projectId: "proj-b" });
    await flush();
    assert(text(byAttr(root, "data-diag-notice", "stale")[0]).indexOf("项目已切换") !== -1, "a project switch is its own reason");
    panel.instance.dispose();
  });

  await test("chemistry-diagnostics: 「用该结构做化学诊断」 runs exactly once per input", async function () {
    const { sandbox, dom } = load();
    const ref = sourceRef("CCO", { action: "diagnose" });
    const panel = await mountPanel(sandbox, dom, { ref });
    await flush();
    assertEq(panel.calls.length, 1, "the explicit next action runs one read");
    const root = panel.host.children[0];
    assertEq(root.getAttribute("data-diag-phase"), "report");
    // A navigation echo with the same reference must not re-run.
    panel.ctx.push({ structureRef: sourceRef("CCO", { action: "diagnose" }) });
    await flush();
    assertEq(panel.calls.length, 1, "an echo of the same input never re-runs");
    panel.instance.dispose();
  });

  await test("chemistry-diagnostics: without a Chemical IR the panel is 未就绪 and sends nothing", async function () {
    const { sandbox, dom } = load();
    // A parsed structure with no `ir`: exactly what /structures/parse gives today.
    const ref = Object.assign(sourceRef("CCO", { action: "diagnose" }), { ir: null });
    const panel = await mountPanel(sandbox, dom, { ref });
    await flush();
    const root = panel.host.children[0];
    assertEq(root.getAttribute("data-diag-phase"), "blocked", "未就绪 is its own phase");
    assertEq(panel.calls.length, 0, "nothing is sent without an IR — no fabricated envelope");
    const notice = byAttr(root, "data-diag-notice", "blocked")[0];
    assert(!!notice, "the not-ready notice is rendered");
    assert(text(notice).indexOf("缺少 Chemical IR") !== -1);
    assert(text(notice).indexOf("source.digest") !== -1, "the missing server-produced fields are named");
    assert(text(notice).indexOf("导入 → Chemical IR") !== -1, "the follow-up step is named");
    const run = buttons(root).find((b) => b.getAttribute("data-diag-action") === "run");
    assertEq(run.disabled, true, "the run control is disabled while there is no IR");
    assertEq(run.getAttribute("aria-disabled"), "true");
    assertEq(byAttr(root, "data-diag-counts", undefined).length, 0);
    // Gaining an IR for the same text flips the panel to 未检查 (not 未就绪).
    panel.ctx.push({ structureRef: sourceRef("CCO") });
    await flush();
    assertEq(root.getAttribute("data-diag-phase"), "unchecked");
    assertEq(buttons(root).find((b) => b.getAttribute("data-diag-action") === "run").disabled, false);
    panel.instance.dispose();
  });

  await test("chemistry-diagnostics: 未就绪 repeats the import step's own reason", async function () {
    const { sandbox, dom } = load();
    const ref = Object.assign(sourceRef("CCO"), {
      ir: null,
      import: null,
      ir_missing: { reason: "format", format: "log" },
    });
    const panel = await mountPanel(sandbox, dom, { ref });
    await flush();
    const root = panel.host.children[0];
    assertEq(root.getAttribute("data-diag-phase"), "blocked");
    const notice = byAttr(root, "data-diag-notice", "blocked")[0];
    assert(text(notice).indexOf("文档类型 log 还没有导入路径") !== -1, "the recorded import reason is shown verbatim");

    const rejected = await mountPanel(sandbox, dom, {
      ref: Object.assign(sourceRef("CCO"), { ir: null, import: null, ir_missing: { reason: "rejected", code: "input_invalid" } }),
    });
    await flush();
    const rejectedRoot = rejected.host.children[0];
    assert(text(byAttr(rejectedRoot, "data-diag-notice", "blocked")[0]).indexOf("服务端拒绝了这次导入：input_invalid") !== -1);
    panel.instance.dispose();
    rejected.instance.dispose();
  });

  await test("chemistry-diagnostics: import warnings are their own block and an empty bond list is worded honestly", async function () {
    const { sandbox, dom } = load();
    const pure = sandbox.ACPNextChemistryDiagnostics;

    // (a) XYZ import: perception did not run → 未感知到键, NOT "the species has no bonds".
    const unperceived = await mountPanel(sandbox, dom, {
      ref: Object.assign(sourceRef("CCO"), {
        import: {
          ir_digest: "v2:abc",
          source: { kind: "xyz", digest: "sha256:" + "a".repeat(64), relative_path: "imports/x.xyz" },
          warnings: ["bond_perception_skipped:source_format_not_perceived"],
          foundation: { available: false, reason: "format_not_supported" },
          diagnostics_count: 2,
        },
      }),
    });
    await flush();
    const root = unperceived.host.children[0];
    const notes = byAttr(root, "data-diag-import", "notes")[0];
    assert(!!notes, "the import-notes block exists");
    assertEq(notes.hidden, false);
    const bonds = byAttr(root, "data-diag-bond-claim", "unperceived")[0];
    assert(!!bonds, "the bond claim is marked unperceived");
    const bondText = text(bonds);
    assert(bondText.indexOf("未感知到键") !== -1, "the phrase 未感知到键 is used");
    assert(bondText.indexOf("不代表该物种没有键") !== -1, "it explicitly refuses the other reading");
    assert(bondText.indexOf("format_not_supported") !== -1, "the foundation reason is named");
    assert(text(notes).indexOf("bond_perception_skipped:source_format_not_perceived") !== -1,
      "the raw warning is listed verbatim");
    assert(text(notes).indexOf("导入时诊断 2 条") !== -1, "diagnostics are only a count here");
    assertEq(byAttr(root, "data-diag-group", "error").length, 0, "import notes never become findings");
    assertEq(attrValue(root, "data-diag-total"), null, "and never change the counts");

    // (b) perception ran and the IR genuinely lists no bonds → the OTHER sentence.
    const empty = await mountPanel(sandbox, dom, {
      ref: Object.assign(sourceRef("CCN"), {
        ir: { kind: "molecular", payload: Object.assign({}, IR.payload, { bonds: [] }) },
        import: {
          ir_digest: "v2:def",
          source: { kind: "molfile" },
          warnings: [],
          foundation: { available: true, reason: null },
          diagnostics_count: 0,
        },
      }),
    });
    await flush();
    const emptyRoot = empty.host.children[0];
    const emptyBonds = byAttr(emptyRoot, "data-diag-bond-claim", "empty")[0];
    assert(!!emptyBonds, "the genuinely bond-less case has its own state");
    assert(text(emptyBonds).indexOf("该 IR 未包含任何键") !== -1, "its own sentence");
    assert(text(emptyBonds).indexOf("未感知到键") === -1, "it must NOT claim perception was skipped");

    // (c) an IR that carries bonds explains nothing at all.
    const withBonds = {
      kind: "molecular",
      payload: Object.assign({}, IR.payload, { bonds: [{ a_uid: "a1", b_uid: "a1", order: 1 }] }),
    };
    assertEq(pure.bondClaim(null, withBonds), null, "no claim without import provenance");
    assertEq(pure.bondClaim({ warnings: [], foundation: { available: true, reason: "" } }, withBonds), null,
      "bonds present → nothing to explain");
    assertEq(pure.bondClaim({ warnings: ["bond_perception_skipped:x"], foundation: null }, withBonds),
      { state: "unperceived", code: "bond_perception_skipped:x", reason: "" });
    unperceived.instance.dispose();
    empty.instance.dispose();
  });

  await test("chemistry-diagnostics: the panel never computes the import facts it prints", function () {
    const { sandbox } = load();
    const pure = sandbox.ACPNextChemistryDiagnostics;
    const info = pure.readImport({
      import: {
        ir_digest: "v2:abc",
        source: { kind: "xyz" },
        warnings: ["a", "b"],
        foundation: { available: true, reason: "x" },
        diagnostics_count: 3,
      },
    });
    assertEq(info.ir_digest, "v2:abc");
    assertEq(info.source_kind, "xyz");
    assertEq(info.warnings, ["a", "b"]);
    assertEq(info.foundation, { available: true, reason: "x" });
    assertEq(info.diagnostics_count, 3);
    assertEq(pure.readImport(null), null);
    assertEq(pure.readImport({}), null);
    assertEq(pure.readIrMissing({ ir_missing: { reason: "project" } }).reason, "project");
    assertEq(pure.readIrMissing({}), null);
  });

  await test("chemistry-diagnostics: a 422 input_invalid shows the IR rule and field path", async function () {
    const { sandbox, dom } = load();
    const panel = await mountPanel(sandbox, dom, {
      run: () => {
        const error = new Error("HTTP 422");
        error.status = 422;
        error.body = {
          detail: {
            code: "input_invalid",
            message: "ir.payload: source.digest must be a lowercase sha256 digest",
            params: { rule: "ir_payload_invalid", where: "source.digest" },
            retryable: false,
          },
        };
        return Promise.reject(error);
      },
    });
    const root = panel.host.children[0];
    buttons(root).find((b) => b.getAttribute("data-diag-action") === "run").fire("click");
    await flush();
    assertEq(root.getAttribute("data-diag-phase"), "error");
    const notice = byAttr(root, "data-diag-notice", "input")[0];
    assert(!!notice, "the input-rejection notice is rendered");
    assert(text(notice).indexOf("input_invalid") !== -1, "the closed code is named");
    assert(text(notice).indexOf("ir_payload_invalid") !== -1, "params.rule is shown");
    assert(text(notice).indexOf("source.digest") !== -1, "params.where is shown");
    assertEq(byAttr(root, "data-diag-group", "error").length, 0, "no findings were invented");
    const retry = buttons(root).find((b) => b.getAttribute("data-diag-action") === "retry");
    assert(!!retry, "retry is offered after a rejected request");
    panel.instance.dispose();
  });

  await test("chemistry-diagnostics: dispose unsubscribes, clears listeners and drops a late response", async function () {
    const { sandbox, dom } = load();
    let release = null;
    const panel = await mountPanel(sandbox, dom, {
      run: () => new Promise((resolve) => { release = () => resolve({ available: true, status: 200, route: "/chemistry/diagnostics", reason: null, payload: REPORT }); }),
    });
    const root = panel.host.children[0];
    buttons(root).find((b) => b.getAttribute("data-diag-action") === "run").fire("click");
    await flush();
    assertEq(root.getAttribute("data-diag-phase"), "running");
    panel.instance.dispose();
    release();
    await flush();
    assertEq(panel.host.children.length, 0, "the host stays empty");
    assertEq(panel.ctx.count(), 0, "the context subscription was released");
  });

  /* ── structure-import hand-off (the intake half of the loop) ─────────── */

  await test("structure-import: a successful parse offers the two next actions and hands off without submitting", async function () {
    const dom = makeDom();
    const requests = [];
    const focusPatches = [];
    const loadSourceCalls = [];
    const switched = [];
    const panelInstance = { loadSource(ref) { loadSourceCalls.push(ref); } };
    const sandbox = makeSandbox({
      document: dom.document,
      setTimeout: (fn) => { fn(); return 1; },
      clearTimeout: () => {},
      navigator: {},
    });
    sandbox.ACPShell = {
      env: { apiBase: () => "/api/v1" },
      i18n: { t: (key) => key },
      context: {
        setFocus(patch) { focusPatches.push(patch); return patch; },
      },
      layout: {
        findPanelFor(binds, provides) {
          if (provides === "chemistry.diagnostics") return { instanceId: "chemistry-diagnostics", workspaceId: "config", instance: panelInstance };
          return null;
        },
        switchWorkspace(workspaceId, opts) { switched.push([workspaceId, opts && opts.focusTarget]); },
      },
    };
    sandbox.ACPClient = {
      transport: {
        request(path, opts) {
          requests.push({ path, opts });
          return Promise.resolve({ ok: true, structures: [{ xyz: "3\nCCO\nC 0 0 0\nC 1.5 0 0\nO 2.0 1.2 0", formula: "C2H6O", atom_count: 9, charge: 0, multiplicity: 1 }] });
        },
      },
    };
    loadScript("js/modules/structure-import/module.js", sandbox);
    const instance = sandbox.ACPNextModules["structure-import"].factory({ commands: { openStructure() {}, openConfiguration() {} } });
    const host = dom.document.createElement("div");
    instance.mount(host);

    const root = host.children[0];
    // The honest notice is markup (it shipped as innerHTML) — check the source of
    // truth rather than the flattened text.
    const notice = walk(root).find((n) => String(n.className).indexOf("acp-import-notice") !== -1);
    assert(!!notice, "the notice element is still there");
    assert(text(notice).includes("分子绘制、ChemDraw 与截图识别暂不可用"), "unsupported import methods remain explicit");
    const next = walk(root).find((n) => String(n.className).indexOf("acp-import-next") !== -1);
    assert(!!next, "the next-actions section exists");
    assertEq(next.hidden, true, "it is hidden before a successful parse");

    const textarea = walk(root).find((n) => n.getAttribute && n.getAttribute("aria-label") === "结构内容");
    textarea.value = "CCO";
    const parse = buttons(root).find((b) => text(b) === "解析结构");
    parse.fire("click");
    await flush();

    assertEq(requests.length, 1, "exactly one request: the parse");
    assertEq(requests[0].path, "/api/v1/structures/parse");
    assertEq(next.hidden, false, "the next actions appear only after a successful parse");

    const diagnose = buttons(root).find((b) => b.getAttribute("data-import-next") === "diagnostics");
    const preview = buttons(root).find((b) => b.getAttribute("data-import-next") === "plan-preview");
    assert(!!diagnose && !!preview);
    assertEq(diagnose.disabled, false);
    assertEq(preview.disabled, false);

    diagnose.fire("click");
    await flush();

    assertEq(requests.length, 1, "the hand-off submits nothing");
    assertEq(focusPatches.length, 1, "the source reference is published to the workspace context");
    const ref = focusPatches[0].structureRef;
    assertEq(ref.source, "structure-import");
    assertEq(ref.content, "CCO", "the imported text travels verbatim");
    assertEq(ref.format, "auto");
    assertEq(ref.action, "diagnose", "the click is recorded as the explicit intent");
    assertEq(ref.asset.formula, "C2H6O");
    assertEq(switched, [["config", "chemistry-diagnostics"]], "the shell focuses the owning panel");
    assertEq(loadSourceCalls.length, 1, "a mounted panel receives the same reference");
    assertEq(loadSourceCalls[0].content, "CCO");

    // The plan-preview hand-off resolves to no panel in this layout: it says so
    // and never falls back to a silent no-op.
    preview.fire("click");
    await flush();
    const status = walk(root).find((n) => String(n.className).indexOf("acp-import-next-status") !== -1);
    assert(text(status).indexOf("没有计划预览面板") !== -1);
    instance.dispose();
  });

  /* ── structure-import → POST /chemistry/import → Chemical IR (UI-05b) ── */

  function mountImportHarness(options) {
    options = options || {};
    const dom = makeDom();
    const requests = [];
    const importCalls = [];
    const focusPatches = [];
    const loadSourceCalls = [];
    const sandbox = makeSandbox({
      document: dom.document,
      setTimeout: (fn) => { fn(); return 1; },
      clearTimeout: () => {},
      navigator: {},
    });
    sandbox.ACPShell = {
      env: { apiBase: () => "/api/v1" },
      i18n: { t: (key) => key },
      context: { setFocus(patch) { focusPatches.push(patch); return patch; } },
      layout: {
        findPanelFor(binds, provides) {
          if (provides === "chemistry.diagnostics") {
            return { instanceId: "chemistry-diagnostics", workspaceId: "config", instance: { loadSource(ref) { loadSourceCalls.push(ref); } } };
          }
          return null;
        },
        switchWorkspace() {},
      },
    };
    sandbox.ACPClient = {
      transport: {
        request(path) {
          requests.push(path);
          return Promise.resolve({
            ok: true,
            detected_format: options.detectedFormat === undefined ? "xyz" : options.detectedFormat,
            structures: [{
              xyz: "3\nCCO\nC 0 0 0\nC 1.5 0 0\nO 2.0 1.2 0",
              molfile: options.molfile === undefined ? null : options.molfile,
              formula: "C2H6O",
              atom_count: 9,
              charge: 0,
              multiplicity: 1,
            }],
          });
        },
      },
    };
    loadScript("js/modules/structure-import/module.js", sandbox);
    const instance = sandbox.ACPNextModules["structure-import"].factory({
      commands: { openStructure() {}, openConfiguration() {} },
      irSource: options.irSource === false ? null : {
        importIr(params) {
          importCalls.push(params);
          if (options.importRun) return options.importRun(params, importCalls.length);
          return Promise.resolve({
            available: true,
            status: 200,
            route: "/chemistry/import",
            reason: null,
            payload: {
              schema: "acp3.chemistry.import.v1",
              preview_only: true,
              project_id: "proj-a",
              ir: options.ir ? options.ir : IR,
              ir_digest: "v2:" + "c".repeat(64),
              revision: options.revision === undefined ? 1 : options.revision,
              source: {
                digest: options.sourceDigest || "sha256:" + "d".repeat(64),
                relative_path: "imports/x.xyz",
                kind: params.source.kind,
              },
              diagnostics: [{ code: "chem.ir.unknown_state", severity: "warning" }],
              warnings: options.warnings || ["bond_perception_skipped:source_format_not_perceived"],
              foundation: options.foundation || { available: false, reason: "format_not_supported" },
            },
          });
        },
      },
    });
    const host = dom.document.createElement("div");
    if (options.project !== false) instance.updateContext({ projectId: "proj-a" });
    instance.mount(host);
    return { sandbox, dom, instance, host, requests, importCalls, focusPatches, loadSourceCalls };
  }

  async function parseIn(harness, content) {
    const root = harness.host.children[0];
    const textarea = walk(root).find((n) => n.getAttribute && n.getAttribute("aria-label") === "结构内容");
    textarea.value = content;
    buttons(root).find((b) => text(b) === "解析结构").fire("click");
    await flush();
    return root;
  }

  function irBox(root) {
    return walk(root).find((n) => String(n.className).indexOf("acp-import-ir") === 0 || n.getAttribute("data-import-ir") !== null) || null;
  }

  await test("structure-import: an XYZ parse imports the IR server-side and carries it on the same reference", async function () {
    const harness = mountImportHarness();
    const root = await parseIn(harness, "3\nCCO\nC 0 0 0\nC 1.5 0 0\nO 2.0 1.2 0");

    assertEq(harness.requests.length, 1, "the parse is the only legacy request");
    assertEq(harness.importCalls.length, 1, "the IR import ran exactly once");
    const call = harness.importCalls[0];
    assertEq(call.projectId, "proj-a");
    assertEq(call.source.kind, "xyz", "an XYZ document is imported as xyz");
    assertEq(call.source.value, "3\nCCO\nC 0 0 0\nC 1.5 0 0\nO 2.0 1.2 0", "the value is exactly the parsed text");
    assertEq(call.source.relativePath, null);
    assertEq(call.source.charge, null, "charge 0 from the parse is a dataclass default — never forwarded");
    assertEq(call.source.multiplicity, null, "multiplicity 1 from the parse is a dataclass default — never forwarded");
    assertEq(call.formatHint, null);

    const box = irBox(root);
    assert(!!box && box.hidden === false, "the import result block is visible");
    assertEq(box.getAttribute("data-import-ir"), "ready");
    const boxText = text(box);
    assert(boxText.indexOf("导入结果（服务端生成）") !== -1, "the block names its server provenance");
    assert(boxText.indexOf("v2:") !== -1, "the IR digest is shown verbatim");
    assert(boxText.indexOf("未感知到键") !== -1, "an XYZ import says 未感知到键");
    assert(boxText.indexOf("不代表该物种没有键") !== -1, "and refuses the other reading");
    assert(byAttr(root, "data-import-warning", "bond_perception_skipped:source_format_not_perceived").length === 1,
      "the raw warning is listed as an import note");

    // The hand-off carries the server IR, so the panel can run immediately.
    buttons(root).find((b) => b.getAttribute("data-import-next") === "diagnostics").fire("click");
    await flush();
    const ref = harness.focusPatches[0].structureRef;
    assertEq(ref.ir.kind, "molecular", "the reference carries the server-built IR");
    assertEq(ref.ir.payload.revision, 1);
    assertEq(ref.import.ir_digest, "v2:" + "c".repeat(64), "and the import provenance");
    assertEq(ref.import.foundation.available, false);
    assertEq(ref.import.warnings, ["bond_perception_skipped:source_format_not_perceived"]);
    assertEq(ref.ir_missing, null, "nothing is missing once the IR exists");
    assertEq(harness.loadSourceCalls.length, 1);
    harness.instance.dispose();
  });

  await test("structure-import: the import kind follows the parsed document (molfile / smiles), never a guess", async function () {
    // A molfile document: the molblock is the perceivable one and wins.
    const mol = mountImportHarness({ detectedFormat: "mol", molfile: "\n  CCO\n\n  3  2  0  0\n" });
    await parseIn(mol, "\n  CCO\n\n  3  2  0  0\n");
    assertEq(mol.importCalls[0].source.kind, "molfile");
    // `run()` trims the textarea before parsing, so the parsed text — and only
    // that — is what the import sends.
    assertEq(mol.importCalls[0].source.value, "CCO\n\n  3  2  0  0", "exactly the text that was parsed");
    mol.instance.dispose();

    // A SMILES document.
    const smiles = mountImportHarness({ detectedFormat: "smiles" });
    await parseIn(smiles, "CCO");
    assertEq(smiles.importCalls[0].source.kind, "smiles");
    assertEq(smiles.importCalls[0].source.value, "CCO");
    smiles.instance.dispose();

    // A QC log has no import path: nothing is sent and the format is named.
    const log = mountImportHarness({ detectedFormat: "log" });
    const logRoot = await parseIn(log, "some orca output");
    assertEq(log.importCalls.length, 0, "no import is attempted for an unsupported document kind");
    assert(text(irBox(logRoot)).indexOf("文档类型 log 还没有导入路径") !== -1);
    assertEq(irBox(logRoot).getAttribute("data-import-ir"), "skipped");
    log.instance.dispose();
  });

  await test("structure-import: no project, an absent route and a 422 all stay honest", async function () {
    // (a) no project selected → the import is skipped with the project reason.
    const noProject = mountImportHarness({ project: false });
    const noProjectRoot = await parseIn(noProject, "CCO");
    assertEq(noProject.importCalls.length, 0);
    assertEq(irBox(noProjectRoot).getAttribute("data-import-ir"), "skipped");
    assert(text(irBox(noProjectRoot)).indexOf("未选择项目") !== -1);
    assertEq(buttons(noProjectRoot).find((b) => b.getAttribute("data-import-next") === "diagnostics").disabled, false,
      "the hand-off is still offered; the panel will explain the missing IR");
    noProject.instance.dispose();

    // (b) the endpoint is not deployed (404) → named, and no IR is invented.
    const absent = mountImportHarness({
      irSource: false,
      importRun: null,
    });
    absent.sandbox.ACPClient.chemistryPreview = {
      importIr: () => Promise.resolve({ available: false, status: 404, route: "/chemistry/import", reason: "route_absent", payload: null }),
    };
    const absentRoot = await parseIn(absent, "CCO");
    assertEq(irBox(absentRoot).getAttribute("data-import-ir"), "unavailable");
    assert(text(irBox(absentRoot)).indexOf("404") !== -1);
    assertEq(absent.instance._state.ir, null, "no IR is fabricated");
    absent.instance.dispose();

    // (c) a 422 input_invalid shows the rule and the field.
    const rejected = mountImportHarness({
      importRun: () => {
        const error = new Error("HTTP 422");
        error.status = 422;
        error.body = { detail: { code: "input_invalid", message: "source.value is empty", params: { rule: "source_value_missing", where: "source.value" }, retryable: false } };
        return Promise.reject(error);
      },
    });
    const rejectedRoot = await parseIn(rejected, "CCO");
    assertEq(irBox(rejectedRoot).getAttribute("data-import-ir"), "failed");
    const rejectedText = text(irBox(rejectedRoot));
    assert(rejectedText.indexOf("input_invalid") !== -1, "the closed code is named");
    assert(rejectedText.indexOf("source_value_missing") !== -1, "params.rule is shown");
    assert(rejectedText.indexOf("source.value") !== -1, "params.where is shown");
    rejected.instance.dispose();
  });

  await test("structure-import: charge/multiplicity are read from the server IR with provenance", async function () {
    // A molfile with `M  CHG` genuinely carries a charge: the server's provider
    // reads it, so the block must SHOW it (never suppress a real fact), sourced
    // from the IR — not from the parse response's default 0/1.
    const charged = mountImportHarness({
      detectedFormat: "mol",
      molfile: "mol\n  ACP\n\n  2  1  0  0\n",
      ir: {
        kind: "molecular",
        payload: Object.assign({}, IR.payload, { charge: 1, multiplicity: 2 }),
      },
      revision: 7,
    });
    const root = await parseIn(charged, "mol\n  ACP\n\n  2  1  0  0\n");
    const chargeRow = byAttr(root, "data-import-ir-value", "charge")[0];
    const multiplicityRow = byAttr(root, "data-import-ir-value", "multiplicity")[0];
    assert(!!chargeRow && !!multiplicityRow, "both rows exist in the intake block");
    assertEq(chargeRow.getAttribute("data-import-ir-value-state"), "known", "an integer is a known value");
    assert(text(chargeRow).indexOf("电荷") !== -1);
    assert(text(chargeRow).indexOf("1") !== -1, "the server charge is displayed");
    assert(text(chargeRow).indexOf("来源：服务端 IR") !== -1, "with its provenance marked");
    assertEq(multiplicityRow.getAttribute("data-import-ir-value-state"), "known");
    assert(text(multiplicityRow).indexOf("2") !== -1);
    assert(text(root).indexOf("修订") !== -1, "the revision is shown");
    assert(text(root).indexOf("7") !== -1);
    charged.instance.dispose();

    // The default fixture's IR carries the closed unknown object: shown AS unknown.
    const unknown = mountImportHarness();
    const unknownRoot = await parseIn(unknown, "CCO");
    const unknownCharge = byAttr(unknownRoot, "data-import-ir-value", "charge")[0];
    assertEq(unknownCharge.getAttribute("data-import-ir-value-state"), "unknown");
    assert(text(unknownCharge).indexOf("未知（not_specified）") !== -1, "未知（reason） is spelled out");
    assert(text(unknownCharge).indexOf("来源：服务端 IR") !== -1);
    unknown.instance.dispose();

    // The pure reader behind it: integer, closed unknown, and nothing else.
    const probe = mountImportHarness();
    const fact = probe.instance._readIrFact;
    assertEq(fact(0), { state: "known", text: "0", value: 0 }, "0 is a value, not 'unknown'");
    assertEq(fact(-2).state, "known");
    assertEq(fact({ unknown_reason: "charge_required" }).state, "unknown");
    assertEq(fact({ unknown_reason: "charge_required" }).text, "未知（charge_required）");
    assertEq(fact(null).state, "missing");
    assertEq(fact(undefined).state, "missing");
    assertEq(fact(1.5).state, "missing", "a float is not a stated integer value");
    assertEq(fact({}).state, "missing");
    assertEq(probe.instance._shortDigest("sha256:0123456789abcdef" + "0".repeat(48)), "0123456789ab");
    assertEq(probe.instance._shortDigest("0123456789abcdef"), "0123456789ab");
    assertEq(probe.instance._shortDigest(""), "");
    probe.instance.dispose();
  });

  await test("structure-import: the source receipt exposes the digest, short by default and full on demand", async function () {
    const digest = "sha256:" + "0123456789abcdef" + "a".repeat(48);
    const harness = mountImportHarness({ sourceDigest: digest });
    const root = await parseIn(harness, "CCO");
    const short = byAttr(root, "data-import-source-short", "0123456789ab")[0];
    assert(!!short, "the first 12 hex characters are always visible");
    const full = byAttr(root, "data-import-source-full", digest)[0];
    assert(!!full, "the full digest is carried in the DOM");
    assertEq(full.textContent, digest);
    const details = walk(root).find((n) => n.tagName === "DETAILS");
    assert(!!details, "the full digest lives in a collapsed <details> area");
    assert(text(root).indexOf("导入类型") !== -1, "source.kind is shown");
    assert(text(root).indexOf("xyz") !== -1);
    // A copy control with its own live region; without a clipboard it must NOT
    // pretend to have copied anything.
    const copy = buttons(root).find((b) => b.getAttribute("data-import-action") === "copy-digest");
    assert(!!copy, "a copy control exists for the full digest");
    copy.fire("click");
    await flush();
    const live = walk(root).find((n) => String(n.className).indexOf("acp-import-ir-copy-status") !== -1);
    assert(!!live, "the copy feedback is a live region");
    assert(text(live).indexOf("复制失败") !== -1, "no clipboard API → an honest failure, never a fake success");
    harness.instance.dispose();
  });

  /* ── client facade (js/client/chemistry-preview-query.js) ────────────── */

  await test("chemistry-preview: the A-PR5 body carries the IR envelope, and a 422 stays actionable", async function () {
    const sandbox = makeSandbox({});
    loadScript("js/client/chemistry-preview-query.js", sandbox);
    const calls = [];
    const api = sandbox.ACPClient.chemistryPreview;
    let mode = "absent";
    api.init({
      v1: () => Promise.reject(new Error("v1 must not be used")),
      v2: (path, opts) => {
        calls.push({ path, opts });
        if (mode === "absent") {
          const error = new Error("HTTP 404");
          error.status = 404;
          return Promise.reject(error);
        }
        if (mode === "broken") {
          const error = new Error("HTTP 500");
          error.status = 500;
          return Promise.reject(error);
        }
        if (mode === "invalid") {
          const error = new Error("HTTP 422");
          error.status = 422;
          error.body = {
            detail: {
              code: "input_invalid",
              message: "ir.payload: source.digest must be a lowercase sha256 hex digest",
              params: { rule: "ir_payload_invalid", where: "source.digest" },
              retryable: false,
            },
          };
          return Promise.reject(error);
        }
        if (mode === "foreign") return Promise.resolve({ detail: "not here yet" });
        return Promise.resolve(REPORT);
      },
    });

    // ── bodies (pure) ──
    assertEq(api.isIrEnvelope(IR).ok, true);
    assertEq(api.isIrEnvelope(null).ok, false);
    assertEq(api.isIrEnvelope({ kind: "molecular" }).ok, false);
    assertEq(api.isIrEnvelope({ kind: "", payload: {} }).ok, false);
    assertEq(api.isIrEnvelope({ kind: "molecular", payload: [] }).ok, false);
    assertEq(api.diagnosticsBody({ projectId: "p1", ir: IR }),
      { project_id: "p1", ir: { kind: "molecular", payload: IR.payload }, include_foundation: false });
    assertEq(api.compileBody({ projectId: "p1", ir: IR }),
      { project_id: "p1", ir: { kind: "molecular", payload: IR.payload }, rulepack_id: null, include_lowering: true });
    assertEq(api.compileBody({ projectId: "p1", ir: IR, rulepackId: "rp-2", includeLowering: false }).rulepack_id, "rp-2");
    assertEq(api.compileBody({ projectId: "p1", ir: IR, includeLowering: false }).include_lowering, false);
    assertEq(api.readIr(null).code, "E_NO_SOURCE");
    assertEq(api.readIr({ content: "CCO" }).code, "E_IR_NOT_PROVIDED", "a parsed structure alone is not an IR");
    assertEq(api.readIr({ ir: IR }).ir.kind, "molecular");

    // ── absence is still not an error ──
    assertEq(api.isAbsentStatus(404), true);
    assertEq(api.isAbsentStatus(405), true);
    assertEq(api.isAbsentStatus(501), true);
    assertEq(api.isAbsentStatus(500), false);
    assertEq(api.isAbsentStatus(422), false, "a 422 is a real answer, not an absent route");

    const absent = await api.runDiagnostics({ projectId: "p1", ir: IR });
    assertEq(absent.available, false);
    assertEq(absent.status, 404);
    assertEq(absent.reason, "route_absent");
    assertEq(calls[0].path, "/chemistry/diagnostics");
    assertEq(calls[0].opts.method, "POST");
    assertEq(calls[0].opts.timeoutMs, undefined, "no second timeout table (ANTI #28)");
    const sentBody = JSON.parse(calls[0].opts.body);
    assertEq(sentBody.project_id, "p1");
    assertEq(sentBody.ir.kind, "molecular");
    assertEq(sentBody.ir.payload.revision, 1);
    assertEq(sentBody.include_foundation, false);
    assertEq(sentBody.content, undefined, "the old text-content body is gone");
    assertEq(sentBody.format, undefined, "there is no text-content endpoint");

    // Memoised: a second read does not pay the 404 probe again.
    const again = await api.runDiagnostics({ projectId: "p1", ir: IR });
    assertEq(again.reason, "memoised_absent");
    assertEq(calls.length, 1);
    assertEq(api.support().diagnostics, "absent");

    // A 2xx body that is not the negotiated schema is absent, not a plan.
    mode = "foreign";
    const foreign = await api.compilePreview({ projectId: "p1", ir: IR });
    assertEq(foreign.available, false);
    assertEq(foreign.reason, "schema_mismatch");
    assertEq(JSON.parse(calls[calls.length - 1].opts.body).include_lowering, true);

    // ── a 422 input_invalid is the useful error path ──
    api.resetSupport();
    mode = "invalid";
    let rejected = null;
    try {
      await api.runDiagnostics({ projectId: "p1", ir: IR });
    } catch (caught) {
      rejected = caught;
    }
    assert(!!rejected, "a 422 rejects (it is not an absent route)");
    assertEq(rejected.status, 422);
    assertEq(api.support().diagnostics, "unknown", "a rejected request does not downgrade the endpoint decision");
    const described = api.describeInputError(rejected);
    assertEq(described.code, "input_invalid");
    assertEq(described.rule, "ir_payload_invalid");
    assertEq(described.where, "source.digest");
    assert(described.message.indexOf("sha256") !== -1, "the server message is kept");
    assertEq(api.describeInputError({ status: 500 }), null, "a non-envelope error is not dressed up");

    // A real server error propagates unchanged.
    api.resetSupport();
    mode = "broken";
    let error = null;
    try {
      await api.runDiagnostics({ projectId: "p1", ir: IR });
    } catch (caught) {
      error = caught;
    }
    assert(!!error, "500 propagates");
    assertEq(error.status, 500);
    assertEq(api.support().diagnostics, "unknown");

    // Missing inputs are structured rejections, not empty reads.
    let noProject = null;
    try {
      await api.runDiagnostics({ ir: IR });
    } catch (caught) {
      noProject = caught;
    }
    assertEq(noProject.acpShell && noProject.acpShell.code, "E_PROJECT");
    let noIr = null;
    try {
      await api.runDiagnostics({ projectId: "p1", ir: null });
    } catch (caught) {
      noIr = caught;
    }
    assertEq(noIr.acpShell && noIr.acpShell.code, "E_IR", "an absent IR never becomes a request");

    // The optional catalog read degrades the same way.
    mode = "absent";
    const catalog = await api.readCatalog({ projectId: "p1" });
    assertEq(catalog.available, false);
    assertEq(calls[calls.length - 1].path, "/chemistry/catalog?project_id=p1");
    assertEq(calls[calls.length - 1].opts.method, "GET");
  });

  await test("chemistry-preview: the import body never launders an unknown charge, and absence still resolves", async function () {
    const sandbox = makeSandbox({});
    loadScript("js/client/chemistry-preview-query.js", sandbox);
    const calls = [];
    const api = sandbox.ACPClient.chemistryPreview;
    let mode = "ok";
    api.init({
      v1: () => Promise.reject(new Error("v1 must not be used")),
      v2: (path, opts) => {
        calls.push({ path, opts });
        if (mode === "absent") {
          const error = new Error("HTTP 404");
          error.status = 404;
          return Promise.reject(error);
        }
        return Promise.resolve({
          schema: "acp3.chemistry.import.v1",
          preview_only: true,
          project_id: "p1",
          ir: IR,
          ir_digest: "v2:" + "e".repeat(64),
          revision: 1,
          source: { digest: "sha256:" + "f".repeat(64), relative_path: "imports/a.xyz", kind: "xyz" },
          diagnostics: [],
          warnings: [],
          foundation: { available: false, reason: "format_not_supported" },
        });
      },
    });

    // The body: closed kind, verbatim value, null caller facts.
    assertEq(api.importBody({ projectId: "p1", source: { kind: "xyz", value: "3\nH2O\n" } }),
      {
        project_id: "p1",
        source: { kind: "xyz", value: "3\nH2O\n", relative_path: null, charge: null, multiplicity: null },
        format_hint: null,
      });
    // An explicit user value IS passed; 0 is a value, not "unknown".
    assertEq(api.importBody({ projectId: "p1", source: { kind: "smiles", value: "CCO", charge: 0, multiplicity: 2 } }).source,
      { kind: "smiles", value: "CCO", relative_path: null, charge: 0, multiplicity: 2 });
    // Non-integers are not forwarded as numbers at all.
    assertEq(api.wholeOrNull("2"), 2);
    assertEq(api.wholeOrNull("-1"), -1);
    assertEq(api.wholeOrNull(1.5), null);
    assertEq(api.wholeOrNull("x"), null);
    assertEq(api.wholeOrNull(null), null);
    assertEq(api.isImportPayload({ schema: "acp3.chemistry.import.v1" }), true);
    assertEq(api.isImportPayload({ schema: "acp3.chemistry.diagnostics.v1" }), false);
    assertEq(api.IMPORT_KINDS, ["smiles", "molfile", "xyz", "asset_id"]);

    const ok = await api.importIr({ projectId: "p1", source: { kind: "xyz", value: "3\nH2O\n" } });
    assertEq(ok.available, true);
    assertEq(ok.payload.schema, "acp3.chemistry.import.v1");
    assertEq(calls[0].path, "/chemistry/import");
    assertEq(calls[0].opts.method, "POST");
    assertEq(calls[0].opts.timeoutMs, undefined, "no second timeout table (ANTI #28)");
    assertEq(JSON.parse(calls[0].opts.body).source.kind, "xyz");
    assertEq(api.support().import, "ok");

    // Absence resolves; the import case is memoised exactly like the others.
    mode = "absent";
    const absent = await api.importIr({ projectId: "p1", source: { kind: "xyz", value: "3\nH2O\n" } });
    assertEq(absent.available, false);
    assertEq(absent.status, 404);
    assertEq(absent.reason, "route_absent");

    // Structured rejections before any request.
    let badKind = null;
    try {
      await api.importIr({ projectId: "p1", source: { kind: "gjf", value: "x" } });
    } catch (caught) {
      badKind = caught;
    }
    assertEq(badKind.acpShell && badKind.acpShell.code, "E_IMPORT_SOURCE");
    let noValue = null;
    try {
      await api.importIr({ projectId: "p1", source: { kind: "xyz", value: "  " } });
    } catch (caught) {
      noValue = caught;
    }
    assertEq(noValue.acpShell && noValue.acpShell.code, "E_IMPORT_VALUE");
    let noProject = null;
    try {
      await api.importIr({ source: { kind: "xyz", value: "x" } });
    } catch (caught) {
      noProject = caught;
    }
    assertEq(noProject.acpShell && noProject.acpShell.code, "E_PROJECT");
  });
};
