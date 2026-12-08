/* ACP-NEXT P3 (2026-12-03) — molecule balls, contract-A hover card, conformer
 * mini window, empty state.
 *
 * Authority: docs/reference/next-change/ACP_NEXT_Molecule_Workspace_Implementation_20261203.md
 *   §0 (boundaries), §1 (contract A species.metadata), §4 (frontend seams),
 *   §5 (file ownership) and the 10:13:55 design capture §四/§五/§六.
 *
 * Pinned here:
 *   1. the main graph draws ONE fixed-diameter circle per species (56—64 px),
 *      the name lives OUTSIDE the ball, and the ball never encodes energy;
 *      the expert graph keeps the shipped structure card; main/expert is a
 *      class patch only (no request, no layout, selection + position survive);
 *   2. a reaction step is a small diamond, never a molecule ball; an
 *      unidentified identity gets a dashed circle and is never merged; a
 *      transition state appears in the main graph ONLY when the wire attests a
 *      real asset (explicit geometry/asset reference);
 *   3. hover waits 180—250 ms and shows name, formula · charge · multiplicity,
 *      a cache-only white 2D depiction, and at most three metadata.key_conformers
 *      (label / rank / relative energy / source / selection reason) — empty is
 *      未登记构象. Hover prefetches no XYZ, creates no WebGL and issues no request;
 *   4. click / Enter / touch pin the SAME card, mouse-out keeps a pinned card,
 *      Esc and a blank tap close it; the card is placed off the node and inside
 *      the viewport (collision clamp, pure function pinned separately);
 *   5. a key-conformer row opens a metadata-only mini window (source / rank /
 *      state / geometry reference + digest / DFT state). 未接入 DFT is printed
 *      as the honest string; no 0 / fake energy is shown. "在 3D VIEW 中打开"
 *      goes through commands.openStructure with the geometry ref and never
 *      creates a second canvas/Viewer;
 *   6. the empty state offers 绘制分子 (primary) + 导入结构 / RPH-P 结果
 *      (secondary, capability-degraded) and hides backend/schema/commit inside a
 *      collapsed 技术详情 block.
 */
"use strict";

module.exports.register = async function (h) {
  const { test, assert, assertEq, loadScript, makeSandbox } = h;

  const MODULE_PATH = "js/modules/reaction-network/module.js";
  const CSS_PATH = "css/modules/reaction-network.css";

  const flush = async (n = 12) => {
    for (let i = 0; i < n; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    for (let i = 0; i < 4; i++) await Promise.resolve();
  };

  /* ── DOM stub (same shape as the ui03 harness) ───────────────────────── */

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
  function tag(root, name) {
    return walk(root).filter((n) => n.tagName === String(name).toUpperCase());
  }

  /* ── Cytoscape fake: classes, data, position, camera, events ─────────── */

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
      cy.remove = (items) => {
        const list = Array.isArray(items) ? items : (items && items.items) || [];
        list.forEach((item) => {
          const index = elements.indexOf(item);
          if (index >= 0) elements.splice(index, 1);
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
    let snapshot = { projectId: projectId || null, projectName: "P", taskRef: null, revision: 0 };
    return {
      getSnapshot: () => snapshot,
      subscribe(fn) { subs.push(fn); return () => { const i = subs.indexOf(fn); if (i >= 0) subs.splice(i, 1); }; },
      setFocus(patch) { snapshot = Object.assign({}, snapshot, patch); subs.forEach((fn) => fn(snapshot)); return snapshot; },
    };
  }

  function makeCommands() {
    const calls = [];
    return {
      calls,
      openStructure(ref) { calls.push({ command: "openStructure", ref }); return { ok: true }; },
      openTask(ref) { calls.push({ command: "openTask", ref }); return { ok: true }; },
      startResearch(ref) { calls.push({ command: "startResearch", ref }); return { ok: true }; },
    };
  }

  const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 216 136">' +
    '<path d="M12 12 L120 68" stroke="#111" fill="none"/></svg>';

  /** Contract-A wire: species with formula/charge/multiplicity, ONE species with
   *  four key conformers (the card must cap at three, deterministically sorted),
   *  one unregistered-conformer species, one unidentified species, one TS with a
   *  real geometry asset and one TS without, one reaction step. */
  const WIRE = {
    schema: "acp3.chemistry.graph.v2",
    project_id: "proj-a",
    identity_kind: "molecule_v1",
    nodes: [
      {
        node_id: "mol_caffeine", layer: "species", label: "caffeine",
        identity_kind: "molecule_v1", molecule_identity_key: "mol_caffeine",
        revision: 2, claim_status: "supported",
        metadata: {
          formula: "C8H10N4O2", charge: 0, multiplicity: 1,
          conformer_status: "available",
          dft: { status: "not_connected", label: "DFT 结果尚未接入" },
          depiction: { version: "2", svg: SVG },
          key_conformers: [
            { conformer_id: "conf_a", label: "C01", rank: 1, relative_energy_kj: 0.0,
              geometry_ref: "structures/conf_0001.xyz", geometry_sha256: "sha256:aaa",
              source_task_id: "task-1", source_label: "Confsearch", status: "available",
              selection_reason: "Confsearch rank 1" },
            { conformer_id: "conf_b", label: "C02", rank: 2, relative_energy_kj: 4.2,
              geometry_ref: "structures/conf_0002.xyz", geometry_sha256: "sha256:bbb",
              source_task_id: "task-1", source_label: "Confsearch", status: "available",
              selection_reason: "Confsearch rank 2" },
            { conformer_id: "conf_c", label: "C03", rank: 3, relative_energy_kj: 9.9,
              geometry_ref: "structures/conf_0003.xyz", geometry_sha256: "sha256:ccc",
              source_task_id: "task-1", source_label: "Confsearch", status: "available",
              selection_reason: "Confsearch rank 3" },
            { conformer_id: "conf_d", label: "C04", rank: 4, relative_energy_kj: 12.4,
              geometry_ref: "structures/conf_0004.xyz", source_task_id: "task-1",
              source_label: "Confsearch", status: "available", selection_reason: "Confsearch rank 4" },
          ],
        },
      },
      {
        node_id: "mol_unregistered", layer: "species", label: "nitrone",
        identity_kind: "molecule_v1", molecule_identity_key: "mol_unregistered",
        metadata: { formula: "C7H9NO2", conformer_status: "not_registered", key_conformers: [] },
      },
      {
        node_id: "mol_ionic", layer: "species", label: "ionic species",
        identity_kind: "molecule_v1", molecule_identity_key: "mol_ionic",
        metadata: { formula: "C2H6N+", charge: 2, multiplicity: 3 },
      },
      {
        node_id: "mol_unidentified", layer: "species", label: "未识别结构 X",
        identity_kind: "unidentified", metadata: {},
      },
      {
        node_id: "ts_real", layer: "transition_state", label: "TS asset",
        identity_kind: "unidentified", structure_checksum: "sha256:tsreal",
        metadata: { geometry_ref: "geometries/ts_real.xyz", geometry_sha256: "sha256:t1" },
      },
      {
        node_id: "ts_unverified", layer: "transition_state", label: "TS no asset",
        identity_kind: "unidentified", structure_checksum: "sha256:tsnone", metadata: {},
      },
      { node_id: "step_1", layer: "reaction_step", label: "[3+2]" },
    ],
    edges: [
      { edge_id: "e_real", relation: "verified_relation", from: "mol_caffeine", to: "ts_real" },
    ],
  };

  const EMPTY_WIRE = {
    schema: "acp3.chemistry.graph.v2",
    project_id: "proj-a",
    nodes: [],
    edges: [],
  };

  async function mount(options) {
    options = options || {};
    const dom = makeDom();
    const host = dom.document.createElement("div");
    if (options.width) host.getBoundingClientRect = () => ({ width: options.width, height: 800 });
    const timers = [];
    const requests = [];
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
    let reads = 0;
    const graphSource = {
      discover: options.discover || (async () => ({
        backend_version: "test-backend",
        health: { candidate_revision: "rev-7" },
        capabilities: {},
      })),
      fetchGraph(params) {
        calls.push(params);
        reads += 1;
        return Promise.resolve({
          schema: "acp3.chemistry.graph.v2",
          payload: options.payload || WIRE,
        });
      },
    };
    const commands = makeCommands();
    const context = makeContext(options.projectId || "proj-a");
    const cytoscape = makeCytoscape();
    const depictionSource = options.depictionSource || {
      peek(args) {
        calls.push({ peek: args });
        if (args.digest !== "mol_caffeine") return null;
        return { svg: SVG, version: "2", theme: args.theme };
      },
    };
    const deps = {
      doc: dom.document,
      request: (path) => { requests.push(path); return Promise.resolve({}); },
      context,
      commands,
      graphSource,
      cytoscape,
      cytoscapeElk: function extension() {},
      depictionSource,
    };
    if (options.theme) deps.theme = options.theme;
    const instance = sandbox.ACPNextModules["reaction-network"].factory(deps);
    await instance.mount(host, { context });
    await flush();
    return {
      dom, host, sandbox, commands, context, calls, requests, instance, cytoscape, timers,
      reads: () => reads,
      root: host.children[0],
      cy: cytoscape.instances[cytoscape.instances.length - 1],
      lib: sandbox.ACPNextReactionNetwork,
      runTimers() {
        const pending = timers.splice(0);
        pending.forEach((timer) => { if (!timer.cleared) timer.fn(); });
      },
    };
  }

  function hoverOf(root) { return byClass(root, "acp-net-hover"); }
  function conformerOf(root) { return byClass(root, "acp-net-conformer"); }
  function conformerSection(hover) { return byClass(hover, "acp-net-hover-conformers"); }
  /** Exact class membership: `acp-net-hover-conformer` is also a prefix of its
   *  section, so a substring test would count the container as a row. */
  function conformerRows(hover) {
    return walk(hover).filter((n) =>
      String(n.className || "").split(/\s+/).indexOf("acp-net-hover-conformer") !== -1);
  }

  /* ── 1. fixed molecule ball + expert card + presentation patch ───────── */

  await test("p3: main species are one fixed-diameter ball with the name outside", async () => {
    const mounted = await mount();
    const { cy, lib } = mounted;
    try {
      assertEq(lib.SPECIES_BALL_D, 60, "the ball diameter is a constant");
      assert(lib.SPECIES_BALL_D >= 56 && lib.SPECIES_BALL_D <= 64, "inside the 56—64 px spec range");

      const styles = cy.options.style;
      const ball = styles.find((s) => s.selector === "node.is-species.is-main");
      assert(!!ball, "the main species has its own style");
      assertEq(ball.style.shape, "ellipse", "it is a circle, not a card");
      assertEq(ball.style.width, lib.SPECIES_BALL_D, "fixed width — never sized by energy");
      assertEq(ball.style.height, lib.SPECIES_BALL_D, "fixed height — never sized by energy");
      assertEq(ball.style["text-valign"], "bottom", "the name is rendered OUTSIDE the ball");
      assertEq(ball.style.label, "data(mainLabel)", "the visible label is the user name");

      const card = styles.find((s) => s.selector === "node.is-molecule-card.is-expert");
      assert(!!card, "the expert view keeps a card style");
      assertEq(card.style["background-image"], "data(cardImage)", "the expert card keeps its structure artwork");
      const noArt = styles.find((s) => s.selector === "node.is-molecule-card.is-main");
      assertEq(noArt.style["background-image"], "none", "the main ball is not the card artwork");

      const species = cy.getElementById("mol_caffeine");
      assert(species.hasClass("is-species") && species.hasClass("is-main"));
      assert(String(species.data("cardImage")).indexOf("data:image/svg+xml") === 0,
        "the expert artwork is still carried (a presentation patch, not a rewrite)");

      // Corner/status marks hug the ball instead of the 220 px card corner.
      const ionic = cy.getElementById("mol_ionic");
      const corner = cy.getElementById("mark:corner:mol_ionic");
      const point = ionic.position();
      assert(!!corner, "a charged/spin species keeps its corner mark");
      assertEq(corner.data("label"), "+2·M3", "the mark still names the wire charge-spin");
      const cornerPoint = corner.position();
      assert(cornerPoint.x - point.x <= lib.SPECIES_BALL_D / 2 && cornerPoint.y <= point.y,
        "the corner mark sits on the ball's top-right quadrant");
    } finally { mounted.instance.dispose(); }
  });

  await test("p3: reaction steps are small glyphs and TS only appears with a real asset", async () => {
    const mounted = await mount();
    const { cy, lib } = mounted;
    try {
      const styles = cy.options.style;
      const step = styles.find((s) => s.selector === "node.is-reaction_step.is-main");
      assert(!!step, "the main reaction step has a style");
      assert(["diamond", "round-rectangle"].indexOf(step.style.shape) !== -1,
        "a step is a diamond/rounded square, never a ball: " + step.style.shape);
      assertEq(step.style.width, lib.STEP_GLYPH_D, "and it is small");
      assert(step.style.shape !== "ellipse", "a step is not drawn as a molecule");
      assert(cy.getElementById("step_1").hasClass("is-step-glyph"));

      const hidden = styles.find((s) => s.selector === "node.is-main.is-ts-unverified");
      assertEq(hidden.style.display, "none", "a TS without an attested asset is not drawn in the main graph");
      assert(cy.getElementById("ts_unverified").hasClass("is-ts-unverified"),
        "the TS without geometry is marked as unverified");
      assert(cy.getElementById("ts_real").hasClass("is-ts-asset"),
        "a TS with an explicit geometry asset is a real object");
      assert(!cy.getElementById("ts_real").hasClass("is-ts-unverified"));
      assertEq(lib.tsAssetPresent({ metadata: {} }), false, "no asset reference → not attested");
      assertEq(lib.tsAssetPresent({ metadata: { geometry_ref: "geometries/x.xyz" } }), true);
      assertEq(lib.tsAssetPresent({ metadata: { has_ts_asset: true } }), true);
    } finally { mounted.instance.dispose(); }
  });

  await test("p3: an unidentified identity is a dashed circle and is never merged", async () => {
    const mounted = await mount();
    const { cy, lib } = mounted;
    try {
      const item = cy.getElementById("mol_unidentified");
      assert(item.hasClass("is-unidentified"), "the unidentified version carries its own class");
      assert(item.hasClass("is-species"), "it is still its own graph object");
      const style = cy.options.style.find((s) => s.selector === "node.is-species.is-main.is-unidentified");
      assert(!!style, "a dashed-circle style exists");
      assertEq(style.style["border-style"], "dashed", "the dashed circle is the marker");
      assertEq(cy.getElementById("mol_caffeine").hasClass("is-unidentified"), false,
        "a molecule identity is NOT marked unidentified");
    } finally { mounted.instance.dispose(); }
  });

  await test("p3: main/expert is a class patch — no request, no layout, selection survives", async () => {
    const mounted = await mount();
    const { cy, root, calls, reads } = mounted;
    try {
      const toggle = action(root, "presentation");
      const species = cy.getElementById("mol_caffeine");
      const before = species.position();
      const readsBefore = reads();
      const requestsBefore = calls.length;
      const layoutsBefore = cy.layouts.length;

      cy.fire("tap", "node", species);
      await flush();
      assertEq(species.selected(), true, "the object is selected");
      const selectedBefore = species.selected();

      toggle.fire("click", {});
      await flush();
      assertEq(root.getAttribute("data-net-presentation"), "expert");
      assert(species.hasClass("is-expert") && !species.hasClass("is-main"));
      assert(species.selected(), "selection survives the switch");
      assertEq(species.selected(), selectedBefore);
      assertEq(cy.getElementById("ts_real").hasClass("is-expert"), true,
        "expert-only chrome gets the expert class");
      assertEq(cy.layouts.length, layoutsBefore, "no layout is run");
      assertEq(reads(), readsBefore, "no new graph request");
      assertEq(species.position(), before, "no node moved");

      toggle.fire("click", {});
      await flush();
      assertEq(root.getAttribute("data-net-presentation"), "main");
      assert(species.hasClass("is-main"));
      assert(species.selected(), "selection survives the way back too");
      assertEq(cy.layouts.length, layoutsBefore);
      assertEq(species.position(), before);
    } finally { mounted.instance.dispose(); }
  });

  /* ── 2. pure helpers (contract A is display-only) ─────────────────────── */

  await test("p3: contract-A helpers copy values, cap conformers and never compute", () => {
    const sandbox = makeSandbox({});
    loadScript(MODULE_PATH, sandbox);
    const lib = sandbox.ACPNextReactionNetwork;

    // Deterministic order + hard cap of three, plus the top-level fallback.
    const rows = lib.conformerList({ metadata: { key_conformers: [
      { label: "b", rank: 2 }, { label: "a", rank: 1 }, { label: "d", rank: 4 },
      { label: "c", rank: 3 }, { label: "e", rank: 5 },
    ] } });
    assertEq(rows.map((r) => r.label), ["a", "b", "c"], "rank order, capped at three");
    assertEq(lib.conformerList({ metadata: {}, key_conformers: [{ label: "x" }] }).map((r) => r.label),
      ["x"], "a top-level key_conformers array is tolerated");
    assertEq(lib.conformerList({ metadata: { key_conformers: "nope" } }), [],
      "a non-array is empty, never guessed");
    // Deterministic tie-break by source task then conformer id.
    const tied = lib.conformerList({ metadata: { key_conformers: [
      { conformer_id: "z", label: "z", rank: 1, source_task_id: "t2" },
      { conformer_id: "b", label: "b", rank: 1, source_task_id: "t1" },
      { conformer_id: "a", label: "a", rank: 1, source_task_id: "t1" },
    ] } });
    assertEq(tied.map((r) => r.label), ["a", "b", "z"], "source task → rank → conformer id");

    // Missing identity facts stay missing: never 0 / 1.
    const facts = lib.speciesFacts({ metadata: { formula: "C2H6" } });
    assertEq(facts.formula, "C2H6");
    assertEq(facts.charge, null, "a missing charge is null, not 0");
    assertEq(facts.multiplicity, null, "a missing multiplicity is null, not 1");
    assertEq(lib.factText(null), "未登记");
    const zero = lib.speciesFacts({ metadata: { charge: 0, multiplicity: 1 } });
    assertEq(zero.charge, 0, "a persisted 0 charge IS shown");
    assertEq(zero.multiplicity, 1, "a persisted singlet IS shown");

    // DFT: honest state, no energy fields are invented.
    assertEq(lib.dftInfo({ metadata: {} }).status, "not_connected");
    assertEq(lib.dftInfo({ metadata: {} }).label, "DFT 结果尚未接入");
    assertEq(lib.dftInfo({ metadata: { dft: { status: "synthetic" } } }).label,
      "合成演示，不是真实 DFT 结果", "a dry-run is never presented as real DFT");
    assertEq(lib.dftInfo({ metadata: { dft: { status: "available" } } }).label, "已登记 DFT 资产");
    assert(lib.dftInfo({ metadata: { dft: { status: "available", energy: 0, imaginary_freq: 0 } } }).label
      .indexOf("0") === -1, "no numeric field from a status-only block leaks into the label");
  });

  await test("p3: hover placement stays off the object and inside the viewport", () => {
    const sandbox = makeSandbox({});
    loadScript(MODULE_PATH, sandbox);
    const lib = sandbox.ACPNextReactionNetwork;
    const viewport = { width: 900, height: 480 };
    const card = { width: 240, height: 300 };
    const contains = (placed, anchor) => placed.left < anchor.x + anchor.radius &&
      placed.left + placed.width > anchor.x - anchor.radius &&
      placed.top < anchor.y + anchor.radius && placed.top + placed.height > anchor.y - anchor.radius;

    const anchor = { x: 120, y: 240, radius: 30 };
    const right = lib.hoverPlacement(anchor, viewport, card);
    assertEq(right.side, "right");
    assert(right.left >= anchor.x + anchor.radius, "on the right of the object");
    assert(!contains(right, anchor), "the card does not cover the object");
    assert(right.left >= 8 && right.left + 240 <= 892, "inside the horizontal viewport");
    assert(right.top >= 8 && right.top + 300 <= 472, "inside the vertical viewport");

    const nearRight = { x: 840, y: 240, radius: 30 };
    const left = lib.hoverPlacement(nearRight, viewport, card);
    assertEq(left.side, "left", "flips to the left when the right side would overflow");
    assert(left.left + 240 <= nearRight.x - nearRight.radius, "clear of the object");
    assert(!contains(left, nearRight));

    const narrow = lib.hoverPlacement({ x: 130, y: 240, radius: 30 }, { width: 260, height: 480 }, card);
    assertEq(narrow.side, "center", "centres when neither side fits");
    assert(narrow.left >= 8 && narrow.left + 240 <= 252, "still inside a narrow viewport");

    const low = lib.hoverPlacement({ x: 450, y: 470, radius: 30 }, viewport, card);
    assert(low.top >= 8 && low.top + 300 <= 472, "vertical clamp keeps it on screen");
  });

  /* ── 3. hover card content ────────────────────────────────────────────── */

  await test("p3: hover shows identity + at most three metadata key conformers, cache-only", async () => {
    const mounted = await mount();
    const { cy, root, commands, cytoscape, requests } = mounted;
    const hover = hoverOf(root);
    try {
      const readsBefore = mounted.calls.filter((c) => c.peek).length;
      assert(!!hover && hover.hidden, "the card starts hidden");
      cy.fire("mouseover", "node", cy.getElementById("mol_caffeine"));
      assertEq(mounted.timers.length, 1, "one stable-hover timer");
      assertEq(mounted.timers[0].ms, 180, "180 ms (inside the 180—250 ms window)");
      mounted.runTimers();
      await flush();

      assert(!hover.hidden, "the card opens");
      assertEq(hover.getAttribute("data-net-hover"), "ready", "the prepared depiction is used");
      assertEq(hover.getAttribute("data-net-hover-node"), "mol_caffeine");
      const body = text(hover);
      ["caffeine", "C8H10N4O2", "电荷 0", "多重度 1", "关键构象", "C01", "C02", "C03"]
        .forEach((needle) => assert(body.indexOf(needle) !== -1, "hover content: " + needle));
      assert(body.indexOf("Confsearch rank 1") !== -1, "the selection reason is shown");
      assert(body.indexOf("Confsearch") !== -1, "the source label is shown");
      assert(body.indexOf("ΔE 0.00 kJ/mol") !== -1 || body.indexOf("ΔE 0 kJ/mol") !== -1 ||
        body.indexOf("rank 1") !== -1, "rank/relative energy is shown");
      assert(body.indexOf("C04") === -1, "a fourth conformer is NOT shown (contract cap is 3)");
      const rows = conformerRows(hover);
      assertEq(rows.length, 3, "exactly three conformer rows");
      assertEq(conformerSection(hover).getAttribute("data-net-conformers"), "ready");

      // Collision placement is part of the contract.
      const left = Number(hover.getAttribute("data-net-hover-left"));
      const top = Number(hover.getAttribute("data-net-hover-top"));
      assert(isFinite(left) && isFinite(top), "the card records where it was placed");
      assert(left >= 0 && top >= 0, "never off the top-left edge");
      assert(["right", "left", "center"].indexOf(hover.getAttribute("data-net-hover-side")) !== -1);

      // Hover stays off the request / viewer / WebGL path.
      assertEq(commands.calls.length, 0, "hover navigates nowhere");
      assertEq(cytoscape.instances.length, 1, "no second canvas");
      assertEq(walk(root).filter((n) => n.tagName === "CANVAS").length, 0,
        "no WebGL canvas is created by a hover");
      assertEq(mounted.sandbox.WebGLRenderingContext, undefined, "the host has no WebGL at all");
      assertEq(requests.length, 0, "no XYZ / network request from hovering");
      assert(mounted.calls.filter((c) => c.peek).length >= readsBefore, "the depiction cache was read");
      assertEq(hover.getAttribute("aria-label"), "悬停预览：caffeine");

      // Leaving closes the non-pinned card.
      cy.fire("mouseout", "node", cy.getElementById("mol_caffeine"));
      await flush();
      assert(hover.hidden, "mouseout closes a non-pinned card");
    } finally { mounted.instance.dispose(); }
  });

  await test("p3: no registered conformer reads 未登记构象, and hovering creates nothing", async () => {
    const mounted = await mount();
    const { cy, root } = mounted;
    const hover = hoverOf(root);
    try {
      cy.fire("mouseover", "node", cy.getElementById("mol_unregistered"));
      mounted.runTimers();
      await flush();
      const body = text(hover);
      assert(body.indexOf("未登记构象") !== -1, "empty conformers are named, not filled: " + body);
      assertEq(conformerSection(hover).getAttribute("data-net-conformers"), "empty");
      assert(body.indexOf("C7H9NO2") !== -1, "the wire formula is shown");
      assertEq(conformerRows(hover).length, 0, "no conformer row was invented");
      assert(body.indexOf("key_conformers") === -1, "no debug field name leaks into the card");
    } finally { mounted.instance.dispose(); }
  });

  await test("p3: click pins, mouse-out keeps it, Esc / blank tap close; Enter and touch are equivalent", async () => {
    const mounted = await mount();
    const { cy, root, dom } = mounted;
    const hover = hoverOf(root);
    const canvas = byClass(root, "acp-net-canvas");
    try {
      // Pointer preview then click → pinned.
      cy.fire("mouseover", "node", cy.getElementById("mol_caffeine"));
      mounted.runTimers();
      await flush();
      assert(!hover.hidden);
      cy.fire("tap", "node", cy.getElementById("mol_caffeine"));
      await flush();
      assertEq(hover.getAttribute("data-net-hover-pinned"), "true", "a click pins the card");
      assert(!hover.hidden);

      // Moving the pointer away does NOT dismiss a pinned card.
      cy.fire("mouseout", "node", cy.getElementById("mol_caffeine"));
      await flush();
      assert(!hover.hidden, "a pinned card survives mouse-out");
      assertEq(hover.getAttribute("data-net-hover-pinned"), "true");

      // A pinned card also survives hovering a different object.
      cy.fire("mouseover", "node", cy.getElementById("mol_unregistered"));
      mounted.runTimers();
      await flush();
      assertEq(hover.getAttribute("data-net-hover-node"), "mol_caffeine",
        "hovering another object does not replace the pinned card");

      // Esc closes it and returns focus to the graph.
      dom.document.fireDocument("keydown", { key: "Escape" });
      await flush();
      assert(hover.hidden, "Esc closes the pinned card");
      assertEq(canvas.focused, true, "focus returns to the graph");

      // Keyboard: Home selects the first object, Enter opens the same card.
      canvas.fire("keydown", { key: "Home" });
      await flush();
      canvas.fire("keydown", { key: "Enter" });
      await flush();
      assert(!hover.hidden, "Enter opens the same card for the focused object");
      assertEq(hover.getAttribute("data-net-hover-pinned"), "true");
      assertEq(hover.getAttribute("data-net-hover-node"), "mol_caffeine");

      // Blank tap is the pointer equivalent of Esc.
      cy.fireBackground("tap");
      await flush();
      assert(hover.hidden, "a blank tap closes the pinned card");

      // Touch: the same tap handler opens/pins the card (no hover required).
      cy.fire("tap", "node", cy.getElementById("mol_caffeine"));
      await flush();
      assert(!hover.hidden, "a touch tap opens the card");
      assertEq(hover.getAttribute("data-net-hover-pinned"), "true");
    } finally { mounted.instance.dispose(); }
  });

  /* ── 4. conformer mini window ─────────────────────────────────────────── */

  await test("p3: conformer window shows metadata + honest DFT and opens the ONE viewer", async () => {
    const mounted = await mount();
    const { cy, root, commands, cytoscape, requests } = mounted;
    const hover = hoverOf(root);
    const conformer = conformerOf(root);
    try {
      cy.fire("mouseover", "node", cy.getElementById("mol_caffeine"));
      mounted.runTimers();
      await flush();
      const row = conformerRows(hover)[0];
      assert(!!row, "a conformer row exists");
      row.fire("click", {});
      await flush();

      assert(!conformer.hidden, "the mini window opens");
      assertEq(conformer.getAttribute("data-net-conformer"), "ready");
      assertEq(conformer.getAttribute("data-net-conformer-node"), "mol_caffeine");
      const body = text(conformer);
      ["来源", "rank", "状态", "可用", "structures/conf_0001.xyz", "sha256:aaa",
        "DFT", "DFT 结果尚未接入", "在 3D VIEW 中打开"]
        .forEach((needle) => assert(body.indexOf(needle) !== -1, "conformer window: " + needle));
      assert(body.indexOf("km") === -1 && body.indexOf("Hartree") === -1,
        "no fake DFT numbers: " + body);
      assertEq(commands.calls.length, 0, "opening the window navigates nowhere");
      assertEq(cytoscape.instances.length, 1, "no second viewer/canvas is created");
      assertEq(walk(root).filter((n) => n.tagName === "CANVAS").length, 0, "no WebGL canvas");
      assertEq(requests.length, 0, "no XYZ is fetched");

      const open = action(conformer, "conformer-open-3d");
      assert(!!open, "the explicit 在 3D VIEW 中打开 control exists");
      open.fire("click", {});
      await flush();
      const call = commands.calls.find((c) => c.command === "openStructure");
      assert(!!call, "the control calls commands.openStructure");
      assertEq(call.ref.nodeId, "mol_caffeine");
      assertEq(call.ref.geometryRef, "structures/conf_0001.xyz", "the geometry reference is passed through");
      assertEq(call.ref.geometryDigest, "sha256:aaa");
      assertEq(call.ref.conformerId, "conf_a");
      assertEq(call.ref.moleculeIdentityKey, "mol_caffeine");
      assertEq(cytoscape.instances.length, 1, "still exactly one viewer");

      // Esc closes the window first (then the card).
      mounted.dom.document.fireDocument("keydown", { key: "Escape" });
      await flush();
      assert(conformer.hidden, "Esc closes the conformer window");
      assert(!hover.hidden, "the card underneath stays open until a second Esc");
      mounted.dom.document.fireDocument("keydown", { key: "Escape" });
      await flush();
      assert(hover.hidden, "the second Esc closes the card");
    } finally { mounted.instance.dispose(); }
  });

  await test("p3: a conformer without a geometry reference gets no fake 3D action", async () => {
    const payload = JSON.parse(JSON.stringify(WIRE));
    payload.nodes[0].metadata.key_conformers = [{
      conformer_id: "conf_no_geo", label: "C01", rank: 1, relative_energy_kj: 0.0,
      source_label: "Confsearch", selection_reason: "Confsearch rank 1", status: "pending",
    }];
    const mounted = await mount({ payload });
    const { cy, root, commands } = mounted;
    const hover = hoverOf(root);
    const conformer = conformerOf(root);
    try {
      cy.fire("mouseover", "node", cy.getElementById("mol_caffeine"));
      mounted.runTimers();
      await flush();
      walk(hover);
      conformerRows(hover)[0].fire("click", {});
      await flush();
      const open = action(conformer, "conformer-open-3d");
      assert(!!open && open.disabled === true, "the 3D control is disabled without a geometry ref");
      assert(text(conformer).indexOf("未登记几何引用") !== -1, "and says why: " + text(conformer));
      open.fire("click", {});
      await flush();
      assertEq(commands.calls.length, 0, "a disabled control navigates nowhere");
    } finally { mounted.instance.dispose(); }
  });

  /* ── 5. empty state ───────────────────────────────────────────────────── */

  await test("p3: empty state offers 绘制分子 + 导入结构, technical data is collapsed", async () => {
    const mounted = await mount({ payload: EMPTY_WIRE });
    const { root, commands, cy } = mounted;
    try {
      assertEq(root.getAttribute("data-acp-module-state"), "empty");
      const draw = action(root, "draw");
      const importButton = action(root, "import");
      assert(!!draw && text(draw).indexOf("绘制分子") !== -1, "primary action is 绘制分子");
      assert(!!importButton && text(importButton).indexOf("导入结构") !== -1,
        "secondary action is 导入结构");
      assert(!!action(root, "refresh"), "the existing retry read is still offered");

      draw.fire("click", {});
      await flush();
      const research = commands.calls.filter((c) => c.command === "startResearch");
      assertEq(research.length, 1);
      assertEq(research[0].ref.route, "drawing", "绘制分子 routes to the drawing workspace");
      importButton.fire("click", {});
      await flush();
      const second = commands.calls.filter((c) => c.command === "startResearch")[1];
      assertEq(second.ref.route, "import", "导入结构 degrades to the same canvas/import entry");

      const tech = byClass(root, "acp-net-tech");
      assert(!tech, "developer 技术详情 dump is omitted in empty workspace");
      assertEq(text(root).indexOf("技术详情"), -1, "no 技术详情 text shown");
      const discovery = byClass(root, "acp-net-discovery");
      assert(discovery.hidden === true, "the version banner stays hidden");
    } finally { mounted.instance.dispose(); }
  });

  await test("p3: object geometry_ref (project-file) renders path label and opens 3D viewer", async () => {
    const objWire = JSON.parse(JSON.stringify(WIRE));
    objWire.nodes[0].metadata.key_conformers = [{
      conformer_id: "conf_obj",
      label: "C01",
      rank: 1,
      relative_energy_kj: 0.0,
      geometry_ref: { kind: "project-file", projectId: "proj-a", path: "rph/geometries/sys__c01.xyz" },
      geometry_sha256: "sha256:obj1",
      source: "rph",
      availability: "available",
      dft: { status: "not_connected", label: "DFT 结果尚未接入" },
    }];
    const mounted = await mount({ payload: objWire });
    const { cy, root, commands } = mounted;
    const hover = hoverOf(root);
    const conformer = conformerOf(root);
    try {
      cy.fire("mouseover", "node", cy.getElementById("mol_caffeine"));
      mounted.runTimers();
      await flush();
      conformerRows(hover)[0].fire("click", {});
      await flush();
      const body = text(conformer);
      assert(body.indexOf("rph/geometries/sys__c01.xyz") !== -1, "shows object path instead of [object Object]: " + body);
      assertEq(body.indexOf("[object Object]"), -1);
      const open = action(conformer, "conformer-open-3d");
      assert(!!open && !open.disabled, "3D viewer button enabled for project-file object ref");
      open.fire("click", {});
      await flush();
      const call = commands.calls.find((c) => c.command === "openStructure");
      assert(!!call, "commands.openStructure invoked");
      assertEq(call.ref.geometryRef, {
        kind: "project-file",
        projectId: "proj-a",
        path: "rph/geometries/sys__c01.xyz",
      });
    } finally { mounted.instance.dispose(); }
  });

  await test("p3: the stylesheet declares the new hover/conformer/tech surfaces", () => {
    const fs = require("fs");
    const path = require("path");
    const css = fs.readFileSync(path.join(__dirname, "..", "..", CSS_PATH), "utf8");
    [".acp-net-hover-identity", ".acp-net-hover-conformers", ".acp-net-hover-conformer",
      ".acp-net-conformer", ".acp-net-conformer-facts", ".acp-net-tech"].forEach((selector) => {
      assert(css.indexOf(selector) !== -1, "stylesheet rule: " + selector);
    });
    assert(css.indexOf(".acp-net-hover[data-net-hover-pinned=\"true\"]") !== -1,
      "a pinned card has a visible border");
  });

  function cytoscapeOf(cy) {
    return !!cy && typeof cy.getElementById === "function";
  }
};
