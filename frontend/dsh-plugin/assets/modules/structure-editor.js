/* file: js/modules/structure-editor/module.js */
/*
 * ACP3 A-PR7 / UI-05a (P2) — structure-editor: the REAL 2D drawing workspace.
 *
 * What this module is
 *   A classic-script ACP chemistry module that owns the 2D EDIT surface. It
 *   embeds the vendored, fixed Ketcher build (`frontend/js/vendor/ketcher/`,
 *   v3.21.0, Apache-2.0, local files only — no CDN) inside the research canvas.
 *   Ketcher is the editor: atoms, bonds, rings/templates, charges, stereo,
 *   selection, its own undo/redo and zoom, and SMILES/MOL exchange. ACP owns the
 *   frame around it: the themed paper, the text exchange sidebar and the
 *   local document state.
 *
 * Scientific boundary (frozen, do not "improve"):
 *   - this file NEVER computes valence, aromaticity, formal charge, molecular
 *     identity, formulas or conservation. Ketcher/Indigo may show its own
 *     valence warnings; ACP displays them as the editor's product and never
 *     re-derives them;
 *   - the edit document exchanged with the canvas is plain SMILES/MOL TEXT.
 *     `getDocument()` asks Ketcher for the current text; `setDocument()` hands
 *     text back. The canvas submits that text to
 *     `POST /api/v2/chemistry/import` (via the existing facade) and displays the
 *     server's Chemical IR — no browser-side identity;
 *   - an XYZ document carries atoms only. It is NOT converted into a 2D sketch
 *     here; the consuming surfaces say 「二维拓扑未感知」 instead of guessing
 *     bonds from distances. `setDocument()` therefore refuses xyz with an
 *     explicit reason.
 *
 * Ketcher integration (evidence: vendor/ketcher/README.md)
 *   The official standalone build exposes `window.ketcher` inside the iframe
 *   (`onInit: n => globalThis.window.ketcher = n`) with the documented
 *   `getSmiles() / getMolfile() / setMolecule() / addFragment()` API and an
 *   `editor` object. Everything is feature-detected: a missing capability
 *   disables its control with a reason instead of faking it. A load failure or
 *   a timeout renders an honest unavailable state; the text exchange keeps
 *   working only as text (never presented as drawing).
 *
 * Testability
 *   `factory(deps)` accepts `deps.ketcher` (an object, a promise or a factory)
 *   so the module tests run with a deterministic stub in a Node vm sandbox; the
 *   iframe path is the production default. The frame URL is resolved once from
 *   `deps.iframeUrl`, then `window.ACP_ENV.assetBase` (injected by the DSH
 *   adapter, where the plugin serves vendor/ketcher/**), then `deps.ketcherBase`.
 *   No global is required beyond `window.ACPNextModules`.
 */
(function () {
  "use strict";

  window.ACPNextModules = window.ACPNextModules || {};

  var MODULE_ID = "structure-editor";
  var KETCHER_VERSION = "3.21.0";
  var DEFAULT_FRAME_URL = "/js/vendor/ketcher/index.html";
  /* Path of the Ketcher SPA entry when it is published under a host asset base
   * (the DSH plugin build copies js/vendor/ketcher/** to <assetBase>/vendor/ketcher/**). */
  var FRAME_PATH_UNDER_BASE = "/vendor/ketcher/index.html";
  var READY_TIMEOUT_MS = 45000;
  var READY_POLL_MS = 200;
  var UNDO_LIMIT = 40;
  var THEME_STYLE_ID = "acp-ketcher-theme";
  var MACRO_BREAKPOINT = 780;

  // Ketcher 3.21 mounts a separate polymer editor with its own toolbars and library.
  var MACRO_THEME_CSS = `
@scope (.Ketcher-polymer-editor-root) {
  :scope {
    --macro-control: color-mix(in srgb, var(--acp-surface), var(--acp-ink) 5%);
    --macro-active: color-mix(in srgb, var(--acp-surface), var(--acp-accent) 18%);
    --macro-hover: color-mix(in srgb, var(--acp-surface), var(--acp-accent) 9%);
    background: var(--acp-paper) !important;
    color: var(--acp-ink) !important;
  }

  :scope > div {
    background: var(--acp-paper) !important;
    padding: 10px;
  }

  :scope > div > div:first-child {
    flex: 1 1 0;
    min-width: 0;
    padding-inline-end: 0;
    justify-content: flex-start;
  }

  :scope > div > div:first-child > div:nth-child(2) {
    flex: 1 1 0;
    min-height: 0;
    background: var(--acp-paper) !important;
  }

  :scope > div:not(:has([data-testid="show-monomer-library"])) > div:has([data-testid="monomer-library"]) {
    margin-inline-start: 10px;
  }

  [data-testid="top-toolbar"],
  [data-testid="left-toolbar"],
  [data-testid="monomer-library"] {
    border: 1px solid var(--acp-border);
    border-radius: 8px;
    background: var(--acp-surface) !important;
    color: var(--acp-ink);
    box-shadow: none;
  }

  [data-testid="top-toolbar"] {
    height: auto;
    min-height: 38px;
    min-width: 0;
    margin-bottom: 8px;
    padding: 2px 4px;
    overflow: visible;
  }

  [data-testid="top-toolbar"] > div {
    width: 100%;
    min-width: 0;
    flex-wrap: wrap;
    gap: 2px 8px;
  }

  [data-testid="top-toolbar"] > div > div,
  :is([data-testid="top-toolbar"], [data-testid="left-toolbar"]) div:has(> button[data-testid]),
  [data-testid="left-toolbar"] div:has(> [data-testid$="drop-down-button"]) {
    background: transparent !important;
  }

  [data-testid="top-toolbar"] > div > div {
    min-width: 0;
    flex-wrap: wrap;
  }

  :is([data-testid="top-toolbar"], [data-testid="left-toolbar"]) :is(hr, [role="separator"]) {
    border-color: var(--acp-border);
  }

  :is([data-testid="top-toolbar"], [data-testid="left-toolbar"]) button {
    color: var(--acp-ink) !important;
  }

  :is([data-testid="top-toolbar"], [data-testid="left-toolbar"]) button:hover:not(:disabled),
  [data-testid="monomer-library"] button:hover:not(:disabled) {
    background-color: var(--macro-hover) !important;
  }

  :is([data-testid="top-toolbar"], [data-testid="left-toolbar"]) button:is(.active, .MuiButton-contained),
  [data-testid="monomer-library"] [role="tab"][aria-selected="true"] {
    background: var(--macro-active) !important;
    color: var(--acp-accent) !important;
  }

  [data-testid="top-toolbar"] .MuiButtonGroup-root button {
    border-color: var(--acp-border);
  }

  [data-testid="left-toolbar"] button.active { border-color: var(--acp-accent); }

  :is([data-testid="top-toolbar"], [data-testid="left-toolbar"], [data-testid="monomer-library"])
    :is(svg, svg *):is([fill="#333" i], [fill="#333333" i], [fill="#231f20" i]) {
    fill: currentColor !important;
  }

  :is([data-testid="top-toolbar"], [data-testid="left-toolbar"], [data-testid="monomer-library"])
    svg :is([stroke="#333" i], [stroke="#333333" i], [stroke="#231f20" i]) {
    stroke: currentColor !important;
  }

  [data-testid="monomer-library"] {
    height: 100%;
    max-width: 100%;
    min-height: 0;
  }

  [data-testid="monomer-library"] :has(> [data-testid="monomer-library-input"]) {
    min-height: 28px;
    border: 1px solid var(--acp-border);
    background: var(--macro-control);
    color: var(--acp-muted);
  }

  :scope [data-testid="monomer-library"] input[data-testid="monomer-library-input"] {
    background: transparent !important;
    color: var(--acp-ink) !important;
  }

  [data-testid="monomer-library-input"]::placeholder { color: var(--acp-muted); opacity: 1; }

  [data-testid="monomer-library"] [role="tab"] {
    background: transparent !important;
    color: var(--acp-muted);
    border-color: var(--acp-border);
  }

  [data-testid="monomer-library"] [role="tablist"] { border-bottom: 1px solid var(--acp-border); }

  [data-testid="monomer-library"] [class*="TabPanel-module_tabPanelDiv"],
  [data-testid="monomer-library"] .first-tab,
  [data-testid="monomer-library"] .first-tab > div,
  [data-testid="monomer-library"] .rna-tab--selected::after,
  [data-testid="monomer-library"] [data-testid="rna-editor-expanded"],
  [data-testid="monomer-library"] [class*="Accordion-module_accordionDetails"] {
    background: var(--acp-surface) !important;
  }

  [data-testid="monomer-library"] :has(> [data-testid^="summary-"]),
  [data-testid="monomer-library"] [data-testid^="summary-"],
  [data-testid="monomer-library"] [data-testid^="rna-builder-slot--"],
  [data-testid="monomer-library"] button:not([role="tab"]) {
    background: var(--macro-control);
    color: var(--acp-ink);
    border-color: var(--acp-border);
    box-shadow: none;
  }

  [data-testid="monomer-library"] [data-testid^="summary-"]:hover {
    background: var(--macro-hover);
  }

  [data-testid="monomer-library"] :is([data-rna-preset-item-name], div[data-testid]:has(> .star)) {
    background: var(--macro-control);
    color: var(--acp-ink);
    border: 1px solid var(--acp-border);
    border-radius: 6px;
    box-shadow: none;
    font-size: 11px;
  }

  [data-testid="monomer-library"] :is([data-rna-preset-item-name], div[data-testid]:has(> .star))::after {
    height: 3px;
  }

  [data-testid="monomer-library"] :is([data-rna-preset-item-name], div[data-testid]:has(> .star)):hover {
    outline-color: var(--acp-accent);
  }

  [data-testid="NewSequencePlusButtonIcon"],
  [data-testid="show-monomer-library"] {
    border: 1px solid var(--acp-border);
    border-radius: 6px;
    background: var(--macro-control) !important;
    color: var(--acp-accent) !important;
    box-shadow: none;
  }

  [data-testid="ruler-input"] { border-color: var(--acp-border); }

  @media (width > ${MACRO_BREAKPOINT}px) {
    :scope > div:has([data-testid="show-monomer-library"]) [data-testid="top-toolbar"] {
      width: calc(100% - 116px);
    }
  }

  @media (max-width: ${MACRO_BREAKPOINT}px) {
    :scope > div {
      padding: 48px 6px 6px;
    }

    :scope > div:not(:has([data-testid="show-monomer-library"])) > div:has([data-testid="monomer-library"]) {
      position: absolute;
      inset: 6px 6px 6px auto;
      width: min(266px, calc(100% - 12px));
      margin: 0;
      z-index: 12;
    }

    [data-testid="show-monomer-library"] { top: 6px; right: 6px; pointer-events: auto; }

    [data-testid="top-toolbar"] { width: 100%; }

    [data-testid="monomer-library"] {
      width: 100%;
      box-shadow: -10px 0 26px color-mix(in srgb, var(--acp-paper), black 25%);
    }
  }
}
`;

  var DESCRIPTOR = {
    id: MODULE_ID,
    interfaceVersion: 1,
    version: "0.1.0",
    provides: ["structure.edit"],
    binds: [],
    hosts: ["acp-web"],
    supportedInstancing: "single",
    error: { titleKey: "next.editor.errorTitle", messageKey: "next.editor.errorMessage" }
  };

  // Fallback copy for this module's keys (i18n.js is owned by the shell round;
  // these literals keep an isolated panel readable until the keys land).
  var ZH = {
    "next.editor.action.undo": "撤销",
    "next.editor.action.redo": "重做",
    "next.editor.action.clear": "清空",
    "next.editor.action.zoom_in": "放大",
    "next.editor.action.zoom_out": "缩小",
    "next.editor.action.load_text": "载入画布",
    "next.editor.action.read_text": "从画布读取",
    "next.editor.state.loading": "正在加载本地 Ketcher 编辑器…",
    "next.editor.state.ready": "编辑器就绪",
    "next.editor.state.unavailable": "Ketcher 编辑器未能加载",
    "next.editor.state.failed": "Ketcher 编辑器报告错误",
    "next.editor.state.loaded": "已载入文本到画布",
    "next.editor.state.cleared": "画布已清空",
    "next.editor.state.zoomed": "已请求缩放：{direction}",
    "next.editor.state.zoom_unavailable": "缩放由 Ketcher 自带工具栏提供：当前构建没有暴露 zoom 接口，未伪造缩放。",
    "next.editor.state.no_capability": "{label} 不可用：当前 Ketcher 构建没有暴露该接口。",
    "next.editor.state.not_ready": "编辑器尚未就绪，操作未执行。",
    "next.editor.state.no_text": "文本框为空：先粘贴 SMILES 或 MOL 文本。",
    "next.editor.state.text_refused": "未载入：{reason}",
    "next.editor.state.xyz_refused": "XYZ 只有原子坐标：二维拓扑未感知，不能载入 2D 画布。请改用 3D 视图查看该几何，或提供 SMILES / MOL。",
    "next.editor.state.kind_refused": "不支持的文档类型：{format}。二维编辑只交换 SMILES / MOL。",
    "next.editor.state.read": "已读取 {format}",
    "next.editor.props.title": "文本交换",
    "next.editor.props.format": "读取格式",
    "next.editor.props.exchange": "SMILES / MOL 文本",
    "next.editor.props.placeholder": "输入 SMILES 或 MOL 文本…",
    "next.editor.props.collapse": "收起文本交换面板",
    "next.editor.props.expand": "文本交换",
    "next.editor.frame.title": "Ketcher 二维分子编辑器",
    "next.editor.frame.loading": "正在加载分子编辑器…",
    "next.editor.frame.blocked": "本地 Ketcher 资源不可用：{reason}。二维绘制不可用；下方文本仍可作为纯文本交换，但不声称能绘图。",
    "next.editor.errorTitle": "二维绘制工作区不可用",
    "next.editor.errorMessage": "结构编辑器加载失败；请查看控制台。"
  };

  function create(deps) {
    deps = deps || {};
    var disposed = false;
    var root = null;
    var ui = null;

    /*
     * iframe URL resolution (read ONCE per instance; dispose touches no host
     * state). Priority:
     *   1. deps.iframeUrl          — explicit seam for tests / alternate builds;
     *   2. window.ACP_ENV.assetBase — the DSH adapter injects the plugin asset
     *      route (e.g. "/acp"); build.mjs publishes the Ketcher tree there;
     *   3. deps.ketcherBase        — host-provided base without ACP_ENV;
     *   4. DEFAULT_FRAME_URL       — classic same-origin /js/vendor/ketcher.
     * Ketcher's own ./static/** URLs are relative, so only its entry needs a base.
     */
    function hostedAssetBase() {
      var env = null;
      try { env = window.ACP_ENV; } catch (error) { env = null; }
      if (env && typeof env === "object" && typeof env.assetBase === "string" && env.assetBase.replace(/\s+/g, "")) {
        return env.assetBase;
      }
      if (typeof deps.ketcherBase === "string" && deps.ketcherBase.replace(/\s+/g, "")) {
        return deps.ketcherBase;
      }
      return "";
    }

    function resolveFrameUrl() {
      if (typeof deps.iframeUrl === "string" && deps.iframeUrl) return deps.iframeUrl;
      var base = hostedAssetBase().replace(/^\s+|\s+$/g, "");
      if (!base) return DEFAULT_FRAME_URL;
      /* Exactly one slash between the host base and the editor path. */
      var trimmed = base.replace(/\/+$/, "");
      return (trimmed === "" ? "" : trimmed) + FRAME_PATH_UNDER_BASE;
    }

    var frameUrl = resolveFrameUrl();
    var readyTimer = null;
    var pendingDocument = null;
    var frameBound = false;
    var themeBound = false;
    var themeObserver = null;
    var themeListener = null;
    var sizeObserver = null;
    var macroObserver = null;
    var macroWrapper = null;
    var macroNarrow = false;
    var compact = false;
    var propsOpen = true;
    var applyingDocument = false;
    var editorChangeSubscribed = false;

    /*
     * Browser state ONLY: the editor phase, the dirty flag, the exchanged
     * document's format and the capability map Ketcher actually exposed.
     */
    var state = {
      phase: "loading",       // loading | ready | unavailable | failed
      dirty: false,
      format: "smiles",
      exchangeFormat: "smiles",
      filename: "",
      status: "",
      statusIsError: false,
      error: null,            // {code, message}
      ketcher: null,
      capabilities: {},
      history: [],            // local text snapshots (document exchange only)
      token: 0
    };

    /* ── environment helpers ────────────────────────────────────────────── */

    function doc() {
      if (window.ACPShell && window.ACPShell.env && ACPShell.env.doc) return ACPShell.env.doc();
      return window.document;
    }

    function fill(template, vars) {
      var out = String(template == null ? "" : template);
      if (!vars) return out;
      Object.keys(vars).forEach(function (name) {
        out = out.split("{" + name + "}").join(String(vars[name]));
      });
      return out;
    }

    function t(key, vars) {
      var shell = window.ACPShell && window.ACPShell.i18n;
      var value = null;
      if (shell && typeof shell.t === "function") {
        var found = shell.t(key);
        if (found && found !== key) value = found;
      }
      if (value == null && Object.prototype.hasOwnProperty.call(ZH, key)) value = ZH[key];
      if (value == null) value = key;
      return fill(value, vars);
    }

    function el(tag, cls, text) {
      var node = doc().createElement(tag);
      if (cls) node.className = cls;
      if (text != null) node.textContent = text;
      return node;
    }

    function i18nNode(tag, cls, key, vars) {
      var node = el(tag, cls, t(key, vars));
      node.setAttribute("data-i18n", key);
      return node;
    }

    function setStatus(text, isError) {
      state.status = text == null ? "" : String(text);
      state.statusIsError = !!isError;
      if (ui && ui.status) {
        var quietReady = !state.statusIsError && state.status === t("next.editor.state.ready");
        var visibleText = quietReady ? "" : state.status;
        ui.status.textContent = visibleText;
        ui.status.hidden = !visibleText;
        ui.status.className = "acp-se-status" + (isError ? " is-error" : "");
      }
      return state.status;
    }

    function currentTheme() {
      var d = doc();
      var html = d && d.documentElement;
      if (html && typeof html.getAttribute === "function" && html.getAttribute("data-theme") === "light") {
        return "light";
      }
      return "dark";
    }

    function ketcherThemeCss(theme) {
      var chrome = [
        "html, body, #root, .Ketcher-root, [class*='App-module_app'],",
        "[data-testid='ketcher-canvas'], [class*='StructEditor-module_intermediateCanvas'] {",
        "  background-color: var(--acp-paper) !important;",
        "}",
        "[data-testid='top-toolbar'] {",
        "  background-color: var(--acp-surface) !important;",
        "  border-bottom: 1px solid var(--acp-border) !important;",
        "}",
        "[data-testid='left-toolbar'] [class*='LeftToolbar-module_groupItem'],",
        "[data-testid='right-toolbar'] [class*='RightToolbar-module_buttons'],",
        "[data-testid='bottom-toolbar'] [class*='BottomToolbar-module_group'] {",
        "  background-color: var(--acp-surface) !important;",
        "  border: 1px solid var(--acp-border) !important;",
        "  border-radius: 6px !important;",
        "  box-shadow: none !important;",
        "}",
        "[data-testid='top-toolbar'] button:focus-visible {",
        "  outline: 2px solid var(--acp-accent); outline-offset: -2px;",
        "}",
        "@media (max-width: 780px) {",
        "  [class*='App-module_top'][data-testid='top-toolbar'] {",
        "    flex-wrap: wrap; height: auto; max-height: none; padding-inline: 6px;",
        "  }",
        "  [class*='App-module_top'][data-testid='top-toolbar'] > div {",
        "    min-width: 0; height: auto; min-height: 32px; flex-wrap: wrap;",
        "  }",
        "  [data-testid='bottom-toolbar'] { height: auto; }",
        "  [data-testid='bottom-toolbar'] [class*='BottomToolbar-module_group'] {",
        "    min-width: 0; flex-wrap: wrap;",
        "  }",
        "}"
      ].join("\n");
      if (theme === "light") {
        return chrome;
      }
      return chrome + "\n" + [
        "[class*='FloatingTools-module_item'],",
        "[class*='ToolbarMultiToolItem-module_portal'], [class*='SpecialSymbolsList-module_window'] {",
        "  background-color: #0F172A !important;",
        "  border: 1px solid #1E2E48 !important;",
        "  box-shadow: 0 6px 20px rgba(2, 6, 23, 0.55) !important;",
        "}",
        "[data-testid='top-toolbar'] [class*='css-2ssukb'], [class*='GroupedMultiTool-module_group'],",
        "[class*='LeftToolbar-module_group'], [class*='RightToolbar-module_group'] {",
        "  border-color: #1E2E48 !important;",
        "}",
        "[data-testid='top-toolbar'] button, [class*='ActionButton-module_button'],",
        "[class*='ToggleButtonGroup-module_button'], [class*='SpecialSymbolsButton-module_textButton'],",
        "[data-testid='polymer-toggler'], [data-testid='zoom-selector'], [data-testid='zoom-input'],",
        "[data-testid='dropdown-expand'], [class*='ToolbarMultiToolItem-module_icon'] {",
        "  color: #CBD5E1 !important;",
        "  background-color: transparent !important;",
        "}",
        "[data-testid='dropdown-expand'], [class*='ToolbarMultiToolItem-module_icon'] {",
        "  fill: currentColor !important;",
        "}",
        "[data-testid='top-toolbar'] svg :is([fill='#333' i], [fill='#333333' i], [fill='#231f20' i]) {",
        "  fill: currentColor !important;",
        "}",
        "[data-testid='top-toolbar'] svg :is([stroke='#333' i], [stroke='#333333' i], [stroke='#231f20' i]) {",
        "  stroke: currentColor !important;",
        "}",
        "[class*='ArrowScroll-module_scroll'], [class*='ArrowScroll-module_upDown'],",
        "[class*='ArrowScroll-module_button'] {",
        "  background-color: #0F172A !important;",
        "  color: #CBD5E1 !important;",
        "}",
        "[data-testid='top-toolbar'] button:hover, [class*='ActionButton-module_button']:hover,",
        "[class*='ToggleButtonGroup-module_button']:hover, [class*='SpecialSymbolsButton-module_textButton']:hover,",
        "[data-testid='polymer-toggler']:hover, [data-testid='zoom-selector']:hover {",
        "  background-color: rgba(96, 165, 250, 0.14) !important;",
        "  color: #60A5FA !important;",
        "}",
        "[class*='ActionButton-module_selected'], [class*='ToggleButtonGroup-module_selected'],",
        "[class*='SpecialSymbolsButton-module_activeTextButton'],",
        "[data-testid='left-toolbar'] button.active, [data-testid='top-toolbar'] button.active,",
        "[data-testid='right-toolbar'] button.active {",
        "  background-color: rgba(59, 130, 246, 0.24) !important;",
        "  color: #93C5FD !important;",
        "  box-shadow: inset 0 0 0 1px rgba(96, 165, 250, 0.55) !important;",
        "}",
        "[data-testid='top-toolbar'] button[disabled], [class*='ActionButton-module_button'][disabled],",
        "[class*='ToggleButtonGroup-module_button'][disabled] {",
        "  opacity: 0.34 !important;",
        "}",
        "[data-testid='H-button'], [data-testid='C-button'] { color: #E2ECF8 !important; }",
        "[data-testid='N-button'] { color: #60A5FA !important; }",
        "[data-testid='O-button'] { color: #FB7185 !important; }",
        "[data-testid='S-button'] { color: #FACC15 !important; }",
        "[data-testid='P-button'] { color: #FB923C !important; }",
        "[data-testid='F-button'] { color: #86EFAC !important; }",
        "[data-testid='Cl-button'] { color: #4ADE80 !important; }",
        "[data-testid='Br-button'] { color: #F87171 !important; }",
        "[data-testid='I-button'] { color: #C084FC !important; }",
        "[data-testid='canvas'] :not(rect[class$='Layer'])[stroke='#000000'],",
        "[data-testid='canvas'] :not(rect[class$='Layer'])[stroke='#000'],",
        "[data-testid='canvas'] :not(rect[class$='Layer'])[stroke='rgb(0, 0, 0)'],",
        "[data-testid='canvas'] :not(rect[class$='Layer'])[stroke='rgb(0,0,0)'],",
        "[data-testid='canvas'] :not(rect[class$='Layer'])[stroke='#333'],",
        "[data-testid='canvas'] :not(rect[class$='Layer'])[stroke='#333333'],",
        "[class*='StructEditor-module_intermediateCanvas'] svg :not(rect[class$='Layer'])[stroke='#000000'],",
        "[class*='StructEditor-module_intermediateCanvas'] svg :not(rect[class$='Layer'])[stroke='#000'] {",
        "  stroke: #E2ECF8 !important;",
        "}",
        "[data-testid='canvas'] :is(path, text, tspan, line, circle, polygon)[fill='#000000'],",
        "[data-testid='canvas'] :is(path, text, tspan, line, circle, polygon)[fill='#000'],",
        "[data-testid='canvas'] :is(path, text, tspan, line, circle, polygon)[fill='#333'],",
        "[data-testid='canvas'] :is(path, text, tspan, line, circle, polygon)[fill='#333333'],",
        "[class*='StructEditor-module_intermediateCanvas'] svg :is(path, text, tspan, line, circle, polygon)[fill='#000000'],",
        "[class*='StructEditor-module_intermediateCanvas'] svg :is(path, text, tspan, line, circle, polygon)[fill='#000'] {",
        "  fill: #E2ECF8 !important;",
        "}",
        "[data-testid='canvas'] [fill='#304ff7'] { fill: #60A5FA !important; }",
        "[data-testid='canvas'] [fill='#ff0d0d'] { fill: #FB7185 !important; }",
        "[data-testid='canvas'] [fill='#a62929'] { fill: #F87171 !important; }",
        "[data-testid='canvas'] [fill='#940094'] { fill: #C084FC !important; }",
        "[data-testid='canvas'] [fill='#c99a19'], [data-testid='canvas'] [fill='#ffaa00'] { fill: #FACC15 !important; }",
        "[data-testid='canvas'] [fill='#1fc31f'], [data-testid='canvas'] [fill='#008000'], [data-testid='canvas'] [fill='#10b981'] { fill: #4ADE80 !important; }",
        ".MuiPaper-root, [role='dialog'], [role='menu'], .contexify,",
        "[class*='InfoPanel-module_infoTooltip'], [class*='Select-module_dropdownList'] .MuiList-root,",
        "[class*='Dialog-module_'], [class*='InfoModal-module_infoModalWindow'],",
        "[class*='StructEditor-module_measureLog'] {",
        "  background-color: #0B1220 !important;",
        "  color: #E2ECF8 !important;",
        "  border-color: #2C4164 !important;",
        "}",
        "[class*='Atom-module_atomProps'] > header, [class*='Atom-module_atomProps'] > footer,",
        "[class*='Atom-module_accordionSummaryWrapper'], [class*='Dialog-module_header'] {",
        "  background-color: #0F172A !important;",
        "  color: #E2ECF8 !important;",
        "  border-color: #1E2E48 !important;",
        "}",
        "[class*='Atom-module_atomProps'] > div, [class*='Atom-module_accordionDetails'],",
        "[class*='Atom-module_customQueryWrapper'] {",
        "  background-color: #0B1220 !important;",
        "  color: #E2ECF8 !important;",
        "}",
        "[class*='Atom-module_accordionSummary'], [class*='Atom-module_accordionDetails'] label,",
        "[class*='Dialog-module_'] label, [class*='Dialog-module_'] span {",
        "  color: #CBD5E1 !important;",
        "}",
        ".MuiMenuItem-root, .contexify_itemContent {",
        "  color: #E2ECF8 !important;",
        "}",
        ".MuiMenuItem-root:hover, .contexify_item:hover > .contexify_itemContent {",
        "  background-color: rgba(96, 165, 250, 0.16) !important;",
        "  color: #93C5FD !important;",
        "  border-color: #60A5FA !important;",
        "}",
        "[class*='Editor-module_editor'] input:not([type='file']),",
        "[class*='Editor-module_editor'] select,",
        "[class*='Editor-module_editor'] textarea {",
        "  background-color: #02050B !important;",
        "  color: #E2ECF8 !important;",
        "  border-color: #2C4164 !important;",
        "}",
        "::-webkit-scrollbar { width: 6px !important; height: 6px !important; background: transparent !important; }",
        "::-webkit-scrollbar-thumb { background: #1E2E48 !important; border-radius: 3px !important; }",
        "::-webkit-scrollbar-thumb:hover { background: #2C4164 !important; }"
      ].join("\n");
    }

    function syncFrameTheme(explicitTheme) {
      var theme = explicitTheme === "light" || explicitTheme === "dark" ? explicitTheme : currentTheme();
      if (root) root.setAttribute("data-acp-editor-theme", theme);
      if (!ui || !ui.frame) return false;
      var fdoc = null;
      try { fdoc = ui.frame.contentDocument || (ui.frame.contentWindow && ui.frame.contentWindow.document) || null; }
      catch (error) { fdoc = null; }
      if (!fdoc || typeof fdoc.createElement !== "function") return false;
      var target = fdoc.head || fdoc.documentElement || fdoc.body;
      if (!target) return false;
      var styleEl = typeof fdoc.getElementById === "function" ? fdoc.getElementById(THEME_STYLE_ID) : null;
      if (!styleEl) {
        styleEl = fdoc.createElement("style");
        styleEl.id = THEME_STYLE_ID;
        if (typeof styleEl.setAttribute === "function") styleEl.setAttribute("data-acp-ketcher-theme", theme);
        target.appendChild(styleEl);
      } else if (typeof styleEl.setAttribute === "function") {
        styleEl.setAttribute("data-acp-ketcher-theme", theme);
      }
      var light = theme === "light";
      var paperStyle = window.getComputedStyle && window.getComputedStyle(ui.paper);
      var surfaceStyle = window.getComputedStyle && window.getComputedStyle(ui.props);
      var borderStyle = window.getComputedStyle && window.getComputedStyle(root);
      var palette = ":root {" +
        "color-scheme: " + theme + ";" +
        "--acp-paper: " + (paperStyle ? paperStyle.backgroundColor : light ? "#fafbfc" : "#070d17") + ";" +
        "--acp-surface: " + (surfaceStyle ? surfaceStyle.backgroundColor : light ? "#ffffff" : "#0b1220") + ";" +
        "--acp-border: " + (borderStyle ? borderStyle.borderTopColor : light ? "#cdd7e2" : "#1e2e48") + ";" +
        "--acp-ink: " + (borderStyle ? borderStyle.color : light ? "#243240" : "#e2ecf8") + ";" +
        "--acp-muted: " + ((borderStyle && borderStyle.getPropertyValue("--next-fg-secondary").trim()) ||
          (light ? "#64748b" : "#8ba2be")) + ";" +
        "--acp-accent: " + ((borderStyle && borderStyle.getPropertyValue("--next-accent").trim()) ||
          (light ? "#3979ce" : "#60a5fa")) + ";" +
        "}\n";
      styleEl.textContent = palette + ketcherThemeCss(theme) + MACRO_THEME_CSS;
      watchMacroMode(fdoc);
      return true;
    }

    function watchMacroMode(fdoc) {
      if (typeof fdoc.querySelector !== "function" || typeof window.MutationObserver !== "function") return;
      var editor = fdoc.querySelector("[data-ketcher-editor] > .Ketcher-polymer-editor-root");
      var wrapper = editor && editor.parentElement;
      if (!wrapper || macroWrapper === wrapper) return;
      if (macroObserver) macroObserver.disconnect();
      macroWrapper = wrapper;
      macroObserver = new window.MutationObserver(syncPropsLayout);
      macroObserver.observe(wrapper, { attributes: true, attributeFilter: ["style"] });
      syncPropsLayout();
    }

    function bindThemeSync() {
      if (themeBound) return;
      themeBound = true;
      var d = doc();
      if (d && typeof d.addEventListener === "function") {
        themeListener = function (ev) {
          if (disposed) return;
          var next = ev && ev.detail && ev.detail.theme;
          syncFrameTheme(next);
        };
        d.addEventListener("acp:themechange", themeListener);
      }
      var html = d && d.documentElement;
      if (html && typeof window.MutationObserver === "function") {
        try {
          themeObserver = new window.MutationObserver(function () {
            if (!disposed) syncFrameTheme();
          });
          themeObserver.observe(html, { attributes: true, attributeFilter: ["data-theme"] });
        } catch (error) { themeObserver = null; }
      }
    }

    function setPhase(phase, error) {
      state.phase = phase;
      state.error = error || null;
      if (root) {
        root.setAttribute("data-acp-editor-phase", phase);
        root.setAttribute("data-acp-editor-error", error && error.code ? String(error.code) : "");
      }
      render();
    }

    function setDirty(value, kind) {
      var next = !!value;
      var changed = next !== state.dirty;
      state.dirty = next;
      if (root) root.setAttribute("data-acp-editor-dirty", next ? "true" : "false");
      if (changed && typeof deps.onChange === "function") {
        try { deps.onChange({ dirty: next, format: state.format, kind: kind || "edit" }); } catch (error) { /* consumer gone */ }
      }
      return changed;
    }

    /* ── Ketcher attachment (iframe default, injectable seam for tests) ── */

    function ketcherFromFrame() {
      if (!ui || !ui.frame) return null;
      var win = null;
      try { win = ui.frame.contentWindow; } catch (error) { win = null; }
      if (!win) return null;
      return win.ketcher || null;
    }

    function resolveInjected(value) {
      if (value == null) return Promise.resolve(null);
      try {
        if (typeof value === "function") value = value(deps);
        return Promise.resolve(value);
      } catch (error) {
        return Promise.reject(error);
      }
    }

    function detectCapabilities(api) {
      var editor = api && api.editor ? api.editor : null;
      return {
        getSmiles: !!(api && typeof api.getSmiles === "function"),
        getMolfile: !!(api && typeof api.getMolfile === "function"),
        setMolecule: !!(api && typeof api.setMolecule === "function"),
        undo: !!(editor && typeof editor.undo === "function"),
        redo: !!(editor && typeof editor.redo === "function"),
        clear: !!(editor && typeof editor.clear === "function") || !!(api && typeof api.setMolecule === "function"),
        zoom: !!(editor && typeof editor.zoom === "function")
      };
    }

    function attachKetcher(api) {
      if (disposed) return;
      if (!api) {
        setPhase("unavailable", { code: "E_KETCHER_MISSING", message: t("next.editor.frame.blocked", { reason: "window.ketcher 未出现" }) });
        setStatus(t("next.editor.frame.blocked", { reason: "window.ketcher 未出现" }), true);
        return;
      }
      state.ketcher = api;
      state.capabilities = detectCapabilities(api);
      syncFrameTheme();
      if (!editorChangeSubscribed && api.editor && typeof api.editor.subscribe === "function") {
        editorChangeSubscribed = true;
        try {
          api.editor.subscribe("change", function () {
            if (!disposed && !applyingDocument) markEdit();
          });
        } catch (error) { /* optional live dirty hook */ }
      }
      setPhase("ready", null);
      setStatus(t("next.editor.state.ready"), false);
      // A document queued while the editor was loading is applied now.
      if (pendingDocument) {
        var queued = pendingDocument;
        pendingDocument = null;
        applyDocument(queued.text, queued.format, queued.filename, true);
      }
    }

    function whenReady() {
      if (state.ketcher) return Promise.resolve(state.ketcher);
      if (deps.ketcher !== undefined) {
        return resolveInjected(deps.ketcher).then(function (api) {
          if (disposed) return null;
          attachKetcher(api);
          return state.ketcher;
        }).catch(function (error) {
          if (disposed) return null;
          setPhase("failed", { code: "E_KETCHER_INIT", message: error && error.message ? error.message : String(error) });
          setStatus(t("next.editor.frame.blocked", { reason: error && error.message ? error.message : String(error) }), true);
          return null;
        });
      }
      return new Promise(function (resolve) {
        var started = Date.now();
        function poll() {
          if (disposed) return resolve(null);
          var api = ketcherFromFrame();
          if (api) {
            attachKetcher(api);
            return resolve(api);
          }
          if (Date.now() - started > READY_TIMEOUT_MS) {
            setPhase("unavailable", { code: "E_KETCHER_TIMEOUT", message: "Ketcher 未在 " + Math.round(READY_TIMEOUT_MS / 1000) + "s 内就绪" });
            setStatus(t("next.editor.frame.blocked", { reason: "加载超时" }), true);
            return resolve(null);
          }
          readyTimer = (typeof window.setTimeout === "function" ? window.setTimeout : setTimeout)(poll, READY_POLL_MS);
        }
        poll();
      });
    }

    /* ── document exchange (SMILES / MOL text only) ────────────────────── */

    function normalizeFormat(format) {
      var value = String(format == null ? "" : format).toLowerCase();
      if (!value) return "smiles";
      if (value === "smi" || value === "smiles") return "smiles";
      if (value === "mol" || value === "molfile" || value === "sdf" || value === "mdl") return "molfile";
      return value;
    }

    function assertReady() {
      if (state.phase !== "ready" || !state.ketcher) {
        return { ok: false, code: "E_KETCHER_NOT_READY", message: t("next.editor.state.not_ready") };
      }
      return null;
    }

    function call(method, args) {
      var notReady = assertReady();
      if (notReady) return Promise.resolve(notReady);
      var api = state.ketcher;
      if (!api || typeof api[method] !== "function") {
        return Promise.resolve({ ok: false, code: "E_KETCHER_API", message: t("next.editor.state.no_capability", { label: method }) });
      }
      try {
        return Promise.resolve(api[method].apply(api, args || [])).then(function (value) {
          return { ok: true, value: value };
        }, function (error) {
          return { ok: false, code: "E_KETCHER_REJECTED", message: error && error.message ? error.message : String(error) };
        });
      } catch (error) {
        return Promise.resolve({ ok: false, code: "E_KETCHER_THROW", message: error && error.message ? error.message : String(error) });
      }
    }

    /**
     * The editor's current document as plain text. SMILES is the default
     * exchange format; MOL is available for callers that need a molblock.
     * A missing capability is reported, never approximated.
     */
    function getDocument(format) {
      var fmt = normalizeFormat(format || "smiles");
      var method = fmt === "molfile" ? "getMolfile" : "getSmiles";
      return call(method).then(function (result) {
        if (!result.ok) return result;
        var text = result.value == null ? "" : String(result.value);
        return { ok: true, format: fmt, text: text };
      });
    }

    /**
     * Replace the drawing with a SMILES/MOL document. XYZ is refused with the
     * contract sentence: XYZ carries coordinates, not a perceived 2D topology.
     */
    function setDocument(text, format, filename) {
      var fmt = normalizeFormat(format);
      var value = String(text == null ? "" : text);
      if (fmt === "xyz") {
        setStatus(t("next.editor.state.xyz_refused"), true);
        return Promise.resolve({ ok: false, code: "E_XYZ_NO_2D", message: t("next.editor.state.xyz_refused") });
      }
      if (fmt !== "smiles" && fmt !== "molfile") {
        var refused = t("next.editor.state.kind_refused", { format: fmt || "unknown" });
        setStatus(refused, true);
        return Promise.resolve({ ok: false, code: "E_FORMAT", message: refused });
      }
      if (!value.trim()) {
        setStatus(t("next.editor.state.no_text"), true);
        return Promise.resolve({ ok: false, code: "E_NO_TEXT", message: t("next.editor.state.no_text") });
      }
      var notReady = assertReady();
      if (notReady) {
        pendingDocument = { text: value, format: fmt, filename: filename || "" };
        setStatus(t("next.editor.state.not_ready"), true);
        return Promise.resolve({ ok: false, code: "E_KETCHER_NOT_READY", queued: true, message: t("next.editor.state.not_ready") });
      }
      return applyDocument(value, fmt, filename || "", false);
    }

    function applyDocument(value, fmt, filename, fromQueue) {
      applyingDocument = true;
      return call("setMolecule", [value]).then(function (result) {
        applyingDocument = false;
        if (!result.ok) {
          setStatus(result.message || t("next.editor.state.not_ready"), true);
          return result;
        }
        state.format = fmt;
        state.exchangeFormat = fmt;
        state.filename = filename || "";
        if (ui && ui.text) ui.text.value = value;
        noteHistory(value);
        setDirty(true, fromQueue ? "queued-load" : "load");
        setStatus(t("next.editor.state.loaded"), false);
        renderProps();
        return { ok: true, format: fmt, text: value };
      }, function (error) {
        applyingDocument = false;
        return { ok: false, code: "E_KETCHER_THROW", message: error && error.message ? error.message : String(error) };
      });
    }

    function noteHistory(text) {
      var value = String(text == null ? "" : text);
      if (!value.trim()) return;
      if (state.history.length && state.history[state.history.length - 1] === value) return;
      state.history.push(value);
      if (state.history.length > UNDO_LIMIT) state.history.shift();
    }

    /** Modeless helpers used by the canvas: textarea round-trip is a fallback. */
    function loadFromText() {
      if (!ui || !ui.text) return Promise.resolve({ ok: false, code: "E_NO_UI" });
      var text = ui.text.value == null ? "" : String(ui.text.value);
      var fmt = /^\s*$/.test(text) ? "" : (/V2000|V3000/.test(text) ? "molfile" : "smiles");
      if (!fmt) {
        setStatus(t("next.editor.state.no_text"), true);
        return Promise.resolve({ ok: false, code: "E_NO_TEXT" });
      }
      // A molblock usually starts with the title line; the V2000/V3000 marker is
      // the document's own claim, not a re-parse of chemistry.
      return setDocument(text, fmt, state.filename);
    }

    function readToText(format) {
      return getDocument(format).then(function (result) {
        if (!result.ok) {
          setStatus(result.message || t("next.editor.state.not_ready"), true);
          return result;
        }
        if (ui && ui.text) ui.text.value = result.text;
        state.exchangeFormat = result.format;
        renderProps();
        setStatus(t("next.editor.state.read", { format: result.format === "molfile" ? "MOL" : "SMILES" }), false);
        return result;
      });
    }

    /* ── toolbar actions ────────────────────────────────────────────────── */

    function markEdit() {
      setDirty(true, "edit");
    }

    function runUndo() {
      var notReady = assertReady();
      if (notReady) { setStatus(notReady.message, true); return notReady; }
      var api = state.ketcher;
      var editor = api && api.editor ? api.editor : null;
      if (editor && typeof editor.undo === "function") {
        try { editor.undo(); markEdit(); setStatus(t("next.editor.action.undo"), false); return { ok: true }; }
        catch (error) { return { ok: false, code: "E_UNDO", message: String(error && error.message || error) }; }
      }
      return { ok: false, code: "E_KETCHER_API", message: t("next.editor.state.no_capability", { label: t("next.editor.action.undo") }) };
    }

    function runRedo() {
      var notReady = assertReady();
      if (notReady) { setStatus(notReady.message, true); return notReady; }
      var editor = state.ketcher && state.ketcher.editor ? state.ketcher.editor : null;
      if (editor && typeof editor.redo === "function") {
        try { editor.redo(); markEdit(); setStatus(t("next.editor.action.redo"), false); return { ok: true }; }
        catch (error) { return { ok: false, code: "E_REDO", message: String(error && error.message || error) }; }
      }
      return { ok: false, code: "E_KETCHER_API", message: t("next.editor.state.no_capability", { label: t("next.editor.action.redo") }) };
    }

    function runClear() {
      var notReady = assertReady();
      if (notReady) { setStatus(notReady.message, true); return notReady; }
      var api = state.ketcher;
      var editor = api && api.editor ? api.editor : null;
      try {
        if (editor && typeof editor.clear === "function") editor.clear();
        else if (typeof api.setMolecule === "function") api.setMolecule("");
        else return { ok: false, code: "E_KETCHER_API", message: t("next.editor.state.no_capability", { label: t("next.editor.action.clear") }) };
      } catch (error) {
        return { ok: false, code: "E_CLEAR", message: String(error && error.message || error) };
      }
      if (ui && ui.text) ui.text.value = "";
      setDirty(true, "clear");
      setStatus(t("next.editor.state.cleared"), false);
      return { ok: true };
    }

    function runZoom(direction) {
      var notReady = assertReady();
      if (notReady) { setStatus(notReady.message, true); return notReady; }
      var editor = state.ketcher && state.ketcher.editor ? state.ketcher.editor : null;
      if (!editor || typeof editor.zoom !== "function") {
        // Honest: Ketcher's own toolbar owns zoom; do not fake it.
        setStatus(t("next.editor.state.zoom_unavailable"), true);
        return { ok: false, code: "E_ZOOM_UNAVAILABLE", message: t("next.editor.state.zoom_unavailable") };
      }
      try { editor.zoom(direction === "in" ? 1.2 : 1 / 1.2); }
      catch (error) { return { ok: false, code: "E_ZOOM", message: String(error && error.message || error) }; }
      setStatus(t("next.editor.state.zoomed", { direction: direction === "in" ? "+" : "−" }), false);
      return { ok: true };
    }

    /* ── DOM ───────────────────────────────────────────────────────────── */

    function actionButton(id, labelKey, variant) {
      var label = t(labelKey);
      var node = el("button", "acp-se-action" + (variant ? " acp-se-action--" + variant : ""), label);
      node.type = "button";
      node.setAttribute("data-acp-editor-action", id);
      node.setAttribute("data-i18n", labelKey);
      return node;
    }

    function build() {
      root = el("section", "acp-se", null);
      root.setAttribute("data-acp-structure-editor", "true");
      root.setAttribute("data-acp-editor-phase", state.phase);
      root.setAttribute("data-acp-editor-dirty", "false");
      root.setAttribute("data-acp-editor-error", "");

      var body = el("div", "acp-se-body", null);
      var paper = el("div", "acp-se-paper", null);
      paper.setAttribute("role", "region");
      paper.setAttribute("aria-label", t("next.editor.frame.title"));
      var frame = doc().createElement("iframe");
      frame.className = "acp-se-frame";
      frame.setAttribute("title", t("next.editor.frame.title"));
      frame.setAttribute("data-acp-editor-frame", "ketcher");
      frame.setAttribute("src", frameUrl);
      paper.appendChild(frame);
      var notice = el("div", "acp-se-paper-notice", t("next.editor.frame.loading", { url: frameUrl }));
      notice.setAttribute("data-acp-editor-notice", "loading");
      notice.setAttribute("role", "status");
      paper.appendChild(notice);
      body.appendChild(paper);

      var props = el("aside", "acp-se-props", null);
      props.id = "acp-se-props";
      props.setAttribute("data-acp-editor-props", "true");
      props.setAttribute("aria-label", t("next.editor.props.title"));
      var propsHead = el("div", "acp-se-props-head", null);
      propsHead.appendChild(i18nNode("h3", "acp-se-props-title", "next.editor.props.title"));
      var propsClose = el("button", "acp-se-props-close", "×");
      propsClose.type = "button";
      propsClose.setAttribute("aria-label", t("next.editor.props.collapse"));
      propsClose.setAttribute("data-i18n-aria", "next.editor.props.collapse");
      propsClose.setAttribute("data-i18n-title", "next.editor.props.collapse");
      propsClose.title = t("next.editor.props.collapse");
      propsClose.setAttribute("data-acp-editor-action", "props-close");
      propsHead.appendChild(propsClose);
      props.appendChild(propsHead);

      var formatTabs = el("div", "acp-se-format-tabs", null);
      formatTabs.setAttribute("role", "group");
      formatTabs.setAttribute("aria-label", t("next.editor.props.format"));
      formatTabs.setAttribute("data-i18n-aria", "next.editor.props.format");
      var smilesTab = el("button", "acp-se-format-tab", "SMILES");
      smilesTab.type = "button";
      smilesTab.setAttribute("data-acp-editor-action", "format-smiles");
      smilesTab.setAttribute("aria-pressed", "true");
      var molTab = el("button", "acp-se-format-tab", "MOL");
      molTab.type = "button";
      molTab.setAttribute("data-acp-editor-action", "format-mol");
      molTab.setAttribute("aria-pressed", "false");
      formatTabs.appendChild(smilesTab);
      formatTabs.appendChild(molTab);
      props.appendChild(formatTabs);

      var status = el("p", "acp-se-status", "");
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      status.hidden = true;
      var text = doc().createElement("textarea");
      text.id = "acp-se-text";
      text.className = "acp-se-text";
      text.setAttribute("data-acp-editor-text", "true");
      text.setAttribute("spellcheck", "false");
      text.setAttribute("placeholder", t("next.editor.props.placeholder"));
      text.setAttribute("data-i18n-ph", "next.editor.props.placeholder");
      text.setAttribute("aria-label", t("next.editor.props.exchange"));
      text.setAttribute("data-i18n-aria", "next.editor.props.exchange");
      props.appendChild(text);

      var exchangeActions = el("div", "acp-se-exchange-actions", null);
      var loadButton = actionButton("load-text", "next.editor.action.load_text", "primary");
      var readButton = actionButton("read-text", "next.editor.action.read_text");
      exchangeActions.appendChild(loadButton);
      exchangeActions.appendChild(readButton);
      props.appendChild(exchangeActions);
      props.appendChild(status);
      body.appendChild(props);
      root.appendChild(body);

      var propsToggle = actionButton("props", "next.editor.props.expand");
      propsToggle.className += " acp-se-props-toggle";
      propsToggle.setAttribute("aria-controls", props.id);
      (deps.toolbar || root).appendChild(propsToggle);
      propsToggle.addEventListener("click", function () { toggleProps(); });
      props.addEventListener("keydown", function (event) {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        toggleProps(false);
      });

      ui = {
        root: root, paper: paper,
        frame: frame, notice: notice, props: props, propsClose: propsClose, status: status,
        smilesTab: smilesTab, molTab: molTab,
        text: text, propsToggle: propsToggle, loadButton: loadButton, readButton: readButton
      };

      root.addEventListener("click", function (event) {
        var node = event && event.target;
        while (node && node !== root && !(node.getAttribute && node.getAttribute("data-acp-editor-action"))) node = node.parentNode;
        if (!node || node === root) return;
        var id = node.getAttribute("data-acp-editor-action");
        if (node.disabled) return;
        if (id === "format-smiles" || id === "format-mol") {
          state.exchangeFormat = id === "format-mol" ? "molfile" : "smiles";
          renderProps();
        }
        else if (id === "load-text") loadFromText();
        else if (id === "read-text") readToText(state.exchangeFormat);
        else if (id === "props-close") toggleProps(false);
      });
    }

    function renderPropsLayout() {
      root.setAttribute("data-acp-editor-compact", String(compact));
      ui.props.hidden = !propsOpen;
      ui.propsToggle.setAttribute("aria-expanded", String(propsOpen));
    }

    function syncPropsLayout() {
      if (!root) return;
      var width = root.clientWidth;
      if (!width) {
        renderPropsLayout();
        return;
      }
      var inMacro = macroWrapper && macroWrapper.style.display !== "none";
      var nextCompact = width <= 900 || !!inMacro;
      if (compact !== nextCompact) {
        compact = nextCompact;
        if (compact && ui.props.contains(doc().activeElement)) ui.propsToggle.focus();
        propsOpen = !compact;
      }
      renderPropsLayout();
      var nextMacroNarrow = !!inMacro && ui.frame.clientWidth <= MACRO_BREAKPOINT;
      if (nextMacroNarrow && !macroNarrow) {
        var closeLibrary = macroWrapper.querySelector('[data-testid="hide-monomer-library"]');
        if (closeLibrary && closeLibrary.offsetWidth) closeLibrary.click();
      }
      macroNarrow = nextMacroNarrow;
    }

    function toggleProps(open) {
      if (!root || !ui) return null;
      propsOpen = typeof open === "boolean" ? open : !propsOpen;
      renderPropsLayout();
      var focus = propsOpen ? ui.propsClose : ui.propsToggle;
      if (typeof focus.focus === "function") focus.focus();
      return propsOpen;
    }

    /* ── rendering ─────────────────────────────────────────────────────── */

    function renderState() {
      if (!root || !ui) return;
      root.setAttribute("data-acp-editor-phase", state.phase);
      var notice = ui.notice;
      if (!notice) return;
      if (state.phase === "loading") {
        notice.hidden = false;
        notice.setAttribute("data-acp-editor-notice", "loading");
        notice.textContent = t("next.editor.frame.loading", { url: frameUrl });
      } else if (state.phase === "unavailable" || state.phase === "failed") {
        notice.hidden = false;
        notice.setAttribute("data-acp-editor-notice", "blocked");
        notice.textContent = t("next.editor.frame.blocked", {
          reason: state.error && state.error.message ? state.error.message : t("next.editor.state.unavailable")
        });
      } else {
        notice.hidden = true;
        notice.setAttribute("data-acp-editor-notice", "ready");
        notice.textContent = "";
      }
    }

    function renderProps() {
      if (!root || !ui) return;
      var caps = state.capabilities;
      var ready = state.phase === "ready";
      var isMol = state.exchangeFormat === "molfile";
      ui.smilesTab.setAttribute("aria-pressed", String(!isMol));
      ui.molTab.setAttribute("aria-pressed", String(isMol));
      ui.smilesTab.disabled = ready && !caps.getSmiles;
      ui.molTab.disabled = ready && !caps.getMolfile;
      ui.loadButton.disabled = !ready || !caps.setMolecule;
      ui.readButton.disabled = !ready || !(isMol ? caps.getMolfile : caps.getSmiles);
    }

    function render() {
      renderState();
      renderProps();
    }

    /* ── lifecycle ─────────────────────────────────────────────────────── */

    function bindFrame() {
      if (frameBound || !ui || !ui.frame) return;
      frameBound = true;
      if (typeof ui.frame.addEventListener !== "function") return;
      ui.frame.addEventListener("load", function () {
        if (!disposed) {
          syncFrameTheme();
          whenReady();
        }
      });
    }

    function mount(host) {
      var target = host || (deps.panel && deps.panel.bodyEl) || doc().createElement("div");
      if (!target || disposed) return null;
      build();
      target.appendChild(root);
      syncPropsLayout();
      if (typeof window.ResizeObserver === "function") {
        sizeObserver = new window.ResizeObserver(syncPropsLayout);
        sizeObserver.observe(root);
      }
      bindThemeSync();
      syncFrameTheme();
      bindFrame();
      render();
      whenReady();
      return { ok: true, moduleId: MODULE_ID };
    }

    function updateContext() {
      // The editor owns no structure binding of its own: the canvas decides what
      // is loaded. A project switch must not silently rewrite the drawing.
    }

    function dispose() {
      disposed = true;
      state.token += 1;
      if (readyTimer && typeof window.clearTimeout === "function") {
        try { window.clearTimeout(readyTimer); } catch (error) { /* timer already gone */ }
      }
      readyTimer = null;
      if (themeListener) {
        try { doc().removeEventListener("acp:themechange", themeListener); } catch (error) { /* doc gone */ }
      }
      themeListener = null;
      if (themeObserver && typeof themeObserver.disconnect === "function") {
        try { themeObserver.disconnect(); } catch (error) { /* observer gone */ }
      }
      themeObserver = null;
      if (sizeObserver) sizeObserver.disconnect();
      sizeObserver = null;
      if (macroObserver) macroObserver.disconnect();
      macroObserver = null;
      macroWrapper = null;
      state.ketcher = null;
      pendingDocument = null;
      if (deps.toolbar && ui && ui.propsToggle.parentNode === deps.toolbar) {
        deps.toolbar.removeChild(ui.propsToggle);
      }
      if (root && root.parentNode && root.parentNode.removeChild) {
        try { root.parentNode.removeChild(root); } catch (error) { /* host already gone */ }
      }
      ui = null;
      root = null;
    }

    return {
      mount: mount,
      updateContext: updateContext,
      suspend: function () { /* the local draft survives a hidden panel */ },
      resume: function () { render(); },
      dispose: dispose,
      // Public exchange API used by research-canvas / tests.
      getDocument: getDocument,
      setDocument: setDocument,
      isDirty: function () { return state.dirty; },
      markClean: function () { setDirty(false, "clean"); },
      undo: runUndo,
      redo: runRedo,
      clear: runClear,
      zoom: runZoom,
      whenReady: whenReady,
      // Test seams: pure reads plus the explicit actions above.
      _state: function () { return state; },
      _ui: function () { return ui; },
      _status: function () { return state.status; },
      _capabilities: function () { return state.capabilities; },
      _setFrameUrl: function (url) { frameUrl = String(url || frameUrl); return frameUrl; },
      _syncFrameTheme: syncFrameTheme,
      _toggleProps: toggleProps,
      _loadFromText: loadFromText,
      _readToText: readToText
    };
  }

  window.ACPNextModules[MODULE_ID] = {
    descriptor: DESCRIPTOR,
    factory: create,
    // Module-level facts other surfaces may cite without instantiating.
    ketcherVersion: KETCHER_VERSION,
    iframeUrl: DEFAULT_FRAME_URL
  };
})();

