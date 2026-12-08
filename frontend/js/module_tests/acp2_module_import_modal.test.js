/* ACP3 A-PR7 / UI-05b (P2) — structure-import MODAL test.
 *
 * Authority: ACP_NEXT_Molecule_Workspace_Implementation_20261203.md §三/§4:
 * the import sources (file / paste / task / RPH-P) live ONLY in a modal,
 * drag & drop happens ONLY inside its small drop zone, the document is previewed
 * first and replaces the current structure only after 「导入并预览」, closing
 * keeps the current object and draft, and an XYZ preview says
 * 「二维拓扑未感知」 instead of implying a 2D topology.
 */
"use strict";

const fs = require("fs");
const path = require("path");

module.exports.register = async function (h) {
  const { test, assert, assertEq, loadScript, makeSandbox } = h;
  const ROOT = path.resolve(__dirname, "..", "..");
  const MODULE = "js/modules/structure-import/module.js";

  const flush = async (n = 20) => {
    for (let i = 0; i < n; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
  };

  function makeDom() {
    const all = [];
    function makeEl(tag) {
      const listeners = new Map();
      const node = {
        tagName: String(tag).toUpperCase(),
        children: [], parentNode: null, className: "", textContent: "", innerHTML: "",
        hidden: false, disabled: false, type: "", id: "", value: "",
        attrs: {},
        setAttribute(k, v) { this.attrs[k] = String(v); if (k === "id") this.id = String(v); },
        getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
        removeAttribute(k) { delete this.attrs[k]; },
        appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
        replaceChildren(...nodes) {
          this.children.forEach((c) => { c.parentNode = null; });
          this.children = nodes.slice();
          nodes.forEach((n) => { n.parentNode = this; });
        },
        removeChild(child) {
          const i = this.children.indexOf(child);
          if (i < 0) return null;
          this.children.splice(i, 1);
          child.parentNode = null;
          return child;
        },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type).add(fn);
        },
        removeEventListener(type, fn) { if (listeners.has(type)) listeners.get(type).delete(fn); },
        fire(type, ev) {
          const set = listeners.get(type);
          if (!set) return 0;
          [...set].forEach((fn) => fn(Object.assign({ type, target: this, preventDefault() {} }, ev || {})));
          return set.size;
        },
        click() { this.fire("click"); },
        focus() {},
      };
      all.push(node);
      return node;
    }
    const body = makeEl("body");
    const document = {
      body,
      createElement: makeEl,
      createElementNS(tag) { return makeEl(tag); },
      getElementById(id) { return all.find((n) => n.id === id) || null; },
      addEventListener() {}, removeEventListener() {},
      documentElement: makeEl("html"),
    };
    return { document, body, all };
  }

  function walk(node, out = []) {
    (node.children || []).forEach((c) => { out.push(c); walk(c, out); });
    return out;
  }

  function byAttr(root, attr, value) {
    return walk(root).filter((n) => n.getAttribute && (value === undefined
      ? n.getAttribute(attr) !== null
      : n.getAttribute(attr) === value));
  }

  function text(node) {
    let out = node.textContent || "";
    (node.children || []).forEach((c) => { out += text(c); });
    return out;
  }

  function setup(options) {
    options = options || {};
    const dom = makeDom();
    const sandbox = makeSandbox({ document: dom.document });
    sandbox.ACPShell = { env: { doc: () => dom.document, apiBase: () => "/api/v1" } };
    loadScript(MODULE, sandbox);
    const entry = sandbox.ACPNextModules["structure-import"];
    const requests = [];
    const request = (p, opts) => {
      requests.push({ path: p, options: opts });
      const next = options.respond ? options.respond(p, opts) : { body: { ok: true, detected_format: options.format || "smiles", structures: [{ xyz: "3\nCCO\nC 0 0 0\nC 1.5 0 0\nO 2.5 0 0", formula: "C2H6O", atom_count: 3, molfile: null }] } };
      return Promise.resolve(next.body);
    };
    const confirmed = [];
    const closed = [];
    const modal = entry.api.openModal({
      request: request,
      onConfirm(ref) { confirmed.push(ref); },
      onClose(info) { closed.push(info); },
    });
    return { dom, sandbox, entry, modal, requests, confirmed, closed };
  }

  await test("import modal: exposes the four sources and only the modal receives drops", function () {
    const run = setup();
    const root = run.modal._ui().overlay;
    assert(root, "the modal overlay is mounted into the document body");
    assertEq(run.dom.body.children.length, 1, "exactly one overlay on the body");
    const tabs = byAttr(root, "data-acp-import-source");
    assertEq(tabs.map((n) => n.getAttribute("data-acp-import-source")).sort(), ["file", "rphp", "task", "text"]);
    const drop = byAttr(root, "data-acp-import-drop", "true")[0];
    assert(drop, "the small drop zone exists INSIDE the modal");
    // The legacy page never appears; the modal dialog is the only import surface.
    assertEq(byAttr(root, "data-acp-import-pane").length, 4, "four source panes");
    assertEq(/acp-import-page/.test(text(root)), false, "no page-sized import panel");
    run.modal.close("test");
    assertEq(run.dom.body.children.length, 0, "closing removes the overlay");
  });

  await test("import modal: opening and closing make no request and never confirm", function () {
    const run = setup();
    assertEq(run.requests.length, 0, "opening sends nothing");
    run.modal.close("escape");
    assertEq(run.requests.length, 0, "closing sends nothing");
    assertEq(run.confirmed.length, 0, "closing never replaces the current structure");
    assertEq(run.closed.length, 1);
    assertEq(run.closed[0].reason, "escape");
  });

  await test("import modal: preview first, confirm second (server parse is the preview)", async function () {
    const run = setup();
    const ui = run.modal._ui();
    run.modal._showSource("text");
    run.modal._setText("CCO");
    assertEq(ui.previewBtn.disabled, false, "preview needs a candidate");
    assertEq(ui.confirmBtn.disabled, true, "confirm is disabled before a preview");
    const preview = await run.modal._preview();
    await flush();
    assertEq(preview.ok, true);
    assertEq(run.requests.length, 1);
    assertEq(run.requests[0].path, "/structures/parse");
    assertEq(JSON.parse(run.requests[0].options.body).content, "CCO");
    assertEq(ui.confirmBtn.disabled, false, "confirm becomes available after a successful preview");
    assertEq(run.confirmed.length, 0, "previewing does NOT replace the structure");
    const confirmed = run.modal._confirm();
    await flush();
    assertEq(confirmed.ok, true);
    assertEq(run.confirmed.length, 1, "confirm hands the candidate back once");
    assertEq(run.confirmed[0].content, "CCO");
    assertEq(run.confirmed[0].format, "smiles");
    assertEq(ui.overlay.parentNode, null, "confirm closes the modal");
  });

  await test("import modal: an XYZ preview says 二维拓扑未感知 and is not re-encoded", async function () {
    const run = setup({ format: "xyz" });
    run.modal._showSource("text");
    run.modal._setText("3\nCCO\nC 0 0 0\nC 1.5 0 0\nO 2.5 0 0");
    await run.modal._preview();
    await flush();
    const previewBox = byAttr(run.modal._ui().overlay, "data-acp-import-preview-box", "true")[0];
    const warn = byAttr(previewBox, "data-acp-import-topology", "not-perceived")[0];
    assert(warn, "the topology warning is explicit");
    assert(text(warn).includes("二维拓扑未感知"), "the contract sentence is shown: " + text(warn));
    assertEq(run.requests[0].path, "/structures/parse", "the preview itself is the shipped parse seam");
  });

  await test("import modal: a task source reads an existing task file, read-only", async function () {
    const run = setup({
      respond: (p) => {
        if (p.indexOf("/jobs/") === 0) return { body: { content: "CCO" } };
        return { body: { ok: true, detected_format: "smiles", structures: [{ xyz: "3\nCCO\nC 0 0 0\nC 1.5 0 0\nO 2.5 0 0", formula: "C2H6O", atom_count: 3 }] } };
      },
    });
    run.modal._showSource("task");
    const owner = run.modal._ui().overlay;
    const jobInput = byAttr(owner, "data-acp-import-task-job", "true")[0];
    const pathInput = byAttr(owner, "data-acp-import-task-path", "true")[0];
    jobInput.value = "20260823_001_Confsearch";
    pathInput.value = "WORK/02_SEARCH/best.xyz";
    const load = byAttr(owner, "data-acp-import-action", "load-task")[0];
    load.click();
    await flush();
    assertEq(run.requests.length, 1);
    assertEq(run.requests[0].path, "/jobs/20260823_001_Confsearch/files/WORK/02_SEARCH/best.xyz");
    assertEq(run.requests[0].options.method, "GET", "read-only GET; the modal never submits a job");
    assertEq(run.modal._state().candidate.content, "CCO");
  });

  await test("import modal: RPH source provides native registration picker without sending unsolicited requests", function () {
    const run = setup();
    run.modal._showSource("rphp");
    const openRphBtn = byAttr(run.modal._ui().overlay, "data-acp-import-action", "open-rph")[0];
    assert(openRphBtn, "the RPH pane renders a native RPH picker button");
    assert(text(openRphBtn).includes("RPH"), "button label names RPH: " + text(openRphBtn));
    assertEq(run.requests.length, 0, "selecting the source sends nothing");
  });

  await test("import modal: module-level api is the single mapping/IR authority", function () {
    const run = setup();
    const api = run.entry.api;
    assertEq(typeof api.openModal, "function");
    assertEq(typeof api.importSource, "function");
    assertEq(typeof api.readIrFact, "function");
    assertEq(typeof api.shortDigest, "function");
    assertEq(api.importSource({ molfile: "mol\n" }, "mol\n", "mol").kind, "molfile");
    assertEq(api.importSource({ molfile: null }, "CCO", "smi").kind, "smiles");
    assertEq(api.readIrFact({ unknown_reason: "not_specified" }).state, "unknown");
    assertEq(api.readIrFact(0).state, "known");
    assertEq(api.shortDigest("sha256:" + "a".repeat(64)), "a".repeat(12));
    const source = fs.readFileSync(path.join(ROOT, MODULE), "utf8");
    assert(source.includes("createImportModal"), "the modal owner exists");
    assert(source.includes("只在模态内") || source.includes("ONLY inside the modal"), "the drop rule is documented");
  });
};
