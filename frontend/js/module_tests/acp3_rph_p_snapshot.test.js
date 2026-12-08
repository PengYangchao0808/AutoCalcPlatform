/* ACP-NEXT P4 — external RPH-P snapshot source (js/shell/rph-p-snapshot.js).
 *
 * Pins the frontend half of contract C:
 *   1. the picker lists real snapshots from GET /api/v2/rph-p/snapshots and
 *      projects the selected path through POST /api/v2/rph-p/project;
 *   2. activation binds the server SVG onto species.metadata.depiction only
 *      (version "rph-1"), leaving the projection payload's project_id alone;
 *   3. fetchGraph answers the shell graph-source contract and refuses a
 *      foreign project id / an inactive source;
 *   4. activation focuses "rph-snapshot:<id>" and switches to the chemical
 *      network; closing the provenance banner deactivates and clears it;
 *   5. errors are honest and the modal stays recoverable.
 */
"use strict";

module.exports.register = async function (h) {
  const { test, assert, assertEq, makeSandbox, loadScript } = h;

  function createNode(tag, doc) {
    const node = {
      tagName: String(tag || "div").toUpperCase(),
      children: [],
      attrs: {},
      listeners: {},
      parentNode: null,
      className: "",
      textContent: "",
      value: "",
      type: "",
      title: "",
      disabled: false,
      hidden: false,
      style: {},
      setAttribute(name, value) { this.attrs[name] = String(value); },
      getAttribute(name) { return this.attrs[name] == null ? null : this.attrs[name]; },
      removeAttribute(name) { delete this.attrs[name]; },
      appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
      insertBefore(child, before) {
        child.parentNode = this;
        const index = this.children.indexOf(before);
        if (index === -1) this.children.push(child);
        else this.children.splice(index, 0, child);
        return child;
      },
      removeChild(child) {
        this.children = this.children.filter((item) => item !== child);
        child.parentNode = null;
        return child;
      },
      replaceChildren(...items) {
        this.children.forEach((child) => { child.parentNode = null; });
        this.children = [];
        items.forEach((child) => this.appendChild(child));
      },
      addEventListener(name, fn) { (this.listeners[name] = this.listeners[name] || []).push(fn); },
      removeEventListener(name, fn) {
        this.listeners[name] = (this.listeners[name] || []).filter((item) => item !== fn);
      },
      focus() { this.focused = true; if (doc) doc.activeElement = this; },
      getBoundingClientRect() { return { height: this.attrs["data-height"] ? Number(this.attrs["data-height"]) : 0, top: 0, bottom: 0 }; },
      querySelectorAll(selector) {
        const found = [];
        const tags = String(selector || "").split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);
        const walk = (current) => {
          current.children.forEach((child) => {
            if (tags.indexOf(child.tagName.toLowerCase()) !== -1) found.push(child);
            walk(child);
          });
        };
        walk(this);
        return found;
      },
      querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null;
      },
    };
    return node;
  }

  function matchesClass(node, className) {
    return (" " + String(node.className || "") + " ").indexOf(" " + className + " ") !== -1;
  }

  function findAll(root, predicate) {
    const found = [];
    const walk = (node) => {
      node.children.forEach((child) => {
        if (predicate(child)) found.push(child);
        walk(child);
      });
    };
    walk(root);
    return found;
  }

  function byClass(root, className) {
    return findAll(root, (node) => matchesClass(node, className));
  }

  function byAction(root, action) {
    return findAll(root, (node) => node.getAttribute("data-rphp-action") === action);
  }

  function setup(options) {
    options = options || {};
    const doc = { activeElement: null, listeners: {}, body: null };
    doc.createElement = (tag) => createNode(tag, doc);
    const shell = createNode("div", doc);
    shell.setAttribute("id", "acp-shell");
    const topbar = createNode("header", doc);
    topbar.className = "acp-shell-topbar";
    topbar.setAttribute("data-height", "48");
    shell.appendChild(topbar);
    doc.body = shell;
    doc.getElementById = (id) => (id === "acp-shell" ? shell : null);
    doc.querySelector = (selector) => {
      if (selector === ".acp-shell-topbar") return topbar;
      return shell.querySelector(selector);
    };
    doc.addEventListener = (name, fn) => { (doc.listeners[name] = doc.listeners[name] || []).push(fn); };
    doc.removeEventListener = (name, fn) => {
      doc.listeners[name] = (doc.listeners[name] || []).filter((item) => item !== fn);
    };
    doc.dispatchEvent = (event) => {
      (doc.listeners[event.type] || []).forEach((fn) => fn(event));
      return true;
    };

    const calls = [];
    const snap = { projectId: null };
    const context = {
      getSnapshot: () => Object.assign({}, snap),
      setFocus(patch, source) {
        calls.push({ patch, source });
        if ("projectId" in patch) snap.projectId = patch.projectId;
        return Object.assign({}, snap);
      },
    };
    const surfaces = [];
    const commands = { switchSurface(id, opts) { surfaces.push({ id, opts }); return { ok: true }; } };

    const requests = [];
    const responder = options.responder || (() => Promise.resolve({ snapshots: [] }));
    const sandbox = makeSandbox({ document: doc });
    sandbox.ACPShell = {
      env: { doc: () => doc, apiV2Base: () => "/api/v2" },
      context,
      commands,
    };
    sandbox.ACPClient = {
      transport: {
        request(url, opts) {
          requests.push({ url, opts: opts || {} });
          return Promise.resolve(responder(url, opts || {}));
        },
      },
    };
    loadScript("js/shell/rph-p-snapshot.js", sandbox);
    const source = sandbox.ACPShell.rphPSnapshot.create();
    return { sandbox, doc, shell, topbar, source, context, commands, calls, surfaces, requests };
  }

  const flush = () => Promise.resolve()
    .then(() => Promise.resolve())
    .then(() => Promise.resolve())
    .then(() => Promise.resolve());

  function snapshotBody() {
    return {
      snapshots: [{
        id: "abc123",
        path: "E:\\scratch\\rph_p_snapshot\\snapshot.json",
        generated_at: "2026-12-03T16:30:18Z",
        batch: { records: 31, systems: 30, families: { nitrone: 18, oxyallyl_4_3: 12 } },
      }],
    };
  }

  function projectionBody() {
    return {
      schema: "acp3.rph-p.projection.v1",
      snapshot: { id: "abc123", path: "E:\\scratch\\rph_p_snapshot\\snapshot.json", batch: { records: 31, systems: 30 } },
      graph: {
        schema: "acp3.chemistry.graph.v2",
        project_id: "rph-p:abc123",
        identity_kind: "molecule_v1",
        nodes: [
          { node_id: "rph_species_a", layer: "species", label: "C7H9NO2", metadata: { formula: "C7H9NO2", conformer_status: "not_registered", key_conformers: [] } },
          { node_id: "rph_step_1", layer: "reaction_step", label: "[3+2]" },
        ],
        edges: [],
        counts: { species: 1, edges: 0 },
      },
      depictions: { rph_species_a: "<svg xmlns=\"http://www.w3.org/2000/svg\"><path d=\"M0 0L1 1\"/></svg>" },
      diagnostics: [{ code: "PRODUCT_MISMATCH", severity: "warning", message: "x" }],
      systems: [{ system_id: "real_nitrone_001" }],
    };
  }

  await test("P4: picker discovers RPH results and registers them as independent native ACP projects", async function () {
    const registeredProjects = [{
      project_id: "proj-rph-1",
      name: "rph_p_snapshot (real_batch)",
      status: "created",
      mode: "batch",
      source_id: "abc123",
      source_kind: "rphp_snapshot",
    }];
    const env = setup({
      responder(url, opts) {
        if (url.indexOf("/rph-p/sources") !== -1) {
          return {
            root: "E:\\scratch\\rph_p_snapshot",
            sources: [{
              id: "abc123",
              kind: "rphp_snapshot",
              name: "rph_p_snapshot (real_batch)",
              path: "E:\\scratch\\rph_p_snapshot\\snapshot.json",
              generated_at: "2026-12-03T16:30:18Z",
              batch: { records: 31, systems: 30, families: { nitrone: 18, oxyallyl_4_3: 12 } },
              registered_projects: [],
            }],
          };
        }
        if (url.indexOf("/rph-p/register") !== -1) {
          return {
            schema: "acp3.rph.register.v1",
            registered: registeredProjects,
            primary_project: registeredProjects[0],
            counts: { created: 1, updated: 0, existing: 0 },
          };
        }
        return {};
      },
    });
    env.source.openPicker();
    await flush();
    assert(env.requests[0].url === "/api/v2/rph-p/sources", "default picker scans all default sources: " + env.requests[0].url);
    const items = byClass(env.shell, "acp-rph-p-item");
    assertEq(items.length, 1, "one RPH source card");
    const regButtons = byAction(env.shell, "register-one");
    assertEq(regButtons.length, 1, "register-one button is present");
    regButtons[0].listeners.click[0]({});
    await flush();
    assertEq(env.requests.length, 2);
    assertEq(env.requests[1].url, "/api/v2/rph-p/register");
    assertEq(env.requests[1].opts.method, "POST");
    const payload = JSON.parse(env.requests[1].opts.body);
    assertEq(payload.paths, ["E:\\scratch\\rph_p_snapshot\\snapshot.json"]);
    assertEq(payload.mode, "batch");
    assertEq(env.source.isActive(), false, "native registration does not activate an external read-only banner");
    assertEq(env.calls.length, 1);
    assertEq(env.calls[0].patch, { projectId: "proj-rph-1", projectName: "rph_p_snapshot (real_batch)" });
    assertEq(env.calls[0].source, "rph-register");
    assertEq(env.surfaces[0].id, "chemical-network");
    assertEq(findAll(env.shell, (node) => node.getAttribute("data-rphp-banner") === "true").length, 0, "no warning banner for native RPH project");
    assertEq(byClass(env.shell, "acp-rph-p-overlay").length, 0, "modal closed after registration");
  });

  await test("P4: activation binds server depictions onto species metadata only", function () {
    const projection = projectionBody();
    const env = setup();
    const activated = env.source.activate(projection, { path: "snapshot.json" });
    assertEq(activated.projectId, "rph-snapshot:abc123");
    assertEq(activated.depictions, 1, "one species depiction bound");
    assertEq(activated.graph.project_id, "rph-p:abc123", "the server payload project_id is not rewritten");
    const species = activated.graph.nodes[0];
    assertEq(species.metadata.depiction.version, "rph-1");
    assertEq(species.metadata.depiction.svg, projection.depictions.rph_species_a);
    assertEq(projection.graph.nodes[0].metadata.depiction, undefined, "the projection payload is not mutated");
    assertEq(activated.graph.nodes[1].metadata, undefined, "non-species nodes keep their own metadata");
    assertEq(activated.systems.length, 1, "systems are carried for the report");
    assertEq(activated.diagnostics.length, 1, "diagnostics are carried for the report");
  });

  await test("P4: fetchGraph answers the shell contract and rejects foreign/inactive reads", async function () {
    const env = setup();
    let failed = null;
    await env.source.fetchGraph({ projectId: "rph-snapshot:abc123" }).catch((error) => { failed = error; });
    assert(!!failed, "inactive source refuses the read");
    env.source.activate(projectionBody(), {});
    const result = await env.source.fetchGraph({ projectId: "rph-snapshot:abc123" });
    assertEq(result.schema, "acp3.chemistry.graph.v2");
    assertEq(result.payload.schema, "acp3.chemistry.graph.v2");
    assertEq(result.payload.nodes.length, 2);
    let mismatch = null;
    await env.source.fetchGraph({ projectId: "real-project-1" }).catch((error) => { mismatch = error; });
    assert(!!mismatch && mismatch.message.indexOf("rph-snapshot:abc123") !== -1, "foreign project id is rejected with the active id");
  });

  await test("P4: activation focuses rph-snapshot:<id> and switches to the chemical network", function () {
    const env = setup();
    env.source.activate(projectionBody(), {});
    assertEq(env.calls.length, 1);
    assertEq(env.calls[0].patch, { projectId: "rph-snapshot:abc123", projectName: "RPH-P 快照" });
    assertEq(env.calls[0].source, "rph-p-snapshot");
    assertEq(env.surfaces.length, 1);
    assertEq(env.surfaces[0].id, "chemical-network");
  });

  await test("P4: re-activating the same snapshot forces one project change (real reload)", function () {
    const env = setup();
    env.source.activate(projectionBody(), {});
    env.calls.length = 0;
    env.source.activate(projectionBody(), {});
    assertEq(env.calls.length, 2, "a null write then the snapshot write");
    assertEq(env.calls[0].patch, { projectId: null });
    assertEq(env.calls[1].patch, { projectId: "rph-snapshot:abc123", projectName: "RPH-P 快照" });
  });

  await test("P4: closing the provenance banner deactivates and clears the snapshot context", function () {
    const env = setup();
    env.source.activate(projectionBody(), {});
    assertEq(env.context.getSnapshot().projectId, "rph-snapshot:abc123");
    const close = byAction(env.shell, "banner-close");
    assertEq(close.length, 1, "banner close button exists");
    close[0].listeners.click[0]({});
    assertEq(env.source.isActive(), false);
    assertEq(env.source.activeProjectId(), null);
    assertEq(findAll(env.shell, (node) => node.getAttribute("data-rphp-banner") === "true").length, 0, "banner removed");
    assertEq(env.context.getSnapshot().projectId, null, "project context cleared");
    assertEq(env.calls[env.calls.length - 1].patch, { projectId: null });
  });

  await test("P4: picker error stays recoverable and Escape closes the modal", async function () {
    const env = setup({ responder: () => Promise.reject(new Error("root not found")) });
    env.source.openPicker();
    await flush();
    assertEq(byClass(env.shell, "acp-rph-p-overlay").length, 1, "modal stays open");
    const status = byClass(env.shell, "acp-rph-p-status")[0];
    assert(status.textContent.indexOf("RPH 扫描失败") !== -1 && status.textContent.indexOf("root not found") !== -1,
      "honest error text: " + status.textContent);
    const overlay = byClass(env.shell, "acp-rph-p-overlay")[0];
    overlay.listeners.keydown[0]({ key: "Escape", preventDefault() {} });
    assertEq(byClass(env.shell, "acp-rph-p-overlay").length, 0, "Escape closes the modal");
  });

  await test("P4: an invalid projection is rejected without activating", function () {
    const env = setup();
    let error = null;
    try { env.source.activate({ schema: "acp3.rph-p.projection.v1", graph: { nodes: [] }, snapshot: null }, {}); } catch (e) { error = e; }
    assert(!!error, "missing snapshot id is rejected");
    let schemaError = null;
    try { env.source.activate({ schema: "other", snapshot: { id: "x" }, graph: { nodes: [] } }, {}); } catch (e) { schemaError = e; }
    assert(!!schemaError, "foreign schema is rejected");
    assertEq(env.source.isActive(), false);
    assertEq(env.calls.length, 0, "no context write on a rejected projection");
  });

  await test("P4: picker per_system mode registers split independent native projects", async function () {
    const splitProjects = [
      { project_id: "proj-sys-1", name: "sys_alpha", species_count: 4, step_count: 2 },
      { project_id: "proj-sys-2", name: "sys_beta", species_count: 3, step_count: 1 },
    ];
    const env = setup({
      responder(url, options) {
        if (url.indexOf("/rph-p/sources") !== -1) {
          return Promise.resolve({
            sources: [{
              id: "src-batch",
              kind: "rph_batch",
              name: "cli_run1",
              path: "E:/Calculations/cli_run1",
              species_count: 7,
              step_count: 3,
              system_count: 2,
              registered_projects: [],
            }],
          });
        }
        if (url.indexOf("/rph-p/register") !== -1) {
          const parsed = JSON.parse((options && options.body) || "{}");
          return Promise.resolve({
            schema: "acp3.rph.register.v1",
            mode: parsed.mode,
            registered: splitProjects,
            primary_project: splitProjects[0],
            counts: { created: 2, updated: 0, existing: 0 },
          });
        }
        return Promise.resolve({});
      },
    });
    env.source.openPicker();
    await flush();
    const sysModeBtn = findAll(env.shell, (n) => n.getAttribute && n.getAttribute("data-rphp-mode") === "per_system")[0];
    assert(!!sysModeBtn, "per_system mode toggle exists");
    sysModeBtn.listeners.click[0]({});
    const regOne = byAction(env.shell, "register-one")[0];
    assert(!!regOne, "register-one action exists");
    regOne.listeners.click[0]({});
    await flush();
    const postReq = env.requests.find((r) => r.url.indexOf("/rph-p/register") !== -1);
    assert(!!postReq, "POST /rph-p/register sent");
    assertEq(JSON.parse(postReq.opts.body).mode, "per_system", "per_system mode sent verbatim");
    assertEq(env.context.getSnapshot().projectId, "proj-sys-1", "focus switches to first registered native project");
    assertEq(env.source.isActive(), false, "native registered project is not flagged as external overlay");
  });

  await test("P4: window.ACPRphPSnapshotSource is the singleton seam", function () {
    const env = setup();
    assert(env.sandbox.ACPRphPSnapshotSource, "window.ACPRphPSnapshotSource is published");
    ["openPicker", "activate", "isActive", "activeProjectId", "fetchGraph", "deactivate"].forEach((name) => {
      assertEq(typeof env.sandbox.ACPRphPSnapshotSource[name], "function", name + " is callable");
    });
    assertEq(env.sandbox.ACPShell.rphPSnapshot.PROJECT_PREFIX, "rph-snapshot:");
    assertEq(env.sandbox.ACPShell.rphPSnapshot.DEPICTION_VERSION, "rph-1");
    assertEq(env.sandbox.ACPRphPSnapshotSource.isExternalProjectId("rph-snapshot:abc123"), true);
    assertEq(env.sandbox.ACPRphPSnapshotSource.isExternalProjectId("real-project"), false);
    assertEq(env.sandbox.ACPRphPSnapshotSource.isExternalProjectId(null), false);
  });
};
