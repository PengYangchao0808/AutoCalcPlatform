/* ACP3 A-PR8 / UI-04 — exec-detail: execution pill + artifact availability gate.
 *
 * Pinned here (plan §13.16.7):
 *   1. the status pill renders ALL SEVEN job states with their own kind and a
 *      spelled-out label; PAUSED and WAITING_REVIEW are never "running";
 *   2. COMPLETED does not imply a readable artifact: when the payload carries an
 *      `availability` that is not `readable`, no read link is offered and the
 *      artifact is read only after an explicit, successful prepare;
 *   3. a payload WITHOUT `availability` keeps the shipped behaviour (the field
 *      is simply absent from that older response) — the gate is not invented.
 */
"use strict";

module.exports.register = async function (h) {
  const { test, assert, assertEq, loadScript, makeSandbox } = h;
  const MODULE_PATH = "js/modules/exec-detail/module.js";

  const flush = async (n = 12) => {
    for (let i = 0; i < n; i += 1) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  };

  function makeDom() {
    function makeEl(tag) {
      const listeners = new Map();
      const node = {
        tagName: String(tag).toUpperCase(),
        children: [], parentNode: null, className: "", textContent: "", hidden: false, disabled: false,
        attrs: {}, scrollTop: 0, scrollHeight: 0,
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
        removeEventListener(type, fn) { if (listeners.has(type)) listeners.get(type).delete(fn); },
        fire(type) {
          const set = listeners.get(type);
          if (set) [...set].forEach((fn) => fn({ type, target: node, preventDefault() {} }));
        },
        get firstChild() { return this.children[0] || null; },
        removeChild(child) {
          const i = this.children.indexOf(child);
          if (i >= 0) { this.children.splice(i, 1); child.parentNode = null; }
          return child;
        }
      };
      return node;
    }
    const document = {
      hidden: false,
      visibilityState: "visible",
      createElement: (tag) => makeEl(tag),
      addEventListener() {},
      removeEventListener() {},
      documentElement: makeEl("html"),
      activeElement: null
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
  function byClass(root, cls) {
    return walk(root).find((n) => typeof n.className === "string" && n.className.split(/\s+/).indexOf(cls) !== -1) || null;
  }
  function textOf(node) {
    if (!node) return "";
    let out = String(node.textContent || "");
    (node.children || []).forEach((child) => { out += " " + textOf(child); });
    return out;
  }

  function makeContext() {
    const subs = [];
    let snapshot = { projectId: "proj-a", taskRef: { jobId: "job-1", attempt: 2 }, revision: 0 };
    return {
      getSnapshot: () => snapshot,
      subscribe(fn) { subs.push(fn); return () => { const i = subs.indexOf(fn); if (i >= 0) subs.splice(i, 1); }; },
      count: () => subs.length
    };
  }

  function makeRig(options) {
    options = options || {};
    const dom = makeDom();
    const sandbox = makeSandbox({
      document: dom.document,
      setTimeout: (fn) => setTimeout(fn, 0),
      clearTimeout: (id) => clearTimeout(id)
    });
    loadScript(MODULE_PATH, sandbox);
    const host = dom.makeEl("div");
    const calls = { artifacts: [], prepare: [] };
    const request = (path, opts) => {
      calls.artifacts.push({ path, opts });
      if (path.indexOf("/artifacts") !== -1) return Promise.resolve({ artifacts: options.artifacts || [] });
      if (path.indexOf("/logs") !== -1) return Promise.resolve({ stdout_lines: [], stderr_lines: [], stdout_next_offset: 0, stderr_next_offset: 0, has_more: false });
      if (path.indexOf("/files") !== -1) return Promise.resolve({ files: [] });
      return Promise.resolve({});
    };
    const jobDetail = {
      fetchDetail: () => Promise.resolve({
        job: {
          id: "job-1", status: options.status || "completed", workflow: "frequency", attempt: 2,
          project_id: "proj-a", created_at: "2026-11-05T08:00:00Z", completed_at: "2026-11-05T09:00:00Z"
        },
        stages: []
      })
    };
    const instance = sandbox.ACPNextModules["exec-detail"].factory({
      doc: dom.document,
      context: makeContext(),
      jobDetail,
      request,
      prepareArtifact: options.prepareArtifact
    });
    instance.mount(host);
    return { instance, host, calls, sandbox };
  }

  const STATUSES = [
    ["queued", "排队中", "queued"],
    ["running", "运行中", "running"],
    ["paused", "已暂停", "paused"],
    ["waiting_review", "等待评审", "review"],
    ["failed", "失败", "failed"],
    ["cancelled", "已取消", "cancelled"],
    ["completed", "已完成", "completed"]
  ];

  await test("UI-04 exec-detail: the pill renders all seven states with their own kind and label", async function () {
    const seenKinds = {};
    for (const [status, label, kind] of STATUSES) {
      const rig = makeRig({ status, artifacts: [] });
      await flush();
      const badge = byClass(rig.host, "acp-ev-status");
      const badgeLabel = byClass(rig.host, "acp-ev-status-label");
      assert(!!badge, status + ": status pill rendered");
      assert(!!badgeLabel, status + ": spelled-out label rendered");
      assertEq(badge.textContent, status, status + ": the raw machine value is kept verbatim");
      assertEq(badge.getAttribute("data-status"), kind, status + ": pill kind");
      assertEq(badge.getAttribute("data-status-value"), status);
      assertEq(badgeLabel.textContent, label, status + ": the label is text, not colour");
      assertEq(badgeLabel.getAttribute("data-status"), kind);
      assertEq(badgeLabel.hidden, false);
      seenKinds[status] = badge.getAttribute("data-status");
      rig.instance.dispose();
    }
    assertEq(Object.keys(seenKinds).length, 7);
    assert(seenKinds.paused !== seenKinds.running, "PAUSED is not presented as running");
    assert(seenKinds.waiting_review !== seenKinds.running, "WAITING_REVIEW is not presented as running");
    assert(seenKinds.paused !== seenKinds.waiting_review, "paused and waiting-review are distinct");
    assert(seenKinds.completed !== seenKinds.running, "COMPLETED is its own state");
  });

  await test("UI-04 exec-detail: a non-readable artifact is gated and only a successful prepare unlocks it", async function () {
    let prepares = 0;
    const artifacts = [
      { artifact_id: "art-ready", artifact_type: "xyz", file_path: "RESULT/optimized.xyz", size_bytes: 512, availability: "readable" },
      { artifact_id: "art-remote", artifact_type: "json", file_path: "RESULT/freq.json", size_bytes: 900, availability: "unprepared" }
    ];
    const rig = makeRig({
      status: "completed",
      artifacts,
      prepareArtifact: () => { prepares += 1; return Promise.resolve({ ok: true, availability: "readable" }); }
    });
    await flush();
    assert(!!find(rig.host, "data-acp-artifact-download", "art-ready"), "readable artifact keeps its download");
    assertEq(find(rig.host, "data-acp-artifact-download", "art-remote"), null,
      "an unprepared artifact exposes no read link");
    assert(!!find(rig.host, "data-acp-artifact-gated", "art-remote"), "the read is marked as gated");
    const row = find(rig.host, "data-acp-artifact-id", "art-remote");
    assert(!!row, "the artifact row exists");
    assertEq(row.getAttribute("data-acp-artifact-state"), "unprepared", "availability is shown");
    const gate = find(rig.host, "data-acp-artifact-prepare", "art-remote");
    assert(!!gate, "a prepare action is offered");
    assertEq(gate.disabled, false, "the prepare seam is wired");
    assertEq(prepares, 0, "no prepare runs before the user asks");
    gate.fire("click");
    await flush();
    assertEq(prepares, 1, "the prepare ran once");
    assert(!!find(rig.host, "data-acp-artifact-download", "art-remote"), "reading unlocks after success");
    rig.instance.dispose();
  });

  await test("UI-04 exec-detail: an unwired/refused prepare keeps the gate closed and says why", async function () {
    const artifacts = [
      { artifact_id: "art-remote", artifact_type: "json", file_path: "RESULT/freq.json", size_bytes: 900, availability: "unprepared" }
    ];
    const noSeam = makeRig({ status: "completed", artifacts });
    await flush();
    const disabled = find(noSeam.host, "data-acp-artifact-prepare", "art-remote");
    assert(!!disabled);
    assertEq(disabled.disabled, true, "no seam → the action is disabled, not silently fake");
    assertEq(disabled.getAttribute("data-acp-prepare-available"), "false");
    assertEq(find(noSeam.host, "data-acp-artifact-download", "art-remote"), null);
    assert(/准备数据接口未接入|无法在此读取/.test(textOf(noSeam.host)), "the reason is visible");
    noSeam.instance.dispose();

    const refused = makeRig({
      status: "completed",
      artifacts,
      prepareArtifact: () => Promise.resolve({ ok: false, reason: "remote_archived" })
    });
    await flush();
    find(refused.host, "data-acp-artifact-prepare", "art-remote").fire("click");
    await flush();
    assertEq(find(refused.host, "data-acp-artifact-download", "art-remote"), null, "a refusal unlocks nothing");
    assert(/准备未成功/.test(textOf(refused.host)), "the refusal is stated in words");
    refused.instance.dispose();
  });

  await test("UI-04 exec-detail: a payload without availability keeps the shipped read path", async function () {
    const rig = makeRig({
      status: "completed",
      artifacts: [{ artifact_id: "art-legacy", artifact_type: "xyz", file_path: "RESULT/optimized.xyz", size_bytes: 512 }]
    });
    await flush();
    assert(!!find(rig.host, "data-acp-artifact-download", "art-legacy"),
      "no availability field → the older download link is preserved");
    assertEq(find(rig.host, "data-acp-artifact-prepare", "art-legacy"), null, "no invented gate");
    rig.instance.dispose();
  });
};
