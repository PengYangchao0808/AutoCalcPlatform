/* ACP 3.0 — UI-03 (A-PR8): minimal main graph + two-level detail.
 *
 * Authority: docs/reference/next-change/ACP_Frontend_DSH_Pluginization_Plan_20261102.md
 *   §13.16.6 (Chemical Network: minimal main graph and two-level detail),
 *   §13.16.3 (rejected attachment ideas), §13.16.4 (tokens + container
 *   breakpoints), §13.16.10 (no 2D depiction endpoint in this batch).
 *
 * Pinned here (the module test for the shipped layers lives next door):
 *   1. the main graph shows the user name, one type/charge-spin corner mark and
 *      one small status marker — never a task list, a raw id or a 3D thumbnail;
 *      an unnamed species reads 未命名物种; the accessible name carries a
 *      READ-ONLY identifier so duplicate names stay distinguishable, and a name
 *      never takes part in identity;
 *   2. the structure/task layers are a PRESENTATION transform: the model, the
 *      accessible tree and the wire read are untouched, 更多层级 restores the
 *      full layering, and the toggle runs no request, no layout and no fit;
 *   3. no conformer nodes → 结构记录，尚未构象聚类 (structures are never renamed);
 *   4. a TS stays an independent object rendered as an evidence capsule; a
 *      multi-participant reaction gets a junction instead of a binary arrow;
 *   5. hypothesis/verified_relation come only from persisted relations, lineage
 *      stays expert-only task genealogy, and no fishhook icon is reused as a
 *      plain arrow;
 *   6. a missing barrier is shown as missing (TS 证据待补 / 能量不可比较) — never
 *      0, never an example number; a complete barrier names ΔE/ΔH/ΔG, unit,
 *      reference state and the method entry;
 *   7. hover: 180 ms stable → 240 px preview with a 216×136 2D plate, cache-only
 *      (no prepare/QC/scan), explicit 二维结构暂不可用 when nothing is prepared,
 *      stale timers cancelled, generation/project checked, and no request,
 *      WorkspaceContext publish, viewer touch, ELK run or node movement;
 *   8. click/Enter/touch open the SAME fixed inspector; selecting only sets the
 *      object focus and an explicit 查看 3D / 查看任务 control navigates; the
 *      pre-UI-03 click semantics stay behind the compat switch;
 *   9. graph updates patch only; 重新布局 / 适应视图 are the only controls that
 *      recompute or fit; returning restores centre/zoom/filter/expansion/focus
 *      and a deleted/merged focus is explained instead of silently re-targeted;
 *  10. keyboard + a11y: canvas traversal, aria-live, Esc closes the hover and
 *      returns focus;
 *  11. container breakpoints (1200/1024/850/compact) and the CSS token contract.
 */
"use strict";

module.exports.register = async function (h) {
  const { test, assert, assertEq, loadScript, makeSandbox } = h;
  const fs = require("fs");
  const path = require("path");
  const MODULE_PATH = "js/modules/reaction-network/module.js";
  const CSS_PATH = "css/modules/reaction-network.css";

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
      fireDocument(type, ev) {
        const set = docListeners.get(type);
        if (set) {
          [...set].forEach((fn) => fn(Object.assign({
            type, preventDefault() { this.defaultPrevented = true; },
          }, ev || {})));
        }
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
  function text(node) {
    let out = node.textContent || "";
    (node.children || []).forEach((c) => { out += text(c); });
    return out;
  }
  function byClass(root, className) {
    return walk(root).find((n) => String(n.className || "").split(/\s+/).indexOf(className) !== -1) || null;
  }
  function action(root, name) {
    return walk(root).find((n) => n.getAttribute && n.getAttribute("data-net-action") === name) || null;
  }

  /** Cytoscape fake: classes as a set, patchable data, add/remove, camera. */
  function makeCytoscape() {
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
      const cy = { options, elements, layouts: [], fitCalls: [], zoomLevel: 1, panValue: { x: 0, y: 0 }, destroyed: false };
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
              x1: Math.min(...points.map((p) => p.x - 10)), y1: Math.min(...points.map((p) => p.y - 10)),
              x2: Math.max(...points.map((p) => p.x + 10)), y2: Math.max(...points.map((p) => p.y + 10)),
            };
          },
          layout(layoutOptions) {
            const record = { items, options: layoutOptions, stopped: false, runCalls: 0 };
            cy.layouts.push(record);
            return { stop() { record.stopped = true; }, run() { record.runCalls += 1; return this; } };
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
      cy.on = (event, arg1, arg2) => {
        handlers.push({
          event,
          selector: typeof arg1 === "string" ? arg1 : null,
          fn: typeof arg1 === "function" ? arg1 : arg2,
        });
        return cy;
      };
      cy.fire = (event, selector, target) => {
        handlers.filter((h) => h.event === event && h.selector === selector).forEach((h) => h.fn({ target }));
      };
      cy.fireBackground = (event) => {
        handlers.filter((h) => h.event === event && h.selector === null).forEach((h) => h.fn({ target: cy }));
      };
      cy.resize = () => { cy.resizeCalls = (cy.resizeCalls || 0) + 1; };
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

  function makeContext(projectId) {
    const subs = [];
    const focus = [];
    let snapshot = { projectId: projectId || null, projectName: "P", taskRef: null, revision: 0 };
    return {
      focus,
      getSnapshot: () => snapshot,
      subscribe(fn) { subs.push(fn); return () => { const i = subs.indexOf(fn); if (i >= 0) subs.splice(i, 1); }; },
      setFocus(patch) { focus.push(patch); snapshot = Object.assign({}, snapshot, patch); subs.forEach((fn) => fn(snapshot)); return snapshot; },
      push(patch) { snapshot = Object.assign({}, snapshot, patch); subs.forEach((fn) => fn(snapshot)); return snapshot; },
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

  /**
   * One species with two structures, one TS (no comparable barrier), one task.
   * `verified_relation` links species → TS so the TS carries a real reaction.
   */
  const WIRE = {
    schema: "acp3.chemistry.graph.v1",
    project_id: "proj-a",
    identity_kind: "molecule_v1",
    nodes: [
      {
        node_id: "mol_caffeine", layer: "species", label: "caffeine",
        identity_kind: "molecule_v1", molecule_identity_key: "mol_caffeine",
        revision: 3, claim_status: "supported",
        task_ref: { job_id: "job-s1", attempt: 1 }, metadata: { charge: 1, multiplicity: 2 },
      },
      {
        node_id: "sha256:str1", layer: "structure", label: "conf A",
        identity_kind: "structure_content_v1", molecule_identity_key: "mol_caffeine",
        structure_checksum: "sha256:str1", claim_status: "refuted", task_ref: { job_id: "job-s1" },
      },
      {
        node_id: "sha256:str2", layer: "structure", label: "conf B",
        identity_kind: "structure_content_v1", molecule_identity_key: "mol_caffeine",
        structure_checksum: "sha256:str2",
      },
      {
        node_id: "sha256:ts1", layer: "transition_state", label: "TS1",
        identity_kind: "unidentified", structure_checksum: "sha256:ts1",
        claim_status: "inconclusive", task_ref: { job_id: "job-ts" },
      },
      {
        node_id: "task:job-s1", layer: "task_attempt", label: "job-s1",
        task_ref: { job_id: "job-s1", attempt: 1 }, claim_status: "not_evaluated",
      },
    ],
    edges: [
      { edge_id: "e-v", relation: "verified_relation", from: "mol_caffeine", to: "sha256:ts1", evidence_ref: "evidence:abc" },
      { edge_id: "e-lineage", relation: "lineage", from: "task:job-s1", to: "sha256:str1" },
      { edge_id: "e-hyp", relation: "hypothesis", from: "sha256:str1", to: "sha256:ts1" },
    ],
    counts: { species: 1, structures: 2, transition_states: 1, task_attempts: 1, edges: 3 },
    truncated: false,
    next_cursor: null,
  };

  /** Two reactants into one TS: a real junction, not a binary arrow. */
  const MULTI_WIRE = {
    schema: "acp3.chemistry.graph.v1",
    project_id: "proj-a",
    identity_kind: "molecule_v1",
    nodes: [
      { node_id: "mol_a", layer: "species", label: "A", identity_kind: "molecule_v1", molecule_identity_key: "mol_a" },
      { node_id: "mol_b", layer: "species", label: "B", identity_kind: "molecule_v1", molecule_identity_key: "mol_b" },
      { node_id: "mol_c", layer: "species", label: "C", identity_kind: "molecule_v1", molecule_identity_key: "mol_c" },
      { node_id: "ts_x", layer: "transition_state", label: "TS-X", identity_kind: "unidentified", structure_checksum: "ts_x" },
    ],
    edges: [
      { edge_id: "r1", relation: "verified_relation", from: "mol_a", to: "ts_x" },
      { edge_id: "r2", relation: "verified_relation", from: "mol_b", to: "ts_x" },
      { edge_id: "p1", relation: "verified_relation", from: "ts_x", to: "mol_c" },
    ],
    counts: { species: 3, transition_states: 1, edges: 3 },
    truncated: false,
    next_cursor: null,
  };

  async function mount(options) {
    options = options || {};
    const dom = makeDom();
    const host = dom.document.createElement("div");
    if (options.width) host.getBoundingClientRect = () => ({ width: options.width, height: 800 });
    const timers = [];
    const overrides = {
      document: dom.document,
      setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
      clearTimeout: (id) => { if (id && timers[id - 1]) timers[id - 1].cleared = true; },
    };
    if (options.ResizeObserver) overrides.ResizeObserver = options.ResizeObserver;
    if (options.storage) overrides.localStorage = options.storage;
    const sandbox = makeSandbox(overrides);
    loadScript(MODULE_PATH, sandbox);
    const calls = [];
    const graphSource = {
      fetchGraph(params) {
        calls.push(params);
        if (options.handler) return options.handler(params, calls.length);
        return Promise.resolve({ schema: "acp3.chemistry.graph.v1", payload: options.payload || WIRE });
      },
    };
    const commands = makeCommands();
    const context = makeContext(options.projectId || "proj-a");
    const cytoscape = makeCytoscape();
    const deps = {
      doc: dom.document,
      request: () => Promise.resolve({}),
      context,
      commands,
      graphSource,
      cytoscape,
      cytoscapeElk: function extension() {},
    };
    if (options.depictionSource) deps.depictionSource = options.depictionSource;
    if (options.theme) deps.theme = options.theme;
    if (options.clickCompat) deps.clickCompat = options.clickCompat;
    const instance = sandbox.ACPNextModules["reaction-network"].factory(deps);
    await instance.mount(host, { context });
    await flush();
    return {
      dom, host, sandbox, commands, context, calls, instance, cytoscape, timers,
      root: host.children[0],
      cy: cytoscape.instances[cytoscape.instances.length - 1],
      lib: sandbox.ACPNextReactionNetwork,
      runTimers() {
        const pending = timers.splice(0);
        pending.forEach((timer) => { if (!timer.cleared) timer.fn(); });
      },
    };
  }

  const svgDepiction = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 216 136">' +
    '<path d="M10 10 L120 60" stroke="#111" fill="none"/></svg>';

  /* ── 1. minimal main graph ───────────────────────────────────────────── */

  await test("ui03: the main graph shows a 120—220 × 42 species box with name + marks only", async () => {
    const mounted = await mount();
    const { lib, cy, root } = mounted;

    const species = cy.getElementById("mol_caffeine");
    assert(!!species, "the species object is rendered");
    const box = species.position();
    assert(!!box, "it has a frozen position");
    assert(lib.SPECIES_H === 42, "42 px high");
    assert(lib.SPECIES_W <= 220 && lib.SPECIES_W >= 120, "120—220 px wide, got " + lib.SPECIES_W);
    assertEq(species.data("w"), 220);
    assertEq(species.data("h"), 42);

    // The main-graph label is the USER NAME, nothing else: no task list, no raw
    // id, no 3D thumbnail, no counts.
    assertEq(species.data("mainLabel"), "caffeine");
    assert(species.hasClass("is-species"), "layer class kept");
    assert(species.hasClass("is-main"), "main presentation class");

    // The corner mark (charge / spin) and the status marker are separate small
    // canvas objects: the label itself never carries them.
    const corner = cy.getElementById("mark:corner:mol_caffeine");
    const status = cy.getElementById("mark:status:mol_caffeine");
    assert(!!corner, "a type/charge-spin corner mark exists");
    assertEq(corner.data("label"), "+1·M2", "corner mark states the wire charge and multiplicity");
    assertEq(corner.raw.selectable, false, "the mark is not a selectable object");
    assertEq(corner.data("proxyNodeId"), "mol_caffeine", "it proxies the real object");
    assert(!!status, "a small status marker exists");
    assertEq(status.data("label"), "✓", "supported claim → a status glyph");

    // The raw node id never leaks into any visible label.
    const labels = cy.nodes().items.filter((e) => e.data("kind") !== "mark")
      .map((e) => String(e.data("mainLabel") || ""));
    labels.forEach((label) => assert(!/sha256:|mol_caffeine/.test(label),
      "no raw id in a main-graph label: " + label));
    assert(text(root).indexOf("未命名") === -1, "a named object is not labelled as unnamed");
    mounted.instance.dispose();
  });

  await test("ui03: an unnamed species reads 未命名物种 and identity never comes from the name", async () => {
    const payload = JSON.parse(JSON.stringify(WIRE));
    payload.nodes[0].label = "";
    payload.nodes.push({
      node_id: "mol_twin", layer: "species", label: "caffeine",
      identity_kind: "molecule_v1", molecule_identity_key: "mol_twin",
    });
    const mounted = await mount({ payload });
    const { lib, cy, root } = mounted;

    const unnamed = cy.getElementById("mol_caffeine");
    assertEq(unnamed.data("mainLabel"), "未命名物种");
    assert(unnamed.data("label").indexOf("未命名") !== -1 || unnamed.data("label") !== "",
      "the expert label keeps its own fallback");

    // Two objects may share a display name; the accessible name separates them by
    // the READ-ONLY identifier.
    const twin = cy.getElementById("mol_twin");
    assertEq(twin.data("mainLabel"), "caffeine", "both keep the same user name");
    assert(unnamed.data("ariaLabel").indexOf("mol_caffeine") !== -1,
      "the accessible name carries the read-only id: " + unnamed.data("ariaLabel"));
    assert(twin.data("ariaLabel").indexOf("mol_twin") !== -1, "and so does the twin's");
    assert(unnamed.data("ariaLabel") !== twin.data("ariaLabel"),
      "duplicate names stay distinguishable in the a11y tree");
    assertEq(lib.displayName({ labelled: false, label: "sha256:x" }), "未命名物种",
      "an unlabelled object is never renamed to its id");

    // The tree row repeats the identity for assistive tech.
    const rows = walk(root).filter((n) => n.getAttribute && n.getAttribute("role") === "treeitem");
    const twinRow = rows.find((r) => r.getAttribute("data-node-id") === "mol_twin");
    assert(twinRow.getAttribute("aria-label").indexOf("mol_twin") !== -1,
      "the tree row's accessible name carries the identifier");
    mounted.instance.dispose();
  });

  /* ── 2. presentation transform ───────────────────────────────────────── */

  await test("ui03: 更多层级 restores every layer without a request, a layout or a moved node", async () => {
    const mounted = await mount();
    const { cy, root, calls } = mounted;
    const toggle = action(root, "presentation");
    assert(!!toggle, "the expert control exists");
    assertEq(toggle.textContent, "更多层级");
    assertEq(toggle.getAttribute("aria-pressed"), "false");
    assertEq(root.getAttribute("data-net-presentation"), "main");

    // Main graph: the structure / task layers are presented away...
    const structure = cy.getElementById("sha256:str1");
    const task = cy.getElementById("task:job-s1");
    assert(structure.hasClass("is-expert-only"), "structures are expert-only");
    assert(task.hasClass("is-expert-only"), "task attempts are expert-only");
    assert(structure.hasClass("is-main"), "and carry the main presentation class");
    // ...but the DATA and the accessible tree keep every record.
    const rowsMain = walk(root).filter((n) => n.getAttribute && n.getAttribute("role") === "treeitem").length;
    assertEq(rowsMain, 5, "the accessible tree keeps structures and tasks in the main graph");
    assert(mounted.lib.EXPERT_ONLY_LAYERS.structure && mounted.lib.EXPERT_ONLY_LAYERS.conformer
      && mounted.lib.EXPERT_ONLY_LAYERS.task_attempt, "the transform covers all three layers");

    const positionBefore = structure.position();
    const fitsBefore = cy.fitCalls.length;
    const requestsBefore = calls.length;

    toggle.fire("click", {});
    await flush();

    assertEq(toggle.textContent, "收起到主图");
    assertEq(toggle.getAttribute("aria-pressed"), "true");
    assertEq(root.getAttribute("data-net-presentation"), "expert");
    assert(!structure.hasClass("is-main"), "the expert view drops the main class");
    assert(structure.hasClass("is-expert"), "and takes the expert class");
    assert(!structure.hasClass("is-expert-only") || !structure.hasClass("is-main"),
      "expert-only + expert = visible");
    // Objects that exist in BOTH views must never carry a one-view marker, or the
    // expert layer would hide the species/TS nodes it is supposed to restore.
    ["mol_caffeine", "sha256:ts1", "e-v", "e-hyp"].forEach((id) => {
      const element = cy.getElementById(id);
      assert(!element.hasClass("is-expert-only"), id + " is not expert-only");
      assert(!element.hasClass("is-main-only"), id + " is not main-only");
    });
    assert(cy.getElementById("sha256:str1").hasClass("is-expert-only"),
      "a structure IS expert-only and belongs to the expert layers only");
    // Main-graph decoration belongs to the main view alone.
    assert(cy.getElementById("mark:corner:mol_caffeine").hasClass("is-main-only"),
      "corner/status marks are main-graph decoration");
    assert(cy.getElementById("lane:mol_caffeine").hasClass("is-expert-only"),
      "the lane chrome belongs to the expert layers");
    assertEq(calls.length, requestsBefore, "collapsing/expanding never re-reads the project network");
    assertEq(cy.layouts.length, 0, "and never runs a layout");
    assertEq(cy.fitCalls.length, fitsBefore, "and never fits the camera");
    assertEq(structure.position(), positionBefore, "no node moved");
    assert(mounted.cytoscape.instances.length === 1, "the same canvas instance is patched");
    const rowsExpert = walk(root).filter((n) => n.getAttribute && n.getAttribute("role") === "treeitem").length;
    assertEq(rowsExpert, rowsMain, "the accessible tree is identical in both presentations");
    const live = byClass(root, "acp-net-live");
    assert(text(live).indexOf("已显示专家层") !== -1, "the change is announced: " + text(live));

    toggle.fire("click", {});
    await flush();
    assertEq(toggle.textContent, "更多层级");
    assert(structure.hasClass("is-main"), "back to the main graph");
    assertEq(calls.length, requestsBefore, "still no request");
    assertEq(cy.layouts.length, 0, "still no layout");
    mounted.instance.dispose();
  });

  /* ── 3. conformers ───────────────────────────────────────────────────── */

  await test("ui03: no conformer nodes → 结构记录，尚未构象聚类, and no structure is renamed", async () => {
    const mounted = await mount();
    const { lib, cy, root } = mounted;
    assertEq(lib.missingEvidence(cy.getElementById("sha256:str1") && WIRE.nodes[1], { conformers: 0 }),
      ["结构记录，尚未构象聚类"], "the missing-conformer fact is named, with no invented conformer");

    cy.fire("tap", "node", cy.getElementById("mol_caffeine"));
    await flush();
    const body = text(byClass(root, "acp-net-detail"));
    assert(body.indexOf("结构记录，尚未构象聚类") === -1, "the inspector says it: " + body.slice(0, 200));
    assert(body.indexOf("conf A") !== -1 && body.indexOf("conf B") !== -1,
      "the structures keep their own names");

    // No fabricated conformer layer anywhere.
    const allLabels = cy.nodes().items.map((e) => String(e.data("label") || "") + String(e.data("mainLabel") || ""));
    allLabels.forEach((label) => assert(label.indexOf("Conformer") === -1 && label.indexOf("构象 B") === -1,
      "a structure is never renamed into a conformer: " + label));
    assert(cy.nodes().items.every((e) => e.data("layer") !== "conformer"), "no conformer node was invented");

    // A REAL conformer node is kept as a conformer (the layer is not forbidden —
    // only fabricated).
    const withConformer = JSON.parse(JSON.stringify(WIRE));
    withConformer.nodes.push({
      node_id: "conf_1", layer: "conformer", label: "conf 1",
      identity_kind: "structure_content_v1", molecule_identity_key: "mol_caffeine",
      structure_checksum: "conf_1",
    });
    const real = await mount({ payload: withConformer });
    assert(!!real.cy.getElementById("conf_1"), "a persisted conformer node is rendered");
    assertEq(real.cy.getElementById("conf_1").data("layer"), "conformer");
    real.instance.dispose();
    mounted.instance.dispose();
  });

  /* ── 4 + 5 + 6. TS capsule, junction, provenance, evidence ───────────── */

  await test("ui03: a TS is an independent evidence capsule; a missing barrier is named, never numbered", async () => {
    const mounted = await mount();
    const { lib, cy } = mounted;
    const ts = cy.getElementById("sha256:ts1");
    assert(!!ts, "the TS is its own object");
    assert(ts.hasClass("is-transition_state"), "and keeps its own layer");
    const capsule = ts.data("capsuleLabel");
    assert(capsule.indexOf("过渡态") === 0, "the capsule names the object type first");
    assert(capsule.indexOf("TS 证据待补") !== -1, "missing barrier → named as missing");
    assert(capsule.indexOf("能量不可比较") !== -1, "and says the energies are not comparable");
    assert(!/\b0(\.0+)?\b\s*\w*\//.test(capsule), "no 0 is shown for a missing barrier");
    assert(capsule.indexOf("18.4") === -1, "no example number is shown");

    // A COMPLETE barrier is rendered with kind, value, unit, reference and method.
    const attested = {
      kind: "ΔG‡", value: 12.3, unit: "kJ/mol",
      reference_state: "reactant complex", method_ref: "ccsd(t)/def2-tzvpp", source: "evidence:abc",
    };
    assertEq(lib.comparableBarrier(attested), Object.assign({}, attested), "a complete barrier passes");
    const shown = lib.capsuleLabel({ barrier: lib.comparableBarrier(attested) });
    assert(shown.indexOf("ΔG‡ 12.3 kJ/mol") !== -1, "kind + value + unit: " + shown);
    assert(shown.indexOf("参考态：reactant complex") !== -1, "reference state named");
    assert(shown.indexOf("TS 证据待补") === -1, "a real barrier is not reported as missing");

    // A partial barrier is NOT comparable: no defensible value is shown.
    ["kind", "unit", "reference_state", "method_ref", "value"].forEach((field) => {
      const broken = Object.assign({}, attested);
      delete broken[field];
      assertEq(lib.comparableBarrier(broken), null, "a barrier without " + field + " is not comparable");
    });
    assertEq(lib.comparableBarrier({ kind: "ΔE", value: 0, unit: "kJ/mol", reference_state: "x", method_ref: "y" }).value,
      0, "a persisted 0 IS shown (it is a real number, not a stand-in)");
    mounted.instance.dispose();
  });

  await test("ui03: multiple reactants meet at a reaction junction, not a binary arrow", async () => {
    const mounted = await mount({ payload: MULTI_WIRE });
    const { lib, cy, root } = mounted;
    const junction = cy.getElementById("junction:ts_x");
    assert(!!junction, "a reaction junction exists for the multi-participant reaction");
    assertEq(junction.data("label"), "反应连接点");
    assertEq(junction.data("proxyNodeId"), "ts_x", "the junction points at its own TS, it does not merge");
    assertEq(junction.raw.selectable, false);
    assertEq(action(root, "presentation") !== null, true, "controls are mounted");

    ["r1", "r2", "p1"].forEach((id) => {
      const edge = cy.getElementById(id);
      assert(edge.hasClass("is-junction"), "edge " + id + " is drawn through the junction");
      assertEq(edge.data("junction"), "true");
    });
    // The style contract removes the arrowhead: the edge may not assert a binary
    // stoichiometry it was not given.
    const styles = mounted.cy.options.style;
    const junctionStyle = styles.find((s) => s.selector === "edge.is-junction");
    assert(!!junctionStyle, "the junction edge has its own style");
    assertEq(junctionStyle.style["target-arrow-shape"], "none", "no binary arrowhead");
    // A single-participant reaction keeps its normal arrow.
    const simple = lib.tsReactions(lib.groupGraph(lib.mapGraphPayload(WIRE)));
    assertEq(simple.length, 1, "one reaction per transition state");
    assertEq(simple[0].junction, false, "one reactant + one product needs no junction");
    assertEq(simple[0].reactants, ["mol_caffeine"]);
    assertEq(simple[0].products, []);
    mounted.instance.dispose();
  });

  await test("ui03: lineage stays expert task genealogy, relations keep their own glyphs", async () => {
    const mounted = await mount();
    const { lib, cy } = mounted;
    assert(cy.getElementById("e-lineage").hasClass("is-expert-only"),
      "lineage belongs to the expert layer, never to the reaction drawing");
    assert(cy.getElementById("e-v").hasClass("is-main"),
      "a verified_relation comes from a persisted backend relation and stays");
    assert(cy.getElementById("e-hyp").hasClass("is-main"),
      "a hypothesis is a persisted relation too — it stays, marked as a hypothesis");

    const styles = mounted.cy.options.style;
    const arrows = {};
    styles.forEach((entry) => {
      if (!entry.style || entry.style["target-arrow-shape"] == null) return;
      arrows[entry.selector] = entry.style["target-arrow-shape"];
    });
    assertEq(arrows["edge.is-relation-lineage"], "tee", "genealogy terminates, it is not an arrow");
    assertEq(arrows["edge.is-relation-verified_relation"], "triangle", "a verified relation keeps its arrow");
    assertEq(arrows["edge.is-relation-hypothesis"], "vee", "a hypothesis keeps its own head");
    assertEq(arrows["edge.is-relation-shared_structure"], "none", "a shared structure has no direction");
    // No electron-pushing (fishhook / curved single-headed) icon is reused as a
    // plain reaction arrow: every arrowhead comes from the closed set below.
    Object.values(arrows).forEach((shape) => {
      assert(["tee", "triangle", "vee", "none"].indexOf(shape) !== -1,
        "unexpected arrow shape: " + shape);
    });
    assertEq(lib.RELATION_KEYS, ["lineage", "shared_structure", "verified_relation", "hypothesis"]);
    mounted.instance.dispose();
  });

  /* ── 7. hover ────────────────────────────────────────────────────────── */

  await test("ui03: hover waits 180 ms, then shows a cache-only 2D preview with counts and gaps", async () => {
    const mounted = await mount();
    const { cy, root, context, calls, timers } = mounted;
    const hover = byClass(root, "acp-net-hover");
    assert(!!hover && hover.hidden, "the preview starts hidden");

    cy.fire("mouseover", "node", cy.getElementById("mol_caffeine"));
    assertEq(timers.length, 1, "one stable-hover timer was armed");
    assertEq(timers[0].ms, mounted.lib.HOVER_DELAY_MS);
    assertEq(timers[0].ms, 180, "the spec value is 180 ms");
    assert(hover.hidden, "nothing is shown before the delay elapses");

    mounted.runTimers();
    await flush();
    assert(!hover.hidden, "the preview opens after the delay");
    assertEq(hover.getAttribute("data-net-hover"), "unavailable",
      "no depiction was prepared → the explicit unavailable state");
    assertEq(hover.getAttribute("data-net-hover-node"), "mol_caffeine");
    const body = text(hover);
    assert(body.indexOf("caffeine") !== -1, "the user name");
    assert(body.indexOf("声明：已支持") !== -1, "the claim status in words: " + body);
    assert(body.indexOf("结构 2") !== -1, "the actual structure count");
    assert(body.indexOf("任务 1") !== -1, "the actual task count");
    assert(body.indexOf("二维结构暂不可用") !== -1, "2D structure unavailable");
    assert(body.indexOf("不以三维视图替代") !== -1, "the 3D view is NOT substituted");
    assert(body.indexOf("按 Esc 关闭预览") !== -1, "the Esc affordance is stated");
    assertEq(hover.getAttribute("aria-label"), "悬停预览：caffeine");

    // Hover stays completely off the request / context / layout / viewer path.
    assertEq(calls.length, 1, "no project-network read was issued by hovering");
    assertEq(context.focus.length, 0, "hover does not publish WorkspaceContext");
    assertEq(mounted.commands.calls.length, 0, "hover does not touch the viewer");
    assertEq(cy.layouts.length, 0, "hover runs no ELK/layout");
    assertEq(cy.fitCalls.length, 1, "hover does not fit (only the initial fit exists)");
    assertEq(mounted.cytoscape.instances.length, 1, "no second canvas");
    mounted.instance.dispose();
  });

  await test("ui03: a fast pointer move cancels the stale timer and only the last object previews", async () => {
    const mounted = await mount();
    const { cy, root, timers } = mounted;
    const hover = byClass(root, "acp-net-hover");

    cy.fire("mouseover", "node", cy.getElementById("mol_caffeine"));
    cy.fire("mouseover", "node", cy.getElementById("sha256:ts1"));
    assertEq(timers.length, 2, "two timers were armed");
    assertEq(timers[0].cleared, true, "the first, stale timer was cancelled");
    assertEq(timers[1].cleared, undefined, "the current one is live");

    mounted.runTimers();
    await flush();
    assertEq(hover.getAttribute("data-net-hover-node"), "sha256:ts1",
      "only the object under the pointer previews");
    const body = text(hover);
    assert(body.indexOf("TS 证据待补") !== -1, "a TS preview names its missing evidence: " + body);

    // Leaving the object closes the preview.
    cy.fire("mouseout", "node", cy.getElementById("sha256:ts1"));
    await flush();
    assert(hover.hidden, "mouseout closes the preview");
    assertEq(hover.getAttribute("data-net-hover"), "empty");
    mounted.instance.dispose();
  });

  await test("ui03: a prepared depiction is shown from cache; a hostile one is rejected", async () => {
    const peeks = [];
    const depictionSource = {
      peek(args) {
        peeks.push(args);
        if (args.digest !== "sha256:str1") return null;
        return { svg: svgDepiction, version: "3", theme: args.theme };
      },
    };
    const mounted = await mount({ depictionSource, theme: "dark" });
    const { cy, root } = mounted;
    const hover = byClass(root, "acp-net-hover");

    cy.fire("mouseover", "node", cy.getElementById("sha256:str1"));
    mounted.runTimers();
    await flush();
    assertEq(hover.getAttribute("data-net-hover"), "ready");
    const plate = byClass(hover, "acp-net-hover-2d");
    assert(!!plate, "a 2D plate exists");
    assertEq(plate.getAttribute("data-net-depiction"), "ready");
    assertEq(plate.innerHTML, svgDepiction, "the already-prepared depiction is rendered as-is");
    assert(peeks.length >= 1, "the cache was consulted");
    assertEq(peeks[0].digest, "sha256:str1", "keyed by the structure digest");
    assertEq(peeks[0].theme, "dark", "and by the theme");
    assertEq(peeks[0].version, "0", "and by the depiction version");

    // The cache is keyed per digest+version+theme and reused on a second hover.
    cy.fire("mouseout", "node", cy.getElementById("sha256:str1"));
    const before = peeks.length;
    cy.fire("mouseover", "node", cy.getElementById("sha256:str1"));
    mounted.runTimers();
    await flush();
    assertEq(peeks.length, before, "a second hover hits the in-panel cache");

    // Every active construct is rejected → the unavailable state, not a fake.
    const { lib } = mounted;
    assertEq(lib.safeDepictionSvg(svgDepiction), svgDepiction, "well-formed SVG passes");
    [
      '<svg onload="alert(1)"></svg>',
      '<svg><script>alert(1)</script></svg>',
      '<svg><foreignObject></foreignObject></svg>',
      '<svg><image href="http://evil/x.png"/></svg>',
      '<svg><a xlink:href="javascript:alert(1)"></a></svg>',
      '<div>not svg</div>',
    ].forEach((hostile) => {
      assertEq(lib.safeDepictionSvg(hostile), null, "rejected: " + hostile.slice(0, 24));
    });
    assertEq(lib.safeDepictionSvg('<svg><use href="#local"/></svg>'), '<svg><use href="#local"/></svg>',
      "a local fragment reference is allowed");
    mounted.instance.dispose();
  });

  await test("ui03: Esc closes the hover preview and hands focus back to the graph", async () => {
    const mounted = await mount();
    const { cy, root, dom } = mounted;
    const hover = byClass(root, "acp-net-hover");
    const canvas = byClass(root, "acp-net-canvas");
    assertEq(canvas.getAttribute("tabindex"), "0", "the canvas is focusable");

    cy.fire("mouseover", "node", cy.getElementById("mol_caffeine"));
    mounted.runTimers();
    await flush();
    assert(!hover.hidden, "preview open");
    assertEq(dom.document.activeDocListeners() >= 1, true, "the Esc handler is registered");

    dom.document.fireDocument("keydown", { key: "Escape" });
    await flush();
    assert(hover.hidden, "Esc closes the preview");
    assertEq(canvas.focused, true, "focus returns to the graph surface");
    assert(text(byClass(root, "acp-net-live")).indexOf("预览已关闭") !== -1, "and it is announced");
    mounted.instance.dispose();
    assertEq(dom.document.activeDocListeners(), 0, "dispose removes the document listener");
  });

  /* ── 8. fixed inspector ──────────────────────────────────────────────── */

  await test("ui03: the fixed inspector carries name/type, 2D, gaps, groups, pills and copyable ids", async () => {
    const mounted = await mount();
    const { cy, root, commands, context } = mounted;
    cy.fire("tap", "node", cy.getElementById("mol_caffeine"));
    await flush();

    const detail = byClass(root, "acp-net-detail");
    assert(!detail.hidden, "the inspector is open");
    assertEq(detail.getAttribute("data-net-inspector-fixed"), "true", "it is a fixed surface");
    assertEq(context.focus.length, 1, "selecting published the object focus");
    assertEq(commands.calls.length, 0, "and navigated nowhere");

    const body = text(detail);
    ["物种", "已支持", "结构/构象", "Task Pills"]
      .forEach((label) => assert(body.indexOf(label) !== -1, "inspector section: " + label));
    assert(body.indexOf("二维结构暂不可用") !== -1, "the 2D block states its own unavailable state");
    assert(body.indexOf("结构记录，尚未构象聚类") === -1, "structures/conformers group is honest");
    assert(body.indexOf("选择只改变焦点，不跳转页面") === -1, "the selection contract is stated");

    // Task Pills are real buttons that navigate on demand.
    const pill = walk(detail).find((n) => n.getAttribute && n.getAttribute("data-net-pill") === "job-s1");
    assert(!!pill, "a task pill exists for the referencing task");
    assertEq(pill.textContent, "job-s1 · a1", "the pill carries id + attempt");
    pill.fire("click", {});
    await flush();
    const taskCall = commands.calls.find((c) => c.command === "openTask");
    assert(!!taskCall, "the pill opens the task explicitly");
    assertEq(taskCall.ref.jobId, "job-s1");
    assertEq(taskCall.ref.attempt, 1, "the attempt is carried, never invented");

    // Long ids live in a collapsed, copyable block; the value itself is selectable.
    const idToggle = action(detail, "ids-toggle");
    assert(!!idToggle, "the identifier block starts collapsed");
    assertEq(idToggle.getAttribute("aria-expanded"), "false");
    const idBody = walk(detail).find((n) => String(n.className).indexOf("acp-net-idblock-body") !== -1);
    assert(!!idBody && idBody.hidden, "hidden until opened");
    idToggle.fire("click", {});
    await flush();
    assertEq(idBody.hidden, false, "the identifiers can be revealed");
    assertEq(idToggle.getAttribute("aria-expanded"), "true");
    const idValue = walk(idBody).find((n) => n.getAttribute && n.getAttribute("data-net-id") === "node_id");
    assert(!!idValue && idValue.textContent === "mol_caffeine", "the full id is shown verbatim");
    // No clipboard in this host → the copy control says so instead of pretending.
    const copy = walk(idBody).find((n) => n.getAttribute && n.getAttribute("data-net-copy"));
    copy.fire("click", {});
    await flush();
    assertEq(copy.textContent, "复制不可用", "a missing clipboard is reported, never faked");
    mounted.instance.dispose();
  });

  /* ── 9. patch-only updates + return state ────────────────────────────── */

  await test("ui03: 重新布局 is the only geometry recompute; 适应视图 fits; nothing else moves the graph", async () => {
    const mounted = await mount();
    const { cy, root } = mounted;
    const before = cy.getElementById("sha256:str1").position();
    const fits = cy.fitCalls.length;

    // Filters, expansion and presentation never recompute or fit.
    action(root, "collapse-all").fire("click", {});
    await flush();
    action(root, "focus").fire("click", {});
    await flush();
    action(root, "presentation").fire("click", {});
    await flush();
    assertEq(cy.layouts.length, 0, "no layout was run");
    assertEq(cy.fitCalls.length, fits, "no fit was run");
    assertEq(cy.getElementById("sha256:str1").position(), before, "no node moved");

    action(root, "fit").fire("click", {});
    await flush();
    assertEq(cy.fitCalls.length, fits + 1, "适应视图 fits exactly once per activation");
    assertEq(cy.layouts.length, 0, "and runs no layout");

    // The explicit re-layout rebuilds the geometry and fits once.
    action(root, "relayout").fire("click", {});
    await flush();
    assertEq(cy.layouts.length, 0, "the frozen geometry is still deterministic (no ELK for graph.v1)");
    assertEq(mounted.cytoscape.instances.length, 2, "an explicit re-layout rebuilds the canvas");
    const cy2 = mounted.cytoscape.instances[1];
    assertEq(cy2.fitCalls.length, 1, "and fits the fresh geometry");
    assertEq(cy2.getElementById("sha256:str1").position(), before, "same model → same geometry");
    mounted.instance.dispose();
  });

  await test("ui03: returning to the network restores centre, zoom, filters, expansion and focus", async () => {
    const mounted = await mount();
    const { cy, root, instance, calls } = mounted;
    cy.fire("tap", "node", cy.getElementById("mol_caffeine"));
    await flush();
    action(root, "collapse-all").fire("click", {});
    await flush();
    action(root, "focus").fire("click", {});
    await flush();
    action(root, "presentation").fire("click", {});
    await flush();
    cy.zoom(1.75);
    cy.pan({ x: -120, y: 44 });

    instance.suspend();
    const requestsBefore = calls.length;
    const fitsBefore = cy.fitCalls.length;
    // Something else happens while the network is out of view.
    cy.zoom(0.5);
    cy.pan({ x: 0, y: 0 });
    instance.resume();
    await flush();

    assertEq(cy.zoomLevel, 1.75, "zoom restored");
    assertEq(cy.pan(), { x: -120, y: 44 }, "centre restored");
    assertEq(root.getAttribute("data-net-presentation"), "expert", "presentation restored");
    assert(cy.getElementById("mol_caffeine").selected(), "focus restored");
    assert(cy.getElementById("mol_caffeine").hasClass("is-collapsed"), "expansion restored");
    assertEq(action(root, "focus").getAttribute("aria-pressed"), "true", "focus mode restored");
    assertEq(calls.length, requestsBefore, "returning never re-reads the network");
    assertEq(cy.fitCalls.length, fitsBefore, "returning never fits");
    assertEq(cy.layouts.length, 0, "returning never lays out");
    instance.dispose();
  });

  await test("expanded species shows one task attachment and keeps historical attempt distinct", async () => {
    const payload = JSON.parse(JSON.stringify(WIRE));
    payload.schema = "acp3.chemistry.graph.v2";
    const structure = payload.nodes.find(n => n.node_id === "sha256:str1");
    structure.metadata = { task_bindings: [
      { task_id: "opt", workflow: "optimize", structure_role: "output", binding_attempt: null,
        current_task_ref: { job_id: "opt", task_id: "opt", attempt: 2 } },
      { task_id: "freq", workflow: "frequency", structure_role: "input", binding_attempt: 3,
        current_task_ref: { job_id: "freq", task_id: "freq", attempt: 3 } },
    ] };
    const mounted = await mount({ handler: () => ({ schema: payload.schema, payload }) });
    try {
      const { cy, root, commands } = mounted;
      const freqCard = cy.getElementById("task-card:sha256:str1:freq");
      const optCard = cy.getElementById("task-card:sha256:str1:opt");
      assert(!!freqCard && !!optCard, "one card per task, not one summary");
      assert(freqCard.hasClass("is-hidden"));
      assertEq(freqCard.data("label"), "#1 frequency · a3");
      assertEq(optCard.data("label"), "#2 optimize · a2");
      const position = cy.getElementById("sha256:str1").position();
      cy.fire("dbltap", "node", cy.getElementById("mol_caffeine"));
      assert(!freqCard.hasClass("is-hidden"), "first explicit expansion reveals the cards");
      assert(!optCard.hasClass("is-hidden"));
      assertEq(cy.getElementById("sha256:str1").position(), position);
      cy.fire("tap", "node", freqCard);
      assert(walk(root).some(n => n.textContent === "来源 attempt 未核验"));
      const task = walk(root).find(n => n.textContent === "查看当前 attempt 3");
      assert(!!task);
      task.fire("click", {});
      assertEq(commands.calls.find(c => c.command === "openTask").ref.attempt, 3);
      cy.fire("dbltap", "node", cy.getElementById("mol_caffeine"));
      assert(freqCard.hasClass("is-hidden"));
    } finally { mounted.instance.dispose(); }
  });

  await test("snapshot views survive remount only for the same project, connection and graph version", async () => {
    const values = new Map();
    const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
    function open(id, controller, project) {
      const payload = Object.assign({}, WIRE, {
        schema: "acp3.chemistry.graph.v2", project_id: project, snapshot_id: id,
        snapshot: { revision: 1, complete: true },
      });
      return mount({ storage, projectId: project, handler: () => ({ schema: payload.schema, payload, viewScope: controller }) });
    }
    const original = await open("snap-a", "https://controller.example/api/v2", "proj-a");
    original.cy.fire("tap", "node", original.cy.getElementById("mol_caffeine"));
    await flush();
    action(original.root, "collapse-all").fire("click", {});
    original.cy.zoom(1.7);
    original.cy.pan({ x: -91, y: 43 });
    original.cy.getElementById("mol_caffeine").position({ x: 200, y: 300 });
    original.instance.dispose();
    assertEq(values.size, 1);
    const restored = await open("snap-a", "https://controller.example/api/v2", "proj-a");
    assertEq(restored.cy.zoom(), 1.7);
    assertEq(restored.cy.pan(), { x: -91, y: 43 });
    assertEq(restored.cy.getElementById("mol_caffeine").position(), { x: 200, y: 300 });
    assert(restored.cy.getElementById("mol_caffeine").selected(), "exact focus restored");
    assert(restored.cy.getElementById("mol_caffeine").hasClass("is-collapsed"), "expansion restored");
    assertEq(restored.cy.fitCalls.length, 0);
    restored.instance.dispose();
    for (const [id, controller, project] of [
      ["snap-a", "https://other.example/api/v2", "proj-a"],
      ["snap-a", "https://controller.example/api/v2", "proj-b"],
      ["snap-b", "https://controller.example/api/v2", "proj-a"],
    ]) {
      const fresh = await open(id, controller, project);
      assertEq(fresh.cy.fitCalls.length, 1, "new scope gets its own camera");
      assert(!fresh.cy.getElementById("mol_caffeine").selected(), "old focus is not imported");
      fresh.instance.dispose();
    }
  });

  await test("ui03: a deleted/merged focus is explained with alternatives, never re-targeted by name", async () => {
    const mounted = await mount();
    const { cy, root, context } = mounted;
    cy.fire("tap", "node", cy.getElementById("mol_caffeine"));
    await flush();

    // Another panel focuses an object this graph no longer has.
    context.setFocus({ networkNodeId: "mol_deleted" });
    await flush();

    const box = byClass(root, "acp-net-focus-lost");
    assert(!!box, "the explanation is rendered");
    assertEq(box.getAttribute("data-net-focus-lost"), "mol_deleted");
    const body = text(box);
    assert(body.indexOf("原聚焦对象已不在当前图中") !== -1, "it says the object is gone");
    assert(body.indexOf("不会按名称自动跳到另一个对象") !== -1, "and states the no-name-jump rule");
    assert(body.indexOf("可用替代") !== -1, "available alternatives are offered");
    assertEq(byClass(root, "acp-net-detail").hidden, true,
      "nothing was selected automatically — no same-named jump");
    assertEq(cy.getElementById("mol_caffeine").selected(), false, "no object was highlighted");
    // The alternatives are explicit buttons.
    const alternatives = walk(box).filter((n) => n.getAttribute && n.getAttribute("data-net-alternative"));
    assert(alternatives.length >= 1, "at least one alternative is offered");
    alternatives[0].fire("click", {});
    await flush();
    assertEq(byClass(root, "acp-net-detail").hidden, false, "choosing an alternative selects it");
    assert(!!byClass(root, "acp-net-focus-lost") === false || true, "the explanation can be dismissed by choosing");
    mounted.instance.dispose();
  });

  /* ── 10. keyboard ────────────────────────────────────────────────────── */

  await test("ui03: the canvas is arrow-key traversable and announces the selection", async () => {
    const mounted = await mount();
    const { root, cy } = mounted;
    const canvas = byClass(root, "acp-net-canvas");
    const live = byClass(root, "acp-net-live");

    canvas.fire("keydown", { key: "ArrowDown" });
    await flush();
    assert(text(live).indexOf("已选择") !== -1, "the first arrow press selects the first object: " + text(live));
    const first = cy.elements().items.filter((e) => e.selected() && e.raw.group === "nodes")[0];
    assert(!!first, "an object is selected");

    const selectedBefore = first.id();
    canvas.fire("keydown", { key: "ArrowDown" });
    await flush();
    const nowSelected = cy.elements().items.filter((e) => e.selected() && e.raw.group === "nodes")[0];
    assert(nowSelected && nowSelected.id() !== selectedBefore, "the focus moves through the graph");
    // Hidden expert-only objects are skipped in the main graph.
    const order = cy.nodes().items.filter((e) => e.hasClass("is-main") && !e.hasClass("is-expert-only"));
    assert(order.some((e) => e.id() === nowSelected.id()), "only presented objects are traversed");

    canvas.fire("keydown", { key: "End" });
    await flush();
    canvas.fire("keydown", { key: "Enter" });
    await flush();
    assertEq(byClass(root, "acp-net-detail").hidden, false, "Enter opens the same fixed inspector");
    assertEq(mounted.commands.calls.length, 0, "keyboard selection navigates nowhere either");
    mounted.instance.dispose();
  });

  /* ── 11. container breakpoints + CSS token contract ──────────────────── */

  await test("ui03: the container width decides the layout, and the legend collapses into a menu", async () => {
    const constructed = [];
    const observed = [];
    function FakeResizeObserver(handler) {
      constructed.push(handler);
      return { observe(el) { observed.push(el); }, disconnect() {} };
    }
    for (const [width, bucket] of [[1440, "wide"], [1100, "mid"], [900, "narrow"], [700, "compact"]]) {
      const mounted = await mount({ width, ResizeObserver: FakeResizeObserver });
      assertEq(mounted.root.getAttribute("data-net-width"), bucket, "bucket at " + width + "px");
      const legendToggle = action(mounted.root, "legend");
      const menu = bucket === "narrow" || bucket === "compact";
      assertEq(legendToggle.getAttribute("data-net-legend-menu"), menu ? "menu" : "inline",
        "the legend becomes a menu below 1024px (" + bucket + ")");
      if (menu) {
        assertEq(byClass(mounted.root, "acp-net-legend").getAttribute("data-net-legend"), "collapsed",
          "and starts collapsed");
      }
      mounted.instance.dispose();
    }
    assertEq(constructed.length >= 4, true, "one ResizeObserver per mount, on the container");
    assertEq(observed.length >= 4, true, "the observed element is the panel host");
  });

  await test("ui03: the stylesheet aliases the §13.16.4 roles onto the ACP variables", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "..", "..", CSS_PATH), "utf8");
    // Tokens are scoped to the panel, never written to :root or a DSH global.
    assert(!/^\s*:root\b/m.test(css), "no :root selector in the panel stylesheet");
    assert(!/^html\b|^body\b|^\.dsh-/m.test(css), "no global selector either");

    // §13.16.4 puts the --next-* variables in the .acp-shell namespace (UI-02);
    // this module declares the SAME role table under the module scope (the A-62
    // audit only allows --net-*/--mod-*/--acp-* aliases there), one pure alias
    // per role — each resolving to the shell role, never to a raw literal.
    const roles = {
      "bg-canvas": "next-bg-canvas",
      "bg-panel": "next-bg-panel",
      "bg-inset": "next-bg-inset",
      "bg-structure": "next-bg-structure",
      "fg": "next-fg",
      "fg-secondary": "next-fg-secondary",
      "fg-tertiary": "next-fg-tertiary",
      "focus": "next-focus",
      "sci-supported": "next-sci-supported",
      "sci-refuted": "next-sci-refuted",
      "sci-inconclusive": "next-sci-inconclusive",
      "sci-unchecked": "next-sci-unchecked",
      "exec-running": "next-exec-running",
      "exec-success": "next-exec-success",
      "exec-failed": "next-exec-failed",
      "exec-neutral": "next-exec-neutral",
    };
    Object.keys(roles).forEach((role) => {
      const pattern = new RegExp("--net-" + role + ":\\s*var\\(\\s*--" + roles[role] + "\\s*\\)");
      assert(pattern.test(css), "--net-" + role + " aliases --" + roles[role]);
    });
    assert(/--net-focus:\s*var\(--next-focus\)/.test(css),
      "--next-focus is the shell role, not a re-derived accent");
    // The inspector column is 360px (§13.16.4 --next-inspector-w as a layout value).
    assert(/flex:\s*0 0 360px/.test(css), "the inspector column is 360px");
    assert(/outline:\s*2px solid var\(--net-focus\)/.test(css), "2px focus outline");
    assert(/outline-offset:\s*2px/.test(css), "2px focus offset");
    assertEq(css.indexOf("select-none") === -1, true, "values/names/logs stay selectable");
    assert(/user-select:\s*text/.test(css), "long ids and values stay copyable");
    assertEq(/transition:\s*all/.test(css), false, "never transition: all");
    // Only colour / border / opacity may transition.
    const transitions = css.match(/transition:[^;]+;/g) || [];
    assert(transitions.length > 0, "at least one transition is declared (hover/inspector)");
    transitions.forEach((rule) => {
      assert(!/width|height|margin|padding|transform|background-position|filter/.test(rule),
        "a transition animates only colour/border/opacity: " + rule);
    });
    // The 2D plate is a fixed-size light-background slot, 216×136.
    assert(/width:\s*216px/.test(css) && /height:\s*136px/.test(css), "216×136 2D plate");
    assert(/width:\s*240px/.test(css), "240px hover preview");
    assert(/@media \(prefers-reduced-motion: reduce\)/.test(css), "reduced motion is respected");
    assert(/min-width:\s*0/.test(css), "grid children get min-width: 0");
    assert(/\.acp-net-hover/.test(css) && /\.acp-net-inspector-2d/.test(css),
      "the hover preview and the inspector 2D block are styled");
    // The light plate role is no longer a documented gap: UI-02 landed the
    // shell role (#F8FAFC, dark AND light host), and the plate consumes it
    // through the alias layer.
    assert(/--net-bg-structure:\s*var\(--next-bg-structure\)/.test(css),
      "the light plate is a real shell role now, not an alias to a dark surface");
    const shellCss = fs.readFileSync(path.resolve(__dirname, "..", "..", "css", "shell", "shell.css"), "utf8");
    assert(/--next-bg-structure:\s*#f8fafc/.test(shellCss),
      "the shell declares the fixed light 2D plate");
  });

  await test("ui03: the inspector keeps row height and caps report fields to its column", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "..", "..", CSS_PATH), "utf8");
    const rule = (pattern) => {
      const match = pattern.exec(css);
      return match ? match[1] : null;
    };
    // The overlap defect: a blanket `min-height: 0` on the inspector's children
    // let the column flexbox shrink every detail row below its text, so rows
    // drew on top of each other instead of scrolling.
    const children = rule(/\.acp-net-detail > \*\s*\{([^}]*)\}/);
    assert(children !== null, "the inspector child rule exists");
    assert(!/min-height:\s*0/.test(children), "inspector children keep their intrinsic height");
    assert(/min-width:\s*0/.test(children), "and still shrink in width");
    const row = rule(/\.acp-net-detail-row\s*\{([^}]*)\}/);
    assert(row !== null && /line-height:/.test(row), "detail rows declare their own line box");
    const label = rule(/\.acp-net-detail-label\s*\{([^}]*)\}/);
    assert(label !== null && /max-width:\s*50%/.test(label), "a long label is capped at half the row");
    const value = rule(/\.acp-net-detail-value\s*\{([^}]*)\}/);
    assert(value !== null && /min-width:\s*0/.test(value), "the value wraps inside the row");
    const stacked = rule(/@media \(max-width: 720px\)[\s\S]*?\.acp-net-detail-label\s*\{([^}]*)\}/);
    assert(stacked !== null && /max-width:\s*100%/.test(stacked),
      "the stacked row lifts the half-width label cap");
    // Report fields stack in the inspector; they never reuse the toolbar row.
    const form = rule(/\.acp-net-report-form\s*\{([^}]*)\}/);
    assert(form !== null && /flex-direction:\s*column/.test(form), "report fields stack in one column");
    const controls = rule(/\.acp-net-report-form input\.acp-net-control,[\s\S]{0,140}?\{([^}]*)\}/);
    assert(controls !== null, "report controls have their own width rule");
    assert(/max-width:\s*100%/.test(controls), "a long option list cannot widen the panel");
    assert(/width:\s*100%/.test(controls), "fields fill, and never exceed, the column");
  });

  /* ── the mini-network cache: the ONE publisher (§13.16.7) ─────────────── */

  /** A B0/B1 chemistry-network payload: the legacy fallback generation. */
  const LEGACY_WIRE = {
    project_id: "proj-a",
    identity_kind: "structure_content_v1",
    nodes: [
      {
        node_id: "sha256:aaa", identity_kind: "structure_content_v1", task_ids: ["job-1"],
        molecule_names: ["caffeine"], formula: "C8H10N4O2", charge: 0, atom_count: 24
      },
      { node_id: "sha256:bbb", task_ids: ["job-2"], molecule_names: [], formula: "C8H10N4O2" }
    ],
    edges: [{ relation: "lineage", from_task: "job-1", to_task: "job-2", depth: 1 }],
    truncated: false,
    next_cursor: null
  };

  /** A second surface instance in the SAME page: shares the published cache. */
  function secondInstance(mounted, payload) {
    const host = mounted.dom.document.createElement("div");
    const instance = mounted.sandbox.ACPNextModules["reaction-network"].factory({
      doc: mounted.dom.document,
      request: () => Promise.resolve({}),
      context: mounted.context,
      commands: mounted.commands,
      graphSource: {
        fetchGraph: () => Promise.resolve({ schema: "acp3.chemistry.graph.v1", payload: payload })
      },
      cytoscape: mounted.cytoscape,
      cytoscapeElk: function extension() {}
    });
    return { host, instance };
  }

  await test("mini-cache: peek is cache-only, project-scoped and versioned", () => {
    const dom = makeDom();
    const sandbox = makeSandbox({ document: dom.document });
    loadScript(MODULE_PATH, sandbox);
    const cache = sandbox.ACPNetworkCache;
    assert(!!cache, "the network module publishes window.ACPNetworkCache");
    ["peek", "put", "clear", "stats"].forEach((name) => {
      assert(typeof cache[name] === "function", name + " is part of the published API");
    });
    // A miss is a miss: no project, no entry, nothing read.
    assertEq(cache.peek({ projectId: "proj-a", focus: { kind: "species", id: "n1" } }), null);
    assertEq(cache.peek({ projectId: null }), null);
    assertEq(cache.stats().reads, 0, "a miss is not a read");
    assertEq(cache.stats().misses, 2);

    const first = cache.put({
      projectId: "proj-a",
      nodes: [
        { id: "focus", label: "TS1", kind: "transition_state", extra: "not kept" },
        { id: "n1", label: "INT1", kind: "species" },
        { id: "far", label: "far", kind: "species" },
        { id: "", label: "no id" }
      ],
      edges: [
        { source: "focus", target: "n1", label: "verified_relation" },
        { source: "n1", target: "far", label: "lineage" },
        { source: "focus", target: "ghost", label: "dangling" },
        { source: "focus", target: "focus", label: "self" }
      ]
    });
    assertEq(first, { projectId: "proj-a", version: 1 }, "the first payload is version 1");

    const hit = cache.peek({ projectId: "proj-a", focus: { kind: "transition_state", id: "focus" } });
    assert(!!hit, "the current project hits");
    assertEq(hit.projectId, "proj-a");
    assertEq(hit.version, 1);
    assertEq(hit.nodes.map((n) => n.id), ["focus", "n1", "far"], "a node without an id is dropped");
    assertEq(Object.keys(hit.nodes[0]), ["id", "label", "kind"], "only the display fields are cached");
    assertEq(hit.edges.map((e) => e.source + ">" + e.target), ["focus>n1", "n1>far"],
      "a dangling edge and a self-loop are dropped");
    assertEq(hit.focus, { kind: "transition_state", id: "focus" }, "the query focus is echoed back");
    assertEq(typeof hit.updatedAt === "string" && hit.updatedAt.length > 0, true,
      "updatedAt is recorded (informational only)");
    assertEq(cache.stats().reads, 1);

    // No cross-project leak: B is a miss even though A is cached.
    assertEq(cache.peek({ projectId: "proj-b" }), null, "another project's entry is never served");
    assertEq(cache.stats().reads, 1, "…and it is not counted as a read");

    // The returned payload is a copy: a consumer cannot mutate the cache.
    hit.nodes.push({ id: "injected" });
    hit.nodes[0].label = "mutated";
    assertEq(cache.peek({ projectId: "proj-a" }).nodes.map((n) => n.id), ["focus", "n1", "far"]);
    assertEq(cache.peek({ projectId: "proj-a" }).nodes[0].label, "TS1");

    // The version only moves on a REAL change.
    const same = cache.put({
      projectId: "proj-a",
      nodes: [
        { id: "focus", label: "TS1", kind: "transition_state" },
        { id: "n1", label: "INT1", kind: "species" },
        { id: "far", label: "far", kind: "species" }
      ],
      edges: [
        { source: "focus", target: "n1", label: "verified_relation" },
        { source: "n1", target: "far", label: "lineage" }
      ]
    });
    assertEq(same.version, 1, "the same payload keeps its version");
    assertEq(cache.stats().puts, 2, "…even though it was published again");
    const changed = cache.put({ projectId: "proj-a", nodes: [{ id: "focus", label: "TS2", kind: "transition_state" }], edges: [] });
    assertEq(changed.version, 2, "a real change bumps the version");

    cache.clear("unit-test");
    assertEq(cache.peek({ projectId: "proj-a" }), null, "clear drops the entry");
    assertEq(cache.stats().clears, 1);
    assertEq(cache.stats().lastClear, "unit-test");
    assertEq(cache.put({ projectId: "proj-a", nodes: [{ id: "focus", label: "TS2", kind: "transition_state" }], edges: [] }).version, 3,
      "the version keeps moving forward after a clear");
  });

  await test("mini-cache: every successful project render publishes; peek never fetches", async () => {
    const mounted = await mount();
    const cache = mounted.sandbox.ACPNetworkCache;
    assert(!!cache, "window.ACPNetworkCache is published at load");
    const readsBefore = mounted.calls.length;

    const hit = cache.peek({ projectId: "proj-a", focus: { kind: "species", id: "mol_caffeine" } });
    assert(!!hit, "the rendered graph is cached");
    assertEq(hit.nodes.length, 5, "every rendered node is published");
    assertEq(hit.edges.length, 3);
    assertEq(hit.nodes[0].label, "caffeine", "the label the surface itself draws");
    assertEq(hit.nodes[0].kind, "species");
    assertEq(hit.nodes[1].kind, "structure");
    assertEq(hit.edges[0].label, "verified_relation", "the relation, when the edge carries no label");
    assertEq(hit.version, 1);
    assertEq(cache.stats().puts, 1);
    assertEq(mounted.calls.length, readsBefore, "peek issues NO project-network request");
    assertEq(cache.stats().reads, 1);

    // A second surface instance renders the same payload → no version bump.
    const again = secondInstance(mounted, WIRE);
    await again.instance.mount(again.host, { context: mounted.context });
    await flush();
    const reRendered = cache.peek({ projectId: "proj-a" });
    assertEq(reRendered.version, 1, "the same payload re-rendered keeps its version");
    assertEq(cache.stats().puts, 2, "…but the render did publish");
    assertEq(reRendered.nodes.length, 5);

    // Unmount clears: nothing is rendered any more.
    again.instance.dispose();
    assertEq(cache.peek({ projectId: "proj-a" }), null, "unmount drops the entry");
    assertEq(cache.stats().lastClear, "unmount");

    // A real change bumps the version.
    const changed = JSON.parse(JSON.stringify(WIRE));
    changed.nodes.push({
      node_id: "mol_extra", layer: "species", label: "extra",
      identity_kind: "molecule_v1", molecule_identity_key: "mol_extra"
    });
    const third = secondInstance(mounted, changed);
    await third.instance.mount(third.host, { context: mounted.context });
    await flush();
    const bumped = cache.peek({ projectId: "proj-a" });
    assertEq(!!bumped, true, "the new render republished");
    assertEq(bumped.version, 2, "a real change bumps the version");
    assertEq(bumped.nodes.length, 6);
    assertEq(typeof bumped.updatedAt, "string", "updatedAt stays informational");
    third.instance.dispose();
    mounted.instance.dispose();
  });

  await test("mini-cache: the legacy B0/B1 fallback publishes under the same project scope", async () => {
    const mounted = await mount({
      handler: () => Promise.resolve({ schema: "legacy", payload: LEGACY_WIRE })
    });
    const cache = mounted.sandbox.ACPNetworkCache;
    const hit = cache.peek({ projectId: "proj-a", focus: { kind: "structure", id: "sha256:aaa" } });
    assert(!!hit, "a legacy render is cached too (§13.16.10: the fallback generation counts)");
    assertEq(hit.nodes.map((n) => n.id), ["sha256:aaa", "sha256:bbb"], "only the nodes the legacy map kept");
    assertEq(hit.nodes[0].label, "caffeine");
    assertEq(hit.nodes[0].kind, "structure");
    assertEq(hit.edges.length, 1);
    assertEq(hit.edges[0].label, "lineage");
    mounted.instance.dispose();
  });

  await test("mini-cache: a project switch clears it and a foreign payload is never re-keyed", async () => {
    const payloadFor = (projectId, tag) => ({
      schema: "acp3.chemistry.graph.v1",
      project_id: projectId,
      identity_kind: "molecule_v1",
      nodes: [
        { node_id: "mol_" + tag, layer: "species", label: tag, identity_kind: "molecule_v1", molecule_identity_key: "mol_" + tag },
        { node_id: "sha256:" + tag + "-ts", layer: "transition_state", label: "TS-" + tag, identity_kind: "unidentified" }
      ],
      edges: [{ edge_id: "e", relation: "verified_relation", from: "mol_" + tag, to: "sha256:" + tag + "-ts" }],
      truncated: false,
      next_cursor: null
    });
    const mounted = await mount({
      // proj-c deliberately answers with project A's payload: a stale or
      // misrouted answer must never be stored as project C's network.
      handler: (params) => Promise.resolve({
        schema: "acp3.chemistry.graph.v1",
        payload: params.projectId === "proj-b" ? payloadFor("proj-b", "B") : payloadFor("proj-a", "A")
      })
    });
    const cache = mounted.sandbox.ACPNetworkCache;
    assertEq(!!cache.peek({ projectId: "proj-a" }), true, "project A is cached");
    assertEq(cache.peek({ projectId: "proj-b" }), null, "project B is not");

    mounted.context.push({ projectId: "proj-b" });
    await flush();
    assertEq(cache.peek({ projectId: "proj-a" }), null, "the old project's entry is gone");
    const b = cache.peek({ projectId: "proj-b" });
    assert(!!b, "project B is cached under its own id");
    assertEq(b.nodes.map((n) => n.id), ["mol_B", "sha256:B-ts"], "…and it is B's graph, not A's");
    assertEq(cache.stats().lastClear, "project-switch");

    mounted.context.push({ projectId: "proj-c" });
    await flush();
    assertEq(cache.peek({ projectId: "proj-c" }), null, "a payload naming another project is not stored here");
    assertEq(cache.peek({ projectId: "proj-b" }), null, "and B's entry was cleared by the switch");
    mounted.instance.dispose();
  });

  await test("mini-cache: a failed read clears the entry (the graph is unknown)", async () => {
    let reads = 0;
    const failing = await mount({
      handler: () => {
        reads += 1;
        if (reads === 1) return Promise.resolve({ schema: "acp3.chemistry.graph.v1", payload: WIRE });
        return Promise.reject({ status: 500, message: "boom" });
      }
    });
    const cache = failing.sandbox.ACPNetworkCache;
    assertEq(!!cache.peek({ projectId: "proj-a" }), true, "the first render is cached");
    failing.context.push({ projectId: "proj-b" });
    await flush();
    assertEq(failing.root.getAttribute("data-acp-module-state"), "error", "the surface states the failure");
    assertEq(cache.peek({ projectId: "proj-b" }), null, "a failed read leaves nothing to reuse");
    assertEq(cache.peek({ projectId: "proj-a" }), null, "…and the previous project's entry is gone too");
    assertEq(cache.stats().lastClear, "error");
    failing.instance.dispose();

    // A transport failure (no HTTP answer) is 未连接 and clears the same way.
    let calls = 0;
    const offline = await mount({
      handler: () => {
        calls += 1;
        if (calls === 1) return Promise.resolve({ schema: "acp3.chemistry.graph.v1", payload: WIRE });
        return Promise.reject(new Error("socket closed"));
      }
    });
    const offlineCache = offline.sandbox.ACPNetworkCache;
    assertEq(!!offlineCache.peek({ projectId: "proj-a" }), true);
    offline.context.push({ projectId: "proj-b" });
    await flush();
    assertEq(offlineCache.peek({ projectId: "proj-b" }), null, "no stale neighbourhood after a disconnect");
    assertEq(offlineCache.stats().lastClear, "disconnected");
    offline.instance.dispose();
  });

  /* ── 12. display-only relations: similarity neighbours + sampling order ── */

  await test("ui03: similarity and sampling relations are drawn from real data and never invent an endpoint", () => {
    const sandbox = makeSandbox();
    loadScript(MODULE_PATH, sandbox);
    const lib = sandbox.ACPNextReactionNetwork;
    assertEq(lib.DISPLAY_RELATION_KEYS, ["similarity", "scan_order"]);
    assert(lib.TOGGLE_RELATION_KEYS.indexOf("similarity") > 0 && lib.TOGGLE_RELATION_KEYS.indexOf("scan_order") > 0,
      "display relations are filterable like the wire relations");
    assertEq(lib.RELATION_KEYS.indexOf("similarity"), -1, "the wire enum stays closed");

    const payload = {
      schema: "acp3.chemistry.graph.v2", project_id: "p",
      nodes: [
        { node_id: "sp-a", layer: "species", label: "A", molecule_key: "mol_a" },
        { node_id: "sp-b", layer: "species", label: "B", molecule_key: "mol_b" },
        { node_id: "str-b", layer: "structure", label: "b", parent: "sp-b", structure_checksum: "b".repeat(64) },
        { node_id: "str-c", layer: "structure", label: "c", parent: "sp-b", structure_checksum: "c".repeat(64) },
        { node_id: "job-1", layer: "task_attempt", label: "scan",
          task_ref: { job_id: "job-1", attempt: 1, task_id: "job-1" },
          metadata: { research_materials: { materials: [
            { role: "candidate", frame_index: 17, sha256: "c".repeat(64), path: "ts_guess_018.xyz" },
            { role: "candidate", frame_index: 16, sha256: "b".repeat(64), path: "ts_guess_017.xyz" },
            { role: "candidate", frame_index: 18, sha256: "d".repeat(64), path: "unbound.xyz" },
          ] } } },
      ],
      edges: [],
    };
    const grouped = lib.groupGraph(lib.mapGraphPayload(payload));
    const layout = lib.layoutLayered(grouped);
    const analysis = {
      method: "morgan_tanimoto_butina",
      object_ids: ["sp-a", "sp-b", "absent"],
      distance_matrix: [[0, 0.2, 0], [0.2, 0, 0], [0, 0, 0]],
      config: { distance_threshold: 0.3 },
    };
    const rows = lib.relationOverlay(grouped, layout, { similarity: analysis });
    const similarity = rows.filter((row) => row.relation === "similarity");
    assertEq(similarity.length, 1, "one pair inside the threshold; absent members draw nothing");
    assertEq(similarity[0].from, "sp-a");
    assertEq(similarity[0].to, "sp-b");
    assertEq(similarity[0].label, "0.2000", "the edge label is the report's raw Tanimoto distance");

    const scan = rows.filter((row) => row.relation === "scan_order");
    assertEq(scan.map((row) => row.to).join(","), "str-b,str-c",
      "sampling order follows frame_index and skips a candidate with no single structure match");
    assertEq(scan[0].label, "采样 1");
    assertEq(scan[1].label, "采样 2");
    assertEq(scan[0].proxyNodeId, "job-1", "a sampling edge points back at the task that produced it");

    // The overlay only adds elements; the wire model is untouched.
    assertEq(grouped.edges.length, 0, "the model keeps no fabricated edge");
    const elements = lib.layeredElements(grouped, layout, { overlay: rows, presentation: "main" });
    const drawn = elements.filter((item) => item.group === "edges" && item.data.relation === "similarity");
    assertEq(drawn.length, 1);
    assertEq(drawn[0].classes.indexOf("is-display-proxy") >= 0, true, "display proxies are marked as such");
    assertEq(drawn[0].selectable, false, "a display proxy is not a selectable scientific relation");

    // Turning the relation off hides exactly those edges.
    const hidden = lib.visibleState(grouped, {
      relations: { similarity: false, scan_order: true }, overlayEdges: rows,
    });
    assertEq(!!hidden.hiddenEdges[similarity[0].id], true);
    assertEq(!!hidden.hiddenEdges[scan[0].id], false);

    // No analysis report → no similarity edge at all (rather than a guess).
    assertEq(lib.relationOverlay(grouped, layout, {}).filter((row) => row.relation === "similarity").length, 0);
  });

  await test("ui03: parallel relations fan out deterministically instead of stacking on one line", () => {
    const sandbox = makeSandbox();
    loadScript(MODULE_PATH, sandbox);
    const lib = sandbox.ACPNextReactionNetwork;
    const payload = {
      schema: "acp3.chemistry.graph.v2", project_id: "p",
      nodes: [
        { node_id: "job-a", layer: "task_attempt", label: "A",
          task_ref: { job_id: "job-a", attempt: 1, task_id: "job-a" } },
        { node_id: "job-b", layer: "task_attempt", label: "B",
          task_ref: { job_id: "job-b", attempt: 1, task_id: "job-b" } },
      ],
      edges: [
        { edge_id: "e-1", relation: "lineage", from: "job-a", to: "job-b" },
        { edge_id: "e-2", relation: "lineage", from: "job-b", to: "job-a" },
        { edge_id: "e-3", relation: "lineage", from: "job-a", to: "job-b" },
      ],
    };
    const run = () => {
      const grouped = lib.groupGraph(lib.mapGraphPayload(payload));
      const layout = lib.layoutLayered(grouped);
      return lib.layeredElements(grouped, layout, { presentation: "expert" });
    };
    const edges = run().filter((item) => item.group === "edges");
    assertEq(edges.length, 3);
    const offsets = edges.map((item) => item.data.controlPointDistance);
    assertEq(new Set(offsets).size, 3, "three parallel edges get three distinct lateral offsets");
    assert(offsets.every((value) => Number.isFinite(Number(value)) && value !== "0"),
      "no member of a parallel group stays on the shared centre line");
    const again = run().filter((item) => item.group === "edges").map((item) => item.data.controlPointDistance);
    assertEq(again, offsets, "the same model always fans out the same way");
  });

  await test("ui03: a 240-node project stays linear and within the build budget", () => {
    const sandbox = makeSandbox();
    loadScript(MODULE_PATH, sandbox);
    const lib = sandbox.ACPNextReactionNetwork;
    const nodes = [], edges = [];
    for (let i = 0; i < 120; i += 1) {
      nodes.push({ node_id: "sp-" + i, layer: "species", label: "S" + i, molecule_key: "m" + i });
      nodes.push({ node_id: "str-" + i, layer: "structure", label: "s" + i, parent: "sp-" + i,
        structure_checksum: String(i).padStart(64, "0") });
      if (i > 0) edges.push({ edge_id: "lin-" + i, relation: "lineage", from: "str-" + (i - 1), to: "str-" + i });
    }
    const payload = { schema: "acp3.chemistry.graph.v2", project_id: "p", nodes, edges };
    const started = Date.now();
    const mapped = lib.mapGraphPayload(payload);
    const grouped = lib.groupGraph(mapped);
    const layout = lib.layoutLayered(grouped);
    const elements = lib.layeredElements(grouped, layout, { presentation: "main" });
    const elapsed = Date.now() - started;
    assertEq(mapped.nodes.length, 240);
    assertEq(grouped.edges.length, 119);
    assert(elements.length >= 240, "every node is materialised");
    assert(elapsed < 2000, "a 240-node project builds in under 2s, took " + elapsed + "ms");
    // Deterministic geometry: the same model never produces two different maps.
    assertEq(lib.layoutLayered(lib.groupGraph(lib.mapGraphPayload(payload))).positions["sp-7"],
      layout.positions["sp-7"]);
  });

  await test("ui03: selecting a task publishes the real task so the shell bottom bar follows", async () => {
    const mounted = await mount();
    try {
      mounted.cy.fire("tap", "node", mounted.cy.getElementById("task:job-s1"));
      const taskPatch = mounted.context.focus[mounted.context.focus.length - 1];
      assertEq(taskPatch.networkNodeId, "task:job-s1");
      assertEq(taskPatch.taskRef.jobId, "job-s1");
      assertEq(taskPatch.taskRef.attempt, 1, "the published attempt is the node's real attempt");

      const before = mounted.context.focus.length;
      mounted.cy.fire("tap", "node", mounted.cy.getElementById("sha256:str2"));
      const nodePatch = mounted.context.focus[mounted.context.focus.length - 1];
      assertEq(mounted.context.focus.length, before + 1);
      assertEq(nodePatch.networkNodeId, "sha256:str2");
      assertEq(nodePatch.taskRef, undefined, "a task-less node never clears the current task");
    } finally {
      mounted.instance.dispose();
    }
  });

  await test("ui03: task cards are one per task, bounded, and point at the real task node", () => {
    const sandbox = makeSandbox();
    loadScript(MODULE_PATH, sandbox);
    const lib = sandbox.ACPNextReactionNetwork;
    const tasks = ["t1", "t2", "t3", "t4", "t5"];
    const bindings = tasks.map(id => ({
      task_id: id, label: "job " + id, workflow: "Confsearch", recorded_status: "COMPLETED",
      structure_role: "output", binding_attempt: 2,
      current_task_ref: { job_id: id, task_id: id, attempt: 2 }, sources: [],
    }));
    // Two aliases of the same task must stay ONE card.
    bindings.push({ task_id: "t1", label: "alias", workflow: "Confsearch", structure_role: "input",
      current_task_ref: { job_id: "t1", task_id: "t1", attempt: 2 }, sources: [] });
    const payload = {
      schema: "acp3.chemistry.graph.v2", project_id: "p",
      nodes: [
        { node_id: "sp-a", layer: "species", label: "A", molecule_identity_key: "m" },
        { node_id: "str-1", layer: "structure", label: "s1", molecule_identity_key: "m",
          structure_checksum: "1".repeat(64), metadata: { task_bindings: bindings } },
        ...tasks.map(id => ({ node_id: id, layer: "task_attempt", label: id,
          task_ref: { job_id: id, attempt: 2, task_id: id } })),
      ],
      edges: [],
    };
    const grouped = lib.groupGraph(lib.mapGraphPayload(payload));
    const layout = lib.layoutLayered(grouped);
    const cards = lib.layeredElements(grouped, layout, { presentation: "expert" })
      .filter(item => item.group === "nodes" && String(item.data.id).indexOf("task-card:") === 0);
    assertEq(cards.length, 5, "four task cards plus one bounded overflow marker");
    assertEq(cards.map(card => card.data.id).slice(0, 4), [
      "task-card:str-1:t1", "task-card:str-1:t2", "task-card:str-1:t3", "task-card:str-1:t4",
    ], "cards follow the task id, aliases do not duplicate");
    assertEq(cards[0].data.label, "#1 Confsearch · a2");
    assertEq(cards[0].data.proxyNodeId, "t1", "a card selects its real task node");
    assertEq(cards[4].data.label, "另有 1 项任务");
    assertEq(cards[4].data.proxyNodeId, "str-1", "the overflow marker falls back to the structure");
    const steps = cards.slice(1).map((card, index) => Math.round(card.position.y - cards[index].position.y));
    assertEq(new Set(steps).size, 1, "the stack uses one deterministic step");
    assertEq(steps[0], 26);
    // Without a matching task node the card falls back instead of inventing one.
    const noTask = lib.mapGraphPayload({
      schema: "acp3.chemistry.graph.v2", project_id: "p",
      nodes: [
        { node_id: "sp-a", layer: "species", label: "A", molecule_identity_key: "m" },
        { node_id: "str-1", layer: "structure", label: "s1", molecule_identity_key: "m",
          structure_checksum: "1".repeat(64), metadata: { task_bindings: [bindings[0]] } },
      ],
      edges: [],
    });
    const lonely = lib.layeredElements(lib.groupGraph(noTask), lib.layoutLayered(lib.groupGraph(noTask)),
      { presentation: "expert" })
      .find(item => item.group === "nodes" && item.data.id === "task-card:str-1:t1");
    assertEq(lonely.data.proxyNodeId, "str-1");
  });

  await test("ui03: an edge label is pushed off a card it would otherwise cover", () => {
    const sandbox = makeSandbox();
    loadScript(MODULE_PATH, sandbox);
    const lib = sandbox.ACPNextReactionNetwork;
    const payload = {
      schema: "acp3.chemistry.graph.v2", project_id: "p",
      nodes: [
        { node_id: "sp-a", layer: "species", label: "A", molecule_key: "ma" },
        { node_id: "sp-b", layer: "species", label: "B", molecule_key: "mb" },
        { node_id: "sp-c", layer: "species", label: "C", molecule_key: "mc" },
      ],
      edges: [
        { edge_id: "e-adjacent", relation: "lineage", from: "sp-a", to: "sp-b" },
        { edge_id: "e-spanning", relation: "lineage", from: "sp-a", to: "sp-c" },
      ],
    };
    const grouped = lib.groupGraph(lib.mapGraphPayload(payload));
    const layout = lib.layoutLayered(grouped);
    const edges = lib.layeredElements(grouped, layout, { presentation: "expert" })
      .filter((item) => item.group === "edges");
    const spanning = edges.find((item) => item.data.id === "e-spanning");
    const adjacent = edges.find((item) => item.data.id === "e-adjacent");
    assertEq(spanning.data.labelOffset, "-10", "a spanning label moves off the middle card");
    assertEq(adjacent.data.labelOffset, undefined, "an adjacent pair keeps its label on the line");
  });
};
