/* ACP 2.0 module test — reaction-network (UI-04, read-only).
 *
 * Pinned:
 *   - component-aware fallback layout, deterministic isolated-node grid, ELK
 *     right-hand layered options (LEFT → RIGHT), local UMD script order and Cytoscape
 *     pan/zoom/fit/re-layout controls with click navigation;
 *   - deterministic SVG: node labels/roles/energies, barrier labels, escaped
 *     text, data-node/data-edge hooks and selection classes;
 *   - project chemistry network (contract §4/§6): the default read hits
 *     GET /api/v2/projects/{id}/chemistry-network?limit=200, a pluggable
 *     `networkSource` adapter replaces it with the same wire payload, and the
 *     wire→graph mapping keeps identity honest (node_id only, closed relation
 *     enum, no speculative edges, extra fields ignored);
 *   - identity banner: structure_content_v1 never says 分子网络, molecule_v1
 *     does, `mixed` says 分子网络（含未识别结构） plus both identity counts, an
 *     unknown identity_kind is shown raw;
 *   - molecule-identity levels (batch B1d-frontend): per-node `identity_kind`,
 *     `scheme`/`canonical_smiles`/`inchikey`/`multiplicity` carried through,
 *     `moleculeIdentityKey` on a molecule node vs `contentChecksum` on a
 *     checksum node, and the canonical-SMILES detail row;
 *   - legacy mechanism fallback fires ONLY without a projectId and is labelled;
 *   - four states: 未连接 (transport/503), 空态, 就绪, 错误+重试 — a rejected
 *     read never renders as an empty success, retry replays the same query;
 *   - node click → commands.openStructure, lineage edge click →
 *     commands.openTask (guarded, never throws);
 *   - read-only: every recorded request is a GET on a read path (no writes);
 *   - dispose clears the host and ignores a late response.
 */
"use strict";

module.exports.register = async function (h) {
  const { test, assert, assertEq, loadScript, makeSandbox } = h;
  const MODULE_PATH = "js/modules/reaction-network/module.js";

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
        hidden: false, disabled: false, attrs: {}, listeners, focused: false,
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
        removeAttribute(k) { delete this.attrs[k]; },
        appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
        removeChild(child) {
          const index = this.children.indexOf(child);
          if (index >= 0) this.children.splice(index, 1);
          child.parentNode = null;
          return child;
        },
        replaceChildren(...nodes) {
          this.children.forEach((c) => { c.parentNode = null; });
          this.children = nodes.slice();
          nodes.forEach((n) => { n.parentNode = this; });
        },
        focus() { this.focused = true; },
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
      activeDocListeners() {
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

  function find(root, attr, value) {
    return walk(root).find((n) => n.getAttribute && n.getAttribute(attr) === value) || null;
  }

  function text(node) {
    let out = node.textContent || "";
    (node.children || []).forEach((c) => { out += text(c); });
    return out;
  }

  function banner(root) {
    return walk(root).find((n) => String(n.className || "").indexOf("acp-net-source") !== -1) || null;
  }

  const NETWORK = {
    nodes: [
      { state_id: "R", role: "reactant", label: "reactant", energy_hartree: -154.1 },
      { state_id: "TS1", role: "ts", label: "TS1", energy_hartree: -154.05 },
      { state_id: "P", role: "product", label: "product", energy_hartree: -154.2 },
    ],
    edges: [
      { source_state_id: "R", sink_state_id: "TS1", step_id: "step1", barrier_forward_kcal: 12.5, fidelity: "s2", status: "confirmed" },
      { source_state_id: "TS1", sink_state_id: "P", step_id: "step2", barrier_forward_kcal: 3.2, fidelity: "s2", status: "confirmed" },
    ],
  };

  /** Project chemistry-network wire payload (contract §4). */
  const WIRE = {
    project_id: "proj-a",
    identity_kind: "structure_content_v1",
    nodes: [
      {
        node_id: "sha256:aaa",
        identity_kind: "structure_content_v1",
        task_ids: ["job-1", "job-11"],
        molecule_names: ["caffeine"],
        formula: "C8H10N4O2",
        charge: 0,
        atom_count: 24,
        unpromised_field: "ignored",
      },
      { node_id: "sha256:bbb", task_ids: ["job-2"], molecule_names: [], formula: "C8H10N4O2" },
      { node_id: "", task_ids: ["job-3"] },
      { task_ids: ["job-4"] },
    ],
    edges: [
      { relation: "lineage", from_task: "job-1", to_task: "job-2", depth: 1 },
      { relation: "shared_structure", from_task: "job-1", to_task: "job-2" },
      { relation: "guessed_by_ui", from_task: "job-1", to_task: "job-2" },
      { relation: "lineage", from_task: "job-99", to_task: "job-2" },
    ],
    skipped: [{ reason: "missing_structure_hash", task_id: "job-3" }],
    truncated: true,
    next_cursor: "cursor-1",
  };

  function load() {
    const dom = makeDom();
    const sandbox = makeSandbox({ document: dom.document, setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {} });
    loadScript(MODULE_PATH, sandbox);
    return { sandbox, dom };
  }

  function makeContext(projectId, projectName) {
    const subs = [];
    const focus = [];
    let snapshot = { projectId: projectId || null, projectName: projectName || null, taskRef: null, revision: 0 };
    return {
      focus,
      getSnapshot: () => snapshot,
      subscribe(fn) { subs.push(fn); return () => { const i = subs.indexOf(fn); if (i >= 0) subs.splice(i, 1); }; },
      setFocus(patch) { focus.push(patch); snapshot = Object.assign({}, snapshot, patch); return snapshot; },
      setTask(ref) {
        snapshot = Object.assign({}, snapshot, { taskRef: ref, revision: snapshot.revision + 1 });
        subs.forEach((fn) => fn(snapshot));
      },
      count: () => subs.length,
    };
  }

  function makeRequest(overrides) {
    overrides = overrides || {};
    const calls = [];
    return {
      calls,
      request(path, opts) {
        calls.push({ path, opts });
        if (overrides.handler) {
          const custom = overrides.handler(path, opts);
          if (custom !== undefined) return custom;
        }
        if (path.indexOf("/chemistry-network") !== -1) return Promise.resolve(WIRE);
        if (path.indexOf("/mechanism-studies?job_id=") !== -1) return Promise.resolve([{ study_id: "study-1" }]);
        if (path.indexOf("/mechanism-studies/study-1/report") !== -1) {
          return Promise.resolve({ study_id: "study-1", reaction_network: NETWORK });
        }
        return Promise.resolve({});
      },
    };
  }

  function makeCommands() {
    const calls = [];
    return {
      calls,
      openStructure(ref) { calls.push({ command: "openStructure", ref }); return { ok: true }; },
      openTask(ref) { calls.push({ command: "openTask", ref }); return { ok: true }; },
    };
  }

  function makeCytoscape() {
    const instances = [];
    const uses = [];
    function cytoscape(options) {
      const handlers = new Map();
      const elements = (options.elements || []).map((raw) => {
        let position = Object.assign({}, raw.position || { x: 0, y: 0 });
        let selected = false;
        return {
          raw,
          id: () => raw.data.id,
          data: (key) => raw.data[key],
          position(next) { if (next) position = { x: next.x, y: next.y }; return Object.assign({}, position); },
          select() { selected = true; },
          unselect() { selected = false; },
          selected: () => selected,
        };
      });
      const cy = {
        options,
        layouts: [],
        fitCalls: [],
        zoomCalls: [],
        zoomLevel: 1,
        resizeCalls: 0,
        destroyed: false,
      };
      function collection(items) {
        return {
          items,
          length: items.length,
          filter(fn) { return collection(items.filter(fn)); },
          add(other) {
            const merged = items.slice();
            other.items.forEach((item) => { if (merged.indexOf(item) === -1) merged.push(item); });
            return collection(merged);
          },
          unselect() { items.forEach((item) => item.unselect()); return this; },
          boundingBox() {
            const points = items.map((item) => item.position());
            return {
              x1: Math.min(...points.map((p) => p.x - 10)),
              y1: Math.min(...points.map((p) => p.y - 10)),
              x2: Math.max(...points.map((p) => p.x + 10)),
              y2: Math.max(...points.map((p) => p.y + 10)),
            };
          },
          layout(layoutOptions) {
            const record = { items, options: layoutOptions, stopped: false, runCalls: 0 };
            cy.layouts.push(record);
            return {
              stop() { record.stopped = true; },
              run() {
                record.runCalls += 1;
                Promise.resolve().then(() => { if (!record.stopped && layoutOptions.stop) layoutOptions.stop(); });
                return this;
              },
            };
          },
        };
      }
      cy.nodes = () => collection(elements.filter((e) => e.raw.group === "nodes"));
      cy.edges = () => collection(elements.filter((e) => e.raw.group === "edges"));
      cy.elements = () => collection(elements);
      cy.getElementById = (id) => elements.find((e) => e.id() === id) || null;
      cy.on = (event, selector, fn) => { handlers.set(event + ":" + selector, fn); };
      cy.fire = (selector, target) => {
        const fn = handlers.get("tap:" + selector);
        if (fn) fn({ target });
      };
      cy.resize = () => { cy.resizeCalls += 1; };
      cy.fit = (eles, padding) => { cy.fitCalls.push({ eles, padding }); };
      cy.zoom = (arg) => {
        if (arg == null) return cy.zoomLevel;
        cy.zoomLevel = arg.level;
        cy.zoomCalls.push(arg);
        return cy.zoomLevel;
      };
      cy.width = () => 800;
      cy.height = () => 420;
      cy.destroy = () => { cy.destroyed = true; };
      instances.push(cy);
      return cy;
    }
    cytoscape.use = (extension) => { uses.push(extension); };
    cytoscape.instances = instances;
    cytoscape.uses = uses;
    return cytoscape;
  }

  async function mountWith(deps, context, host) {
    const instance = deps.sandbox.ACPNextModules["reaction-network"].factory({
      doc: deps.dom.document,
      request: deps.request.request,
      context,
      commands: deps.commands,
      networkSource: deps.networkSource,
      cytoscape: deps.cytoscape,
      cytoscapeElk: deps.cytoscapeElk,
    });
    await instance.mount(host, { context });
    await flush();
    return instance;
  }

  function canvasOf(root) {
    return walk(root).find((n) => String(n.className || "").indexOf("acp-net-canvas") !== -1) || null;
  }

  function canvasClick(canvas, target) {
    canvas.fire("click", { target });
  }

  await test("reaction-network: BFS depth layout survives a cycle and drops unknown edges", () => {
    const { sandbox } = load();
    const lib = sandbox.ACPNextReactionNetwork;
    const linear = lib.layout(NETWORK);
    assertEq(linear.nodes.map((n) => n.id + ":" + n.depth), ["R:0", "TS1:1", "P:2"]);
    assertEq(linear.edges.length, 2);

    const cyclic = lib.layout({
      nodes: [{ state_id: "A" }, { state_id: "B" }],
      edges: [{ source_state_id: "A", sink_state_id: "B" }, { source_state_id: "B", sink_state_id: "A" }, { source_state_id: "A", sink_state_id: "ghost" }],
    });
    assertEq(cyclic.nodes.length, 2, "cycle does not duplicate nodes");
    assertEq(cyclic.edges.length, 2, "unknown target edge dropped");
    assert(cyclic.width > 0 && cyclic.height > 0, "finite canvas");
  });

  await test("reaction-network: isolated nodes use a deterministic grid and components stay separate", () => {
    const { sandbox } = load();
    const lib = sandbox.ACPNextReactionNetwork;
    const isolated = lib.layout({
      nodes: [{ state_id: "A" }, { state_id: "B" }, { state_id: "C" }, { state_id: "D" }],
      edges: [],
    });
    assertEq(isolated.isolated, ["A", "B", "C", "D"]);
    assertEq(isolated.isolatedGrid.columns, 2, "four isolates form a 2x2 grid, not one column");
    assertEq(isolated.nodes.map((n) => n.x + "," + n.y), ["24,24", "168,24", "24,108", "168,108"]);
    assertEq(lib.layout({ nodes: [{ state_id: "A" }, { state_id: "B" }, { state_id: "C" }, { state_id: "D" }], edges: [] }).nodes,
      isolated.nodes, "same input has byte-stable positions");

    const mixed = lib.layout({
      nodes: [{ state_id: "A" }, { state_id: "B" }, { state_id: "C" }, { state_id: "D" }, { state_id: "I1" }, { state_id: "I2" }],
      edges: [
        { source_state_id: "A", sink_state_id: "B" },
        { source_state_id: "C", sink_state_id: "D" },
        { source_state_id: "A", sink_state_id: "ghost" },
      ],
    });
    assertEq(mixed.nodes.find((n) => n.id === "A").component, 0);
    assertEq(mixed.nodes.find((n) => n.id === "C").component, 1);
    assert(mixed.nodes.find((n) => n.id === "C").y > mixed.nodes.find((n) => n.id === "A").y,
      "separate components occupy separate bands");
    assertEq(mixed.edges.length, 2, "no component bridge or unknown-target edge is invented");
    assertEq(mixed.isolated, ["I1", "I2"]);
    assert(mixed.nodes.find((n) => n.id === "I1").y > mixed.nodes.find((n) => n.id === "D").y,
      "isolated grid is below connected components");

    const options = lib.elkOptions();
    assertEq(options["elk.algorithm"], "layered");
    assertEq(options["elk.direction"], "RIGHT");
    assertEq(options["elk.separateConnectedComponents"], true);
    assertEq(options["elk.randomSeed"], 1);
    const elements = lib.cytoscapeElements({
      nodes: [{ state_id: "A", role: "structure", label: "A" }, { state_id: "B", role: "structure", label: "B" }],
      edges: [{ source_state_id: "A", sink_state_id: "B" }],
    });
    assertEq(elements.filter((e) => e.group === "nodes").length, 2);
    assertEq(elements.filter((e) => e.group === "edges").length, 1);
    assertEq(elements[0].data.kind, "unknown", "structure role is not promoted to a chemical TS/INT role");
  });

  await test("reaction-network: index loads pinned local UMD dependencies before the module", () => {
    const fs = require("fs");
    const path = require("path");
    const html = fs.readFileSync(path.join(__dirname, "..", "..", "next", "index.html"), "utf8");
    const assets = [
      "/js/vendor/cytoscape-3.34.4.min.js",
      "/js/vendor/elk-0.12.1.bundled.js",
      "/js/vendor/cytoscape-elk-2.3.0.js",
      "/js/modules/reaction-network/module.js",
    ];
    const offsets = assets.map((src) => html.indexOf('src="' + src + '"'));
    offsets.forEach((offset, index) => assert(offset >= 0, "missing script: " + assets[index]));
    assertEq(offsets, offsets.slice().sort((a, b) => a - b), "cytoscape → ELK → adapter → module order");
    assert(html.indexOf('id="viewer-library"') < offsets[0], "existing async 3Dmol wiring remains independent");
  });

  await test("reaction-network: SVG is deterministic, escaped and selection-aware", () => {
    const { sandbox } = load();
    const lib = sandbox.ACPNextReactionNetwork;
    const base = lib.buildSvg(NETWORK, {});
    assert(base.svg.indexOf("<svg") === 0, "svg root");
    assert(base.svg.indexOf('data-node="R"') !== -1, "node hook");
    assert(base.svg.indexOf('data-edge="0"') !== -1, "edge hook");
    assert(base.svg.indexOf("12.5 kcal/mol") !== -1, "barrier label");
    assert(base.svg.indexOf("is-reactant") !== -1 && base.svg.indexOf("is-ts") !== -1, "role classes");
    assert(base.svg.indexOf("is-selected") === -1, "nothing selected by default");

    const selected = lib.buildSvg(NETWORK, { selectedNodeId: "TS1" });
    assert(selected.svg.indexOf('class="acp-net-node is-ts is-selected"') !== -1, "selected node class");

    const hostile = lib.buildSvg({
      nodes: [{ state_id: "X", role: "reactant", label: "<script>alert(1)</script>" }],
      edges: [],
    }, {});
    assert(hostile.svg.indexOf("<script>") === -1, "label escaped");
    assert(hostile.svg.indexOf("&lt;script&gt;") !== -1, "escaped text present");
  });

  await test("reaction-network: wire payload maps to the graph — identity_kind, closed enum, no invented identity", () => {
    const { sandbox } = load();
    const lib = sandbox.ACPNextReactionNetwork;
    const graph = lib.mapWireNetwork(WIRE);

    assertEq(graph.identity_kind, "structure_content_v1");
    assertEq(graph.nodes.length, 2, "nodes without node_id are dropped");
    assertEq(graph.nodes[0].state_id, "sha256:aaa");
    assertEq(graph.nodes[0].label, "caffeine", "molecule name is display only");
    assertEq(graph.nodes[0].task_ids.join(","), "job-1,job-11");
    assertEq(graph.nodes[0].formula, "C8H10N4O2");
    assertEq(graph.nodes[0].atom_count, 24);
    assertEq(graph.nodes[0].identity_kind, "structure_content_v1");
    assert(!("unpromised_field" in graph.nodes[0]), "extra wire fields are not trusted");
    assertEq(graph.nodes[1].label, "C8H10N4O2", "formula fallback when no name");

    assertEq(graph.edges.length, 1, "only persisted lineage edges between rendered nodes survive");
    assertEq(graph.edges[0].relation, "lineage");
    assertEq(graph.edges[0].source_state_id, "sha256:aaa");
    assertEq(graph.edges[0].sink_state_id, "sha256:bbb");
    assertEq(graph.edges[0].to_task, "job-2", "to_task kept for openTask navigation");

    assertEq(graph.truncated, true);
    assertEq(graph.next_cursor, "cursor-1");
    assertEq(graph.skipped.length, 1);

    const empty = lib.mapWireNetwork(null);
    assertEq(empty.nodes.length, 0, "null payload maps to an empty graph, not a crash");
  });

  await test("reaction-network: default source reads the project endpoint; adapter replaces it", async () => {
    const dom = makeDom();
    const host = dom.document.createElement("div");
    const context = makeContext("proj-a", "Caffeine study");

    // 1. default HTTP read
    const request = makeRequest();
    const first = await mountWith({ sandbox: (() => {
      const s = makeSandbox({ document: dom.document, setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {} });
      loadScript(MODULE_PATH, s);
      return s;
    })(), dom, request, commands: makeCommands() }, context, host);
    assertEq(request.calls.length, 1, "one read, no follow-up page fetch");
    assertEq(request.calls[0].path, "/api/v2/projects/proj-a/chemistry-network?limit=200");
    assertEq(request.calls[0].opts.method, "GET");
    const root = host.children[0];
    assertEq(root.getAttribute("data-acp-module-state"), "ready");
    assertEq(root.getAttribute("data-acp-net-state"), "ready");
    first.dispose();

    // 2. pluggable adapter: same wire payload, no HTTP read
    const host2 = dom.document.createElement("div");
    const adapterCalls = [];
    const networkSource = {
      fetchNetwork(params) { adapterCalls.push(params); return Promise.resolve(WIRE); },
    };
    const request2 = makeRequest();
    const sandbox2 = makeSandbox({ document: dom.document, setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {} });
    loadScript(MODULE_PATH, sandbox2);
    const second = await mountWith({ sandbox: sandbox2, dom, request: request2, commands: makeCommands(), networkSource }, context, host2);
    assertEq(adapterCalls.length, 1, "adapter called exactly once");
    assertEq(adapterCalls[0].projectId, "proj-a");
    assertEq(adapterCalls[0].projectName, "Caffeine study");
    assertEq(adapterCalls[0].limit, 200);
    assertEq(adapterCalls[0].cursor, null);
    assertEq(request2.calls.length, 0, "adapter owns the read");
    assertEq(host2.children[0].getAttribute("data-acp-module-state"), "ready");
    second.dispose();
  });

  await test("reaction-network: identity banner is honest about the identity level", async () => {
    async function bannerFor(identityKind) {
      const dom = makeDom();
      const host = dom.document.createElement("div");
      const sandbox = makeSandbox({ document: dom.document, setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {} });
      loadScript(MODULE_PATH, sandbox);
      const wire = Object.assign({}, WIRE, { identity_kind: identityKind });
      const instance = await mountWith({
        sandbox, dom,
        request: makeRequest({ handler: (p) => (p.indexOf("/chemistry-network") !== -1 ? Promise.resolve(wire) : undefined) }),
        commands: makeCommands(),
      }, makeContext("proj-a", "P"), host);
      const root = host.children[0];
      const node = banner(root);
      const result = { text: node ? text(node) : "", hidden: node ? node.hidden : true, panel: text(root) };
      instance.dispose();
      return result;
    }

    const structural = await bannerFor("structure_content_v1");
    assert(!structural.hidden, "structure-version banner is visible");
    assertEq(structural.text, "结构版本网络 · 未做分子归集");
    assert(structural.text.indexOf("分子网络") === -1, "must not call a structure-version graph a molecule network");
    assert(structural.panel.indexOf("分子网络") === -1, "the whole panel must not claim a molecule network");

    const molecular = await bannerFor("molecule_v1");
    assertEq(molecular.text, "分子网络");
    assert(molecular.text.indexOf("未做分子归集") === -1, "molecule identity needs no disclaimer");

    const unknown = await bannerFor("molecule_v2_experimental");
    assertEq(unknown.text, "molecule_v2_experimental", "an unknown identity_kind is shown raw, never guessed");
  });

  await test("reaction-network: 空态 vs 未连接 vs 错误+重试 are distinct; retry replays the query", async () => {
    const dom = makeDom();

    // 空态: a successful read with zero nodes
    const emptyHost = dom.document.createElement("div");
    const emptySandbox = makeSandbox({ document: dom.document, setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {} });
    loadScript(MODULE_PATH, emptySandbox);
    const emptyInstance = await mountWith({
      sandbox: emptySandbox, dom,
      request: makeRequest({ handler: (p) => (p.indexOf("/chemistry-network") !== -1
        ? Promise.resolve({ identity_kind: "structure_content_v1", nodes: [], edges: [] })
        : undefined) }),
      commands: makeCommands(),
    }, makeContext("proj-empty"), emptyHost);
    const emptyRoot = emptyHost.children[0];
    assertEq(emptyRoot.getAttribute("data-acp-module-state"), "empty");
    assertEq(emptyRoot.getAttribute("data-acp-net-state"), "empty");
    assert(text(emptyRoot).indexOf("尚无可展示的网络节点") !== -1, "empty-project copy");
    assertEq(banner(emptyRoot).hidden, false, "identity banner survives an empty project");
    emptyInstance.dispose();

    // 未连接: 503 from the Controller
    const downHost = dom.document.createElement("div");
    const downSandbox = makeSandbox({ document: dom.document, setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {} });
    loadScript(MODULE_PATH, downSandbox);
    let downCalls = 0;
    const downRequest = makeRequest({
      handler(p) {
        if (p.indexOf("/chemistry-network") === -1) return undefined;
        downCalls += 1;
        if (downCalls === 1) {
          const error = new Error("controller unavailable");
          error.status = 503;
          return Promise.reject(error);
        }
        return Promise.resolve(WIRE);
      },
    });
    const downInstance = await mountWith({ sandbox: downSandbox, dom, request: downRequest, commands: makeCommands() },
      makeContext("proj-a", "P"), downHost);
    let downRoot = downHost.children[0];
    assertEq(downRoot.getAttribute("data-acp-net-state"), "disconnected", "503 is 未连接, not 空态");
    assert(text(downRoot).indexOf("未连接") !== -1, "disconnected copy");
    const retryDown = walk(downRoot).find((n) => n.tagName === "BUTTON");
    assert(!!retryDown, "retry control rendered");
    retryDown.fire("click", {});
    await flush();
    downRoot = downHost.children[0];
    assertEq(downCalls, 2, "retry re-issued the read");
    assertEq(downRequest.calls[1].path, downRequest.calls[0].path, "retry replays the exact same query");
    assertEq(downRoot.getAttribute("data-acp-net-state"), "ready", "recovered on the second read");
    downInstance.dispose();

    // 错误: a 500 rejection is an error, never an empty success
    const badHost = dom.document.createElement("div");
    const badSandbox = makeSandbox({ document: dom.document, setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {} });
    loadScript(MODULE_PATH, badSandbox);
    let badCalls = 0;
    const badRequest = makeRequest({
      handler(p) {
        if (p.indexOf("/chemistry-network") === -1) return undefined;
        badCalls += 1;
        if (badCalls === 1) {
          const error = new Error("boom");
          error.status = 500;
          return Promise.reject(error);
        }
        return Promise.resolve(WIRE);
      },
    });
    const badInstance = await mountWith({ sandbox: badSandbox, dom, request: badRequest, commands: makeCommands() },
      makeContext("proj-a", "P"), badHost);
    let badRoot = badHost.children[0];
    assertEq(badRoot.getAttribute("data-acp-module-state"), "error");
    assertEq(badRoot.getAttribute("data-acp-net-state"), "error");
    assert(text(badRoot).indexOf("反应网络加载失败") !== -1, "error copy carries the reason");
    const retryBad = walk(badRoot).find((n) => n.tagName === "BUTTON");
    assert(!!retryBad, "retry control rendered");
    retryBad.fire("click", {});
    await flush();
    badRoot = badHost.children[0];
    assertEq(badCalls, 2);
    assertEq(badRequest.calls[1].path, badRequest.calls[0].path, "retry replays the same query");
    assertEq(badRoot.getAttribute("data-acp-net-state"), "ready");
    badInstance.dispose();
  });

  await test("reaction-network: node click navigates to the structure; lineage edge click opens the task", async () => {
    const dom = makeDom();
    const host = dom.document.createElement("div");
    const context = makeContext("proj-a", "P");
    const commands = makeCommands();
    const sandbox = makeSandbox({ document: dom.document, setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {} });
    loadScript(MODULE_PATH, sandbox);
    const instance = await mountWith({ sandbox, dom, request: makeRequest(), commands }, context, host);

    const root = host.children[0];
    assertEq(root.getAttribute("data-acp-module-state"), "ready");
    const canvas = canvasOf(root);
    assert(!!canvas, "canvas present");
    assert(canvas.innerHTML.indexOf('data-node="sha256:aaa"') !== -1, "node markup keyed by node_id");

    canvasClick(canvas, { getAttribute: (k) => (k === "data-node" ? "sha256:aaa" : null) });
    await flush();
    assertEq(context.focus.length >= 1, true, "focus published on node click");
    assertEq(context.focus[0].networkNodeId, "sha256:aaa");
    const structureCall = commands.calls.find((c) => c.command === "openStructure");
    assert(!!structureCall, "openStructure called");
    assertEq(structureCall.ref.nodeId, "sha256:aaa");
    assertEq(structureCall.ref.jobId, "job-1", "first referencing task");
    assertEq(structureCall.ref.projectId, "proj-a");
    assertEq(structureCall.ref.source, "reaction-network", "source tag");
    // commands.openStructure wraps the whole argument as `structureRef`
    // (shell/commands.js:81-87); a nested key would land at
    // structureRef.structureRef and be read by nobody.
    assert(!("structureRef" in structureCall.ref), "no nested structureRef key");
    assert(!("entryId" in structureCall.ref) && !("kind" in structureCall.ref),
      "no entry id or structureRef kind is invented");

    canvasClick(canvas, { getAttribute: (k) => (k === "data-edge" ? "0" : null) });
    await flush();
    const taskCall = commands.calls.find((c) => c.command === "openTask");
    assert(!!taskCall, "openTask called on a lineage edge");
    assertEq(taskCall.ref.taskId, "job-2", "downstream task delivered as camelCase taskId");
    assertEq(taskCall.ref.jobId, "job-2", "jobId is what commands.openTask requires");
    assertEq(taskCall.ref.source, "reaction-network");

    // A legacy-shaped edge (no to_task) navigates nowhere — and never throws.
    canvasClick(canvas, { getAttribute: (k) => (k === "data-edge" ? "9" : null) });
    await flush();
    assertEq(commands.calls.filter((c) => c.command === "openTask").length, 1, "no navigation without a task ref");
    instance.dispose();
  });

  await test("reaction-network: Cytoscape uses ELK, an isolated grid, controls and real click navigation", async () => {
    const dom = makeDom();
    const host = dom.document.createElement("div");
    const context = makeContext("proj-a", "P");
    const commands = makeCommands();
    const cytoscape = makeCytoscape();
    const extension = function cytoscapeElkStub() {};
    const sandbox = makeSandbox({ document: dom.document, setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {} });
    loadScript(MODULE_PATH, sandbox);
    const wire = Object.assign({}, WIRE, {
      nodes: WIRE.nodes.concat([
        { node_id: "sha256:isolated-a", task_ids: ["job-i1"], molecule_names: ["isolated A"] },
        { node_id: "sha256:isolated-b", task_ids: ["job-i2"], molecule_names: ["isolated B"] },
      ]),
    });
    const request = makeRequest({ handler: (p) => (p.indexOf("/chemistry-network") !== -1 ? Promise.resolve(wire) : undefined) });
    const instance = await mountWith({ sandbox, dom, request, commands, cytoscape, cytoscapeElk: extension }, context, host);
    await flush();

    const root = host.children[0];
    const cy = cytoscape.instances[0];
    assert(!!cy, "Cytoscape instance created");
    assertEq(root.getAttribute("data-net-renderer"), "cytoscape");
    assertEq(root.getAttribute("data-net-layout"), "elk");
    assertEq(cytoscape.uses.length, 1, "cytoscape-elk extension registered once");
    assertEq(cy.layouts.length, 1);
    assertEq(cy.layouts[0].options.name, "elk");
    assertEq(cy.layouts[0].runCalls, 1, "Cytoscape layout object is explicitly run");
    assertEq(cy.layouts[0].options.elk["elk.direction"], "RIGHT");
    assertEq(cy.layouts[0].options.elk["elk.separateConnectedComponents"], true);
    const laidOutIds = cy.layouts[0].items.map((e) => e.id());
    assert(laidOutIds.indexOf("sha256:isolated-a") === -1 && laidOutIds.indexOf("sha256:isolated-b") === -1,
      "zero-degree nodes are excluded from ELK");
    assert(laidOutIds.indexOf("edge_0") !== -1, "real lineage edge is supplied to ELK");
    const isolatedA = cy.getElementById("sha256:isolated-a").position();
    const isolatedB = cy.getElementById("sha256:isolated-b").position();
    assert(isolatedA.y === isolatedB.y && isolatedA.x !== isolatedB.x, "two isolates form a row in the grid");
    assert(cy.fitCalls.length >= 1, "initial graph fits the canvas");

    find(root, "data-net-action", "fit").fire("click", {});
    assertEq(cy.fitCalls.length >= 2, true, "fit control calls Cytoscape fit");
    find(root, "data-net-action", "zoom-in").fire("click", {});
    assert(cy.zoomLevel > 1, "zoom control changes zoom around the viewport centre");
    find(root, "data-net-action", "relayout").fire("click", {});
    await flush();
    assertEq(cy.layouts.length, 2, "re-layout runs ELK again");

    cy.fire("node", cy.getElementById("sha256:aaa"));
    await flush();
    assertEq(cytoscape.instances.length, 1, "selection does not rebuild the graph");
    assertEq(context.focus[0].networkNodeId, "sha256:aaa");
    assert(commands.calls.some((c) => c.command === "openStructure" && c.ref.nodeId === "sha256:aaa"));
    assert(cy.getElementById("sha256:aaa").selected(), "Cytoscape selection synced");

    cy.fire("edge", cy.getElementById("edge_0"));
    await flush();
    assert(commands.calls.some((c) => c.command === "openTask" && c.ref.jobId === "job-2"));
    assert(cy.getElementById("edge_0").selected(), "edge selection synced");
    instance.dispose();
    assert(cy.destroyed, "dispose destroys Cytoscape");
  });

  await test("reaction-network: an all-isolated Cytoscape graph skips ELK and fits a 2x2 grid", async () => {
    const cytoscape = makeCytoscape();
    const wire = {
      project_id: "proj-grid",
      identity_kind: "structure_content_v1",
      nodes: ["A", "B", "C", "D"].map((id) => ({
        node_id: "sha256:" + id, task_ids: ["job-" + id], molecule_names: [id],
      })),
      edges: [], skipped: [], truncated: false, next_cursor: null,
    };
    const mounted = await mountWire(wire, { cytoscape, cytoscapeElk: function extension() {} });
    await flush();
    const cy = cytoscape.instances[0];
    assertEq(mounted.root.getAttribute("data-net-layout"), "grid");
    assertEq(cy.layouts.length, 0, "ELK is unnecessary when there are no edges");
    const points = ["A", "B", "C", "D"].map((id) => cy.getElementById("sha256:" + id).position());
    assertEq(points.map((p) => p.x + "," + p.y), ["0,0", "144,0", "0,84", "144,84"]);
    assert(cy.fitCalls.length >= 1, "grid is fitted into the stable viewport");
    mounted.instance.dispose();
  });

  await test("reaction-network: legacy mechanism fallback only without a projectId, and labelled", async () => {
    const dom = makeDom();
    const host = dom.document.createElement("div");
    const context = makeContext(null);
    const request = makeRequest();
    const commands = makeCommands();
    const sandbox = makeSandbox({ document: dom.document, setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {} });
    loadScript(MODULE_PATH, sandbox);
    const instance = await mountWith({ sandbox, dom, request, commands }, context, host);

    // no project + no task
    let root = host.children[0];
    assertEq(root.getAttribute("data-acp-module-state"), "empty");
    assertEq(request.calls.length, 0, "no read before there is anything to read");

    context.setTask({ jobId: "job-1", attempt: 1 });
    await flush();
    root = host.children[0];
    assertEq(request.calls[0].path, "/api/v1/mechanism-studies?job_id=job-1", "legacy read");
    assertEq(root.getAttribute("data-acp-module-state"), "ready");
    const badge = banner(root);
    assertEq(text(badge), "遗留机理记录", "legacy source is labelled");
    assertEq(badge.getAttribute("data-identity-kind"), "legacy_mechanism");
    assertEq(request.calls.filter((c) => c.path.indexOf("/api/v2/projects/") !== -1).length, 0,
      "the project endpoint is never reached without a projectId");

    // legacy node without task_ids still publishes focus (no invented task ref)
    const canvas = canvasOf(root);
    canvasClick(canvas, { getAttribute: (k) => (k === "data-node" ? "R" : null) });
    await flush();
    const structureCall = commands.calls.find((c) => c.command === "openStructure");
    assert(!!structureCall, "node click still navigates");
    assertEq(structureCall.ref.nodeId, "R");
    assert(!("jobId" in structureCall.ref), "no task id invented for a legacy node");
    instance.dispose();
  });

  await test("reaction-network: the module only ever issues GET reads (no write endpoint)", async () => {
    const dom = makeDom();
    const host = dom.document.createElement("div");
    const request = makeRequest();
    const sandbox = makeSandbox({ document: dom.document, setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {} });
    loadScript(MODULE_PATH, sandbox);
    const instance = await mountWith({ sandbox, dom, request, commands: makeCommands() }, makeContext("proj-a", "P"), host);

    const root = host.children[0];
    const canvas = canvasOf(root);
    canvasClick(canvas, { getAttribute: (k) => (k === "data-node" ? "sha256:aaa" : null) });
    canvasClick(canvas, { getAttribute: (k) => (k === "data-edge" ? "0" : null) });
    await flush();

    assertEq(request.calls.length, 1, "clicks do not fetch");
    request.calls.forEach((call) => {
      assertEq(call.opts && call.opts.method, "GET", "read-only method: " + call.path);
      assert(call.path.indexOf("/chemistry-network") !== -1, "read path: " + call.path);
      assert(!/[?&](submit|approve|write|candidate)/.test(call.path), "no write query: " + call.path);
    });
    instance.dispose();
  });

  /* ── molecule-identity levels (contract §4/§6, batch B1d-frontend) ───── */

  /** One molecule-identity node + one pure content-hash node in one graph. */
  const MIXED_WIRE = {
    project_id: "proj-a",
    identity_kind: "mixed",
    identified_nodes: 1,
    unidentified_nodes: 1,
    nodes: [
      {
        node_id: "mol_abc123",
        identity_kind: "molecule_v1",
        scheme: "mol_identity_v1",
        canonical_smiles: "C1=CC=CC=C1",
        inchikey: "UHOVQNZJYSORNB-UHFFFAOYSA-N",
        multiplicity: 1,
        task_ids: ["job-m"],
        molecule_names: ["benzene"],
        formula: "C6H6",
        charge: 0,
        atom_count: 12,
      },
      {
        node_id: "sha256:ccc",
        identity_kind: "structure_content_v1",
        task_ids: ["job-s"],
        molecule_names: [],
        formula: "C6H6",
        charge: 0,
        multiplicity: 1,
        atom_count: 12,
      },
    ],
    edges: [{ relation: "lineage", from_task: "job-m", to_task: "job-s", depth: 1 }],
    skipped: [],
    truncated: false,
    next_cursor: null,
  };

  function wireRequest(wire) {
    return makeRequest({
      handler: (p) => (p.indexOf("/chemistry-network") !== -1 ? Promise.resolve(wire) : undefined),
    });
  }

  async function mountWire(wire, options) {
    options = options || {};
    const dom = makeDom();
    const host = dom.document.createElement("div");
    const sandbox = makeSandbox({ document: dom.document, setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {} });
    if (options.i18n) {
      loadScript("js/shell/i18n.js", sandbox);
      if (options.lang) sandbox.ACPShell.i18n.setLang(options.lang);
    }
    loadScript(MODULE_PATH, sandbox);
    const commands = makeCommands();
    const context = makeContext("proj-a", "P");
    const instance = await mountWith({
      sandbox, dom, request: wireRequest(wire), commands,
      cytoscape: options.cytoscape, cytoscapeElk: options.cytoscapeElk,
    }, context, host);
    return { dom, host, sandbox, commands, context, instance, root: host.children[0] };
  }

  await test("reaction-network: mixed identity banner carries the mixed copy AND both counts", async () => {
    const zh = await mountWire(MIXED_WIRE);
    const zhBanner = banner(zh.root);
    assert(!!zhBanner && !zhBanner.hidden, "mixed banner is visible");
    assertEq(zhBanner.getAttribute("data-identity-kind"), "mixed");
    const zhText = text(zhBanner);
    assert(zhText.indexOf("分子网络（含未识别结构）") !== -1, "mixed copy, got: " + zhText);
    assert(zhText.indexOf("1 个已识别") !== -1, "identified_nodes rendered, got: " + zhText);
    assert(zhText.indexOf("1 个未识别") !== -1, "unidentified_nodes rendered, got: " + zhText);
    assert(zhText !== "分子网络", "mixed must never read as a plain molecule network");
    assertEq(zhBanner.getAttribute("data-identified-nodes"), "1");
    assertEq(zhBanner.getAttribute("data-unidentified-nodes"), "1");
    zh.instance.dispose();

    // en-US copy, same response fields (dictionary-driven, not hardcoded).
    const en = await mountWire(MIXED_WIRE, { i18n: true, lang: "en-US" });
    const enText = text(banner(en.root));
    assert(enText.indexOf("Molecule network · some structures unidentified") !== -1, "en mixed copy, got: " + enText);
    assert(enText.indexOf("1 identified") !== -1, "en identified count, got: " + enText);
    assert(enText.indexOf("1 unidentified") !== -1, "en unidentified count, got: " + enText);
    assert(enText !== "Molecule network", "en mixed is never a plain molecule network either");
    assertEq(find(en.root, "data-net-action", "fit").textContent, "Fit to canvas");
    assertEq(find(en.root, "data-net-action", "relayout").textContent, "Re-layout");
    en.instance.dispose();
  });

  await test("reaction-network: identity_kind decides the banner — molecule claims, structure never does, unknown stays raw", async () => {
    const molecular = await mountWire(Object.assign({}, WIRE, {
      identity_kind: "molecule_v1",
      identified_nodes: 2,
      unidentified_nodes: 0,
    }));
    const moleculeText = text(banner(molecular.root));
    assertEq(moleculeText, "分子网络");
    assert(moleculeText.indexOf("未识别") === -1, "a fully identified graph reports no unidentified remainder");
    molecular.instance.dispose();

    const structural = await mountWire(Object.assign({}, WIRE, { identity_kind: "structure_content_v1" }));
    const structuralText = text(banner(structural.root));
    assertEq(structuralText, "结构版本网络 · 未做分子归集");
    assert(structuralText.indexOf("分子网络") === -1, "structure version must not claim a molecule network");
    assert(text(structural.root).indexOf("分子网络") === -1, "nor anywhere else in the panel");
    structural.instance.dispose();

    const unknown = await mountWire(Object.assign({}, WIRE, { identity_kind: "molecule_v2_experimental" }));
    assertEq(text(banner(unknown.root)), "molecule_v2_experimental", "unknown identity_kind is shown raw");
    unknown.instance.dispose();
  });

  await test("reaction-network: per-node identity survives mapping; node click passes the right identity key", async () => {
    const mounted = await mountWire(MIXED_WIRE);
    const lib = mounted.sandbox.ACPNextReactionNetwork;
    const graph = lib.mapWireNetwork(MIXED_WIRE);
    assertEq(graph.identity_kind, "mixed");
    assertEq(graph.identified_nodes, 1);
    assertEq(graph.unidentified_nodes, 1);
    assertEq(graph.nodes.length, 2, "both identity levels render");
    assertEq(graph.nodes[0].identity_kind, "molecule_v1");
    assertEq(graph.nodes[0].scheme, "mol_identity_v1");
    assertEq(graph.nodes[0].canonical_smiles, "C1=CC=CC=C1");
    assertEq(graph.nodes[0].inchikey, "UHOVQNZJYSORNB-UHFFFAOYSA-N");
    assertEq(graph.nodes[0].multiplicity, 1);
    assertEq(graph.nodes[0].label, "benzene", "display name wins over SMILES");
    assertEq(graph.nodes[1].identity_kind, "structure_content_v1");
    assertEq(graph.nodes[1].canonical_smiles, "", "no molecule metadata invented for a checksum node");

    const canvas = canvasOf(mounted.root);
    canvasClick(canvas, { getAttribute: (k) => (k === "data-node" ? "mol_abc123" : null) });
    await flush();
    const moleculeCall = mounted.commands.calls.find((c) => c.command === "openStructure");
    assert(!!moleculeCall, "molecule node click navigates");
    assertEq(moleculeCall.ref.nodeId, "mol_abc123");
    assertEq(moleculeCall.ref.moleculeIdentityKey, "mol_abc123", "molecule identity passed through");
    assert(!("contentChecksum" in moleculeCall.ref), "a molecule node has no content checksum");
    assertEq(moleculeCall.ref.jobId, "job-m");

    mounted.commands.calls.length = 0;
    canvasClick(canvas, { getAttribute: (k) => (k === "data-node" ? "sha256:ccc" : null) });
    await flush();
    const checksumCall = mounted.commands.calls.find((c) => c.command === "openStructure");
    assert(!!checksumCall, "checksum node click navigates");
    assertEq(checksumCall.ref.contentChecksum, "sha256:ccc", "checksum node keeps its content checksum");
    assert(!("moleculeIdentityKey" in checksumCall.ref), "no molecule identity invented for a checksum node");
    mounted.instance.dispose();
  });

  await test("reaction-network: canonical_smiles is shown for a molecule node and omitted when empty", async () => {
    const wire = {
      project_id: "proj-a",
      identity_kind: "molecule_v1",
      identified_nodes: 2,
      unidentified_nodes: 0,
      nodes: [
        {
          node_id: "mol_smiles",
          identity_kind: "molecule_v1",
          scheme: "mol_identity_v1",
          canonical_smiles: "CCO",
          task_ids: ["job-1"],
          molecule_names: [],
          formula: "",
          atom_count: 9,
        },
        {
          node_id: "mol_formula",
          identity_kind: "molecule_v1",
          scheme: "mol_identity_v1",
          canonical_smiles: "",
          task_ids: ["job-2"],
          molecule_names: [],
          formula: "C6H6",
        },
      ],
      edges: [],
      skipped: [],
    };
    const mounted = await mountWire(wire);
    const lib = mounted.sandbox.ACPNextReactionNetwork;
    const graph = lib.mapWireNetwork(wire);
    assertEq(graph.nodes[0].label, "CCO", "SMILES is the label before the raw node id");
    assertEq(graph.nodes[1].label, "C6H6", "formula still outranks SMILES");

    const canvas = canvasOf(mounted.root);
    canvasClick(canvas, { getAttribute: (k) => (k === "data-node" ? "mol_smiles" : null) });
    await flush();
    let detail = text(mounted.root);
    assert(detail.indexOf("规范 SMILES") !== -1, "SMILES label row rendered");
    assert(detail.indexOf("CCO") !== -1, "SMILES value rendered");

    canvasClick(canvas, { getAttribute: (k) => (k === "data-node" ? "mol_formula" : null) });
    await flush();
    detail = text(mounted.root);
    assert(detail.indexOf("规范 SMILES") === -1, "empty canonical_smiles renders no row");
    mounted.instance.dispose();
  });

  await test("reaction-network: dispose clears the host, unsubscribes and drops a late response", async () => {
    const dom = makeDom();
    const host = dom.document.createElement("div");
    const context = makeContext("proj-a", "P");
    let release;
    const request = makeRequest({
      handler(path) {
        if (path.indexOf("/chemistry-network") !== -1) {
          return new Promise((resolve) => { release = () => resolve(WIRE); });
        }
        return undefined;
      },
    });
    const sandbox = makeSandbox({ document: dom.document, setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {} });
    loadScript(MODULE_PATH, sandbox);
    const instance = await mountWith({ sandbox, dom, request, commands: makeCommands() }, context, host);
    assertEq(host.children[0].getAttribute("data-acp-module-state"), "loading");
    instance.dispose();
    assertEq(host.children.length, 0, "host cleared");
    assertEq(context.count(), 0, "context unsubscribed");
    assertEq(dom.document.activeDocListeners(), 0, "language listener removed");
    if (release) release();
    await flush();
    assertEq(host.children.length, 0, "late response did not remount");
  });

  /* ══════════════════════════════════════════════════════════════════════
     Layered chemistry graph (acp3.chemistry.graph.v1)
     ══════════════════════════════════════════════════════════════════════ */

  /**
   * One species with two nested structures (shared molecule identity key), an
   * orphan transition state, one task attempt, and one edge of each relation —
   * plus records that MUST be dropped (no identity / unknown layer / unknown
   * relation / duplicate edge id / unknown endpoint).
   */
  const GRAPH_WIRE = {
    schema: "acp3.chemistry.graph.v1",
    project_id: "proj-a",
    identity_kind: "structure_content_v1",
    nodes: [
      {
        node_id: "mol_caffeine", layer: "species", label: "caffeine",
        identity_kind: "molecule_v1", molecule_identity_key: "mol_caffeine",
        structure_checksum: "", revision: 3, claim_status: "supported",
        task_ref: { job_id: "job-s1", attempt: 1, task_id: "task-1" }, metadata: {},
      },
      {
        node_id: "sha256:str1", layer: "structure", label: "conf A",
        identity_kind: "structure_content_v1", molecule_identity_key: "mol_caffeine",
        structure_checksum: "sha256:str1", revision: 1, claim_status: "refuted",
        task_ref: { job_id: "job-s1", attempt: 1 }, metadata: {},
      },
      {
        node_id: "sha256:str2", layer: "structure", label: "conf B",
        identity_kind: "structure_content_v1", molecule_identity_key: "mol_caffeine",
        structure_checksum: "sha256:str2", revision: 2, claim_status: null,
        task_ref: { job_id: "job-s2" }, metadata: {},
      },
      {
        node_id: "sha256:ts1", layer: "transition_state", label: "TS1",
        identity_kind: "unidentified", structure_checksum: "sha256:ts1",
        claim_status: "inconclusive", task_ref: { job_id: "job-ts" }, metadata: {},
      },
      {
        node_id: "task:job-s1", layer: "task_attempt", label: "job-s1",
        claim_status: "not_evaluated", task_ref: { job_id: "job-s1", attempt: 1 }, metadata: {},
      },
      { node_id: "", layer: "structure", label: "no identity" },
      { node_id: "bad-layer", layer: "molecule", label: "unknown layer" },
    ],
    edges: [
      { edge_id: "e-lineage", relation: "lineage", from: "task:job-s1", to: "sha256:str1" },
      { edge_id: "e-shared", relation: "shared_structure", from: "mol_caffeine", to: "sha256:str1" },
      {
        edge_id: "e-verified", relation: "verified_relation",
        from: "mol_caffeine", to: "sha256:ts1", evidence_ref: "evidence:abc",
      },
      { edge_id: "e-hyp", relation: "hypothesis", from: "sha256:str1", to: "sha256:ts1" },
      { edge_id: "e-guessed", relation: "guessed_by_ui", from: "mol_caffeine", to: "sha256:ts1" },
      { edge_id: "e-ghost", relation: "lineage", from: "ghost", to: "sha256:str1" },
      { edge_id: "e-lineage", relation: "lineage", from: "mol_caffeine", to: "sha256:str2" },
    ],
    counts: { species: 1, structures: 2, transition_states: 1, task_attempts: 1, edges: 4 },
    truncated: false,
    next_cursor: null,
  };

  /** Cytoscape fake with class bookkeeping (selection/visibility assertions). */
  function makeCytoscapeV2() {
    const instances = [];
    function cytoscape(options) {
      const handlers = [];
      function makeElement(raw) {
        const initial = Array.isArray(raw.classes) ? raw.classes : String(raw.classes || "").split(/\s+/);
        const classes = new Set(initial.filter(Boolean));
        let position = Object.assign({ x: 0, y: 0 }, raw.position || {});
        let selected = false;
        return {
          raw,
          id: () => raw.data.id,
          data(arg) {
            if (typeof arg === "string") return raw.data[arg];
            if (arg && typeof arg === "object") { Object.assign(raw.data, arg); return raw.data; }
            return raw.data;
          },
          position(next) { if (next) position = { x: next.x, y: next.y }; return Object.assign({}, position); },
          select() { selected = true; },
          unselect() { selected = false; },
          selected: () => selected,
          addClass(name) { String(name).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
          removeClass(name) { String(name).split(/\s+/).filter(Boolean).forEach((c) => classes.delete(c)); },
          hasClass(name) { return classes.has(name); },
          classes(arg) {
            if (arg == null) return [...classes];
            const list = Array.isArray(arg) ? arg : String(arg).split(/\s+/);
            classes.clear();
            list.filter(Boolean).forEach((c) => classes.add(c));
            return [...classes];
          },
        };
      }
      const elements = (options.elements || []).map(makeElement);
      const cy = {
        options, elements, layouts: [], fitCalls: [], zoomLevel: 1,
        destroyed: false, resizeCalls: 0, panValue: { x: 0, y: 0 },
      };
      function collection(items) {
        return {
          items,
          length: items.length,
          filter(fn) { return collection(items.filter(fn)); },
          forEach(fn) { items.forEach(fn); return this; },
          map(fn) { return items.map(fn); },
          add(other) {
            const merged = items.slice();
            other.items.forEach((item) => { if (merged.indexOf(item) === -1) merged.push(item); });
            return collection(merged);
          },
          unselect() { items.forEach((item) => item.unselect()); return this; },
          boundingBox() {
            const points = items.map((item) => item.position());
            return {
              x1: Math.min(...points.map((p) => p.x - 10)),
              y1: Math.min(...points.map((p) => p.y - 10)),
              x2: Math.max(...points.map((p) => p.x + 10)),
              y2: Math.max(...points.map((p) => p.y + 10)),
            };
          },
          layout(layoutOptions) {
            const record = { items, options: layoutOptions, stopped: false, runCalls: 0 };
            cy.layouts.push(record);
            return {
              stop() { record.stopped = true; },
              run() { record.runCalls += 1; return this; },
            };
          },
        };
      }
      cy.nodes = () => collection(elements.filter((e) => e.raw.group === "nodes"));
      cy.edges = () => collection(elements.filter((e) => e.raw.group === "edges"));
      cy.elements = () => collection(elements);
      cy.getElementById = (id) => elements.find((e) => e.id() === id) || null;
      cy.add = (raws) => {
        (Array.isArray(raws) ? raws : [raws]).forEach((raw) => {
          if (!raw || !raw.data || elements.some((e) => e.id() === raw.data.id)) return;
          elements.push(makeElement(raw));
        });
        return cy;
      };
      cy.remove = (items) => {
        (Array.isArray(items) ? items : [items]).forEach((item) => {
          const index = elements.indexOf(item);
          if (index >= 0) elements.splice(index, 1);
        });
        return cy;
      };
      cy.on = (event, arg1, arg2) => {
        const selector = typeof arg1 === "string" ? arg1 : null;
        const fn = typeof arg1 === "function" ? arg1 : arg2;
        handlers.push({ event, selector, fn });
        return cy;
      };
      cy.fire = (event, selector, target) => {
        handlers.filter((h) => h.event === event && h.selector === selector)
          .forEach((h) => h.fn({ target }));
      };
      cy.fireBackground = (event) => {
        handlers.filter((h) => h.event === event && h.selector === null)
          .forEach((h) => h.fn({ target: cy }));
      };
      cy.resize = () => { cy.resizeCalls += 1; };
      cy.fit = (eles, padding) => { cy.fitCalls.push({ eles, padding }); };
      cy.zoom = (arg) => {
        if (arg == null) return cy.zoomLevel;
        cy.zoomLevel = typeof arg === "number" ? arg : arg.level;
        return cy.zoomLevel;
      };
      cy.pan = (arg) => {
        if (arg == null) return Object.assign({}, cy.panValue);
        cy.panValue = { x: arg.x, y: arg.y };
        return cy;
      };
      cy.width = () => 900;
      cy.height = () => 480;
      cy.destroy = () => { cy.destroyed = true; };
      instances.push(cy);
      return cy;
    }
    cytoscape.use = () => {};
    cytoscape.instances = instances;
    return cytoscape;
  }

  async function mountGraph(options) {
    options = options || {};
    const dom = makeDom();
    const host = dom.document.createElement("div");
    if (options.width) {
      host.getBoundingClientRect = () => ({ width: options.width, height: 800 });
    }
    const overrides = {
      document: dom.document,
      // A manual timer queue, so the 180 ms hover delay can be driven by a test.
      setTimeout: options.timers
        ? (fn, ms) => options.timers.push({ fn, ms })
        : (fn) => { fn(); return 1; },
      clearTimeout: options.timers ? (id) => { id && (id.cleared = true); } : () => {},
    };
    if (options.ResizeObserver) overrides.ResizeObserver = options.ResizeObserver;
    if (options.storage) overrides.localStorage = options.storage;
    const sandbox = makeSandbox(overrides);
    if (options.i18n) {
      loadScript("js/shell/i18n.js", sandbox);
      if (options.lang) sandbox.ACPShell.i18n.setLang(options.lang);
    }
    loadScript(MODULE_PATH, sandbox);
    const calls = [];
    const graphSource = {
      discover: options.discover || (async () => ({
        backend_version: "test-backend",
        capabilities: {
          reaction_declaration: { available: true }, similarity_preview: { available: true }
        }
      })),
      fetchGraph(params) {
        calls.push(params);
        if (options.handler) return options.handler(params, calls.length);
        return Promise.resolve({
          schema: "acp3.chemistry.graph.v1",
          payload: options.payload || GRAPH_WIRE,
        });
      },
    };
    const commands = makeCommands();
    const context = makeContext(options.projectId === null ? null : "proj-a", "P");
    if (options.analyze) graphSource.analyze = options.analyze;
    if (options.saveSpaceAnalysis) graphSource.saveSpaceAnalysis = options.saveSpaceAnalysis;
    if (options.readSpaceAnalysis) graphSource.readSpaceAnalysis = options.readSpaceAnalysis;
    if (options.readConformerAnalysis) graphSource.readConformerAnalysis = options.readConformerAnalysis;
    if (options.listConformerAnalysis) graphSource.listConformerAnalysis = options.listConformerAnalysis;
    if (options.readFrequencyEvidence) graphSource.readFrequencyEvidence = options.readFrequencyEvidence;
    if (options.readEnergyEvidence) graphSource.readEnergyEvidence = options.readEnergyEvidence;
    if (options.declareReaction) graphSource.declareReaction = options.declareReaction;
    const cytoscape = options.cytoscape === null ? null : (options.cytoscape || makeCytoscapeV2());
    const deps = {
      doc: dom.document,
      request: makeRequest().request,
      context,
      commands,
      graphSource,
      projectFiles: options.projectFiles,
      artifactReader: options.artifactReader,
      cytoscape,
      cytoscapeElk: function extension() {},
    };
    if (options.clickCompat) deps.clickCompat = options.clickCompat;
    if (options.depictionSource) deps.depictionSource = options.depictionSource;
    if (options.theme) deps.theme = options.theme;
    const instance = sandbox.ACPNextModules["reaction-network"].factory(deps);
    await instance.mount(host, { context });
    await flush();
    return {
      dom, host, sandbox, commands, context, calls, cytoscape, instance, deps,
      root: host.children[0],
      cy: cytoscape ? cytoscape.instances[cytoscape.instances.length - 1] : null,
      lib: sandbox.ACPNextReactionNetwork,
    };
  }

  function headlessCytoscape() {
    const realCytoscape = require("../vendor/cytoscape-3.34.4.min.js");
    function cytoscape(options) {
      // Exercise the production factory configuration with the actual layout
      // engine; only the browser drawing surface is replaced with headless.
      const cy = realCytoscape(Object.assign({}, options, {
        container: undefined, headless: true, styleEnabled: true,
        // The module runs in a VM realm; Cytoscape's plain-object checks expect
        // objects in its own realm (as they are in the actual browser).
        elements: JSON.parse(JSON.stringify(options.elements)),
        style: JSON.parse(JSON.stringify(options.style)),
        layout: options.layout && JSON.parse(JSON.stringify(options.layout)),
      }));
      cytoscape.instances.push(cy);
      return cy;
    }
    cytoscape.instances = [];
    cytoscape.use = () => {};
    return cytoscape;
  }

  await test("graph.v1 real Cytoscape preserves separate species positions on mount and relayout", async () => {
    const cytoscape = headlessCytoscape();
    const payload = {
      schema: "acp3.chemistry.graph.v1", project_id: "proj-a", identity_kind: "molecule_v1",
      nodes: ["mol_a", "mol_b"].map(id => ({
        node_id: id, layer: "species", label: id, identity_kind: "molecule_v1",
        molecule_identity_key: id, metadata: {},
      })), edges: [], truncated: false,
    };
    const mounted = await mountGraph({ cytoscape, payload });
    try {
      function verify(cy) {
        const nodes = cy.nodes().filter(n => n.data("layer") === "species");
        assert(nodes.length >= 2, "fixture must exercise multiple species");
        const positions = nodes.map(n => JSON.stringify(n.position()));
        assertEq(new Set(positions).size, nodes.length, "species must not overlap at the origin");
      }
      verify(cytoscape.instances[0]);
      action(mounted.root, "relayout").listeners.get("click").forEach(fn => fn({}));
      verify(cytoscape.instances[cytoscape.instances.length - 1]);
    } finally {
      mounted.instance.dispose();
    }
  });

  await test("real Cytoscape routes parallel participants through separate ports without replacing endpoints", async () => {
    const fixture = require("../../../tests/fixtures/acp3/network/unified-network.json").graph;
    const original = fixture.edges[0];
    const payload = { ...fixture, edges: fixture.edges.concat({ ...original, edge_id: "parallel-participant" }) };
    const mounted = await mountGraph({ cytoscape: headlessCytoscape(), payload });
    try {
      const a = mounted.cy.getElementById(original.edge_id);
      const b = mounted.cy.getElementById("parallel-participant");
      assertEq(a.source().id(), original.from);
      assertEq(b.target().id(), original.to);
      for (const end of ["source", "target"]) {
        assert(a.data(end + "Port") !== b.data(end + "Port"), "shared " + end + " ports must diverge");
        assertEq(parseFloat(a.style(end + "-endpoint")), parseFloat(a.data(end + "Port")));
        assertEq(parseFloat(b.style(end + "-endpoint")), parseFloat(b.data(end + "Port")));
      }
    } finally { mounted.instance.dispose(); }
  });

  function byClass(root, className) {
    return walk(root).find((n) => String(n.className || "").split(/\s+/).indexOf(className) !== -1) || null;
  }

  await test("unified v2: four participant junction and history remain in one canvas; v1 rejects v2 enums", async () => {
    const fixture = require("../../../tests/fixtures/acp3/network/unified-network.json");
    const mounted = await mountGraph({ payload: fixture.graph });
    try {
      const mapped = mounted.lib.mapGraphPayload(fixture.graph);
      assertEq(mapped.edges.length, 4);
      assertEq(mapped.nodes.length, 6);
      const card = mounted.cy.getElementById("mol_a");
      const art = decodeURIComponent(card.data("cardImage").split(",")[1]);
      assert(art.includes('width="' + card.data("w") + '" height="' + card.data("h") + '"'),
        "SVG intrinsic dimensions must match its node");
      assert(mapped.nodes.find(n => n.id === "historical_task").task === null, "no invented attempt");
      assert(!!mounted.cy.getElementById("reaction_one"), "step rendered independently of TS");
      assert(!mounted.cy.getElementById("bandbox:reactions"), "resolved junction positioned with participants");
      const old = mounted.lib.mapGraphPayload(Object.assign({}, fixture.graph, { schema: "acp3.chemistry.graph.v1" }));
      assertEq(old.edges.length, 0, "old wire must not silently accept new relations");
    } finally { mounted.instance.dispose(); }
  });

  await test("joint layout separates colliding anchors and competing steps while keeping a lane rigid", () => {
    const { sandbox } = load();
    const lib = sandbox.ACPNextReactionNetwork;
    const fixture = require("../../../tests/fixtures/acp3/network/unified-network.json").graph;
    const wire = {
      ...fixture,
      nodes: fixture.nodes.concat([
        { node_id: "conf_a", layer: "conformer", molecule_identity_key: "mol_a" },
        { node_id: "reaction_two", layer: "reaction_step" },
      ]),
      edges: fixture.edges.concat(fixture.edges.map(edge => ({
        ...edge, edge_id: edge.edge_id + "-parallel",
        from: edge.from === "reaction_one" ? "reaction_two" : edge.from,
        to: edge.to === "reaction_one" ? "reaction_two" : edge.to,
      }))),
    };
    const grouped = lib.groupGraph(lib.mapGraphPayload(wire));
    const base = lib.layoutLayered(grouped);
    const reference = { mol_a: [0, 0], mol_b: [0, 0], mol_c: [1, 0.2], mol_d: [1, 0.2] };
    const layout = lib.layoutLayered(grouped, { reference });
    const p = layout.positions;
    const offset = (position, from) => [position.x - from.x, position.y - from.y];
    const overlaps = (a, b) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 &&
      Math.abs(a.y - b.y) < (a.h + b.h) / 2;
    const reservations = ["lane:mol_a", "lane:mol_b", "lane:mol_c", "lane:mol_d", "reaction_one", "reaction_two"];
    reservations.forEach((id, i) => reservations.slice(i + 1).forEach(other => {
      assert(!overlaps(p[id], p[other]), id + " overlaps " + other);
    }));
    assertEq(layout.embedding, reference);
    assertEq(layout.displacements.mol_b, { x: p.mol_b.x, y: p.mol_b.y });
    assertEq(offset(p.conf_a, p.mol_a), offset(base.positions.conf_a, base.positions.mol_a));
    assert(offset(p.reaction_one, base.positions.reaction_one).some(value => value !== 0), "step follows participant anchors");
    assertEq(lib.layoutLayered(grouped, { reference }), layout);
    const fixed = lib.layoutLayered(grouped, { reference, fixed: { "lane:mol_b": p["lane:mol_b"], reaction_one: p.reaction_one } });
    assertEq(fixed.positions.mol_b, p.mol_b);
    assertEq(fixed.positions.reaction_one, p.reaction_one);
  });

  await test("reaction editor submits explicit roles and preserves manual provenance without QC", async () => {
    const bodies = [];
    const mounted = await mountGraph({ declareReaction: async body => { bodies.push(body); return { revision: 1 }; } });
    try {
      walk(mounted.root).find(n => n.textContent === "声明反应假设").fire("click");
      const editor = byClass(mounted.root, "acp-net-reaction-editor");
      walk(editor).find(n => n.tagName === "INPUT" && n.type === "text").value = "Hypothesis";
      walk(editor).find(n => n.tagName === "SELECT").value = "reactant";
      walk(editor).find(n => n.textContent === "检查并保存假设").fire("click");
      await flush();
      assertEq(bodies.length, 1);
      assertEq(bodies[0].source, "manual");
      assertEq(bodies[0].reaction_ir.participants[0].stoichiometry, 1);
      assertEq(bodies[0].reaction_ir.participants[0].species_ref, "mol_caffeine");
      assert(!("conclusion" in bodies[0]), "user declaration never asserts supported");
    } finally { mounted.instance.dispose(); }
  });

  await test("reaction validation failure retains draft and a corrected retry gets a fresh key", async () => {
    const bodies = [];
    const mounted = await mountGraph({ declareReaction: async body => {
      bodies.push(body);
      if (bodies.length === 1) throw Object.assign(new Error("invalid coefficient"), { status: 422 });
      return { revision: 1 };
    } });
    try {
      walk(mounted.root).find(n => n.textContent === "声明反应假设").fire("click");
      const editor = byClass(mounted.root, "acp-net-reaction-editor");
      const name = walk(editor).find(n => n.tagName === "INPUT" && n.type === "text");
      const role = walk(editor).find(n => n.tagName === "SELECT");
      const amount = walk(editor).find(n => n.tagName === "INPUT" && n.type === "number");
      const save = walk(editor).find(n => n.textContent === "检查并保存假设");
      name.value = "Retained"; role.value = "reactant"; amount.value = "0";
      save.fire("click");
      await flush();
      assertEq(name.value, "Retained");
      assertEq(role.value, "reactant");
      assert(walk(editor).some(n => n.textContent.includes("invalid coefficient")));
      amount.value = "2";
      save.fire("click");
      await flush();
      assertEq(bodies[1].reaction_ir.participants[0].stoichiometry, 2);
      assert(bodies[0].idempotency_key !== bodies[1].idempotency_key);
    } finally { mounted.instance.dispose(); }
  });

  await test("indexed 21-point scan and two candidates resolve exact frame files within the project", async () => {
    const schema = "acp3.chemistry.graph.v2";
    const sha256 = "a".repeat(64);
    const scans = Array.from({ length: 21 }, (_, frame_index) => ({
      role: "scan_frame", frame_index, path: "scan/frame-" + frame_index + ".xyz", availability: "present", sha256,
    }));
    const candidates = [5, 17].map(frame_index => ({
      role: "candidate", frame_index, label: "guess-" + frame_index,
      path: "scan/guess-" + frame_index + ".xyz", availability: "present", sha256,
    }));
    const calls = [];
    const mounted = await mountGraph({
      payload: { schema, project_id: "proj-a", nodes: [{
        node_id: "scan", layer: "task_record", metadata: { research_materials: {
          disposition: "local_material", requested_points: 21, materials: scans.concat(candidates),
        } },
      }], edges: [] },
      projectFiles: { read: async (project_id, path) => {
        calls.push([project_id, path]);
        return { project_id: path.includes("17") ? "foreign" : project_id, path, sha256, truncated: false, content: "geometry content" };
      } },
    });
    try {
      mounted.cy.fire("tap", "node", mounted.cy.getElementById("scan"));
      const rows = walk(mounted.root);
      assert(rows.some(n => n.textContent === "21 / 21"));
      const buttons = index => rows.filter(n => n.tagName === "BUTTON" && n.textContent.startsWith("scan/frame-" + index + ".xyz"));
      assertEq(buttons(5).length, 2, "frame listed in scan and linked from first candidate");
      assertEq(buttons(17).length, 2, "frame listed in scan and linked from second candidate");
      buttons(5)[1].fire("click");
      buttons(17)[1].fire("click");
      await flush();
      assertEq(calls, [["proj-a", "scan/frame-5.xyz"], ["proj-a", "scan/frame-17.xyz"]]);
      assertEq(walk(mounted.root).filter(n => n.tagName === "PRE" && n.textContent === "geometry content").length, 1);
      assert(walk(mounted.root).some(n => n.textContent === "工件当前不可读或与索引版本不符"));
    } finally { mounted.instance.dispose(); }
  });

  await test("keyboard relation list opens the same step and reads the exact IRC endpoint artifact", async () => {
    const fixture = require("../../../tests/fixtures/acp3/network/unified-network.json").graph;
    const digest = "sha256:" + "a".repeat(64);
    const calls = [];
    const mounted = await mountGraph({
      payload: { ...fixture, nodes: fixture.nodes.map(node => node.node_id !== "reaction_one" ? node : {
        ...node, metadata: { ...node.metadata, direction: "reversible", conditions: { method: "test-method" },
          irc_observations: [{ observation_id: "obs", applicability: "current", job_id: "irc", attempt: 2,
            endpoints: { forward: { state: "observed", artifact_id: "irc_forward_endpoint", generation: 1, digest } },
          }],
        },
      }) },
      artifactReader: { readArtifact: async req => {
        calls.push(req);
        return { digest, generation: 1, encoding: "identity", truncated: false, body: "verified endpoint",
          artifact_ref: { job_id: "irc", attempt: 2, resource_id: "irc_forward_endpoint",
            authorization: { project_id: "proj-a" } },
        };
      } },
    });
    try {
      action(mounted.root, "view").fire("click");
      const list = walk(mounted.root).find(n => n.getAttribute("data-net-relation-list") === "1");
      list.open = true;
      list.fire("toggle");
      const edgeButton = walk(list).find(n => n.tagName === "BUTTON" && n.textContent.includes("reactant x2"));
      assert(edgeButton, walk(list).map(n => n.textContent).join(" | "));
      edgeButton.fire("click");
      const rows = walk(mounted.root);
      assert(rows.some(n => n.textContent === "可逆"));
      assert(rows.some(n => n.textContent.includes("test-method")));
      rows.find(n => n.tagName === "BUTTON" && n.textContent.includes("irc_forward_endpoint")).fire("click");
      await flush();
      assertEq(calls[0].scope.projectId, "proj-a");
      assertEq(calls[0].taskRef.attempt, 2);
      assertEq(calls[0].artifact.sha256, digest);
      assert(walk(mounted.root).some(n => n.tagName === "PRE" && n.textContent === "verified endpoint"));
    } finally { mounted.instance.dispose(); }
  });

  await test("species inspector keeps conflicting claims separate and uses report distances for neighbors", async () => {
    const fixture = require("../../../tests/fixtures/acp3/network/unified-network.json").graph;
    const claim_records = ["supported", "refuted"].map(conclusion => ({
      claim_id: conclusion, conclusion, applicability: "current", revision: 1, statement: "Endpoint linkage",
      structure_refs: ["missing-exact-structure"], evidence_refs: [{ evidence_id: conclusion + "-evidence", kind: "irc" }],
    }));
    const mounted = await mountGraph({
      payload: { ...fixture, claim_records, nodes: fixture.nodes.map(node => node.node_id !== "mol_a" ? node : {
        ...node, metadata: { claim_summary: { state: "mixed", current_refs: ["supported", "refuted"] } },
      }) },
      analyze: async () => ({
        schema: "acp3.chemistry.space.v1", project_id: "proj-a", method: "morgan_tanimoto_butina",
        config: { distance_threshold: 0.4 }, object_ids: ["mol_a", "mol_b", "mol_c"],
        distance_matrix: [[0, 0.31, 0.6], [0.31, 0, 0.6], [0.6, 0.6, 0]],
        reference_positions: {}, clusters: [], excluded: [],
      }),
    });
    try {
      walk(mounted.root).find(n => n.textContent === "分析结构相似性").fire("click");
      await flush();
      const cy = mounted.cytoscape.instances.at(-1);
      cy.fire("tap", "node", cy.getElementById("mol_a"));
      const rows = walk(mounted.root);
      for (const label of ["当前科学结论存在冲突", "supported-evidence", "refuted-evidence", "missing-exact-structure"]) {
        assert(rows.some(n => n.textContent.includes(label)), label);
      }
      const neighbors = rows.find(n => n.tagName === "DETAILS" && n.children[0].textContent.startsWith("相似邻居"));
      neighbors.open = true;
      neighbors.fire("toggle");
      assert(walk(neighbors).some(n => n.textContent === "0.3100"));
      assertEq(walk(neighbors).filter(n => n.tagName === "BUTTON").map(n => n.textContent), ["mol_b"]);
    } finally { mounted.instance.dispose(); }
  });

  await test("network discovery gates writes and analysis with visible reasons, while the graph remains readable", async () => {
    for (const caps of [{}, { reaction_declaration: { available: false }, similarity_preview: { available: false } }]) {
      let calls = 0;
      const mounted = await mountGraph({
        discover: async () => ({ capabilities: caps }),
        declareReaction: async () => { calls++; }, analyze: async () => { calls++; }
      });
      try {
        for (const label of ["声明反应假设", "分析结构相似性"]) {
          const button = walk(mounted.root).find(n => n.textContent === label);
          assertEq(button.disabled, true);
          assert(!!button.title, "restriction has an explanation");
          button.fire("click");
        }
        assertEq(calls, 0);
        assertEq(mounted.root.getAttribute("data-acp-net-state"), "ready");
        assert(byClass(mounted.root, "acp-net-discovery").textContent.includes("未确认"));
        assert(walk(mounted.root).some(n => n.className === "acp-net-capability-reason" && !n.hidden && n.textContent.includes("后端")));
      } finally { mounted.instance.dispose(); }
    }
  });

  await test("network discovery failures remain errors, never an empty graph", async () => {
    const mounted = await mountGraph({ discover: async () => {
      const error = new Error("discovery server failure"); error.status = 500; throw error;
    } });
    try {
      assertEq(mounted.root.getAttribute("data-acp-net-state"), "error");
      assertEq(mounted.calls.length, 0, "failed discovery is not an empty graph");
    } finally { mounted.instance.dispose(); }
  });

  await test("network selects snapshot pages when advertised and treats invalid snapshots as errors", async () => {
    const mounted = await mountGraph({
      discover: async () => ({ capabilities: { graph_pages: { available: true } } }),
      handler: async () => {
        const error = new Error("Invalid snapshot continuation");
        error.acpShell = { code: "E_SNAPSHOT" };
        throw error;
      },
    });
    try {
      assertEq(mounted.calls[0].snapshotPages, true);
      assertEq(mounted.root.getAttribute("data-acp-net-state"), "error");
    } finally { mounted.instance.dispose(); }
  });

  await test("network schema failure without an HTTP status is an error, not disconnected", async () => {
    const mounted = await mountGraph({ discover: async () => {
      const error = new Error("Invalid network capability schema");
      error.acpShell = { code: "E_SCHEMA" }; throw error;
    } });
    try { assertEq(mounted.root.getAttribute("data-acp-net-state"), "error"); }
    finally { mounted.instance.dispose(); }
  });

  await test("single canvas: explicit expansion reveals local structures in main presentation", async () => {
    const mounted = await mountGraph();
    try {
      action(mounted.root, "expand-all").fire("click");
      const child = mounted.cy.getElementById("sha256:str1");
      assert(child.hasClass("is-local-expanded"), "structure revealed without changing workspace");
      action(mounted.root, "collapse-all").fire("click");
      assert(!child.hasClass("is-local-expanded"), "collapse removes local expansion");
      assertEq(mounted.cytoscape.instances.length, 1, "same canvas is retained");
    } finally { mounted.instance.dispose(); }
  });

  await test("dragging a species retains the relative positions of its container and structures", async () => {
    const mounted = await mountGraph();
    try {
      const { cy } = mounted;
      const species = cy.getElementById("mol_caffeine");
      const children = ["lane:mol_caffeine", "sha256:str1", "sha256:str2"].map(id => cy.getElementById(id));
      const before = children.map(element => element.position());
      const point = species.position();
      species.position({ x: point.x + 40, y: point.y - 30 });
      cy.fire("dragfree", "node", species);
      assertEq(children.map(element => element.position()), before.map(p => ({ x: p.x + 40, y: p.y - 30 })));
      action(mounted.root, "expand-all").fire("click");
      assertEq(children.map(element => element.position()), before.map(p => ({ x: p.x + 40, y: p.y - 30 })));
      assertEq(mounted.cytoscape.instances.length, 1);
    } finally { mounted.instance.dispose(); }
  });

  await test("saved similarity restores raw distances without applying an out-of-date layout", async () => {
    const digest = "sha256:" + "a".repeat(64);
    const analysis = {
      schema: "acp3.chemistry.space.v1", object_ids: ["mol_a", "mol_b"],
      distance_matrix: [[0, 0.4], [0.4, 0]], reference_positions: {}, clusters: [], excluded: [],
    };
    const saved = { artifact_ref: { digest }, report: { analysis } };
    let writes = 0, reads = 0;
    const mounted = await mountGraph({
      discover: async () => ({ capabilities: { space_analysis_publish: { available: true }, space_analysis_read: { available: true } } }),
      saveSpaceAnalysis: async () => { writes++; return saved; },
      readSpaceAnalysis: async req => {
        assertEq(req.digest, digest);
        reads++;
        return { ...saved, state: "stale", reasons: ["input_snapshot_changed"] };
      },
    });
    try {
      const { root, cytoscape } = mounted;
      walk(root).find(n => n.textContent === "分析结构相似性").fire("click");
      await flush();
      assertEq(writes, 1);
      assert(walk(root).some(n => n.textContent === "相似性报告已保存"));
      assert(walk(root).some(n => n.textContent === "原始 Tanimoto 距离 · 0.4000"));
      const canvasCount = cytoscape.instances.length;
      walk(root).find(n => n.textContent === "恢复相似性报告").fire("click");
      await flush();
      assertEq(reads, 1);
      assertEq(writes, 1);
      assertEq(cytoscape.instances.length, canvasCount);
      assert(walk(root).some(n => n.textContent === "input_snapshot_changed"));
    } finally { mounted.instance.dispose(); }
  });

  await test("partial snapshot separates loaded, displayed and excluded counts and retains missing edge references", async () => {
    const schema = "acp3.chemistry.graph.v2";
    const payload = {
      schema, project_id: "proj-a", truncated: true, snapshot_id: "partial",
      snapshot: {
        revision: 1, complete: false, project_node_count: null, project_edge_count: null,
        loaded_node_count: 1, loaded_edge_count: 1, excluded_node_count: 1, exclusions: { "excluded-id": "unsupported_kind" },
        incomplete_reasons: ["unresolved_edge_endpoint"],
        unresolved_references: [{ ref_id: "missing-target", reason: "unresolved_endpoint" }],
        recovery: "snapshot_expired",
      },
      diagnostics: [{ code: "depiction_index_unavailable" }],
      nodes: [{ node_id: "present", layer: "species", label: "Present" }],
      edges: [{ edge_id: "boundary-edge", relation: "hypothesis", from: "present", to: "missing-target" }],
    };
    const mounted = await mountGraph({ payload });
    try {
      const label = value => walk(mounted.root).some(n => n.textContent.includes(value));
      for (const value of ["项目总量未核验", "已读取 1 节点 / 1 关系", "当前显示 1 节点 / 0 关系",
        "投影排除 1 节点", "游标已过期", "boundary-edge", "missing-target", "depiction_index_unavailable"]) {
        assert(label(value), value);
      }
      walk(mounted.root).find(n => n.tagName === "BUTTON" && n.getAttribute("data-net-layer") === "species").fire("click");
      assert(label("当前显示 0 节点 / 0 关系"));
      assert(label("已读取 1 节点 / 1 关系"));
    } finally { mounted.instance.dispose(); }
  });

  await test("the network retry button passes the interrupted snapshot token back to the reader", async () => {
    const schema = "acp3.chemistry.graph.v2";
    const snapshotResume = {};
    const mounted = await mountGraph({
      discover: async () => ({ capabilities: { graph_pages: { available: true } } }),
      handler: async (query, count) => {
        if (count === 1) throw Object.assign(new Error("offline"), { snapshotResume, snapshotPagesRead: 2 });
        assert(query.snapshotResume === snapshotResume, "retry preserves the opaque continuation");
        return { schema, payload: { schema, project_id: "proj-a", snapshot_id: "snapshot",
          snapshot: { complete: true, revision: 1, project_node_count: 1, project_edge_count: 0, recovery: "continued" },
          nodes: [{ node_id: "a", layer: "species", label: "A" }], edges: [],
        } };
      },
    });
    try {
      assertEq(mounted.root.getAttribute("data-acp-net-state"), "disconnected");
      assert(walk(mounted.root).some(n => n.textContent.includes("已核对 2 页")));
      walk(mounted.root).find(n => n.tagName === "BUTTON" && n.textContent === "继续读取快照").fire("click");
      await flush();
      assertEq(mounted.root.getAttribute("data-acp-net-state"), "ready");
      assert(walk(mounted.root).some(n => n.textContent === "已继续读取并核对同一快照。"));
    } finally { mounted.instance.dispose(); }
  });

  await test("saved analysis digest is rechecked on mount and a missing report can be retried", async () => {
    const schema = "acp3.chemistry.graph.v2";
    const scope = "https://controller.example/api/v2", digest = "sha256:" + "a".repeat(64);
    const store = new Map([["acp.network.space:" + JSON.stringify([scope, "proj-a"]), digest]]);
    const calls = [];
    const mounted = await mountGraph({
      storage: { getItem: key => store.get(key), setItem: (key, value) => store.set(key, value) },
      discover: async () => ({ capabilities: { space_analysis_read: { available: true } } }),
      handler: () => ({ schema, viewScope: scope, payload: {
        schema, project_id: "proj-a", snapshot_id: "snapshot",
        snapshot: { complete: true, revision: 1, project_node_count: 1, project_edge_count: 0 },
        nodes: [{ node_id: "a", layer: "species", label: "A" }], edges: [],
      } }),
      readSpaceAnalysis: async req => {
        calls.push(req);
        if (calls.length === 1) throw Object.assign(new Error("missing"), { status: 404 });
        return { state: "unverified", reasons: ["registry_unavailable"], artifact_ref: { digest },
          report: { analysis: { object_ids: ["a"] } },
        };
      },
    });
    try {
      assertEq(calls.length, 1);
      assertEq(calls[0], { projectId: "proj-a", digest });
      assert(walk(mounted.root).some(n => n.textContent === "该摘要的报告不可访问或已不存在。"));
      walk(mounted.root).find(n => n.textContent === "恢复相似性报告").fire("click");
      await flush();
      assertEq(calls.length, 2);
      assert(walk(mounted.root).some(n => n.textContent === "registry_unavailable"));
      assertEq(mounted.cytoscape.instances.length, 1);
    } finally { mounted.instance.dispose(); }
  });

  await test("the current analysis restores cluster folding with the saved snapshot camera", async () => {
    const schema = "acp3.chemistry.graph.v2";
    const digest = "sha256:" + "b".repeat(64), store = new Map();
    const analysis = { schema: "acp3.chemistry.space.v1", object_ids: ["a", "b"],
      distance_matrix: [[0, 0.2], [0.2, 0]], excluded: [],
      reference_positions: { a: [0, 0], b: [1, 0] }, clusters: [{ representative: "a", members: ["a", "b"] }],
    };
    const report = { state: "current", artifact_ref: { digest }, report: { analysis } };
    const options = {
      storage: { getItem: key => store.get(key), setItem: (key, value) => store.set(key, value) },
      discover: async () => ({ capabilities: { space_analysis_publish: { available: true }, space_analysis_read: { available: true } } }),
      handler: () => ({ schema, viewScope: "https://controller.example", payload: {
        schema, project_id: "proj-a", snapshot_id: "snapshot",
        snapshot: { complete: true, revision: 1, project_node_count: 2, project_edge_count: 0 },
        nodes: ["a", "b"].map(node_id => ({ node_id, layer: "species", label: node_id })), edges: [],
      } }),
      saveSpaceAnalysis: async () => report, readSpaceAnalysis: async () => report,
    };
    const first = await mountGraph(options);
    function cluster(mounted) {
      return walk(mounted.root).find(n => n.getAttribute("data-net-cluster") === "similarity-region:a");
    }
    let point;
    try {
      walk(first.root).find(n => n.textContent === "分析结构相似性").fire("click");
      await flush();
      cluster(first).fire("click");
      const cy = first.cytoscape.instances.at(-1);
      cy.zoom(0.9);
      cy.pan({ x: 30, y: -10 });
      point = cy.getElementById("b").position();
    } finally { first.instance.dispose(); }
    const second = await mountGraph(options);
    try {
      assertEq(cluster(second).getAttribute("aria-expanded"), "false");
      assertEq(second.cy.zoom(), 0.9);
      assertEq(second.cy.pan(), { x: 30, y: -10 });
      assertEq(second.cy.getElementById("b").position(), point);
      assertEq(second.cytoscape.instances.length, 1);
    } finally { second.instance.dispose(); }
  });

  await test("single canvas: similarity analysis is explicit and consumed without new identities", async () => {
    let calls = 0;
    const mounted = await mountGraph({ analyze: async () => {
      calls++;
      return { schema: "acp3.chemistry.space.v1", project_id: "proj-a",
        clusters: [{ members: ["mol_caffeine"], representative: "mol_caffeine" }],
        excluded: [], reference_positions: { mol_caffeine: [0, 0] } };
    } });
    try {
      assertEq(calls, 0, "opening a graph never trains an embedding");
      const button = walk(mounted.root).find(n => n.textContent === "分析结构相似性");
      assert(!!button, "explicit analysis action");
      button.fire("click");
      await flush();
      assertEq(calls, 1);
      assert(!!mounted.cytoscape.instances.at(-1).getElementById("mol_caffeine"));
      assert(button.textContent.includes("1 组"), "group and exclusion counts are visible");
    } finally { mounted.instance.dispose(); }
  });

  await test("similarity overview preserves original reaction participants, parallel steps and camera", async () => {
    const schema = "acp3.chemistry.graph.v2";
    const regionId = "similarity-region:a";
    const nodes = ["a", "b", "c"].map(id => ({
      node_id: id, layer: "species", label: id, molecule_identity_key: id, metadata: {},
    })).concat(["step-1", "step-2"].map(id => ({
      node_id: id, layer: "reaction_step", label: id, metadata: {},
    })));
    const edges = [
      { edge_id: "a-in", from: "a", to: "step-1", label: "2 × a" },
      { edge_id: "b-in", from: "b", to: "step-1", label: "1 × b" },
      { edge_id: "b-out", from: "step-1", to: "b", label: "1 × b" },
      { edge_id: "b-parallel", from: "b", to: "step-2", label: "3 × b" },
    ].map(edge => ({ ...edge, relation: "reaction_participant",
      metadata: { direction: "forward", direction_known: true },
    })).concat([
      { edge_id: "internal", from: "a", to: "b", relation: "hypothesis" },
    ]);
    const mounted = await mountGraph({
      handler: async () => ({ schema, payload: { schema, project_id: "proj-a", nodes, edges } }),
      analyze: async () => ({
        schema: "acp3.chemistry.space.v1",
        project_id: "proj-a",
        clusters: [{ members: ["a", "b"], representative: "a" }],
        excluded: [],
        reference_positions: { a: [0, 0], b: [0.5, 0], c: [1, 0] },
      }),
    });
    try {
      walk(mounted.root).find(n => n.textContent === "分析结构相似性").fire("click");
      await flush();
      const cy = mounted.cytoscape.instances.at(-1);
      const button = walk(mounted.root).find(n => n.getAttribute("data-net-cluster") === regionId);
      const proxies = () => cy.edges().filter(e => e.hasClass("is-cluster-proxy"));
      assert(button.textContent.includes("组内 1 条关系"));
      assert(walk(mounted.root).some(n => n.textContent === "未分组 1 个"));
      assertEq(button.getAttribute("aria-expanded"), "true");
      cy.pan({ x: 13, y: 27 });
      const memberPosition = cy.getElementById("b").position();
      cy.zoom(0.45);
      cy.fire("zoom", null, cy);
      assertEq(button.getAttribute("aria-expanded"), "false");
      assert(!cy.getElementById("a").hasClass("is-hidden"));
      assert(cy.getElementById("b").hasClass("is-hidden"));
      assert(!cy.getElementById("c").hasClass("is-hidden"));
      assert(cy.getElementById("internal").hasClass("is-hidden"));
      assertEq(proxies().map(e => [e.data("edgeId"), e.data("originalSource"), e.data("originalTarget"),
        e.data("source"), e.data("target"), e.data("label")]), [
        ["a-in", "a", "step-1", regionId, "step-1", "2 × a"],
        ["b-in", "b", "step-1", regionId, "step-1", "1 × b"],
        ["b-out", "step-1", "b", "step-1", regionId, "1 × b"],
        ["b-parallel", "b", "step-2", regionId, "step-2", "3 × b"],
      ]);
      assert(proxies().items.every(e => !e.hasClass("is-hidden")), "external routes are visible");
      assert(proxies().items.every(e => e.data("direction") === "forward"), "declared direction survives folding");
      cy.fire("tap", "edge", proxies().items[1]);
      assert(proxies().items[1].selected(), "proxy opens the original edge selection");
      cy.zoom(0.7);
      cy.fire("zoom", null, cy);
      assertEq(button.getAttribute("aria-expanded"), "true");
      assertEq(proxies().length, 0);
      button.fire("click");
      assertEq(proxies().length, 4);
      button.fire("click");
      assertEq(proxies().length, 0);
      assert(!cy.getElementById("internal").hasClass("is-hidden"));
      assertEq(cy.getElementById("b").position(), memberPosition);
      assertEq(cy.pan(), { x: 13, y: 27 });
      assertEq(cy.zoom(), 0.7);
      assert(mounted.cytoscape.instances.at(-1) === cy, "same canvas retained");
    } finally { mounted.instance.dispose(); }
  });

  function action(root, name) {
    return walk(root).find((n) => n.getAttribute && n.getAttribute("data-net-action") === name) || null;
  }

  await test("task inspector restores an explicitly selected historical conformer report", async () => {
    const schema = "acp3.chemistry.graph.v2";
    const digest = "sha256:" + "b".repeat(64), requests = [], lists = [];
    const mounted = await mountGraph({
      payload: { schema, project_id: "proj-a", nodes: [{ node_id: "task", layer: "task_attempt",
        task_ref: { job_id: "job", attempt: 3, task_id: "task" } }], edges: [] },
      discover: async () => ({ capabilities: {
        conformer_analysis_read: { available: true }, conformer_analysis_list: { available: true },
      } }),
      listConformerAnalysis: async query => {
        lists.push(query);
        return query.attempt === 1 ? [{ resource_id: "report-resource", generation: 1, digest }] : [];
      },
      readConformerAnalysis: async request => {
        requests.push(request);
        if (requests.length > 1) throw new Error("artifact not available");
        return { artifact_ref: { digest }, sources: [{ resource_id: "frame-source" }],
          report: { state: "computed", analysis: { clusters: [{ representative: "a", members: ["a", "b"] }] },
            excluded: [{ id: "c", reason: "explicit_atom_mapping_required" }] } };
      },
    });
    try {
      mounted.cy.fire("tap", "node", mounted.cy.getElementById("task"));
      const form = walk(mounted.root).find(node => node.tagName === "FORM");
      // The report form is an INSPECTOR form, not the canvas filter row: a
      // `acp-net-filters` row wraps and overflows the 300–360 px panel.
      assertEq(form.className, "acp-net-report-form",
        "the report form has its own inspector layout class");
      assertEq(form.getAttribute("data-net-report-form"), "",
        "the acceptance script finds the form by its own hook");
      const labels = walk(form).filter(node => node.tagName === "LABEL");
      assertEq(labels.length, 4, "attempt, generation, resource and digest each own a label");
      assert(labels.every(label => label.children.filter(child => child.tagName === "INPUT").length === 1),
        "each field wraps exactly one input, so the label is its accessible name");
      assert(labels.every(label => label.className === ""), "fields carry no toolbar class");
      const inputs = walk(form).filter(node => node.tagName === "INPUT");
      assertEq(Number(inputs[0].value), 3);
      form.parentNode.open = true;
      form.parentNode.fire("toggle");
      await flush();
      assertEq(lists[0].attempt, 3);
      inputs[0].value = "1";
      inputs[0].fire("change");
      await flush();
      assertEq(lists[1].attempt, 1);
      const select = walk(form).find(node => node.tagName === "SELECT");
      assert(!select.hidden);
      assertEq(select.children.length, 2, "one prompt option plus the listed version");
      assertEq(select.children[1].title, digest, "the option keeps the full digest in its title");
      assert(select.children[1].textContent.length < digest.length,
        "the option label is compact enough for a 300–360 px panel");
      select.value = "0";
      select.fire("change");
      form.fire("submit", { preventDefault() {} });
      await flush();
      assertEq(requests[0], { projectId: "proj-a", jobId: "job", attempt: 1,
        generation: 1, artifactId: "report-resource", digest });
      assert(walk(mounted.root).some(node => node.textContent === "a · b"));
      assert(walk(mounted.root).some(node => node.textContent === "explicit_atom_mapping_required"));
      assert(walk(mounted.root).some(node => node.tagName === "PRE" && node.textContent.includes("frame-source")));
      form.fire("submit", { preventDefault() {} });
      await flush();
      assert(!walk(mounted.root).some(node => node.textContent === "a · b"));
      assertEq(inputs[3].value, digest);
    } finally { mounted.instance.dispose(); }
  });

  await test("task inspector reads prepared frequency evidence only on expand, never as a verdict", async () => {
    const schema = "acp3.chemistry.graph.v2";
    const requests = [];
    const mounted = await mountGraph({
      payload: { schema, project_id: "proj-a", nodes: [{ node_id: "task", layer: "task_attempt",
        task_ref: { job_id: "job", attempt: 2, task_id: "task" } }], edges: [] },
      discover: async () => ({ capabilities: { frequency_evidence_read: { available: true } } }),
      readFrequencyEvidence: async request => {
        requests.push(request);
        return {
          schema: "acp3.chemistry.frequency-evidence.v1", project_id: "proj-a", job_id: "job", attempt: 2,
          state: "read",
          sources: [{ product_id: "modes", label: "freq", path: "modes.json", kind: "frequency_modes",
            mode_count: 51, imaginary_count: 1, imaginary: [-512.25], imaginary_truncated: false,
            lowest_mode_cm1: -512.25, has_imaginary: true, normal_modes_available: true }],
          truncated: false, reasons: [],
        };
      },
    });
    try {
      mounted.cy.fire("tap", "node", mounted.cy.getElementById("task"));
      const section = walk(mounted.root).find(node => node.getAttribute &&
        node.getAttribute("data-net-frequency-evidence") === "job");
      assert(!!section, "the task inspector offers frequency evidence");
      assertEq(requests.length, 0, "selecting a task does not read frequency products");
      section.open = true;
      section.fire("toggle");
      await flush();
      assertEq(requests[0], { projectId: "proj-a", jobId: "job", attempt: 2 });
      const body = text(section);
      assert(body.indexOf("51 个模式") >= 0, "mode count is the producer's");
      assert(body.indexOf("虚频 1 个") >= 0);
      assert(body.indexOf("-512.25") >= 0, "the raw imaginary value is shown, not rounded away");
      assert(body.indexOf("不是 TS / 极小值判定") >= 0, "the panel says it is evidence, not a verdict");
    } finally { mounted.instance.dispose(); }

    const absent = await mountGraph({
      payload: { schema, project_id: "proj-a", nodes: [{ node_id: "task", layer: "task_attempt",
        task_ref: { job_id: "job", attempt: 2, task_id: "task" } }], edges: [] },
      discover: async () => ({ capabilities: { frequency_evidence_read: { available: true } } }),
      readFrequencyEvidence: async () => ({
        schema: "acp3.chemistry.frequency-evidence.v1", project_id: "proj-a", job_id: "job", attempt: 2,
        state: "absent", sources: [], truncated: false, reasons: ["no_frequency_product"],
      }),
    });
    try {
      absent.cy.fire("tap", "node", absent.cy.getElementById("task"));
      const panel = walk(absent.root).find(node => node.getAttribute &&
        node.getAttribute("data-net-frequency-evidence") === "job");
      panel.open = true;
      panel.fire("toggle");
      await flush();
      const body = text(panel);
      assert(body.indexOf("此尝试没有已登记的频率产物") >= 0,
        "an absent product says so instead of showing zero modes");
    } finally { absent.instance.dispose(); }
  });

  await test("task inspector shows prepared energy evidence and refuses to subtract", async () => {
    const schema = "acp3.chemistry.graph.v2";
    const requests = [];
    const mounted = await mountGraph({
      payload: { schema, project_id: "proj-a", nodes: [{ node_id: "task", layer: "task_attempt",
        task_ref: { job_id: "job", attempt: 4, task_id: "task" } }], edges: [] },
      discover: async () => ({ capabilities: { energy_evidence_read: { available: true } } }),
      readEnergyEvidence: async request => {
        requests.push(request);
        return {
          schema: "acp3.chemistry.energy-evidence.v1", project_id: "proj-a", job_id: "job", attempt: 4,
          state: "read", truncated: false, reasons: [],
          sources: [{
            product_id: "e1", label: "opt", path: "energy/opt.json", step_id: "opt", step_kind: "opt",
            energy_hartree: -154.12345679, unit: "hartree", method: "r2SCAN-3c",
            source: "scientific_result.json", condition_digest: "sha256:" + "b".repeat(64),
            conditions: { method: "r2SCAN-3c", basis: null, solvent: null, charge: null, multiplicity: null },
          }],
        };
      },
    });
    try {
      mounted.cy.fire("tap", "node", mounted.cy.getElementById("task"));
      const section = walk(mounted.root).find(node => node.getAttribute &&
        node.getAttribute("data-net-energy-evidence") === "job");
      assert(!!section, "the task inspector offers energy evidence");
      assertEq(requests.length, 0, "selecting a task does not read energy products");
      section.open = true;
      section.fire("toggle");
      await flush();
      assertEq(requests[0], { projectId: "proj-a", jobId: "job", attempt: 4 });
      const body = text(section);
      assert(body.indexOf("-154.12345679 hartree") >= 0, "the registered value is shown");
      assert(body.indexOf("r2SCAN-3c") >= 0);
      assert(body.indexOf("本面板不做减法") >= 0, "the panel refuses to compare");
    } finally { mounted.instance.dispose(); }
  });
  await test("reaction-network: graph.v1 mapping keeps only the closed enums and counts what it drops", () => {
    const { sandbox } = load();
    const lib = sandbox.ACPNextReactionNetwork;
    assert(lib.isGraphPayload(GRAPH_WIRE), "graph.v1 payload recognized");
    assert(!lib.isGraphPayload(WIRE), "the B0/B1 payload is NOT a graph.v1 payload");
    assert(!lib.isGraphPayload(null), "null is not a graph");

    const mapped = lib.mapGraphPayload(GRAPH_WIRE);
    assertEq(mapped.ok, true);
    assertEq(mapped.nodes.length, 5, "nodes without node_id or with an unknown layer are dropped");
    assertEq(mapped.dropped.nodes, 2);
    assertEq(mapped.edges.length, 4, "unknown relation / unknown endpoint / duplicate edge id are dropped");
    assertEq(mapped.dropped.edges, 3);
    assertEq(mapped.nodes.map((n) => n.claim.key),
      ["supported", "refuted", "none", "inconclusive", "not_evaluated"]);
    assertEq(mapped.counts.structures, 2);
    assertEq(mapped.nodes[0].molecule_key, "mol_caffeine", "identity key carried verbatim");
    assertEq(mapped.nodes[1].structure_checksum, "sha256:str1");
    assertEq(mapped.nodes[1].task.jobId, "job-s1");
    assertEq(mapped.nodes[1].revision, 1);
    assertEq(mapped.nodes[0].identity_kind, "molecule_v1");

    // An unregistered claim status is kept RAW — never upgraded/downgraded.
    const foreign = lib.mapGraphPayload({
      schema: "acp3.chemistry.graph.v1",
      nodes: [{ node_id: "n1", layer: "structure", label: "n", claim_status: "pending_review" }],
      edges: [],
    });
    assertEq(foreign.nodes[0].claim.key, "unknown");
    assertEq(foreign.nodes[0].claim.raw, "pending_review");

    // A payload without the negotiated schema is not rendered as a graph.
    assertEq(lib.mapGraphPayload({ nodes: GRAPH_WIRE.nodes }).ok, false);
  });

  await test("reaction-network: layered layout nests structures under their species and is deterministic", () => {
    const { sandbox } = load();
    const lib = sandbox.ACPNextReactionNetwork;
    const grouped = lib.groupGraph(lib.mapGraphPayload(GRAPH_WIRE));

    assertEq(grouped.lanes.length, 1, "one species lane");
    assertEq(grouped.lanes[0].id, "mol_caffeine");
    assertEq(grouped.lanes[0].children.map((n) => n.id), ["sha256:str1", "sha256:str2"],
      "nested by the shared molecule identity key");
    assertEq(grouped.orphans.transition_state.map((n) => n.id), ["sha256:ts1"],
      "a TS with no molecule key is NEVER attached to a species by guesswork");
    assertEq(grouped.tasks.map((n) => n.id), ["task:job-s1"], "task attempts are a tertiary band");

    const layout = lib.layoutLayered(grouped);
    const again = lib.layoutLayered(grouped);
    assertEq(layout, again, "same model → byte-stable geometry");
    assertEq(layout, lib.layoutLayered(lib.groupGraph(lib.mapGraphPayload(GRAPH_WIRE))),
      "re-mapping the same wire does not move anything");

    const species = layout.positions.mol_caffeine;
    const child = layout.positions["sha256:str1"];
    assert(species.y < child.y, "the species anchor sits above its structures");
    const lane = layout.lanes[0];
    assert(child.x > lane.x && child.x < lane.x + lane.w, "child inside the lane horizontally");
    assert(child.y > lane.y && child.y < lane.y + lane.h, "child inside the lane vertically");
    assertEq(layout.bands.map((b) => b.key), ["ts", "tasks"], "bands stack below the lanes");
    assert(layout.bands[0].y > lane.y + lane.h, "TS band is below the species lanes");
    assert(layout.bands[1].y > layout.bands[0].y, "task band is the tertiary band");

    // Expansion/filters are NOT inputs of the layout: the same model always
    // yields the same positions, so expanding a lane cannot move the graph.
    const collapsed = lib.groupGraph(lib.mapGraphPayload(GRAPH_WIRE));
    assertEq(lib.layoutLayered(collapsed), layout, "expansion state is not a layout input");
  });

  await test("reaction-network: each relation and each claim is encoded by style AND text", () => {
    const { sandbox } = load();
    const lib = sandbox.ACPNextReactionNetwork;
    const grouped = lib.groupGraph(lib.mapGraphPayload(GRAPH_WIRE));
    const layout = lib.layoutLayered(grouped);
    // Expert presentation = the shipped full layering (byte-compatible classes).
    const elements = lib.layeredElements(grouped, layout, { presentation: "expert" });

    const edges = elements.filter((e) => e.group === "edges");
    assertEq(edges.length, 4);
    const byRelation = {};
    edges.forEach((edge) => { byRelation[edge.data.relation] = edge; });
    ["lineage", "shared_structure", "verified_relation", "hypothesis"].forEach((relation) => {
      assert(byRelation[relation], "edge present: " + relation);
      assert(Array.isArray(byRelation[relation].classes), "classes are a list, never a packed string");
      assert(byRelation[relation].classes.indexOf("is-relation-" + relation) !== -1, "styled per relation");
      assertEq(byRelation[relation].classes.filter((c) => c.indexOf("is-relation-") === 0),
        ["is-relation-" + relation], "exactly one relation class");
      assert(byRelation[relation].data.label && byRelation[relation].data.label.length > 0,
        "every edge carries its relation in text, never colour alone: " + relation);
    });
    assertEq(byRelation.hypothesis.data.label, "假设", "hypothesis is labelled explicitly");
    // Lineage + shared_structure are expert-only: task/structural genealogy is
    // never a chemical reaction, so the main graph does not draw it.
    assertEq(lib.EXPERT_ONLY_RELATIONS, { lineage: true, shared_structure: true });
    const mainElements = lib.layeredElements(grouped, layout, { presentation: "main" });
    const mainLineage = mainElements.find((e) => e.group === "edges" && e.data.relation === "lineage");
    assert(mainLineage.classes.indexOf("is-expert-only") !== -1, "lineage is hidden in the main graph");
    assert(mainLineage.classes.indexOf("is-main") !== -1, "and carries the presentation class");
    const mainVerified = mainElements.find((e) => e.group === "edges" && e.data.relation === "verified_relation");
    assert(mainVerified.classes.indexOf("is-expert-only") === -1,
      "verified_relation comes from a persisted backend relation and stays in the main graph");

    const nodes = elements.filter((e) => e.group === "nodes" && e.data.nodeId);
    const refuted = nodes.find((n) => n.data.id === "sha256:str1");
    assert(refuted.classes.indexOf("is-claim-refuted") !== -1, "claim state is a class");
    assert(refuted.data.label.indexOf("已反驳") !== -1, "and a text token, not colour only");
    const unclaimed = nodes.find((n) => n.data.id === "sha256:str2");
    assert(unclaimed.classes.indexOf("is-claim-none") !== -1, "no claim is its own state");
    assert(unclaimed.data.label.indexOf("无声明") === -1, "an absent claim adds no label noise");

    const species = nodes.find((n) => n.data.id === "mol_caffeine");
    assert(species.data.label.indexOf("▾") === 0, "expanded lane affordance is a glyph");
    assert(species.data.label.indexOf("2 结构") !== -1, "structure count is on the anchor");
    assert(species.data.label.indexOf("2 任务/尝试") !== -1,
      "distinct referencing task count is on the anchor, got: " + species.data.label);
    assert(species.data.collapsedLabel.indexOf("▸") === 0, "collapsed variant keeps the counts");
    // The main graph shows the user name ONLY — the expert text stays in `label`
    // so switching the presentation never rewrites data.
    assertEq(species.data.mainLabel, "caffeine");
    assertEq(species.data.w, lib.SPECIES_W);
    assertEq(species.data.h, lib.SPECIES_H);
    assert(lib.SPECIES_W >= 120 && lib.SPECIES_W <= 220, "species box is 120—220 px wide");
    assertEq(lib.SPECIES_H, 42, "species box is 42 px high");

    const ts = nodes.find((n) => n.data.id === "sha256:ts1");
    assert(ts.classes.indexOf("is-transition_state") !== -1, "TS has its own layer class");
    assert(ts.data.label.indexOf("过渡态") !== -1, "and its layer text");
    assert(ts.data.capsuleLabel.indexOf("过渡态") === 0, "the main-graph capsule names the object type");
    assert(ts.data.capsuleLabel.indexOf("TS 证据待补") !== -1,
      "no comparable barrier → the capsule names the missing evidence");
    assert(ts.data.capsuleLabel.indexOf("能量不可比较") !== -1, "and says the energies are not comparable");
    assert(ts.data.capsuleLabel.indexOf("0") === -1, "a missing barrier is never rendered as 0");
    assert(ts.data.capsuleLabel.indexOf("18.4") === -1, "and never as an example number");

    const bands = elements.filter((e) => e.group === "nodes" && e.classes.indexOf("is-band-title") !== -1);
    assertEq(bands.map((b) => b.data.label), ["过渡态", "任务与尝试"], "band titles are text");
  });

  await test("reaction-network: graph.v1 renders as a layered canvas and never runs a layout", async () => {
    const mounted = await mountGraph();
    const root = mounted.root;
    assertEq(root.getAttribute("data-acp-module-state"), "ready");
    assertEq(root.getAttribute("data-acp-net-state"), "ready");
    assertEq(root.getAttribute("data-net-renderer"), "cytoscape");
    assertEq(mounted.cytoscape.instances.length, 1, "one canvas instance");
    assertEq(mounted.cy.layouts.length, 0, "preset geometry — no layout engine is run at all");
    // §13.16.6: 重新布局 / 适应视图 are the ONLY controls that recompute or fit.
    assert(!!action(root, "relayout") && action(root, "relayout").hidden === false,
      "the explicit re-layout control is available");
    assertEq(action(root, "relayout").textContent, "重新布局");
    assertEq(action(root, "fit").textContent, "适应视图");
    assertEq(root.getAttribute("data-net-presentation"), "main", "the main graph is the default");
    // The first render fits the camera once; nothing else does.
    assertEq(mounted.cy.fitCalls.length, 1, "exactly one initial fit");
    assertEq(mounted.cy.layouts.length, 0, "still no layout engine");

    // The legend names every relation and every claim in text.
    const legend = byClass(root, "acp-net-legend");
    assert(!!legend, "persistent legend rendered");
    const legendText = text(legend);
    ["谱系", "同结构", "已验证", "假设"].forEach((label) => {
      assert(legendText.indexOf(label) !== -1, "legend relation: " + label);
    });
    ["已支持", "已反驳", "未定论", "未评估", "无声明记录"].forEach((label) => {
      assert(legendText.indexOf(label) !== -1, "legend claim: " + label);
    });
    assert(legendText.indexOf("不是反应路径") !== -1, "lineage explains it is genealogy");

    // Counts come from the wire, never recomputed.
    const countsLine = byClass(root, "acp-net-counts");
    assertEq(text(countsLine), "1 物种 · 2 结构 · 1 过渡态 · 1 任务/尝试 · 4 边");
    // Dropped records are reported honestly instead of vanishing.
    assertEq(text(byClass(root, "acp-net-dropped")), "已忽略 2 个节点、3 条边（未知枚举或缺少标识）");
    mounted.instance.dispose();
  });

  await test("reaction-network: selecting inspects in place, without switching workspace", async () => {
    const mounted = await mountGraph();
    const species = mounted.cy.getElementById("mol_caffeine");
    mounted.cy.fire("tap", "node", species);
    await flush();

    const detail = byClass(mounted.root, "acp-net-detail");
    assert(!!detail && !detail.hidden, "inspector opens on selection");
    const body = text(detail);
    assert(body.indexOf("分子身份") !== -1, "identity level shown");
    assert(body.indexOf("mol_caffeine") !== -1, "molecule identity key shown");
    assert(body.indexOf("3") !== -1, "revision shown");
    assert(body.indexOf("已支持") !== -1, "claim status shown as text");
    assert(body.indexOf("job-s1") !== -1, "associated task shown");
    assert(body.indexOf("无证据记录") === -1, "absent evidence does not create an empty section");
    assert(body.indexOf("2 个结构归属该物种") !== -1, "cluster size shown");

    // UI-03: selecting ONLY sets the focus — nothing navigates, nothing touches
    // the viewer. The explicit 查看 3D / 查看任务 controls perform navigation.
    assertEq(mounted.commands.calls.length, 0, "selection issues no navigation command");
    assertEq(mounted.context.focus.length, 1, "the object focus is published");
    assertEq(mounted.context.focus[0].networkNodeId, "mol_caffeine");
    assertEq(detail.getAttribute("data-net-inspector-fixed"), "true", "the inspector is a fixed surface");
    assert(mounted.cy.getElementById("mol_caffeine").selected(), "canvas selection synced");
    assertEq(mounted.cy.layouts.length, 0, "selection does not lay the graph out");
    const viewer = walk(detail).find((n) => n.getAttribute
      && n.getAttribute("data-net-inspector-action") === "next.network.inspector.view_3d");
    assert(!!viewer && viewer.textContent === "查看 3D", "an explicit 查看 3D control exists");
    viewer.fire("click", {});
    await flush();
    const call = mounted.commands.calls.find((c) => c.command === "openStructure");
    assert(!!call, "the explicit control publishes the structure");
    assertEq(call.ref.preview, undefined, "and it is a real navigation, not a preview");
    assertEq(call.ref.moleculeIdentityKey, "mol_caffeine", "molecule identity passed through");
    assertEq(call.ref.jobId, "job-s1");
    assertEq(call.ref.projectId, "proj-a");
    assert(!("contentChecksum" in call.ref), "no checksum is invented for a molecule identity");

    const live = byClass(mounted.root, "acp-net-live");
    assert(text(live).indexOf("已选择物种：caffeine") !== -1, "selection announced: " + text(live));
    assert(text(live).indexOf("mol_caffeine") !== -1, "the announcement carries the read-only identifier");
    mounted.cy.fireBackground("tap");
    await flush();
    assertEq(text(live), "已清除选择", "clearing the canvas selection is announced too");
    mounted.instance.dispose();
  });

  await test("reaction-network: the pre-UI-03 click semantics stay behind the compat switch", async () => {
    const mounted = await mountGraph({ clickCompat: "legacy" });
    mounted.cy.fire("tap", "node", mounted.cy.getElementById("mol_caffeine"));
    await flush();
    const call = mounted.commands.calls.find((c) => c.command === "openStructure");
    assert(!!call, "compat mode publishes the structure on select");
    assertEq(call.ref.preview, true, "as a preview — the workspace is still not switched");
    mounted.instance.dispose();

    // The default stays focus-only.
    const modern = await mountGraph();
    modern.cy.fire("tap", "node", modern.cy.getElementById("mol_caffeine"));
    await flush();
    assertEq(modern.commands.calls.length, 0, "default: selecting only sets focus");
    modern.instance.dispose();
  });

  await test("reaction-network: a species lane expands and collapses without re-laying out", async () => {
    const payload = JSON.parse(JSON.stringify(GRAPH_WIRE));
    // Nine children: above the auto-collapse threshold, so it starts collapsed.
    payload.nodes = payload.nodes.concat(Array.from({ length: 7 }, (_, index) => ({
      node_id: "sha256:extra" + index,
      layer: "structure",
      label: "extra " + index,
      identity_kind: "structure_content_v1",
      molecule_identity_key: "mol_caffeine",
      structure_checksum: "sha256:extra" + index,
    })));
    payload.edges = payload.edges.slice(0, 4);
    payload.counts = null;
    const mounted = await mountGraph({ payload });

    assert(mounted.cy.getElementById("mol_caffeine").hasClass("is-collapsed"),
      "a big lane starts collapsed");
    assert(mounted.cy.getElementById("sha256:extra0").hasClass("is-hidden"), "children hidden");
    const before = mounted.cy.getElementById("sha256:str1").position();

    mounted.cy.fire("tap", "node", mounted.cy.getElementById("mol_caffeine"));
    await flush();
    const expand = walk(byClass(mounted.root, "acp-net-detail"))
      .find((n) => n.getAttribute && n.getAttribute("data-net-inspector-action") === "next.network.expand");
    assert(!!expand, "the inspector offers the expand action");
    expand.fire("click", {});
    await flush();

    assert(!mounted.cy.getElementById("mol_caffeine").hasClass("is-collapsed"), "lane expanded");
    assert(!mounted.cy.getElementById("sha256:extra0").hasClass("is-hidden"), "children visible");
    assertEq(mounted.cy.getElementById("sha256:str1").position(), before,
      "expanding moved nothing — positions are frozen from the first layout");
    assertEq(mounted.cy.layouts.length, 0, "expanding never runs a layout engine");

    walk(byClass(mounted.root, "acp-net-controls"))
      .find((n) => n.getAttribute && n.getAttribute("data-net-action") === "collapse-all")
      .fire("click", {});
    await flush();
    assert(mounted.cy.getElementById("mol_caffeine").hasClass("is-collapsed"), "collapse-all works");
    assertEq(mounted.cy.layouts.length, 0);
    mounted.instance.dispose();
  });

  await test("reaction-network: layer / relation chips and the label filter hide without re-layout", async () => {
    const mounted = await mountGraph();
    const root = mounted.root;

    const tsChip = walk(root).find((n) => n.getAttribute && n.getAttribute("data-net-layer") === "transition_state");
    assert(!!tsChip, "layer chip rendered");
    assertEq(tsChip.getAttribute("aria-pressed"), "true");
    tsChip.fire("click", {});
    await flush();
    assertEq(tsChip.getAttribute("aria-pressed"), "false");
    assert(mounted.cy.getElementById("sha256:ts1").hasClass("is-hidden"), "TS node hidden");
    assert(mounted.cy.getElementById("e-hyp").hasClass("is-hidden"),
      "an edge touching a hidden node is hidden too");
    assertEq(mounted.cy.layouts.length, 0, "filtering does not lay the graph out");

    const edgeChip = walk(root).find((n) => n.getAttribute && n.getAttribute("data-net-relation") === "hypothesis");
    assert(!!edgeChip, "relation chip rendered");
    edgeChip.fire("click", {});
    await flush();
    assert(mounted.cy.getElementById("e-hyp").hasClass("is-hidden"), "hypothesis edge hidden");
    assert(mounted.cy.getElementById("e-lineage").hasClass("is-relation-lineage"));

    const search = walk(root).find((n) => n.getAttribute && n.getAttribute("data-net-search") === "1");
    assert(!!search, "label filter rendered");
    search.value = "conf A";
    search.fire("input", {});
    await flush();
    assert(!mounted.cy.getElementById("sha256:str1").hasClass("is-hidden"), "matching label stays");
    assert(mounted.cy.getElementById("task:job-s1").hasClass("is-hidden"), "non-matching node hidden");
    assert(!mounted.cy.getElementById("mol_caffeine").hasClass("is-hidden"),
      "the species anchor of a match stays visible");
    assertEq(mounted.cy.layouts.length, 0);
    mounted.instance.dispose();
  });

  await test("reaction-network: focus mode dims the neighbourhood and the legend collapses on demand", async () => {
    const mounted = await mountGraph();
    const root = mounted.root;
    mounted.cy.fire("tap", "node", mounted.cy.getElementById("sha256:str2"));
    await flush();

    const focus = action(root, "focus");
    assertEq(focus.getAttribute("aria-pressed"), "false");
    focus.fire("click", {});
    await flush();
    assertEq(focus.getAttribute("aria-pressed"), "true");
    assert(!mounted.cy.getElementById("sha256:str2").hasClass("is-dimmed"), "the selected node stays lit");
    assert(!mounted.cy.getElementById("mol_caffeine").hasClass("is-dimmed"),
      "its species anchor stays lit");
    assert(mounted.cy.getElementById("task:job-s1").hasClass("is-dimmed"),
      "an unrelated node is dimmed, never removed");
    assertEq(mounted.cy.layouts.length, 0, "focusing is not a layout operation");
    focus.fire("click", {});
    await flush();
    assert(!mounted.cy.getElementById("task:job-s1").hasClass("is-dimmed"), "turning focus off restores it");

    const legendToggle = action(root, "legend");
    const legend = byClass(root, "acp-net-legend");
    assertEq(legend.getAttribute("data-net-legend"), "collapsed", "legend starts folded to reserve canvas space");
    legendToggle.fire("click", {});
    await flush();
    assertEq(legend.getAttribute("data-net-legend"), "open", "legend remains available explicitly");
    legendToggle.fire("click", {});
    await flush();
    assertEq(legend.getAttribute("data-net-legend"), "collapsed", "the legend can be folded away");
    assertEq(legendToggle.getAttribute("aria-expanded"), "false");
    mounted.instance.dispose();
  });

  await test("reaction-network: the accessible tree view carries the same data and is keyboard driven", async () => {
    const mounted = await mountGraph({ cytoscape: null });
    const root = mounted.root;
    assertEq(root.getAttribute("data-net-renderer"), "list",
      "without a canvas the panel degrades to the list view, never to a blank canvas");
    const list = byClass(root, "acp-net-list");
    assert(!!list && !list.hidden, "list visible");
    const rows = walk(list).filter((n) => n.getAttribute && n.getAttribute("role") === "treeitem");
    assertEq(rows.length, 5, "species + 2 nested structures + TS + task attempt");
    assertEq(rows[0].getAttribute("aria-level"), "1");
    assertEq(rows[0].getAttribute("aria-expanded"), "true");
    assertEq(rows[1].getAttribute("aria-level"), "2", "children are nested rows");
    assertEq(rows[0].getAttribute("tabindex"), "0", "roving tabindex starts on the first row");
    assertEq(rows[1].getAttribute("tabindex"), "-1");
    assert(text(rows[0]).indexOf("caffeine") !== -1, "row labels the node");
    assert(text(rows[1]).indexOf("已反驳") !== -1, "claim text in the row");

    list.fire("keydown", { key: "ArrowDown" });
    await flush();
    assertEq(rows[1].getAttribute("tabindex"), "0", "arrow key moves the roving tabindex");
    list.fire("keydown", { key: "Enter" });
    await flush();
    const live = byClass(root, "acp-net-live");
    assert(text(live).indexOf("已选择结构：conf A") !== -1, "selection is announced: " + text(live));
    assert(byClass(root, "acp-net-detail").hidden === false, "inspector opens");

    list.fire("keydown", { key: "Escape" });
    await flush();
    assertEq(text(live), "已清除选择");
    mounted.instance.dispose();

    // The same switch works on the canvas mount: graph ⇄ list keeps the data.
    const canvas = await mountGraph();
    const toggle = action(canvas.root, "view");
    assertEq(toggle.getAttribute("aria-pressed"), "false");
    toggle.fire("click", {});
    await flush();
    assertEq(byClass(canvas.root, "acp-net-list").hidden, false, "list shown");
    assert(byClass(canvas.root, "acp-net-viewport").hidden, "canvas hidden while listing");
    assertEq(toggle.getAttribute("aria-pressed"), "true");
    toggle.fire("click", {});
    await flush();
    assertEq(byClass(canvas.root, "acp-net-viewport").hidden, false, "back to the graph");
    canvas.instance.dispose();
  });

  await test("reaction-network: truncated payload offers load-more, keeps the selection, dedupes pages", async () => {
    const page2 = {
      schema: "acp3.chemistry.graph.v1",
      project_id: "proj-a",
      identity_kind: "structure_content_v1",
      nodes: GRAPH_WIRE.nodes.concat([{
        node_id: "sha256:str3", layer: "structure", label: "conf C",
        identity_kind: "structure_content_v1", molecule_identity_key: "mol_caffeine",
        claim_status: "supported",
      }, { node_id: "sha256:str1", layer: "structure", label: "conf A" }]),
      edges: [{ edge_id: "e-lineage", relation: "lineage", from: "task:job-s1", to: "sha256:str3" }],
      counts: GRAPH_WIRE.counts,
      truncated: false,
      next_cursor: null,
    };
    const truncated = Object.assign(JSON.parse(JSON.stringify(GRAPH_WIRE)), {
      truncated: true, next_cursor: "cursor-2",
    });
    const mounted = await mountGraph({
      payload: truncated,
      handler: (params, call) => Promise.resolve({
        schema: "acp3.chemistry.graph.v1",
        payload: call === 1 ? truncated : page2,
      }),
    });
    const root = mounted.root;
    const partial = byClass(root, "acp-net-partial");
    assert(!!partial && !partial.hidden, "partial banner visible");
    assert(text(partial).indexOf("还有更多可加载") !== -1, "partial copy states what is shown");
    assertEq(mounted.calls[0].limit, 200);
    assertEq(mounted.calls[0].cursor, null);

    mounted.cy.fire("tap", "node", mounted.cy.getElementById("sha256:str2"));
    await flush();
    assertEq(mounted.cy.getElementById("sha256:str2").selected(), true);
    const positionBefore = mounted.cy.getElementById("sha256:str2").position();
    const fitsBefore = mounted.cy.fitCalls.length;

    action(root, "load-more").fire("click", {});
    await flush();
    assertEq(mounted.calls.length, 2, "second page requested");
    assertEq(mounted.calls[1].cursor, "cursor-2", "cursor replayed verbatim");
    // §13.16.6: a graph update PATCHES the existing canvas. The same instance is
    // kept, the camera is not fitted and no layout is run.
    assertEq(mounted.cytoscape.instances.length, 1, "the same canvas instance is patched");
    assertEq(mounted.cy.fitCalls.length, fitsBefore, "a patch never fits the camera");
    assertEq(mounted.cy.layouts.length, 0, "a patch never runs a layout");

    const ids = mounted.cy.nodes().items.map((e) => e.id());
    assert(ids.indexOf("sha256:str3") !== -1, "the new page's node was added");
    assertEq(ids.filter((id) => id === "sha256:str1").length, 1, "a duplicate node id is not appended twice");
    assertEq(mounted.cy.getElementById("sha256:str2").position(), positionBefore,
      "an existing node did not move");
    assert(mounted.cy.getElementById("sha256:str2").selected(),
      "the selection survives the re-fetch");
    assert(byClass(root, "acp-net-partial").hidden, "the banner is gone once every page is loaded");

    // Dismissing the banner is a real affordance, not a dead toast.
    const retruncated = Object.assign(JSON.parse(JSON.stringify(GRAPH_WIRE)), {
      truncated: true, next_cursor: "cursor-3",
    });
    const dismissed = await mountGraph({ payload: retruncated });
    assert(!byClass(dismissed.root, "acp-net-partial").hidden, "banner visible again");
    walk(byClass(dismissed.root, "acp-net-partial"))
      .find((n) => String(n.className).indexOf("acp-net-partial-dismiss") !== -1)
      .fire("click", {});
    await flush();
    assert(byClass(dismissed.root, "acp-net-partial").hidden, "banner dismissed by the user");
    dismissed.instance.dispose();
    mounted.instance.dispose();
  });

  await test("reaction-network: empty project offers a next action; loading is a skeleton", async () => {
    const empty = {
      schema: "acp3.chemistry.graph.v1",
      project_id: "proj-a",
      identity_kind: "structure_content_v1",
      nodes: [],
      edges: [],
      counts: { species: 0, structures: 0, transition_states: 0, task_attempts: 0, edges: 0 },
      truncated: false,
      next_cursor: null,
    };
    const emptyMount = await mountGraph({ payload: empty });
    assertEq(emptyMount.root.getAttribute("data-acp-module-state"), "empty");
    assert(text(emptyMount.root).indexOf("尚无可展示的网络节点") !== -1, "empty-project copy");
    assert(!!action(emptyMount.root, "refresh"), "empty state offers a real next action");
    assert(!!action(emptyMount.root, "draw"), "empty state offers a real draw action");
    assertEq(text(emptyMount.root).indexOf("技术详情"), -1, "empty state hides developer tech details");
    assert(byClass(emptyMount.root, "acp-net-partial").hidden, "empty state hides empty partial diagnostics");
    emptyMount.instance.dispose();

    let release = null;
    const dom = makeDom();
    const host = dom.document.createElement("div");
    const sandbox = makeSandbox({ document: dom.document, setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {} });
    loadScript(MODULE_PATH, sandbox);
    const instance = sandbox.ACPNextModules["reaction-network"].factory({
      doc: dom.document,
      request: makeRequest().request,
      context: makeContext("proj-a", "P"),
      commands: makeCommands(),
      graphSource: {
        fetchGraph() {
          return new Promise((resolve) => { release = () => resolve({ schema: "acp3.chemistry.graph.v1", payload: GRAPH_WIRE }); });
        },
      },
      cytoscape: makeCytoscapeV2(),
    });
    await instance.mount(host, { context: makeContext("proj-a", "P") });
    await flush();
    const root = host.children[0];
    assertEq(root.getAttribute("data-acp-module-state"), "loading");
    assertEq(root.getAttribute("data-acp-net-state"), "loading");
    const skeleton = byClass(root, "acp-net-skeleton");
    assert(!!skeleton && !skeleton.hidden, "a skeleton stands in for the canvas");
    assert(byClass(root, "acp-net-state").hidden, "no dead 'loading…' text line");
    if (release) release();
    await flush();
    instance.dispose();
  });

  await test("reaction-network: mixed identity in graph.v1 still exposes both counts", async () => {
    const mixed = JSON.parse(JSON.stringify(GRAPH_WIRE));
    mixed.identity_kind = "mixed";
    mixed.nodes[2].identity_kind = "unidentified";
    mixed.nodes[3].identity_kind = "unidentified";
    const mounted = await mountGraph({ payload: mixed });
    const source = banner(mounted.root);
    assert(!!source && !source.hidden, "banner visible");
    assertEq(source.getAttribute("data-identity-kind"), "mixed");
    const copy = text(source);
    assert(copy.indexOf("分子网络（含未识别结构）") !== -1, "mixed copy: " + copy);
    assert(copy.indexOf("1 个已识别") !== -1, "identified count derived from per-node identity");
    // Contract §4: only a molecule identity is "identified"; a structure content
    // hash — even a validated one — stays in the unidentified remainder.
    assert(copy.indexOf("3 个未识别") !== -1, "unidentified remainder derived from per-node identity, got: " + copy);
    assertEq(source.getAttribute("data-identified-nodes"), "1");
    assertEq(source.getAttribute("data-unidentified-nodes"), "3");
    mounted.instance.dispose();
  });

  await test("reaction-network: the width bucket comes from the container and the observer is released", async () => {
    const constructed = [];
    const observed = [];
    let disconnected = 0;
    function FakeResizeObserver(handler) {
      constructed.push(handler);
      return {
        observe(el) { observed.push(el); },
        disconnect() { disconnected += 1; },
      };
    }
    const narrow = await mountGraph({ width: 880, ResizeObserver: FakeResizeObserver });
    assertEq(narrow.root.getAttribute("data-net-width"), "narrow");
    assertEq(observed.length, 1, "observed the panel container, not the window");
    narrow.instance.dispose();
    assertEq(disconnected, 1, "dispose disconnects the observer");

    const compact = await mountGraph({ width: 700, ResizeObserver: FakeResizeObserver });
    assertEq(compact.root.getAttribute("data-net-width"), "compact");
    compact.instance.dispose();

    const wide = await mountGraph({ width: 1440, ResizeObserver: FakeResizeObserver });
    assertEq(wide.root.getAttribute("data-net-width"), "wide");
    wide.instance.dispose();
  });

  await test("reaction-network: empty project clears stale #acp-next-space-counts footer badge", async () => {
    const dom = makeDom();
    const statusBadge = dom.document.createElement("span");
    statusBadge.textContent = "73 物种 · 26 反应步骤";
    statusBadge.hidden = false;
    dom.document.getElementById = (id) => (id === "acp-next-space-counts" ? statusBadge : null);
    const host = dom.document.createElement("div");
    const sandbox = makeSandbox({
      document: dom.document,
      setTimeout: (fn) => { fn(); return 1; },
      clearTimeout: () => {},
    });
    loadScript(MODULE_PATH, sandbox);
    const context = makeContext("proj-empty", "Uncategorized");
    const instance = sandbox.ACPNextModules["reaction-network"].factory({
      doc: dom.document,
      request: makeRequest().request,
      context,
      commands: makeCommands(),
      graphSource: {
        discover: async () => ({ backend_version: "test", capabilities: {} }),
        fetchGraph: async () => ({
          schema: "acp3.chemistry.graph.v1",
          payload: {
            schema: "acp3.chemistry.graph.v1",
            project_id: "proj-empty",
            identity_kind: "structure_content_v1",
            nodes: [],
            edges: [],
            counts: { species: 0, structures: 0, transition_states: 0, task_attempts: 0, edges: 0 },
            truncated: false,
            next_cursor: null,
          },
        }),
      },
      cytoscape: makeCytoscapeV2(),
    });
    await instance.mount(host, { context });
    await flush();
    assertEq(statusBadge.textContent, "", "empty project clears stale footer counts");
    assertEq(statusBadge.hidden, true, "stale footer badge is hidden on empty project");
    instance.dispose();
  });

  await test("reaction-network: a lineage edge opens its task, a hypothesis edge never does", async () => {
    const mounted = await mountGraph();
    mounted.cy.fire("tap", "edge", mounted.cy.getElementById("e-lineage"));
    await flush();
    // Selecting an edge is still selection: the inspector names the relation.
    const lineageBody = text(byClass(mounted.root, "acp-net-detail"));
    assert(lineageBody.indexOf("谱系") !== -1, "the inspector names the relation");
    assert(lineageBody.indexOf("不是反应路径") !== -1, "and says it is genealogy, not a reaction path");
    assertEq(mounted.commands.calls.length, 0, "selection alone navigates nowhere");
    const openTask = walk(byClass(mounted.root, "acp-net-detail"))
      .find((n) => n.getAttribute
        && n.getAttribute("data-net-inspector-action") === "next.network.inspector.view_task");
    assert(!!openTask && openTask.textContent === "查看任务", "an explicit 查看任务 control exists");
    openTask.fire("click", {});
    await flush();
    const taskCall = mounted.commands.calls.find((c) => c.command === "openTask");
    assert(!!taskCall, "the explicit control opens the downstream task");
    assertEq(taskCall.ref.jobId, "job-s1", "genealogy points at the downstream task");
    assertEq(taskCall.ref.source, "reaction-network");

    // A hypothesis edge is NOT a task relationship: it must not navigate, and it
    // offers no task control at all.
    mounted.commands.calls.length = 0;
    mounted.cy.fire("tap", "edge", mounted.cy.getElementById("e-hyp"));
    await flush();
    assertEq(mounted.commands.calls.length, 0, "hypothesis edges never open a task");
    const hypothesisBody = text(byClass(mounted.root, "acp-net-detail"));
    assert(hypothesisBody.indexOf("未验证的研究假设") !== -1,
      "the hypothesis inspector marks it as unverified");
    assert(!walk(byClass(mounted.root, "acp-net-detail"))
      .some((n) => n.getAttribute
        && n.getAttribute("data-net-inspector-action") === "next.network.inspector.view_task"),
    "a hypothesis edge offers no task navigation");
    mounted.instance.dispose();

    // Compatibility mode keeps the pre-UI-03 edge behaviour (open on select).
    const legacy = await mountGraph({ clickCompat: "legacy" });
    legacy.cy.fire("tap", "edge", legacy.cy.getElementById("e-lineage"));
    await flush();
    const legacyCall = legacy.commands.calls.find((c) => c.command === "openTask");
    assert(!!legacyCall, "compat mode opens the task on edge select");
    legacy.instance.dispose();
  });
};
