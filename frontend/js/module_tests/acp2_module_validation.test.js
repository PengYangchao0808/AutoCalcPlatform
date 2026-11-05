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

  /* ── the published cache (plan §13.16.7: no second request, no layout) ── */

  const CACHE_MODULE = "js/modules/reaction-network/module.js";

  /** One sandbox for producer + consumer: the published object IS the seam. */
  function loadBoth() {
    const dom = makeDom();
    const sandbox = makeSandbox({ document: dom.document });
    const requests = [];
    sandbox.ACPClient = {
      transport: { request(path) { requests.push(String(path)); return Promise.resolve({}); } },
      chemistryGraph: { fetchGraph(params) { requests.push("graph:" + params.projectId); return Promise.resolve({}); } },
      science: { fetchView() { return Promise.resolve(null); } },
      jobDetail: { fetchDetail() { return Promise.resolve({ job: { status: "COMPLETED", workflow: "frequency" } }); } }
    };
    loadScript(CACHE_MODULE, sandbox);
    loadScript(MODULE_PATH, sandbox);
    return { dom, sandbox, requests, cache: sandbox.ACPNetworkCache };
  }

  function mountIn(env, initial) {
    const context = makeContext(initial);
    const host = env.dom.makeEl("div");
    const instance = env.sandbox.ACPNextModules["results-workspace"].factory({
      doc: env.dom.document,
      context: context,
      modules: {},
      client: env.sandbox.ACPClient
    });
    instance.mount(host);
    return { host, context, instance };
  }

  function miniToggleIn(host) {
    return walk(host).find((n) => n.getAttribute && n.getAttribute("aria-controls") === "acp-validation-mini-frame") || null;
  }

  const CACHED_NEIGHBOURHOOD = {
    projectId: "proj-a",
    nodes: [
      { id: "focus", label: "TS1", kind: "transition_state" },
      { id: "n1", label: "INT1", kind: "species" },
      { id: "n2", label: "R1", kind: "species" },
      { id: "far", label: "far", kind: "species" }
    ],
    edges: [
      { source: "focus", target: "n1", label: "verified_relation" },
      { source: "focus", target: "n2", label: "verified_relation" },
      { source: "n1", target: "far", label: "lineage" }
    ]
  };

  await test("UI-04: the mini map draws the PUBLISHED cache — no second request, no layout", async function () {
    const env = loadBoth();
    assert(!!env.cache, "reaction-network publishes window.ACPNetworkCache");
    env.cache.put(CACHED_NEIGHBOURHOOD);
    const mounted = mountIn(env, {
      projectId: "proj-a",
      objectFocus: { kind: "transition_state", id: "focus", revision: 1 },
      taskRef: { jobId: "job-1", attempt: 2, workflow: "frequency" },
      revision: 1
    });
    await flush();

    const toggle = miniToggleIn(mounted.host);
    const frame = walk(mounted.host).find((n) => n.attrs && n.attrs.id === "acp-validation-mini-frame");
    assert(!!toggle && !!frame, "the mini network section exists");
    assertEq(frame.hidden, true, "collapsed by default");
    assertEq(env.cache.stats().reads, 0, "nothing is read before the user expands it");

    toggle.fire("click");
    await flush();
    const box = find(mounted.host, "data-acp-mini-network", "ready");
    assert(!!box, "the neighbourhood is drawn from the published cache");
    assertEq(box.getAttribute("data-acp-mini-nodes"), "3", "focus + 2 direct neighbours, and not the 2nd-order node");
    assertEq(box.getAttribute("data-acp-mini-edges"), "2", "only edges inside the kept neighbourhood");
    assertEq(allByAttr(mounted.host, "data-acp-mini-node").length, 3);
    assertEq(env.cache.stats().reads, 1, "expanding reads the cache once");
    // Deterministic ring coordinates: the focus is centred, nothing was laid out.
    const dots = allByAttr(mounted.host, "data-acp-mini-node");
    assertEq(dots[0].getAttribute("data-acp-mini-node"), "focus");
    assertEq(dots[0].getAttribute("style"), "left:130px;top:90px;");
    // …and the relations are real hairlines from the same coordinates.
    const lines = allByAttr(mounted.host, "data-acp-mini-edge");
    assertEq(lines.length, 2, "one line per kept first-order edge");
    assertEq(lines.map((l) => l.getAttribute("data-acp-mini-edge")).sort(), ["focus>n1", "focus>n2"]);
    assertEq(lines[0].getAttribute("style"), "left:130px;top:90px;width:64px;transform:rotate(0.00deg);",
      "the line geometry is computed, not laid out");
    assertEq(lines[0].getAttribute("aria-hidden"), "true", "the lines are decorative; the box carries the label");
    assertEq(env.requests.length, 0, "expanding issues no request of any kind");
    assert(/复用已缓存的一阶邻域/.test(textOf(mounted.host)), "the copy names the reuse");

    toggle.fire("click");
    await flush();
    assertEq(frame.hidden, true, "collapses again");
    assertEq(env.cache.stats().reads, 1, "collapsing does not re-read");
    assertEq(env.requests.length, 0, "collapsing issues no request either");

    toggle.fire("click");
    await flush();
    assertEq(env.cache.stats().reads, 2, "a second expand reads the cache again (still cache-only)");
    assertEq(env.requests.length, 0, "and still never fetches");
    mounted.instance.dispose();
    assertEq(env.requests.length, 0, "leaving the surface issues no request");
  });

  await test("UI-04: the neighbourhood extraction is pure, bounded and deterministic", async function () {
    const p = load().entry._internals;
    const nodes = [{ id: "focus", label: "TS1", kind: "transition_state" }];
    const edges = [];
    for (let i = 0; i < 20; i += 1) {
      nodes.push({ id: "n" + i, label: "N" + i, kind: "species" });
      edges.push({ source: "focus", target: "n" + i, label: "r" });
      if (i > 0) edges.push({ source: "n" + i, target: "n" + (i - 1), label: "far" });
    }
    const cached = {
      projectId: "proj-a", version: 4, updatedAt: "2026-11-05T00:00:00Z", focus: null,
      nodes: nodes, edges: edges
    };
    const first = p.miniNetworkModel(cached, { kind: "transition_state", id: "focus" }, { limit: 8, projectId: "proj-a" });
    const second = p.miniNetworkModel(cached, { kind: "transition_state", id: "focus" }, { limit: 8, projectId: "proj-a" });
    assertEq(first, second, "two calls are deep-equal (pure: no clock, no randomness, no layout)");
    assertEq(first.version, 4, "the cache version is carried, unused for a decision");
    assertEq(first.nodes.length, 9, "the focus plus at most 8 direct neighbours");
    assertEq(first.nodes[0].id, "focus");
    assertEq(first.truncated, true, "the bound is reported, not hidden");
    assert(first.edges.length <= 16, "at most limit*2 edges, got " + first.edges.length);
    const keptIds = first.nodes.map((n) => n.id);
    first.edges.forEach((edge) => {
      assert(keptIds.indexOf(edge.source) >= 0 && keptIds.indexOf(edge.target) >= 0,
        "both endpoints of a kept edge are in the kept neighbourhood");
    });
    assertEq(first.edges.filter((e) => e.source === "focus" || e.target === "focus").length, 8,
      "every edge incident to the focus with a kept endpoint is present");
    assert(keptIds.indexOf("n8") === -1, "nothing outside the first order is added");
    assertEq(first.nodes[0].x, 130);
    assertEq(first.nodes[0].y, 90);

    // A focus with no edges: just the node, and no edges.
    const lonely = p.miniNetworkModel({
      projectId: "proj-a", version: 1,
      nodes: [{ id: "solo", label: "S", kind: "species" }], edges: []
    }, { kind: "species", id: "solo" }, { projectId: "proj-a" });
    assertEq(lonely.ok, true);
    assertEq(lonely.nodes.map((n) => n.id), ["solo"]);
    assertEq(lonely.edges, []);
    assertEq(lonely.nodes[0].focus, true);

    // Misses never turn into "some other graph".
    assertEq(p.miniNetworkModel(cached, { kind: "species", id: "focus" }, { projectId: "proj-b" }).reason, "not_cached");
    assertEq(p.miniNetworkModel(cached, null, { projectId: "proj-a" }).reason, "no_focus");
    assertEq(p.miniNetworkModel(cached, { kind: "species", id: "ghost" }, { projectId: "proj-a" }).reason, "not_in_cache");
    assertEq(p.miniNetworkModel({ projectId: "proj-a", version: 1, nodes: [], edges: [] }, { id: "focus" }, { projectId: "proj-a" }).reason, "empty");
  });

  await test("UI-04: the mini map degrades honestly — foreign project, no focus, no cache object", async function () {
    // (a) the cache holds ANOTHER project: its graph is never drawn.
    const envA = loadBoth();
    envA.cache.put(CACHED_NEIGHBOURHOOD);
    const a = mountIn(envA, {
      projectId: "proj-b",
      objectFocus: { kind: "transition_state", id: "focus" },
      taskRef: { jobId: "job-1", attempt: 2, workflow: "frequency" },
      revision: 1
    });
    await flush();
    miniToggleIn(a.host).fire("click");
    await flush();
    assert(!!find(a.host, "data-acp-mini-network", "not_cached"), "another project's graph is not shown");
    assert(/尚未缓存该项目网络/.test(textOf(a.host)), "the honest not-cached copy");
    assert(/不会为此发起新的项目网络请求/.test(textOf(a.host)), "and the no-request promise");
    assertEq(allByAttr(a.host, "data-acp-mini-node").length, 0, "no node from the foreign project");
    assertEq(envA.cache.stats().reads, 0, "the foreign entry was never served");
    assert(envA.cache.stats().misses > 0, "…it was counted as a miss");
    assertEq(envA.requests.length, 0, "and no request was made to fill the gap");
    a.instance.dispose();

    // (b) the project IS cached but no object is focused: no neighbourhood, no
    //     silent fallback to "some node".
    const envB = loadBoth();
    envB.cache.put(CACHED_NEIGHBOURHOOD);
    const b = mountIn(envB, {
      projectId: "proj-a",
      objectFocus: null,
      taskRef: { jobId: "job-1", attempt: 2, workflow: "frequency" },
      revision: 1
    });
    await flush();
    miniToggleIn(b.host).fire("click");
    await flush();
    assert(!!find(b.host, "data-acp-mini-network", "no_focus"), "no focus is stated as such");
    assertEq(allByAttr(b.host, "data-acp-mini-node").length, 0, "no object is picked on the user's behalf");
    assert(/不会为此发起新的项目网络请求/.test(textOf(b.host)), "the no-request promise still holds");
    assertEq(envB.requests.length, 0);
    b.instance.dispose();

    // (c) no cache object at all (the network module is not loaded).
    const envC = loadBoth();
    envC.sandbox.ACPNetworkCache = undefined;
    envC.requests.length = 0;
    const c = mountIn(envC, {
      projectId: "proj-a",
      objectFocus: { kind: "species", id: "sp-1" },
      taskRef: { jobId: "job-1", attempt: 2, workflow: "frequency" },
      revision: 1
    });
    await flush();
    miniToggleIn(c.host).fire("click");
    await flush();
    assert(!!find(c.host, "data-acp-mini-network", "not_cached"), "an absent producer keeps the honest state");
    assert(/尚未缓存该项目网络/.test(textOf(c.host)));
    assertEq(envC.requests.length, 0, "the rail never fills the gap itself");

    // Late publication (results-workspace is linked BEFORE reaction-network in
    // the entry) is picked up on the next expand — the global is read per refresh.
    envC.sandbox.ACPNetworkCache = envC.sandbox.ACPNextReactionNetwork.networkCache;
    envC.sandbox.ACPNetworkCache.put({
      projectId: "proj-a",
      nodes: [
        { id: "sp-1", label: "sp-1", kind: "species" },
        { id: "sp-2", label: "sp-2", kind: "species" }
      ],
      edges: [{ source: "sp-1", target: "sp-2", label: "lineage" }]
    });
    miniToggleIn(c.host).fire("click"); // collapse
    await flush();
    miniToggleIn(c.host).fire("click"); // expand again
    await flush();
    assert(!!find(c.host, "data-acp-mini-network", "ready"), "a later publish is reused");
    assertEq(envC.requests.length, 0, "…still without a request");
    c.instance.dispose();
  });

  await test("UI-04: the rail only uses peek — it never reaches into the network module", async function () {
    const source = readFrontend(MODULE_PATH);
    assert(source.indexOf("ACPNetworkCache") !== -1, "the published object is the seam");
    assertEq(/\.put\(/.test(source), false, "the rail never writes the cache");
    assertEq(/\.clear\(/.test(source), false, "the rail never clears it either");
    assert(source.indexOf('ACPNextModules["reaction-network"]') === -1, "no cross-module internals");
    assert(source.indexOf("ACPNextReactionNetwork") === -1, "no cross-module internals");

    // A seam that throws is a miss, never a retry over the network.
    const env = loadBoth();
    const mounted = mountIn(env, {
      projectId: "proj-a",
      objectFocus: { kind: "species", id: "sp-1" },
      taskRef: null,
      revision: 1
    });
    await flush();
    env.sandbox.ACPNetworkCache = { peek() { throw new Error("broken cache"); } };
    miniToggleIn(mounted.host).fire("click");
    await flush();
    assert(!!find(mounted.host, "data-acp-mini-network", "not_cached"), "a throwing seam is a miss");
    assertEq(env.requests.length, 0, "and it is never retried over the network");
    mounted.instance.dispose();
  });
};
