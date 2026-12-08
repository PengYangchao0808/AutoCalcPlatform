/* ACP3 A-PR7 / UI-05a (P2) — structure-editor (2D drawing workspace) test.
 *
 * Authority: docs/reference/next-change/ACP_NEXT_Molecule_Workspace_Implementation_20261203.md
 * §4 2D 工作区 and the local Ketcher decision.
 *
 * Pinned:
 *   - the module registers the REAL 2D editor: a same-origin iframe pointing at
 *     the vendored fixed Ketcher build (no CDN, no page-level script);
 *   - the editor is feature-detected: getSmiles/getMolfile/setMolecule/editor
 *     undo/redo/clear/zoom are probed; missing capabilities return an error;
 *   - the exchange document is plain SMILES/MOL text; XYZ is refused with
 *     「二维拓扑未感知」 (coordinates are not bonds);
 *   - the browser computes no valence/aromaticity/identity: the test asserts the
 *     source has no chemistry toolkit and no formal-charge / octet code;
 *   - themed paper without a dot grid, touch targets and a responsive drawer;
 *   - a load failure/timeout is its own honest state, not an empty canvas.
 */
"use strict";

const fs = require("fs");
const path = require("path");

module.exports.register = async function (h) {
  const { test, assert, assertEq, loadScript, makeSandbox } = h;
  const ROOT = path.resolve(__dirname, "..", "..");
  const MODULE = "js/modules/structure-editor/module.js";
  const CSS = "css/modules/structure-editor.css";

  const flush = async (n = 20) => {
    for (let i = 0; i < n; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
  };

  /* ── DOM stub ────────────────────────────────────────────────────────── */

  function makeDom() {
    const all = [];
    function makeEl(tag) {
      const listeners = new Map();
      const node = {
        tagName: String(tag).toUpperCase(),
        children: [], parentNode: null, className: "", textContent: "", innerHTML: "",
        hidden: false, disabled: false, type: "", id: "", value: "", title: "",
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
    return { document, all };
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

  /* ── Ketcher double (deterministic, records every call) ─────────────── */

  function makeKetcher(options) {
    options = options || {};
    const calls = [];
    const api = {
      calls,
      molecule: "",
      getSmiles() { calls.push(["getSmiles"]); return Promise.resolve(options.smiles == null ? "CCO" : options.smiles); },
      setMolecule(text) { calls.push(["setMolecule", String(text)]); this.molecule = String(text); return Promise.resolve(); },
    };
    if (options.molfile !== false) {
      api.getMolfile = () => { calls.push(["getMolfile"]); return Promise.resolve("molfile-v2000"); };
    }
    if (options.editor !== false) {
      api.editor = {
        undo() { calls.push(["undo"]); },
        redo() { calls.push(["redo"]); },
        clear() { calls.push(["clear"]); },
      };
      if (options.zoom !== false) api.editor.zoom = (factor) => { calls.push(["zoom", factor]); };
    }
    return api;
  }

  function setup(options) {
    options = options || {};
    const dom = makeDom();
    const sandbox = makeSandbox({ document: dom.document });
    sandbox.ACPShell = {};
    sandbox.ACPShell.env = { doc: () => dom.document };
    if (options.acpEnv !== undefined) sandbox.ACP_ENV = options.acpEnv;
    else if (options.assetBase !== undefined) sandbox.ACP_ENV = { assetBase: options.assetBase };
    const changes = [];
    const ketcher = options.ketcher === undefined ? makeKetcher() : options.ketcher;
    const entry = (function () {
      loadScript(MODULE, sandbox);
      return sandbox.ACPNextModules["structure-editor"];
    })();
    const instance = entry.factory({
      ketcher,
      iframeUrl: options.iframeUrl,
      ketcherBase: options.ketcherBase,
      onChange(info) { changes.push(info); },
    });
    const host = dom.document.createElement("div");
    instance.mount(host);
    return { dom, sandbox, entry, instance, host, changes, ketcher };
  }

  /** The mounted editor's iframe src (the URL the browser will actually fetch). */
  function frameSrc(run) {
    const frame = byAttr(run.instance._ui().root, "data-acp-editor-frame", "ketcher")[0];
    assert(frame, "the Ketcher iframe exists");
    return frame.getAttribute("src");
  }

  /* ── registration + layout ───────────────────────────────────────────── */

  await test("structure-editor: registers the 2D editor contract (structure.edit, single instance)", function () {
    const sandbox = makeSandbox({ document: { createElement: () => ({ setAttribute() {} }) } });
    loadScript(MODULE, sandbox);
    const entry = sandbox.ACPNextModules["structure-editor"];
    assert(entry, "registered into window.ACPNextModules");
    assertEq(entry.descriptor.id, "structure-editor");
    assertEq(entry.descriptor.interfaceVersion, 1);
    assertEq(entry.descriptor.provides, ["structure.edit"]);
    assertEq(entry.descriptor.supportedInstancing, "single");
    assertEq(entry.ketcherVersion, "3.21.0");
    assertEq(entry.iframeUrl, "/js/vendor/ketcher/index.html", "the vendored local Ketcher build, no CDN");
    const inst = entry.factory({});
    ["mount", "updateContext", "suspend", "resume", "dispose", "getDocument", "setDocument"].forEach((name) => {
      assertEq(typeof inst[name], "function", name + " exposed");
    });
  });

  await test("structure-editor: embeds the local fixed Ketcher build as a same-origin iframe", async function () {
    const run = setup();
    await flush();
    const frame = byAttr(run.instance._ui().root, "data-acp-editor-frame", "ketcher")[0];
    assert(frame, "the Ketcher iframe exists");
    assertEq(frame.getAttribute("src"), "/js/vendor/ketcher/index.html");
    assertEq(frame.getAttribute("title"), "Ketcher 二维分子编辑器");
    const state = run.instance._state();
    assertEq(state.phase, "ready", "injected Ketcher initialised");
    assertEq(state.capabilities.getSmiles, true);
    assertEq(state.capabilities.getMolfile, true);
    assertEq(state.capabilities.setMolecule, true);
    assertEq(state.capabilities.undo, true);
    assertEq(state.capabilities.zoom, true);
    run.instance.dispose();
  });

  await test("structure-editor: the DSH asset base prefixes the Ketcher iframe URL", async function () {
    /* The DSH adapter injects window.ACP_ENV.assetBase (e.g. "/acp"); the
     * plugin build publishes the editor tree at <assetBase>/vendor/ketcher/**,
     * so the iframe must not keep the classic /js/vendor/... absolute path. */
    const dsh = setup({ assetBase: "/acp" });
    await flush();
    assertEq(frameSrc(dsh), "/acp/vendor/ketcher/index.html");
    dsh.instance.dispose();

    const trailing = setup({ assetBase: "/acp/" });
    await flush();
    assertEq(frameSrc(trailing), "/acp/vendor/ketcher/index.html", "trailing slash collapses");
    trailing.instance.dispose();

    const rootBase = setup({ assetBase: "/" });
    await flush();
    assertEq(frameSrc(rootBase), "/vendor/ketcher/index.html", "a site-root base keeps exactly one slash");
    rootBase.instance.dispose();
  });

  await test("structure-editor: ACP_ENV wins over deps.ketcherBase, which wins over the default", async function () {
    /* Priority: explicit iframeUrl > ACP_ENV.assetBase > deps.ketcherBase > default. */
    const both = setup({ assetBase: "/acp", ketcherBase: "/legacy-base" });
    await flush();
    assertEq(frameSrc(both), "/acp/vendor/ketcher/index.html", "the host-injected asset base wins");
    both.instance.dispose();

    const seam = setup({ ketcherBase: "/legacy-base" });
    await flush();
    assertEq(frameSrc(seam), "/legacy-base/vendor/ketcher/index.html", "deps.ketcherBase is the fallback");
    seam.instance.dispose();

    const seamSlash = setup({ ketcherBase: "/legacy-base/" });
    await flush();
    assertEq(frameSrc(seamSlash), "/legacy-base/vendor/ketcher/index.html");
    seamSlash.instance.dispose();

    const explicit = setup({ assetBase: "/acp", iframeUrl: "/custom/ketcher.html" });
    await flush();
    assertEq(frameSrc(explicit), "/custom/ketcher.html", "deps.iframeUrl stays the explicit seam");
    explicit.instance.dispose();

    /* An empty/whitespace ACP_ENV.assetBase counts as absent, not as a URL. */
    const blank = setup({ acpEnv: { assetBase: "   " }, ketcherBase: "/legacy-base" });
    await flush();
    assertEq(frameSrc(blank), "/legacy-base/vendor/ketcher/index.html");
    blank.instance.dispose();
  });

  await test("structure-editor: dispose leaves window.ACP_ENV untouched", async function () {
    const env = { host: "dsh", assetBase: "/acp", sessionId: "s-1" };
    const run = setup({ acpEnv: env });
    await flush();
    assertEq(run.sandbox.ACP_ENV, env, "the module does not replace ACP_ENV on mount");
    run.instance.dispose();
    assertEq(run.sandbox.ACP_ENV, env, "dispose has no ACP_ENV side effect");
    assertEq(run.sandbox.ACP_ENV.assetBase, "/acp");
    assertEq(run.sandbox.ACP_ENV.sessionId, "s-1");
  });

  await test("structure-editor: theme-aware paper, touch controls and a compact text drawer", function () {
    const css = fs.readFileSync(path.join(ROOT, CSS), "utf8");
    const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const paperRule = /\.acp-se-paper\s*\{([^}]*)\}/.exec(bare);
    assert(paperRule, "the paper has a rule");
    assert(/var\(--acp-se-paper/.test(paperRule[1]), "the structure paper follows the editor palette");
    assert(/\[data-acp-editor-theme="light"\]\s*\{[^}]*var\(--next-bg-structure/.test(bare),
      "light theme overrides the structure paper");
    assertEq(/radial-gradient/.test(paperRule[1]), false, "the structure paper has no dot grid");
    assertEq(/body\s*\{[^}]*radial-gradient/.test(bare), false, "the page background is not dotted");
    assert(/@media \(pointer: coarse\)[\s\S]*min-height:\s*44px/.test(bare), "touch controls are at least 44px tall");
    const narrow = /\[data-acp-editor-compact="true"\]\s*\.acp-se-props\s*\{([^}]*)\}/.exec(bare);
    assert(narrow, "the narrow properties rule exists");
    assert(/position:\s*absolute/.test(narrow[1]), "the drawer overlays the narrow canvas");
    assert(/aria-expanded/.test(fs.readFileSync(path.join(ROOT, MODULE), "utf8")), "the drawer toggle exposes its state");
  });

  await test("structure-editor: syncFrameTheme injects and updates dark/light stylesheet and cleans up on dispose", async function () {
    const run = setup();
    run.instance.dispose();

    const doc = run.dom.document;
    const themeListeners = new Set();
    doc.addEventListener = function (type, fn) {
      if (type === "acp:themechange") themeListeners.add(fn);
    };
    doc.removeEventListener = function (type, fn) {
      if (type === "acp:themechange") themeListeners.delete(fn);
    };
    doc.documentElement.setAttribute("data-theme", "dark");

    const head = doc.createElement("head");
    const frameDoc = {
      head,
      createElement(tag) { return doc.createElement(tag); },
      getElementById(id) {
        return head.children.find((node) => node.id === id || node.getAttribute("id") === id) || null;
      },
    };

    const instance2 = run.entry.factory({ ketcher: makeKetcher() });
    const host2 = doc.createElement("div");
    instance2.mount(host2);
    await Promise.resolve();

    const root = host2.children[0];
    const frame = byAttr(host2, "data-acp-editor-frame", "ketcher")[0];
    frame.contentDocument = frameDoc;
    instance2._syncFrameTheme();

    assertEq(root.getAttribute("data-acp-editor-theme"), "dark", "initial theme matches dark shell");
    assertEq(head.children.length, 1, "one stylesheet injected into iframe head");
    assert(/#070d17/i.test(head.children[0].textContent), "injected stylesheet includes dark canvas color");
    assertEq(themeListeners.size, 1, "registered one acp:themechange listener");

    doc.documentElement.setAttribute("data-theme", "light");
    for (const fn of themeListeners) fn({ detail: { theme: "light" } });

    assertEq(root.getAttribute("data-acp-editor-theme"), "light", "theme updates to light on acp:themechange");
    assertEq(head.children.length, 1, "updates existing style tag without duplicates");
    assert(/#fafbfc/i.test(head.children[0].textContent), "injected stylesheet switches to light canvas color");

    instance2.dispose();
    assertEq(themeListeners.size, 0, "dispose removes the acp:themechange listener");
  });

  await test("structure-editor: mount renders the editor DOM and no request is made", async function () {
    const run = setup();
    await flush();
    assertEq(run.host.children.length, 1);
    const root = run.host.children[0];
    assertEq(root.getAttribute("data-acp-structure-editor"), "true");
    assertEq(root.getAttribute("data-acp-editor-phase"), "ready");
    assertEq(root.getAttribute("data-acp-editor-dirty"), "false");
    const actions = byAttr(root, "data-acp-editor-action");
    ["format-smiles", "format-mol", "load-text", "read-text", "props", "props-close"]
      .forEach((id) => assert(actions.some((n) => n.getAttribute("data-acp-editor-action") === id), id + " control exists"));
    assertEq(actions.length, 6, "drawing tools live in the Ketcher toolbar");
    const textarea = byAttr(root, "data-acp-editor-text", "true")[0];
    assert(textarea, "the SMILES/MOL text exchange box exists in the sidebar");
    assertEq(textarea.id, "acp-se-text");
    const ui = run.instance._ui();
    assertEq(ui.props.hidden, false);
    ui.propsToggle.click();
    assertEq(ui.props.hidden, true);
    assertEq(ui.propsToggle.getAttribute("aria-expanded"), "false");
    ui.propsToggle.click();
    assertEq(ui.props.hidden, false);
    run.instance.dispose();
  });

  /* ── document exchange ──────────────────────────────────────────────── */

  await test("structure-editor: getDocument exports SMILES/MOL text from Ketcher", async function () {
    const run = setup();
    await flush();
    const ui = run.instance._ui();
    ui.text.value = "CCN";
    const smiles = await run.instance.getDocument();
    assertEq(smiles.ok, true);
    assertEq(smiles.format, "smiles");
    assertEq(smiles.text, "CCO");
    const mol = await run.instance.getDocument("molfile");
    assertEq(mol.format, "molfile");
    assertEq(mol.text, "molfile-v2000");
    assertEq(ui.text.value, "CCN", "background export preserves the unsubmitted text");
    run.instance.dispose();
  });

  await test("structure-editor: setDocument loads SMILES/MOL and marks the document dirty", async function () {
    const run = setup();
    await flush();
    const loaded = await run.instance.setDocument("c1ccccc1", "smiles");
    assertEq(loaded.ok, true);
    assertEq(run.ketcher.calls.filter((c) => c[0] === "setMolecule")[0][1], "c1ccccc1");
    assertEq(run.instance.isDirty(), true);
    assertEq(run.instance._ui().root.getAttribute("data-acp-editor-dirty"), "true");
    assertEq(run.changes.length >= 1, true, "onChange tells the canvas about the dirty state");
    assertEq(run.changes[run.changes.length - 1].dirty, true);
    run.instance.dispose();
  });

  await test("structure-editor: XYZ is refused for the 2D paper (二维拓扑未感知), not sketched", async function () {
    const run = setup();
    await flush();
    const result = await run.instance.setDocument("3\nCCO\nC 0 0 0\nC 1.5 0 0\nO 2.5 0 0", "xyz");
    assertEq(result.ok, false);
    assertEq(result.code, "E_XYZ_NO_2D");
    assert(run.instance._status().includes("二维拓扑未感知"), "the contract sentence is shown: " + run.instance._status());
    assertEq(run.ketcher.calls.filter((c) => c[0] === "setMolecule").length, 0, "nothing was loaded");
    run.instance.dispose();
  });

  await test("structure-editor: a document queued while Ketcher loads is applied when ready", async function () {
    // A Ketcher double whose readiness only resolves when the test says so.
    let release;
    const ready = new Promise((resolve) => { release = resolve; });
    const api = makeKetcher();
    const run = setup({ ketcher: ready });
    const first = await run.instance.setDocument("CCN", "smiles");
    assertEq(first.ok, false);
    assertEq(first.code, "E_KETCHER_NOT_READY");
    assert(first.queued, "the document is queued, not dropped");
    release(api);
    await flush();
    assertEq(run.instance._state().phase, "ready");
    assertEq(api.calls.filter((c) => c[0] === "setMolecule").length >= 1, true, "the queued document was applied");
    run.instance.dispose();
  });

  /* ── capabilities are probed, never faked ───────────────────────────── */

  await test("structure-editor: missing zoom API returns an actionable error", async function () {
    const run = setup({ ketcher: makeKetcher({ zoom: false }) });
    await flush();
    assertEq(run.instance._state().capabilities.zoom, false);
    const result = run.instance.zoom("in");
    assertEq(result.ok, false);
    assertEq(result.code, "E_ZOOM_UNAVAILABLE");
    assert(run.instance._status().includes("未伪造"), "the copy says no fake zoom: " + run.instance._status());
    run.instance.dispose();
  });

  await test("structure-editor: missing getMolfile disables MOL export only", async function () {
    const run = setup({ ketcher: makeKetcher({ molfile: false }) });
    await flush();
    assertEq(run.instance._state().capabilities.getMolfile, false);
    assertEq(run.instance._ui().molTab.disabled, true);
    assertEq(run.instance._ui().smilesTab.disabled, false);
    const result = await run.instance.getDocument("molfile");
    assertEq(result.ok, false);
    assertEq(result.code, "E_KETCHER_API");
    run.instance.dispose();
  });

  await test("structure-editor: undo/redo/clear/zoom go to Ketcher and mark the document dirty", async function () {
    const run = setup();
    await flush();
    assertEq(run.instance.undo().ok, true);
    assertEq(run.instance.redo().ok, true);
    assertEq(run.instance.zoom("out").ok, true);
    assertEq(run.ketcher.calls.map((c) => c[0]).indexOf("undo") >= 0, true);
    assertEq(run.ketcher.calls.map((c) => c[0]).indexOf("redo") >= 0, true);
    assertEq(run.ketcher.calls.map((c) => c[0]).indexOf("zoom") >= 0, true);
    const cleared = run.instance.clear();
    assertEq(cleared.ok, true);
    assertEq(run.ketcher.calls.map((c) => c[0]).indexOf("clear") >= 0, true);
    assertEq(run.instance.isDirty(), true);
    run.instance.dispose();
  });

  await test("structure-editor: text exchange round-trips SMILES from the sidebar", async function () {
    const run = setup();
    await flush();
    const ui = run.instance._ui();
    ui.text.value = "CCO";
    const loadAction = byAttr(ui.root, "data-acp-editor-action", "load-text")[0];
    ui.root.fire("click", { target: loadAction });
    await flush();
    assertEq(run.ketcher.calls.filter((c) => c[0] === "setMolecule").pop()[1], "CCO");
    const readAction = byAttr(ui.root, "data-acp-editor-action", "read-text")[0];
    ui.root.fire("click", { target: readAction });
    await flush();
    assertEq(ui.text.value, "CCO");
    ui.text.value = "CCN";
    ui.root.fire("click", { target: ui.molTab });
    assertEq(ui.text.value, "CCN", "format selection preserves pasted text");
    ui.root.fire("click", { target: readAction });
    await flush();
    assertEq(ui.text.value, "molfile-v2000");
    run.instance.dispose();
  });

  await test("structure-editor: a failed Ketcher init is an honest unavailable state, not an empty canvas", async function () {
    const run = setup({ ketcher: Promise.reject(new Error("ketcher bundle missing")) });
    await flush();
    assertEq(run.instance._state().phase, "failed");
    assertEq(run.instance._state().error.code, "E_KETCHER_INIT");
    const notice = byAttr(run.instance._ui().root, "data-acp-editor-notice", "blocked")[0];
    assert(notice, "the paper shows the blocked notice");
    assert(text(notice).includes("ketcher bundle missing"), "the reason is shown: " + text(notice));
    const result = await run.instance.getDocument();
    assertEq(result.ok, false);
    assertEq(result.code, "E_KETCHER_NOT_READY");
    run.instance.dispose();
  });

  await test("structure-editor: dispose removes its DOM and is idempotent", async function () {
    const run = setup();
    await flush();
    run.instance.dispose();
    assertEq(run.host.children.length, 0);
    run.instance.dispose();
    assertEq(run.host.children.length, 0, "second dispose is a no-op");
  });

  /* ── scientific boundary / entry registration ───────────────────────── */

  await test("structure-editor: no chemistry toolkit and no browser-side valence/identity code", function () {
    const source = fs.readFileSync(path.join(ROOT, MODULE), "utf8");
    assert(!/rdkit|openbabel|obabel|indigo-ketcher/i.test(source), "no chemistry toolkit is called from the module");
    assert(!/formalCharge|calculateValence|aromaticity\s*=|octet/i.test(source), "no valence/identity computation");
    assert(!/fetch\(/.test(source), "no direct fetch");
    assert(source.includes("getSmiles") && source.includes("getMolfile") && source.includes("setMolecule"),
      "the exchange uses the documented Ketcher API only");
  });

  await test("structure-editor: the entry loads before research-canvas and ships its stylesheet", function () {
    const html = fs.readFileSync(path.join(ROOT, "next/index.html"), "utf8");
    const editor = html.indexOf("/js/modules/structure-editor/module.js");
    const canvas = html.indexOf("/js/modules/research-canvas/module.js");
    const importModule = html.indexOf("/js/modules/structure-import/module.js");
    assert(editor > 0 && canvas > 0 && importModule > 0, "all three scripts are in the entry");
    assert(editor > importModule, "structure-editor loads after the import module it delegates to");
    assert(canvas > editor, "the canvas loads after the editor it mounts");
    assert(html.includes("/css/modules/structure-editor.css"), "the entry loads the editor stylesheet");
    assert(!/cdn|unpkg|jsdelivr/i.test(html.split("<script")[0]), "no CDN stylesheet");
  });

  await test("structure-editor: the vendored Ketcher is local, fixed and licensed", function () {
    const vendor = path.join(ROOT, "js/vendor/ketcher");
    assert(fs.existsSync(path.join(vendor, "index.html")), "vendored index.html");
    assert(fs.existsSync(path.join(vendor, "LICENSE")), "vendored LICENSE");
    const index = fs.readFileSync(path.join(vendor, "index.html"), "utf8");
    assert(index.indexOf("./static/js/") >= 0 && index.indexOf("./static/css/") >= 0, "relative local assets only");
    assertEq(/https?:\/\/(?!github)/.test(index.replace(/https?:\/\/github\.com\/epam\/ketcher/g, "")), false,
      "the vendored entry references no remote runtime asset");
    const readme = fs.readFileSync(path.join(vendor, "README.md"), "utf8");
    assert(readme.includes("v3.21.0") && readme.includes("Apache-2.0"), "version + licence recorded");
    assert(readme.includes("sha256"), "the provenance hash is recorded");
  });
};
