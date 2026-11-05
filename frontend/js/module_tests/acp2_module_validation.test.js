/* ACP3 A-PR8 / UI-04 — Validation workspace (plan §13.16.7).
 *
 * Pinned here:
 *   1. the execution pill uses the FULL job enum and PAUSED / WAITING_REVIEW
 *      are their own states (never "running");
 *   2. the scientific summary is a SEPARATE dimension: the four claim states
 *      render distinctly and a task with no linked claim shows 尚无关联判断 —
 *      the UI never writes `not_evaluated` on the server's behalf;
 *   3. honest empty/partial states: an input structure is labelled as such and
 *      distinguished from "计算结果尚未生成"; with no structure there is no
 *      sample molecule (nothing is fetched); an artifact whose availability is
 *      not `readable` is only read after an explicit, successful prepare;
 *   4. the criteria panel shows server-declared COUNTS and contains no locally
 *      computed verdict;
 *   5. 返回网络 restores the recorded return token, and a bare task link shows
 *      the unlinked-object copy while still letting the user reach the task;
 *   6. the mini network is collapsed by default, reuses a cached first-order
 *      neighbourhood and issues no project-network request and no layout.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const FRONTEND = path.resolve(__dirname, "..", "..");
const MODULE_PATH = "js/modules/results-workspace/module.js";

function readFrontend(rel) {
  return fs.readFileSync(path.join(FRONTEND, rel), "utf8");
}

module.exports.register = async function (h) {
  const { test, assert, assertEq, loadScript, makeSandbox } = h;

  const flush = async (n = 8) => {
    for (let i = 0; i < n; i += 1) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
  };

  function makeDom() {
    function makeEl(tag) {
      const listeners = new Map();
      const node = {
        tagName: String(tag).toUpperCase(),
        children: [], parentNode: null, className: "", textContent: "", attrs: {},
        hidden: false, disabled: false, value: "", tabIndex: 0,
        style: { props: {}, setProperty(k, v) { this.props[k] = v; } },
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
        fire(type, extra) {
          const set = listeners.get(type);
          if (set) [...set].forEach((fn) => fn(Object.assign({ type, target: node, preventDefault() {} }, extra || {})));
        },
        focus() { this.focused = true; },
        get firstChild() { return this.children[0] || null; }
      };
      return node;
    }
    const document = {
      hidden: false,
      visibilityState: "visible",
      createElement: (tag) => makeEl(tag),
      addEventListener() {},
      removeEventListener() {},
      documentElement: makeEl("html")
    };
    return { document, makeEl };
  }

  function walk(node, out = []) {
    (node.children || []).forEach((child) => { out.push(child); walk(child, out); });
    return out;
  }
  function find(root, attr, value) {
    return walk(root).find((n) => n.getAttribute && n.getAttribute(attr) === String(value)) || null;
  }
  function allByAttr(root, attr) {
    return walk(root).filter((n) => n.getAttribute && n.getAttribute(attr) !== null);
  }
  function textOf(node) {
    if (!node) return "";
    let out = String(node.textContent || "");
    (node.children || []).forEach((child) => { out += " " + textOf(child); });
    return out;
  }

  function makeContext(initial) {
    let snapshot = initial || { projectId: "proj-a", taskRef: null, revision: 0 };
    const subs = [];
    return {
      getSnapshot: () => snapshot,
      subscribe(fn) { subs.push(fn); return () => { const i = subs.indexOf(fn); if (i >= 0) subs.splice(i, 1); }; },
      set(next) {
        snapshot = Object.assign({}, snapshot, next, { revision: snapshot.revision + 1 });
        subs.forEach((fn) => fn(snapshot));
      },
      count: () => subs.length
    };
  }

  function load() {
    const dom = makeDom();
    const sandbox = makeSandbox({ document: dom.document });
    loadScript(MODULE_PATH, sandbox);
    return { sandbox, dom, entry: sandbox.ACPNextModules["results-workspace"] };
  }

  function makeInstance(options) {
    options = options || {};
    const env = load();
    const context = options.context || makeContext(options.initial);
    const host = env.dom.makeEl("div");
    const calls = { returnToNetwork: [], openTask: [], prepare: [], network: 0, layout: 0 };
    const commands = {
      returnToNetwork(ref) { calls.returnToNetwork.push(ref || {}); return { ok: true }; },
      openTask(ref) { calls.openTask.push(ref || {}); return { ok: true }; }
    };
    const instance = env.entry.factory({
      doc: env.dom.document,
      context: context,
      commands: commands,
      modules: options.modules || {},
      science: options.science,
      jobDetail: options.jobDetail,
      taskStatus: options.taskStatus,
      networkCache: options.networkCache,
      prepareArtifact: options.prepareArtifact,
      client: {}
    });
    instance.mount(host);
    return Object.assign({}, env, { instance, host, context, calls, commands });
  }

  const DETAIL_VIEW = {
    schema: "acp3.science.view.v1",
    project_id: "proj-a",
    snapshot_revision: 3,
    manifest_generation: 1,
    task_ref: { job_id: "job-1", attempt: 2 },
    artifacts: [],
    claims: [],
    clarifications: [],
    provenance: {
      source: "evidence-projection",
      producer_revision: "a".repeat(40),
      produced_at: "2026-11-05T09:00:00Z",
      digest: "sha256:" + "b".repeat(64)
    }
  };

  await test("UI-04: execution pill maps the full job enum; paused/review are not running", async function () {
    const p = load().entry._internals;
    assertEq(p.execStatuses(), ["QUEUED", "RUNNING", "PAUSED", "WAITING_REVIEW", "FAILED", "CANCELLED", "COMPLETED"]);
    const kinds = {};
    p.execStatuses().forEach((status) => {
      const info = p.execStatus(status);
      assertEq(info.status, status);
      assertEq(info.known, true, status + " is a known state");
      kinds[status] = info.kind;
      assert(info.label && info.label.length > 1, status + " has a text label");
    });
    assertEq(Object.keys(kinds).length, 7);
    assertEq(new Set(Object.values(kinds)).size, 7, "every state has its own pill kind");
    assert(kinds.PAUSED !== kinds.RUNNING, "PAUSED is not RUNNING");
    assert(kinds.WAITING_REVIEW !== kinds.RUNNING, "WAITING_REVIEW is not RUNNING");
    assertEq(kinds.PAUSED, "paused");
    assertEq(kinds.WAITING_REVIEW, "review");
    // An unknown/absent state never becomes a known one.
    assertEq(p.execStatus("pending").known, false);
    assertEq(p.execStatus(null).kind, "unknown");

    // …and the DOM pill carries the kind AND the label (never colour alone).
    for (const status of ["PAUSED", "WAITING_REVIEW", "RUNNING"]) {
      const t = makeInstance({
        initial: { projectId: "proj-a", taskRef: { jobId: "job-1", attempt: 2, workflow: "frequency" }, revision: 1 },
        taskStatus: () => ({ status, workflow: "frequency" })
      });
      await flush();
      const pill = find(t.host, "data-acp-header-field", "status");
      assert(!!pill, "status pill rendered");
      assertEq(pill.getAttribute("data-acp-exec-state"), p.execStatus(status).kind, status + " kind");
      assertEq(pill.textContent, p.execStatus(status).label, status + " label");
      assertEq(pill.getAttribute("data-acp-exec-status"), status);
      const live = walk(t.host).find((n) => n.getAttribute && n.getAttribute("aria-live") === "polite");
      assert(!!live, "aria-live status region exists");
      t.instance.dispose();
    }
  });

  await test("UI-04: claim states render distinctly and a task with no claim never fabricates not_evaluated", async function () {
    const p = load().entry._internals;
    assertEq(p.claimSummary([]), {
      state: "none", label: "尚无关联判断", count: 0, claims: []
    });
    assertEq(p.claimSummary(null).state, "none");
    assertEq(p.claimSummary([{ claim_id: "c", statement: "s", status: "refuted", evidence_refs: ["e1"] }]).state, "refuted");

    const states = { supported: 0, refuted: 0, inconclusive: 0, not_evaluated: 0 };
    for (const state of Object.keys(states)) {
      const view = Object.assign({}, DETAIL_VIEW, {
        claims: [{ claim_id: "claim-" + state, statement: "命题 " + state, status: state, evidence_refs: ["ev-1"] }]
      });
      const t = makeInstance({
        initial: { projectId: "proj-a", taskRef: { jobId: "job-1", attempt: 2, workflow: "frequency" }, revision: 1 },
        science: { fetchView: () => Promise.resolve(view) }
      });
      await flush();
      const chip = find(t.host, "data-acp-claim-state", state);
      assert(!!chip, "a " + state + " claim renders its own state chip");
      assertEq(chip.textContent, state);
      const row = find(t.host, "data-acp-claim-id", "claim-" + state);
      assert(!!row, "the claim row is rendered");
      assert(textOf(row).includes("命题 " + state), "the server statement is shown verbatim");
      t.instance.dispose();
    }

    // No linked claim → 尚无关联判断, and NOT not_evaluated.
    const none = makeInstance({
      initial: { projectId: "proj-a", taskRef: { jobId: "job-1", attempt: 2, workflow: "frequency" }, revision: 1 },
      science: { fetchView: () => Promise.resolve(Object.assign({}, DETAIL_VIEW, { claims: [] })) }
    });
    await flush();
    const chip = find(none.host, "data-acp-claim-state", "none");
    assert(!!chip, "the no-claim state is explicit");
    assertEq(chip.textContent, "尚无关联判断");
    assertEq(find(none.host, "data-acp-claim-state", "not_evaluated"), null,
      "the UI never writes not_evaluated without a server claim");
    assert(!textOf(none.host).includes("not_evaluated"), "the literal never leaks into the UI");
    none.instance.dispose();
  });

  await test("UI-04: criteria show server-declared counts and no locally computed verdict", async function () {
    const p = load().entry._internals;
    const summary = p.criteriaSummary({
      claim_id: "c1",
      status: "inconclusive",
      evidence_refs: ["e1", "e2", "e3"],
      blocking_missing_checks: ["freq", "irc"],
      evidence_status: "partial"
    });
    assertEq(summary.available, true);
    assertEq(summary.declared, 3);
    assertEq(summary.missing, 2);
    assertEq(summary.evidence_status, "partial");
    assertEq(p.criteriaSummary(null).available, false);

    // The rendered counts come from the server payload, not from a rule.
    const view = Object.assign({}, DETAIL_VIEW, {
      claims: [{
        claim_id: "c1", statement: "TS 机理", status: "inconclusive",
        evidence_refs: ["e1", "e2", "e3"], blocking_missing_checks: ["freq"], evidence_status: "partial"
      }]
    });
    const t = makeInstance({
      initial: {
        projectId: "proj-a",
        taskRef: { jobId: "job-1", attempt: 2, workflow: "frequency" },
        objectFocus: { kind: "transition_state", id: "ts-1", revision: 1 },
        revision: 1
      },
      science: { fetchView: () => Promise.resolve(view) }
    });
    await flush();
    const counts = find(t.host, "data-acp-criteria-declared", "3");
    assert(!!counts, "declared criteria count rendered");
    assertEq(counts.getAttribute("data-acp-criteria-missing"), "1");
    assert(textOf(counts).includes("3"), "the count is text, not a colour");
    assert(!!find(t.host, "data-acp-blocking-check", "freq"), "the server-declared missing check is listed");
    const tsHint = find(t.host, "data-acp-ts-hint", "true");
    assert(!!tsHint, "a TS focus adds the mode + connectivity hint");
    assert(/振动模式|连通性/.test(tsHint.textContent), "the hint names the required evidence");
    assert(/不构成判定/.test(tsHint.textContent), "the hint never decides");
    t.instance.dispose();

    // Source proof: the criteria renderer contains no verdict of its own.
    const source = readFrontend(MODULE_PATH);
    const start = source.indexOf("function renderCriteria()");
    const end = source.indexOf("function isTransitionStateFocus()");
    assert(start > 0 && end > start, "criteria renderer slice found");
    const block = source.slice(start, end);
    assert(!/supported/.test(block), "the criteria panel never prints supported");
    assert(!/refuted/.test(block), "the criteria panel never prints refuted");
    assert(block.indexOf("criteriaSummary") !== -1, "it renders the shared count projection");
  });

  await test("UI-04: input structure is labelled, no frames is distinguished, no sample molecule", async function () {
    const p = load().entry._internals;
    assertEq(p.structureSource({ kind: "inline-xyz" }).kind, "input");
    assertEq(p.structureSource({ kind: "structure-entry" }).kind, "computed");
    assertEq(p.structureSource({ kind: "job-file" }).kind, "task-file");
    assertEq(p.structureSource(null).kind, "none");

    // 1. Input structure shown → labelled 初始输入结构 + 计算结果尚未生成.
    const inputOnly = makeInstance({
      initial: {
        projectId: "proj-a",
        structureRef: { kind: "inline-xyz", text: "2\n\nC 0 0 0\nO 1.2 0 0" },
        taskRef: { jobId: "job-1", attempt: 2, workflow: "frequency" },
        revision: 1
      },
      taskStatus: () => ({ status: "RUNNING", workflow: "frequency" })
    });
    await flush();
    assertEq(find(inputOnly.host, "data-acp-frame-source", "input").textContent, "初始输入结构");
    assert(!!find(inputOnly.host, "data-acp-frames", "input-only"), "the partial state is explicit");
    assertEq(find(inputOnly.host, "data-acp-header-field", "structure").textContent, "初始输入结构");
    inputOnly.instance.dispose();

    // 2. No structure at all → status + logs only, and NOTHING is fetched.
    let fetches = 0;
    const sandbox = makeSandbox({
      document: makeDom().document,
      fetch: () => { fetches += 1; return Promise.resolve({ ok: false }); }
    });
    loadScript(MODULE_PATH, sandbox);
    const host = makeDom().makeEl("div");
    const empty = sandbox.ACPNextModules["results-workspace"].factory({
      context: makeContext({ projectId: "proj-a", taskRef: { jobId: "job-1", attempt: 2, workflow: "frequency" }, revision: 1 }),
      taskStatus: () => ({ status: "COMPLETED", workflow: "frequency" }),
      modules: {},
      client: {}
    });
    empty.mount(host);
    await flush();
    assertEq(find(host, "data-acp-frame-source", "none").textContent, "尚未选择结构");
    assert(!!find(host, "data-acp-frames", "none"), "the empty state is explicit");
    assert(/不会加载示例分子/.test(textOf(find(host, "data-acp-frames", "none"))), "no sample molecule promise");
    assertEq(fetches, 0, "no structure request is issued for an empty selection");
    empty.dispose();
  });

  await test("UI-04: artifact availability gates every read behind a successful prepare", async function () {
    const unpreparedView = Object.assign({}, DETAIL_VIEW, {
      artifacts: [
        { artifact_id: "art-ready", role: "optimized_structure", generation: 1, availability: "readable" },
        { artifact_id: "art-remote", role: "trajectory", generation: 1, availability: "unprepared" }
      ]
    });
    let prepares = 0;
    const t = makeInstance({
      initial: { projectId: "proj-a", taskRef: { jobId: "job-1", attempt: 2, workflow: "frequency" }, revision: 1 },
      science: { fetchView: () => Promise.resolve(unpreparedView) },
      prepareArtifact: () => { prepares += 1; return Promise.resolve({ ok: true, availability: "readable" }); }
    });
    await flush();
    const ready = find(t.host, "data-acp-artifact-download", "art-ready");
    assert(!!ready, "a readable artifact exposes a read action");
    assertEq(find(t.host, "data-acp-artifact-download", "art-remote"), null,
      "a non-readable artifact must NOT expose a read link");
    const gate = find(t.host, "data-acp-artifact-prepare", "art-remote");
    assert(!!gate, "the gated artifact offers an explicit prepare");
    assertEq(gate.disabled, false, "the prepare seam is wired");
    assertEq(prepares, 0, "no prepare runs before the user asks");
    gate.fire("click");
    await flush();
    assertEq(prepares, 1, "the prepare ran exactly once");
    assert(!!find(t.host, "data-acp-artifact-download", "art-remote"), "reading unlocks only after success");
    t.instance.dispose();

    // No prepare seam → the gate stays closed and says so (never a fake read).
    const noSeam = makeInstance({
      initial: { projectId: "proj-a", taskRef: { jobId: "job-1", attempt: 2, workflow: "frequency" }, revision: 1 },
      science: { fetchView: () => Promise.resolve(unpreparedView) }
    });
    await flush();
    const disabledGate = find(noSeam.host, "data-acp-artifact-prepare", "art-remote");
    assertEq(disabledGate.disabled, true, "an unwired prepare is disabled, not silent");
    assertEq(disabledGate.getAttribute("data-acp-prepare-available"), "false");
    assertEq(find(noSeam.host, "data-acp-artifact-download", "art-remote"), null);
    noSeam.instance.dispose();

    // A refused prepare keeps the gate closed.
    const refused = makeInstance({
      initial: { projectId: "proj-a", taskRef: { jobId: "job-1", attempt: 2, workflow: "frequency" }, revision: 1 },
      science: { fetchView: () => Promise.resolve(unpreparedView) },
      prepareArtifact: () => Promise.resolve({ ok: false, reason: "remote_archived" })
    });
    await flush();
    find(refused.host, "data-acp-artifact-prepare", "art-remote").fire("click");
    await flush();
    assertEq(find(refused.host, "data-acp-artifact-download", "art-remote"), null,
      "a refused prepare does not unlock the artifact");
    assert(/准备未成功/.test(textOf(refused.host)), "the refusal is stated");
    refused.instance.dispose();
  });

  await test("UI-04: 返回网络 restores the return token and a bare task link stays reachable", async function () {
    // The command surface is the existing one: returnToNetwork + returnToken.
    const navSandbox = makeSandbox();
    loadScript("js/shell/workspace-context.js", navSandbox);
    loadScript("js/shell/i18n.js", navSandbox);
    loadScript("js/shell/recipes.js", navSandbox);
    loadScript("js/shell/research-navigation.js", navSandbox);
    const nav = navSandbox.ACPShell.researchNavigation;
    nav.init({ context: navSandbox.ACPShell.context, i18n: navSandbox.ACPShell.i18n });
    const open = nav.planOpenValidation({ jobId: "job-1", attempt: 2, objectKind: "species", objectId: "sp-1" });
    assertEq(open.surface, "validation");
    assertEq(open.returnToken, true, "entering validation records the way back");
    const token = nav.captureReturn({ surface: "chemical-network", note: "inspector-focus" });
    assertEq(nav.peekReturn(token).note, "inspector-focus");
    const returned = nav.planReturnToNetwork({});
    assertEq(returned.restoreReturn, true);
    assertEq(returned.surface, "chemical-network");
    const restored = nav.consumeReturn();
    assertEq(restored.note, "inspector-focus", "the recorded return context comes back");
    assertEq(nav.peekReturn(token), null, "the token is one-shot");

    // A bare task deep link (no chemical object) is explicitly unlinked, and it
    // is still a task the user can query.
    const bare = nav.planOpenValidation({ jobId: "job-standalone" });
    assertEq(bare.notice.key, "shell.validation.unlinked_object");
    const zh = navSandbox.ACPShell.i18n.DICT["zh-CN"];
    assert(zh["shell.validation.unlinked_object"].indexOf("此任务尚未关联化学对象") !== -1,
      "the unlinked copy names the missing association");
    assert(zh["shell.validation.unlinked_object"].indexOf("未关联研究对象") !== -1,
      "the shipped copy is preserved");

    // The rail's own button uses the same command and keeps the task reachable.
    const t = makeInstance({
      initial: { projectId: "proj-a", taskRef: { jobId: "job-standalone", attempt: 1, workflow: "frequency" }, revision: 1 },
      taskStatus: () => ({ status: "COMPLETED", workflow: "frequency" })
    });
    await flush();
    const back = find(t.host, "data-acp-nav-action", "return-network");
    assert(!!back, "返回网络 is reachable from the surface header");
    assertEq(back.textContent, "返回网络");
    back.fire("click");
    assertEq(t.calls.returnToNetwork.length, 1, "the existing returnToNetwork command is used");
    const console_ = walk(t.host).find((n) => n.textContent === "在任务台查询");
    assert(!!console_, "the original task stays reachable from the header");
    console_.fire("click");
    assertEq(t.calls.openTask.length, 1, "the task can still be queried");
    assertEq(t.calls.openTask[0].jobId, "job-standalone");
    t.instance.dispose();
  });

  await test("UI-04: mini network reuses the cached neighbourhood — no request, no re-layout", async function () {
    const p = load().entry._internals;
    const cached = {
      ok: true,
      nodes: [
        { id: "focus", label: "TS1", kind: "transition_state" },
        { id: "n1", label: "INT1", kind: "species" },
        { id: "n2", label: "R1", kind: "species" },
        { id: "far", label: "far", kind: "species" }
      ],
      edges: [
        { source: "focus", target: "n1" },
        { source: "focus", target: "n2" },
        { source: "n1", target: "far" }
      ]
    };
    const model = p.miniNetworkModel(cached, "focus", { limit: 8, width: 260, height: 180 });
    assertEq(model.ok, true);
    assertEq(model.focus, "focus");
    assertEq(model.nodes.map((n) => n.id), ["focus", "n1", "n2"], "only the first-order neighbourhood");
    assertEq(model.nodes[0].focus, true);
    assertEq(model.edges.length, 2, "only edges inside the kept neighbourhood");
    assertEq(model.width, 260);
    assertEq(model.height, 180);
    // Deterministic ring positions: no layout engine is involved.
    assertEq(model.nodes[0].x, 130);
    assertEq(model.nodes[0].y, 90);
    assertEq(p.miniNetworkModel({ ok: false, reason: "not_cached" }, "focus").ok, false);

    // The panel: collapsed by default, one peek per expand, no request at all.
    let peeks = 0;
    const t = makeInstance({
      initial: {
        projectId: "proj-a",
        objectFocus: { kind: "transition_state", id: "focus", revision: 1 },
        taskRef: { jobId: "job-1", attempt: 2, workflow: "frequency" },
        revision: 1
      },
      networkCache: {
        peek() { peeks += 1; return cached; }
      },
      taskStatus: () => ({ status: "COMPLETED", workflow: "frequency" })
    });
    await flush();
    const toggle = walk(t.host).find((n) => n.getAttribute && n.getAttribute("aria-controls") === "acp-validation-mini-frame");
    assert(!!toggle, "the mini network toggle exists");
    assertEq(toggle.getAttribute("aria-expanded"), "false", "collapsed by default");
    const frame = walk(t.host).find((n) => n.attrs && n.attrs.id === "acp-validation-mini-frame");
    assertEq(frame.hidden, true, "the frame starts hidden");
    assertEq(peeks, 0, "no cache read before the user expands it");

    toggle.fire("click");
    await flush();
    assertEq(toggle.getAttribute("aria-expanded"), "true");
    assertEq(frame.hidden, false);
    assertEq(peeks, 1, "expanding reads the cache exactly once");
    const box = find(t.host, "data-acp-mini-network", "ready");
    assert(!!box, "the neighbourhood is rendered from the cache");
    assertEq(box.getAttribute("data-acp-mini-nodes"), "3");
    assertEq(allByAttr(t.host, "data-acp-mini-node").length, 3);

    toggle.fire("click");
    await flush();
    assertEq(toggle.getAttribute("aria-expanded"), "false");
    assertEq(peeks, 1, "collapsing never re-reads");

    // A second expand (a resize/surface switch) still never fetches.
    toggle.fire("click");
    await flush();
    assertEq(peeks, 2);
    t.instance.dispose();

    // No cache seam → honest "not cached" copy and still no request.
    const noCache = makeInstance({
      initial: {
        projectId: "proj-a",
        objectFocus: { kind: "species", id: "sp-1", revision: 1 },
        taskRef: { jobId: "job-1", attempt: 2, workflow: "frequency" },
        revision: 1
      }
    });
    await flush();
    const toggle2 = walk(noCache.host).find((n) => n.getAttribute && n.getAttribute("aria-controls") === "acp-validation-mini-frame");
    toggle2.fire("click");
    await flush();
    assert(!!find(noCache.host, "data-acp-mini-network", "not_cached"), "an uncached project says so");
    assert(/不会为此发起新的项目网络请求/.test(textOf(noCache.host)), "no request is promised");
    noCache.instance.dispose();

    // Source proof: the module has no project-network read and no layout call.
    const source = readFrontend(MODULE_PATH);
    assert(source.indexOf("chemistryGraph") === -1, "the rail never calls the graph query");
    assert(!/fetchGraph|elk|layout\(/.test(source), "the rail never lays out a graph");
    assertEq((source.match(/fetch\(/g) || []).length, 0, "the rail issues no bare fetch");
  });
};
