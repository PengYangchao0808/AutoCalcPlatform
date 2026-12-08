/* ACP3 A-PR7 / UI-05a + P2 (2026-12-03) — research-canvas module test.
 *
 * Authority: ACP_NEXT_Molecule_Workspace_Implementation_20261203.md §4/§0 and
 * ACP_Frontend_DSH_Pluginization_Plan_20261102.md §13.16.5.
 *
 * Pinned:
 *   - the Canvas route hosts the REAL 2D editor (`structure-editor`) — it no
 *     longer hosts a page-sized import textarea;
 *   - the browser keeps only the edit document, its history, the layout and the
 *     dirty flag; chemistry is NEVER recomputed here;
 *   - 「解析研究内容」 → the editor exports SMILES/MOL text → POST /structures/parse
 *     → the structure-import module's single `importSource` mapping →
 *     POST /api/v2/chemistry/import through the existing facade; the returned IR,
 *     digest, index map, diagnostics and provenance are the display truth;
 *   - imports happen ONLY through the structure-import MODAL: preview first,
 *     confirm second; closing keeps the current object and draft; XYZ is refused
 *     for the 2D paper with 「二维拓扑未感知」 and routed to the 3D viewer;
 *   - no project → NO request at all (no placeholder project id, ever);
 *   - the import's charge/multiplicity come from the server IR, an unknown stays
 *     unknown, and the parse response's default 0/1 never appears;
 *   - "no bonds perceived" is never "no bonds": the dictionary sentence is reused;
 *   - 保存到项目 / 确认并进入网络 are DISABLED with the reason, no request is made,
 *     nothing navigates and the copy says the network was not updated;
 *   - semantic panel: 422 → the field locator from params.where, 409 → local
 *     edits kept + re-read prompt, unknown values may be kept as hypotheses;
 *   - closing the panel keeps the draft; dirty/flush is registered with the shell;
 *   - css: 540px / calc(100% - 24px) / 80% / ≥60px action area, auto-height rows.
 */
"use strict";

const fs = require("fs");
const path = require("path");

module.exports.register = async function (h) {
  const { test, assert, assertEq, loadScript, makeSandbox } = h;
  const ROOT = path.resolve(__dirname, "..", "..");
  const CANVAS = "js/modules/research-canvas/module.js";
  const EDITOR = "js/modules/structure-editor/module.js";
  const HOST = "js/modules/structure-import/module.js";
  const FACADE = "js/client/chemistry-preview-query.js";

  const flush = async (n = 24) => {
    for (let i = 0; i < n; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
  };

  /* ── DOM ─────────────────────────────────────────────────────────────── */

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
    const document = {
      createElement: makeEl,
      createElementNS(tag) { return makeEl(tag); },
      getElementById(id) { return all.find((n) => n.id === id || n.getAttribute("id") === id) || null; },
      addEventListener() {}, removeEventListener() {},
      documentElement: makeEl("html"),
      body: makeEl("body"),
    };
    return { document, all };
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

  function byAttr(root, attr, value) {
    return walk(root).filter((n) => n.getAttribute && (value === undefined
      ? n.getAttribute(attr) !== null
      : n.getAttribute(attr) === value));
  }

  /* ── server fixtures (frozen wire shapes) ────────────────────────────── */

  const HEX_A = "a".repeat(64);
  const HEX_B = "b".repeat(64);

  function importPayload(overrides) {
    return Object.assign({
      schema: "acp3.chemistry.import.v1",
      preview_only: true,
      project_id: "proj-a",
      ir: {
        kind: "molecular",
        payload: {
          schema_version: 1,
          revision: 3,
          source: {
            artifact_id: "asset-1",
            digest: "sha256:" + HEX_A,
            relative_path: "imports/asset-1.smi",
            index_map: [{ atom_uid: "a1", source_index: 0 }, { atom_uid: "a2", source_index: 1 }],
          },
          charge: { unknown_reason: "not_specified" },
          multiplicity: { unknown_reason: "not_specified" },
          atoms: [],
          bonds: [],
        },
      },
      ir_digest: "sha256:" + HEX_B,
      revision: 3,
      source: { kind: "smiles", digest: "sha256:" + HEX_A, relative_path: "imports/asset-1.smi" },
      diagnostics: [
        { code: "charge_unknown", severity: "warning", object_kind: "molecular", object_uid: "m-1", field_path: "ir.payload.charge", cause: "the source did not state it", action: "keep a hypothesis", retryable: false },
      ],
      warnings: ["bond_perception_skipped:source_format_not_perceived"],
      foundation: { available: false, reason: "source_format_not_perceived" },
    }, overrides || {});
  }

  function parseBody(overrides) {
    return Object.assign({
      ok: true,
      detected_format: "smiles",
      structures: [{ xyz: "3\nCCO\nC 0 0 0\nC 1.5 0 0\nO 2.5 0 0", formula: "C2H6O", atom_count: 3, molfile: null }],
    }, overrides || {});
  }

  /* ── harness ─────────────────────────────────────────────────────────── */

  function setup(options) {
    options = options || {};
    const dom = makeDom();
    const requests = [];
    const facadeCalls = [];
    const navCalls = [];
    const editorCalls = [];
    const sandbox = makeSandbox({
      document: dom.document,
      navigator: { clipboard: null },
      localStorage: {
        _s: {},
        getItem(k) { return Object.prototype.hasOwnProperty.call(this._s, k) ? this._s[k] : null; },
        setItem(k, v) { this._s[k] = String(v); },
        removeItem(k) { delete this._s[k]; },
      },
      CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = (init && init.detail) || {}; },
    });
    loadScript("js/shell/i18n.js", sandbox);
    const store = sandbox.localStorage;
    sandbox.ACPShell.env = {
      doc: () => dom.document,
      apiBase: () => "/api/v1",
      apiV2Base: () => "/api/v2",
      storage: {
        get(k) { return store.getItem(k); },
        set(k, v) { store.setItem(k, v); },
        remove(k) { store.removeItem(k); },
      },
    };
    const dirtyProviders = [];
    sandbox.ACPShell.researchNavigation = {
      registerDirtyProvider(provider) { dirtyProviders.push(provider); return () => {}; },
    };
    sandbox.ACPShell.commands = {
      switchSurface(id) { navCalls.push({ name: "switchSurface", id }); return { ok: true }; },
      openResearchObject(ref) { navCalls.push({ name: "openResearchObject", ref }); return { ok: true }; },
      returnToNetwork() { navCalls.push({ name: "returnToNetwork" }); return { ok: true }; },
      startResearch(ref) { navCalls.push({ name: "startResearch", ref }); return { ok: true }; },
      openStructure(ref) { navCalls.push({ name: "openStructure", ref }); return { ok: true }; },
    };
    loadScript(FACADE, sandbox);
    loadScript(HOST, sandbox);

    // The REAL editor module is loaded for its source pins; the instance is a
    // deterministic double so the canvas test controls the document/text.
    loadScript(EDITOR, sandbox);
    const realEditorEntry = sandbox.ACPNextModules["structure-editor"];
    const editorDoc = { format: "smiles", text: options.initialDocument || "" };
    const editorStub = {
      mounted: null,
      mount(host) { this.mounted = host; return { ok: true }; },
      updateContext(snapshot) { editorCalls.push({ name: "updateContext", snapshot }); },
      getDocument(format) {
        editorCalls.push({ name: "getDocument", format });
        return Promise.resolve({ ok: true, format: format === "molfile" ? "molfile" : editorDoc.format, text: editorDoc.text });
      },
      setDocument(text, format) {
        editorCalls.push({ name: "setDocument", text: String(text), format: format });
        editorDoc.text = String(text);
        editorDoc.format = format === "molfile" ? "molfile" : "smiles";
        return Promise.resolve({ ok: true, format: editorDoc.format, text: editorDoc.text });
      },
      isDirty() { return !!editorDoc.text; },
      undo() { editorCalls.push({ name: "undo" }); return { ok: true }; },
      clear() { editorCalls.push({ name: "clear" }); editorDoc.text = ""; return { ok: true }; },
      dispose() { editorCalls.push({ name: "dispose" }); },
      _doc: editorDoc,
    };
    let editorFactoryDeps = null;
    sandbox.ACPNextModules["structure-editor"] = {
      descriptor: realEditorEntry.descriptor,
      factory(deps) {
        editorFactoryDeps = deps;
        return editorStub;
      },
    };

    loadScript(CANVAS, sandbox);

    // The facade's only adapter: one POST, recorded verbatim.
    sandbox.ACPClient.chemistryPreview.init({
      v1: () => Promise.reject(new Error("v1 must not be used")),
      v2: (p, opts) => {
        facadeCalls.push({ path: p, options: opts, body: opts && opts.body ? JSON.parse(opts.body) : null });
        const next = options.importResult ? options.importResult(facadeCalls.length) : { status: 200, body: importPayload() };
        if (next && next.reject) return Promise.reject(next.reject);
        return Promise.resolve(next.body);
      },
    });

    const request = (p, opts) => {
      requests.push({ path: p, options: opts, body: opts && opts.body ? JSON.parse(opts.body) : null });
      const next = options.parseResult ? options.parseResult(p) : { body: parseBody() };
      if (next && next.reject) return Promise.reject(next.reject);
      return Promise.resolve(next.body);
    };

    const context = {
      projectId: options.projectId === undefined ? null : options.projectId,
      questionRef: options.questionRef || null,
      getSnapshot() {
        return { projectId: this.projectId, questionRef: this.questionRef, structureRef: null, taskRef: null };
      },
      subscribe() { return () => {}; },
    };

    const modalCalls = [];
    function importModal(opts) {
      const controller = {
        opts: opts,
        close(reason) { modalCalls.push({ name: "close", reason }); if (opts && opts.onClose) opts.onClose({ reason: reason || "cancel" }); },
        confirm(ref) { if (opts && opts.onConfirm) return opts.onConfirm(ref); return null; }
      };
      modalCalls.push({ name: "open", opts: opts });
      return controller;
    }

    const instance = sandbox.ACPNextModules["research-canvas"].factory({
      context,
      i18n: sandbox.ACPShell.i18n,
      request,
      commands: sandbox.ACPShell.commands,
      importModal: options.importModal === false ? undefined : importModal,
      ketcher: options.ketcher,
    });
    const host = dom.document.createElement("div");
    instance.mount(host);

    return {
      dom, sandbox, instance, host, requests, facadeCalls, navCalls, dirtyProviders, context,
      editorStub, editorDoc, editorCalls, modalCalls, importModal,
      get editorDeps() { return editorFactoryDeps; },
      i18n: sandbox.ACPShell.i18n,
      hostedEditor: () => walk(host).find((n) => n.className === "acp-se") || null,
      setEditorDoc(value, format) {
        editorDoc.text = String(value == null ? "" : value);
        editorDoc.format = format === "molfile" ? "molfile" : "smiles";
        return editorDoc.text;
      },
      syncDoc() { return instance._syncDocument({ kind: "test" }); },
      modalController() { const opens = modalCalls.filter((c) => c.name === "open"); return opens.length ? opens[opens.length - 1].opts : null; }
    };
  }

  /* ── tests ───────────────────────────────────────────────────────────── */

  await test("research-canvas: descriptor provides the canvas, edit and import seams", function () {
    const sandbox = makeSandbox({ document: { createElement: () => ({ setAttribute() {} }) } });
    sandbox.ACPNextModules = {};
    loadScript(CANVAS, sandbox);
    const entry = sandbox.ACPNextModules["research-canvas"];
    assert(entry, "registered into window.ACPNextModules");
    assertEq(entry.descriptor.id, "research-canvas");
    assertEq(entry.descriptor.interfaceVersion, 1);
    assertEq(entry.descriptor.version, "0.6.0");
    assertEq(entry.descriptor.provides.sort(), ["research.canvas", "structure.edit", "structure.import"]);
    assertEq(entry.descriptor.binds, [], "the canvas never binds a chemistry ref: the draft is local");
    assertEq(entry.descriptor.supportedInstancing, "single");
  });

  await test("research-canvas: mounts the real 2D editor and keeps only a local draft", async function () {
    const run = setup({ projectId: "proj-a" });
    assert(run.editorStub.mounted, "the structure-editor workspace is mounted inside the canvas");
    const hostRegion = byAttr(run.instance._ui().root, "data-i18n-aria", "next.canvas.hosted_label")[0];
    assert(hostRegion, "the canvas owns the editor host region");
    assertEq(run.requests.length, 0, "mounting makes no request");
    assertEq(run.dirtyProviders.length, 1, "the dirty/flush gate is registered with the shell");
    const provider = run.dirtyProviders[0];
    assertEq(provider.id, "research-canvas");
    assertEq(provider.decide(), "keep-draft", "a draft is kept by default, never silently discarded");
    assertEq(provider.dirty(), false, "no document yet → not dirty");
    // The editor is the document owner: a change marks the draft dirty and the
    // canvas snapshots the exchanged text.
    run.setEditorDoc("CCO");
    run.editorDeps.onChange({ dirty: true, format: "smiles", kind: "edit" });
    await run.syncDoc();
    await flush();
    assertEq(provider.dirty(), true, "editing marks the draft dirty");
    assertEq(run.instance._state().document, "CCO", "the edit document is mirrored as text");
    assertEq(run.instance._state().format, "smiles");
    const nodes = byAttr(run.instance._ui().root, "data-canvas-action");
    assert(nodes.some((n) => n.getAttribute("data-canvas-action") === "import"), "the canvas owns an import action");
    assert(nodes.some((n) => n.getAttribute("data-canvas-action") === "analyse"), "and an analyse action");
  });

  await test("research-canvas: disabled-by-protocol actions say so and never write or navigate", function () {
    const run = setup({ projectId: "proj-a" });
    const nodes = byAttr(run.instance._ui().root, "data-canvas-action");
    const save = nodes.filter((n) => n.getAttribute("data-canvas-action") === "save-project");
    const confirm = nodes.filter((n) => n.getAttribute("data-canvas-action") === "confirm-network");
    assert(save.length >= 1, "保存到项目 exists in the bar and the panel");
    assert(confirm.length >= 1, "确认并进入网络 exists in the bar and the panel");
    [...save, ...confirm].forEach((node) => {
      assertEq(node.disabled, true, "the action is disabled");
      assertEq(node.getAttribute("aria-disabled"), "true");
      assertEq(node.getAttribute("aria-describedby"), node.getAttribute("data-canvas-action") === "save-project"
        ? "acp-canvas-reason-save" : "acp-canvas-reason-confirm", "the reason is attached to the control");
    });
    const reasons = byAttr(run.instance._ui().root, "data-canvas-reason");
    assertEq(reasons.length, 2);
    const reasonText = reasons.map(text).join(" | ");
    assert(reasonText.includes("暂不支持将草稿加入网络"), "the reason explains the unavailable action: " + reasonText);
    assert(reasonText.includes("草稿尚未加入项目网络"), "the copy never claims the network was updated: " + reasonText);
    // Even a forced click changes nothing.
    save[0].fire("click");
    confirm[0].fire("click");
    assertEq(run.navCalls.length, 0, "no navigation is performed");
    assertEq(run.requests.length + run.facadeCalls.length, 0, "no request is made");
    const saved = run.instance._saveToProject();
    assertEq(saved.ok, false);
    assertEq(saved.networkUpdated, false);
    assertEq(saved.code, "E_PROTOCOL_NOT_DELIVERED");
    const confirmed = run.instance._confirmAndEnterNetwork();
    assertEq(confirmed.ok, false);
    assertEq(confirmed.navigated, false);
    assertEq(run.navCalls.length, 0);
  });

  await test("research-canvas: no project → the draft stays local and NOTHING is sent", async function () {
    const run = setup({ projectId: null });
    run.setEditorDoc("CCO");
    run.editorDeps.onChange({ dirty: true, format: "smiles", kind: "edit" });
    const result = await run.instance._analyse();
    await flush();
    assertEq(result.ok, false);
    assertEq(result.code, "E_PROJECT");
    assertEq(run.requests.length, 0, "the parse is not even attempted without a project");
    assertEq(run.facadeCalls.length, 0, "the import facade is never called without a project");
    const status = run.instance._status();
    assert(status.includes("未选择项目"), "the UI says what is missing: " + status);
    assert(status.includes("占位项目"), "and that a placeholder project is never sent: " + status);
    assertEq(run.instance._state().document, "CCO", "the draft is still there");
  });

  await test("research-canvas: editor text → parse → delegated kind mapping → import facade → authoritative result", async function () {
    const run = setup({ projectId: "proj-a" });
    run.setEditorDoc("CCO");
    run.editorDeps.onChange({ dirty: true, format: "smiles", kind: "edit" });
    const result = await run.instance._analyse();
    await flush();
    assertEq(result.ok, true, JSON.stringify(result));

    // 1. the parse seam is the same wire call structure-import uses
    assertEq(run.requests.length, 1);
    assertEq(run.requests[0].path, "/structures/parse");
    assertEq(run.requests[0].body, { content: "CCO", format: "auto", filename: "" });

    // 2. the import goes through the existing facade with the server-only facts
    assertEq(run.facadeCalls.length, 1);
    assertEq(run.facadeCalls[0].path, "/chemistry/import");
    assertEq(run.facadeCalls[0].body.project_id, "proj-a");
    assertEq(run.facadeCalls[0].body.source.kind, "smiles", "the closed kind mapping is the import module's");
    assertEq(run.facadeCalls[0].body.source.value, "CCO");
    assertEq(run.facadeCalls[0].body.source.relative_path, null);
    assertEq(run.facadeCalls[0].body.source.charge, null, "the parse default 0 is never forwarded");
    assertEq(run.facadeCalls[0].body.source.multiplicity, null, "the parse default 1 is never forwarded");
    assertEq(run.facadeCalls[0].body.format_hint, null);

    // 3. the returned IR / digest / index map / diagnostics are the display truth
    const state = run.instance._state();
    assertEq(state.phase, "ready");
    assertEq(state.result.kind, "molecular");
    assertEq(state.result.irDigest, "sha256:" + HEX_B);
    assertEq(state.result.sourceDigest, "sha256:" + HEX_A);
    assertEq(state.result.indexMap.length, 2);
    assertEq(state.result.diagnostics.length, 1);
    assertEq(state.result.charge.state, "unknown", "an unknown charge is not a fact");
    assertEq(state.result.multiplicity.state, "unknown");
  });

  await test("research-canvas: the semantic panel shows digest, index map, diagnostics and provenance", async function () {
    const run = setup({ projectId: "proj-a" });
    run.setEditorDoc("CCO");
    await run.instance._analyse();
    await flush();
    const panel = byAttr(run.instance._ui().root, "data-confirm-block");
    assert(panel.length >= 4, "facts / source / index map / diagnostics blocks are rendered");
    const panelText = text(run.instance._ui().panel);
    assert(panelText.includes("语义确认"), "the panel is titled");
    assert(panelText.includes(HEX_B.slice(0, 12)), "the short IR digest is shown");
    assert(panelText.includes(HEX_B), "the full digest stays available");
    assert(panelText.includes("a1"), "the source index map is shown");
    assert(panelText.includes("源索引 0"), "index entries keep their server values");
    assert(panelText.includes("charge_unknown"), "the server diagnostic code is shown");
    assert(panelText.includes("ir.payload.charge"), "the diagnostic field path is shown");
    assert(panelText.includes("来源：服务端 IR"), "charge/multiplicity carry their provenance");
    const unknowns = byAttr(run.instance._ui().root, "data-confirm-row-state");
    assertEq(unknowns.length, 2, "both unknown scalars are marked as such");
    assertEq(unknowns.map((n) => n.getAttribute("data-confirm-row-state")), ["unknown", "unknown"]);
    assert(panelText.includes("未知（not_specified）"), "an unknown is printed with its closed reason");
    assert(!panelText.includes("电荷 0") && !panelText.includes("多重度 1"), "the parse defaults never appear");
  });

  await test("research-canvas: the two bond sentences are the panels' own dictionary copy", async function () {
    const run = setup({ projectId: "proj-a" });
    run.setEditorDoc("CCO");
    await run.instance._analyse();
    await flush();
    const zh = run.i18n.DICT["zh-CN"];
    const expected = zh["next.ir.bonds.foundation_unavailable"].replace("{reason}", "source_format_not_perceived");
    const panelText = text(run.instance._ui().panel);
    assert(panelText.includes(expected), "the reused sentence is rendered verbatim: " + panelText.slice(0, 200));
    assert(panelText.includes("未感知到键") && panelText.includes("不代表该物种没有键"),
      "an empty bonds list is never read as 'no bonds'");
  });

  await test("research-canvas: closing the confirmation keeps the draft and its dirty flag", async function () {
    const run = setup({ projectId: "proj-a" });
    run.setEditorDoc("CCO");
    await run.instance._analyse();
    await flush();
    assertEq(run.instance._state().confirmOpen, true);
    const before = run.instance._state().document;
    const closed = run.instance._closeConfirm();
    assertEq(closed.ok, true);
    assertEq(closed.draftKept, true);
    assertEq(closed.dirty, true);
    assertEq(run.instance._state().document, before, "the document survives cancel/close");
    assertEq(run.instance._state().confirmOpen, false);
    assertEq(run.instance._state().result !== null, true, "the server answer is not thrown away either");
  });

  await test("research-canvas: 422 shows the field locator from params.where", async function () {
    const run = setup({
      projectId: "proj-a",
      importResult: () => ({
        reject: Object.assign(new Error("bad request"), {
          status: 422,
          body: { detail: { code: "input_invalid", message: "charge is out of range", params: { rule: "ir_charge_range", where: "ir.payload.charge" }, retryable: false } },
        }),
      }),
    });
    run.setEditorDoc("CCO");
    const result = await run.instance._analyse();
    await flush();
    assertEq(result.ok, false);
    assertEq(run.instance._state().phase, "failed");
    assertEq(run.instance._state().error.status, 422);
    const locator = byAttr(run.instance._ui().root, "data-confirm-field-locator");
    assertEq(locator.length, 1, "the field locator is shown");
    assertEq(locator[0].getAttribute("data-confirm-field-locator"), "ir.payload.charge");
    assert(text(locator[0]).includes("ir.payload.charge"));
    const panelText = text(run.instance._ui().panel);
    assert(panelText.includes("ir_charge_range"), "the rule is shown: " + panelText);
    assert(panelText.includes("字段定位"), "the locator is labelled");
    assertEq(run.instance._state().document, "CCO", "a rejected request never clears the draft");
    assertEq(run.instance._state().dirty, true, "and never marks it saved");
  });

  await test("research-canvas: 409 keeps the local edits and asks for a re-read", async function () {
    const run = setup({
      projectId: "proj-a",
      importResult: () => ({
        reject: Object.assign(new Error("conflict"), {
          status: 409,
          body: { detail: { code: "revision_conflict", message: "the object changed", params: { rule: "cas", where: "object.revision" }, retryable: true } },
        }),
      }),
    });
    run.setEditorDoc("CCO");
    await run.instance._analyse();
    await flush();
    const state = run.instance._state();
    assertEq(state.phase, "conflict");
    assertEq(state.error.status, 409);
    assertEq(state.document, "CCO", "local edits are kept");
    assertEq(state.dirty, true, "the draft is still dirty, not silently cleaned");
    const panelText = text(run.instance._ui().panel);
    assert(panelText.includes("409"), "the conflict is stated: " + panelText);
    assert(panelText.includes("本地修改已保留"), "the local edits are explicitly kept");
    assert(panelText.includes("重新读取"), "the user is asked to re-read");
    const reload = byAttr(run.instance._ui().root, "data-confirm-action", "reload");
    assertEq(reload.length, 1, "a re-read control is offered");
    assertEq(run.requests.length, 1, "the re-read is an explicit action, not an automatic retry");
  });

  await test("research-canvas: unknown values may be kept as hypotheses, competitors coexist", async function () {
    const run = setup({ projectId: "proj-a" });
    run.setEditorDoc("CCO");
    await run.instance._analyse();
    await flush();
    assertEq(run.instance._state().hypotheses.charge.length, 0);
    const first = run.instance._addHypothesis("charge", "+1");
    const second = run.instance._addHypothesis("charge", "-1");
    assertEq(first.ok, true);
    assertEq(second.count, 2, "two competing values are both kept");
    const list = run.instance._state().hypotheses.charge;
    assertEq(list.length, 2);
    assertEq(list.map((entry) => entry.value), ["+1", "-1"]);
    assertEq(list.every((entry) => entry.confirmed === false), true, "a hypothesis is never a confirmation");
    const blocked = run.instance._blockedComputations().map((entry) => entry.role);
    assertEq(blocked.sort(), ["charge", "multiplicity"], "the unknown fields block their dependants");
    assertEq(blocked.indexOf("mechanism"), -1, "a mechanism hypothesis blocks nothing here");
    run.instance._addHypothesis("mechanism", "协同");
    run.instance._addHypothesis("mechanism", "分步");
    assertEq(run.instance._state().hypotheses.mechanism.length, 2, "both mechanism hypotheses survive");
    const chips = byAttr(run.instance._ui().root, "data-hypothesis-id");
    assertEq(chips.length, 4, "each hypothesis is its own record");
    assertEq(chips.filter((n) => n.getAttribute("data-hypothesis-confirmed") === "true").length, 0, "none is marked confirmed");
    assertEq(run.instance._removeHypothesis("mechanism", run.instance._state().hypotheses.mechanism[0].id).ok, true);
    assertEq(run.instance._state().hypotheses.mechanism.length, 1);
    const note = text(run.instance._ui().panel);
    assert(note.includes("不替你二选一"), "the panel states it will not arbitrate: " + note.slice(0, 120));
  });

  await test("research-canvas: the import modal is the only import entry; confirm loads SMILES into the editor", async function () {
    const run = setup({ projectId: "proj-a" });
    const opened = run.instance._openImportModal();
    assertEq(opened.ok, true, "the modal opens through the structure-import module");
    const opts = run.modalController();
    assert(opts && typeof opts.onConfirm === "function", "the modal hands a candidate back; it never writes itself");
    const confirmed = await run.instance._onModalConfirm({
      content: "CCO", format: "smiles", filename: "draft.smi",
      asset: { xyz: "3\nCCO\nC 0 0 0\nC 1.5 0 0\nO 2.5 0 0", molfile: null },
    });
    assertEq(confirmed.ok, true);
    const setCalls = run.editorCalls.filter((c) => c.name === "setDocument");
    assertEq(setCalls.length, 1);
    assertEq(setCalls[0].text, "CCO");
    assertEq(setCalls[0].format, "smiles");
    assertEq(run.instance._state().format, "smiles");
    assertEq(run.requests.length + run.facadeCalls.length, 0, "loading into the editor sends nothing");
  });

  await test("research-canvas: an XYZ import is refused for the 2D paper and routed to the 3D viewer", async function () {
    const run = setup({ projectId: "proj-a" });
    const result = await run.instance._onModalConfirm({
      content: "3\nCCO\nC 0 0 0\nC 1.5 0 0\nO 2.5 0 0", format: "xyz", filename: "geom.xyz",
      asset: { xyz: "3\nCCO\nC 0 0 0\nC 1.5 0 0\nO 2.5 0 0", molfile: null },
    });
    assertEq(result.ok, false);
    assertEq(result.code, "E_XYZ_NO_2D");
    assert(run.instance._status().includes("二维拓扑未感知"), "the contract sentence is shown: " + run.instance._status());
    assertEq(run.editorCalls.filter((c) => c.name === "setDocument").length, 0, "XYZ is never sketched into the 2D editor");
    const opened = run.navCalls.filter((c) => c.name === "openStructure");
    assertEq(opened.length, 1, "the geometry is offered to the unique 3D viewer");
    assertEq(opened[0].ref.kind, "inline-xyz");
  });

  await test("research-canvas: closing the import modal keeps the current object and draft", async function () {
    const run = setup({ projectId: "proj-a" });
    run.setEditorDoc("CCN");
    await run.syncDoc();
    await flush();
    const before = run.instance._state().document;
    run.instance._openImportModal();
    const opts = run.modalController();
    opts.onClose({ reason: "escape" });
    assertEq(run.instance._state().document, before, "the draft is untouched");
    assertEq(run.editorCalls.filter((c) => c.name === "setDocument").length, 0, "nothing was replaced");
    assert(run.instance._status().includes("当前对象与草稿都保留"), "the UI says the object/draft were kept");
  });

  await test("research-canvas: save/export use the editor export and stay local", async function () {
    const run = setup({ projectId: null });
    run.setEditorDoc("CCO");
    const saved = await run.instance._saveLocalDraft();
    assertEq(saved.ok, true);
    assertEq(saved.draftOnly, true);
    assertEq(saved.networkUpdated, false);
    const stored = run.sandbox.localStorage.getItem("acp-next-canvas-draft-v1");
    assert(stored && JSON.parse(stored).text === "CCO", "the draft is stored locally as text");
    assertEq(run.instance._state().dirty, false, "saving marks the draft clean");
    const exported = await run.instance._exportDraft();
    assertEq(exported.draftOnly, true);
    assertEq(run.requests.length + run.facadeCalls.length, 0, "save/export never touch the server");
  });

  await test("research-canvas: mapping and IR scalar reading are delegated, not duplicated", function () {
    const source = fs.readFileSync(path.join(ROOT, CANVAS), "utf8");
    assert(source.includes("bridge.importSource") || source.includes("api.importSource"),
      "the closed kind mapping is the import module's");
    assert(source.includes("bridge.readIrFact") || source.includes("api.readIrFact"),
      "the integer-or-unknown reader is the import module's");
    assert(source.includes("bridge.shortDigest") || source.includes("api.shortDigest"),
      "the digest shortening is the import module's");
    assertEq(/kind = "molfile"|kind === "smiles"|"molfile":\s*"/.test(source), false, "no second closed-kind table");
    const run = setup({ projectId: "proj-a" });
    const bridge = run.sandbox.ACPNextModules["structure-import"].api;
    assertEq(bridge.importSource({ molfile: "mol\n" }, "mol\n", "mol").kind, "molfile");
    assertEq(bridge.importSource({ molfile: null }, "3\nH2O\nO 0 0 0\nH 1 0 0\nH 0 1 0", "xyz").kind, "xyz");
    assertEq(bridge.importSource({ molfile: null }, "CCO", "smi").kind, "smiles");
    const log = bridge.importSource({ molfile: null }, "some log text", "log");
    assertEq(log.ok, false);
    assertEq(log.reason, "format");
    assertEq(bridge.importSource({ molfile: null }, "   ", "xyz").reason, "input");
    assertEq(run.instance._importSource({ molfile: "mol\n" }, "mol\n", "mol").kind, "molfile", "the canvas delegates");
  });

  await test("research-canvas: declares no chemistry toolkit, no valence code and no job submission", function () {
    const raw = fs.readFileSync(path.join(ROOT, CANVAS), "utf8");
    assertEq(/"supported"|"refuted"/.test(raw), false, "no science verdict literal");
    assert(!/rdkit|openbabel|obabel|indigo/i.test(raw), "no chemistry toolkit");
    // Comments may NAME the boundary ("browser never recomputes valence"); the
    // pin is about CODE, so scan the executable text only.
    const source = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert(!/valence|bondOrder|formalCharge|octet/i.test(source), "no valence/identity code");
    assert(!/fetch\(/.test(source), "no direct fetch");
    assert(!/jobCommands|submitJob/.test(source), "nothing is submitted");
    assert(!/"project-placeholder"|"placeholder"/.test(source), "no placeholder project id");
    assert(source.includes("/structures/parse"), "the parse seam is the shipped one");
    assert(source.includes("chemistryPreview"), "the IR comes from the existing facade");
    assert(source.includes("structure-editor"), "the real 2D editor is the hosted workspace");
  });

  await test("research-canvas: a project switch drops the old answer instead of showing stale science", async function () {
    const run = setup({ projectId: "proj-a" });
    run.setEditorDoc("CCO");
    await run.instance._analyse();
    await flush();
    assert(run.instance._state().result, "a result exists for proj-a");
    run.instance.updateContext({ projectId: "proj-b", questionRef: null });
    assertEq(run.instance._state().result, null, "the other project's IR is dropped");
    assertEq(run.instance._state().phase, "idle");
    assertEq(run.instance._state().document, "CCO", "the local draft is not touched by a project switch");
  });

  await test("research-canvas: the seeded Guide question is displayed as a question only", function () {
    const run = setup({ projectId: null, questionRef: { kind: "question", text: "比较候选机理路径", path: null, mechanism: null, steps: [] } });
    const line = walk(run.instance._ui().root).find((n) => n.className === "acp-canvas-question");
    assert(line, "the seeded question has its own line");
    assertEq(line.hidden, false);
    assert(line.textContent.includes("比较候选机理路径"));
    assert(line.textContent.includes("没有选择路径"), "the line states that nothing was decided: " + line.textContent);
  });

  await test("research-canvas: css — 540px panel, 80% height, scrollable body, ≥60px actions", function () {
    const css = fs.readFileSync(path.join(ROOT, "css/modules/research-canvas.css"), "utf8");
    const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
    assert(/width:\s*min\(540px,\s*calc\(100%\s*-\s*24px\)\)/.test(bare), "target width 540px, never wider than container − 24px");
    assert(/max-height:\s*80%/.test(bare), "at most 80% of the container");
    assert(/min-height:\s*60px/.test(bare), "the action area keeps 60px");
    assert(/grid-template-rows:\s*auto\s+minmax\(0,\s*1fr\)\s+auto/.test(bare), "summary / scrollable body / actions");
    const bodyRule = /\.acp-canvas-confirm-body\s*\{([^}]*)\}/.exec(bare);
    assert(bodyRule, "the diagnostics region has a rule");
    assert(/overflow:\s*auto/.test(bodyRule[1]) && /min-height:\s*0/.test(bodyRule[1]), "it is the scrollable region");
    assertEq(/\.acp-canvas-confirm-row\s*\{[^}]*height:\s*56px/.test(bare), false, "rows are auto-height, never a truncating 56px");
    assert(/\.acp-canvas-confirm-row\s*\{[^}]*min-height:\s*0/.test(bare), "rows explicitly have no fixed height");
    assert(css.indexOf("var(--next-") !== -1);
    assert(/z-index:\s*var\(--next-z-confirm\)/.test(bare), "the confirm layer uses its role");
    assert(/@media \(max-width:\s*720px\)/.test(css), "the narrow bucket restructures");
    assert(/@media \(prefers-reduced-motion:\s*reduce\)/.test(css), "reduced motion is honoured");
    assert(!/:root/.test(bare), "no :root palette");
    const wide = (bare.match(/(?:^|[;{])\s*(?:width|min-width)\s*:\s*(\d+)px/g) || [])
      .map((line) => Number(/(\d+)px/.exec(line)[1]))
      .filter((px) => px > 390);
    assertEq(wide, [], "no fixed width above the 390px narrow viewport");
  });

  await test("research-canvas: the entry loads the canvas after the editor it mounts", function () {
    const html = fs.readFileSync(path.join(ROOT, "next/index.html"), "utf8");
    const host = html.indexOf("/js/modules/structure-import/module.js");
    const editor = html.indexOf("/js/modules/structure-editor/module.js");
    const canvas = html.indexOf("/js/modules/research-canvas/module.js");
    assert(host > 0 && editor > 0 && canvas > 0, "all three scripts are in the entry");
    assert(editor > host, "the editor loads after the import module it delegates to");
    assert(canvas > editor, "the canvas loads after the editor it hosts");
    assert(html.includes("/css/modules/research-canvas.css"), "the entry loads its stylesheet");
    const recipes = fs.readFileSync(path.join(ROOT, "js/shell/recipes.js"), "utf8");
    assert(/drawing: recipe\("drawing",\s*\[\{\s*instanceId:\s*"research-canvas",\s*moduleId:\s*"research-canvas"/.test(recipes),
      "the drawing route renders the canvas shell (it mounts structure-editor internally)");
  });
};
