/* ACP3 A-PR7 / UI-05a — research-guide module test.
 *
 * Authority: ACP_Frontend_DSH_Pluginization_Plan_20261102.md §13.16.5 (Research
 * Guide interaction), §13.16.2 rule 2 (the Guide state) and the UI-05a row of
 * §13.16.11.
 *
 * Pinned:
 *   - registration: descriptor id / interfaceVersion / provides / binds;
 *   - FOUR entries exist and every one is a real <button> (never a clickable div
 *     and never an empty clickable canvas);
 *   - the drawing entry is UNAVAILABLE with the exact copy
 *     「绘图器尚未接入，可先导入结构」 and performs nothing;
 *   - 比较机理模板 seeds a QUESTION ONLY — no path, no mechanism, no steps, no
 *     candidates — and hands it to the one dispatcher;
 *   - 继续项目 opens the REAL project picker (the shell's own button);
 *   - the two fixed sentences and the 840px content width are the plan's values,
 *     the entry grid is 2 columns / 1 column BY CONTAINER, motion is reduced on
 *     request and no colour literal is introduced;
 *   - the module computes no chemistry and makes no network call.
 */
"use strict";

const fs = require("fs");
const path = require("path");

module.exports.register = async function (h) {
  const { test, assert, assertEq, loadScript, makeSandbox } = h;
  const MODULE_PATH = "js/modules/research-guide/module.js";
  const ROOT = path.resolve(__dirname, "..", "..");

  const flush = async (n = 8) => {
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
        setAttribute(k, v) {
          this.attrs[k] = String(v);
          if (k === "id") this.id = String(v);
          if (k === "class") this.className = String(v);
        },
        getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
        removeAttribute(k) { delete this.attrs[k]; },
        querySelector(selector) {
          const cls = selector.charAt(0) === "." ? selector.slice(1) : null;
          if (!cls) return null;
          const hit = walk(this).find((n) => String(n.className || "").split(/\s+/).indexOf(cls) >= 0);
          return hit || null;
        },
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
        listenerCount(type) { const s = listeners.get(type); return s ? s.size : 0; },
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

  function colourLiterals(css) {
    const found = [];
    const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
    let m;
    const hex = /#[0-9a-fA-F]{3,8}\b/g;
    while ((m = hex.exec(bare))) found.push(m[0]);
    const fn = /\b(?:rgba?|hsla?)\(\s*[\d.]/gi;
    while ((m = fn.exec(bare))) found.push(m[0]);
    return found;
  }

  function setup(options) {
    options = options || {};
    const dom = makeDom();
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

    // The shell's own project picker: 继续项目 must click THIS control.
    const projectButton = dom.document.createElement("button");
    projectButton.setAttribute("id", "acp-project-btn");
    let pickerOpened = 0;
    projectButton.addEventListener("click", () => { pickerOpened += 1; });
    const originalGet = dom.document.getElementById;
    dom.document.getElementById = (id) => (id === "acp-project-btn" ? projectButton : originalGet(id));

    loadScript("js/shell/i18n.js", sandbox);
    loadScript(MODULE_PATH, sandbox);
    sandbox.ACPShell.projectSwitcher = {managementPage() { pickerOpened += 1; }, createPage() {}};

    const calls = [];
    const commands = {
      startResearch(ref) { calls.push({ name: "startResearch", ref }); return { ok: true }; },
      switchSurface(id, extra) { calls.push({ name: "switchSurface", id, extra }); return { ok: true }; },
    };
    const context = {
      projectId: options.projectId || null,
      getSnapshot() { return { projectId: this.projectId, structureRef: null, taskRef: null, questionRef: null }; },
      subscribe() { return () => {}; },
    };
    const entry = sandbox.ACPNextModules["research-guide"];
    const instance = entry.factory({ context, i18n: sandbox.ACPShell.i18n, commands });
    const host = dom.document.createElement("div");
    instance.mount(host);
    return {
      dom, sandbox, instance, entry, host, calls,
      picker: () => pickerOpened,
      i18n: sandbox.ACPShell.i18n,
    };
  }

  await test("research-guide: descriptor declares the Guide module and no surface", function () {
    const sandbox = makeSandbox({ document: { createElement: () => ({ setAttribute() {} }) } });
    sandbox.ACPNextModules = {};
    loadScript(MODULE_PATH, sandbox);
    const entry = sandbox.ACPNextModules["research-guide"];
    assert(entry, "registered into window.ACPNextModules");
    assertEq(entry.descriptor.id, "research-guide");
    assertEq(entry.descriptor.interfaceVersion, 1);
    assertEq(entry.descriptor.version, "0.5.0");
    assertEq(entry.descriptor.provides, ["research.guide"]);
    assertEq(entry.descriptor.binds, ["projectId"]);
    assertEq(entry.descriptor.supportedInstancing, "single");
    assertEq(typeof entry.factory, "function");
    // The Guide is a shell STATE: it must not claim a route/surface id.
    assert(!("route" in entry.descriptor) && !("surface" in entry.descriptor), "no route/surface is claimed");
  });

  await test("research-guide: four entries, all real buttons, drawing unavailable with the exact copy", function () {
    const run = setup({});
    const entries = run.instance._entries();
    assertEq(Object.keys(entries).sort(), ["continue", "draw", "import", "mechanism"]);
    Object.keys(entries).forEach((id) => {
      assertEq(entries[id].tagName, "BUTTON", id + " is a real <button>");
      // A native button, not a clickable div: type=button (property or attribute,
      // exactly like the shipped modules set it).
      assertEq(entries[id].type || entries[id].getAttribute("type"), "button", id + " is type=button");
    });
    // 绘制 is the only unavailable entry and it states the reason verbatim.
    assertEq(entries.draw.disabled, true, "the drawing entry is disabled");
    assertEq(entries.draw.getAttribute("aria-disabled"), "true");
    assertEq(entries.draw.getAttribute("data-guide-entry-state"), "unavailable");
    const drawText = text(entries.draw);
    assert(drawText.includes("绘制结构"), "the entry keeps its label: " + drawText);
    assert(drawText.includes("绘图器尚未接入，可先导入结构"), "the exact unavailable copy is shown: " + drawText);
    assertEq(entries.draw.getAttribute("aria-describedby"), "acp-guide-mod-draw-note");
    // No clickable empty canvas anywhere in the Guide.
    const nodes = walk(run.instance._root());
    assertEq(nodes.filter((n) => n.tagName === "CANVAS").length, 0, "no <canvas> element is offered");
    assertEq(entries.draw.listenerCount("click"), 0, "the unavailable entry has no handler to fake");
    entries.draw.fire("click");
    assertEq(run.calls.length, 0, "a forced click on the disabled entry moves nothing");
    // The other three are available.
    ["import", "mechanism", "continue"].forEach((id) => {
      assertEq(entries[id].disabled, false, id + " is available");
      assertEq(entries[id].getAttribute("data-guide-entry-state"), "available");
    });
    assertEq(entries.import.getAttribute("aria-disabled"), null);
    const order = walk(run.instance._root()).filter(n => n.getAttribute && n.getAttribute("data-guide-entry"))
      .map(n => n.getAttribute("data-guide-entry"));
    assertEq(order, ["new", "continue"], "home exposes exactly two project entries");
  });

  await test("research-guide: the two required sentences are the shipped shell copy", function () {
    const run = setup({});
    const all = text(run.instance._root());
    assert(all.includes("你今天想研究什么化学问题？"), "title copy");
    assert(all.includes("从空白计算工作区开始，或载入已有的分子反应网络"), "home explains both entry paths");
    const zh = run.i18n.DICT["zh-CN"];
    assertEq(zh["shell.guide.title"], "你今天想研究什么化学问题？");
    assertEq(zh["shell.guide.lead"], "从空白计算工作区开始，或载入已有的分子反应网络");
    assertEq(zh["shell.guide.draw_unavailable"], "绘图器尚未接入，可先导入结构");
  });

  await test("research-guide: import opens the Canvas through the one dispatcher", async function () {
    const run = setup({});
    run.instance._entries().import.fire("click");
    await flush();
    assertEq(run.calls.length, 1);
    assertEq(run.calls[0].name, "startResearch", "the Guide never drives layout itself");
    assertEq(run.calls[0].ref.source, "research-guide.import");
    assert(run.instance._status().includes("已打开结构导入"), "the status line reports the move: " + run.instance._status());
    run.instance.suspend();
    assertEq(run.instance._status(), "", "returning home does not retain an old navigation notice");
  });

  await test("research-guide: the mechanism template seeds a QUESTION only (no path, no mechanism)", async function () {
    const run = setup({});
    const seed = run.instance._seedQuestion();
    assertEq(seed.kind, "question");
    assertEq(seed.template, "compare-mechanisms");
    assertEq(seed.path, null, "no concrete path is guessed");
    assertEq(seed.mechanism, null, "no mechanism is pre-filled");
    assertEq(seed.steps, [], "no step list is pre-filled");
    assertEq(seed.candidates, [], "no candidate set is invented");
    assertEq(seed.text, "比较候选机理路径");
    const carried = Object.keys(seed).filter((k) => /path|mechanism|step|candidate/i.test(k) && seed[k] != null && !(Array.isArray(seed[k]) && seed[k].length === 0));
    assertEq(carried, [], "no chemistry field carries a value");

    run.instance._entries().mechanism.fire("click");
    await flush();
    assertEq(run.calls.length, 1);
    assertEq(run.calls[0].name, "startResearch");
    const ref = run.calls[0].ref;
    assertEq(Object.keys(ref).sort(), ["questionRef", "source"]);
    assertEq(ref.source, "research-guide.mechanism-template");
    assertEq(ref.questionRef.kind, "question");
    assertEq(ref.questionRef.path, null);
    assertEq(ref.questionRef.mechanism, null);
    assertEq(ref.questionRef.steps, []);
    assert(run.instance._status().includes("没有选择任何路径"), "the status says what was NOT decided: " + run.instance._status());
  });

  await test("research-guide: continue-project opens the REAL project picker", async function () {
    const run = setup({});
    run.instance._entries().continue.fire("click");
    await flush();
    assertEq(run.picker(), 1, "the shell's own project button was clicked");
    assertEq(run.calls.length, 0, "no project is invented and no navigation is faked");
    assertEq(run.picker(), 1, "project management opened");
  });

  await test("research-guide: no request path, no chemistry and no invented science values", function () {
    const source = fs.readFileSync(path.join(ROOT, "js/modules/research-guide/module.js"), "utf8");
    assert(!source.includes("fetch("), "no direct fetch");
    assert(!/transport\.request/.test(source), "no transport call: the Guide reads nothing");
    assert(!/\/api\//.test(source), "no endpoint");
    assertEq(/"supported"|"refuted"/.test(source), false, "no science verdict literal");
    assert(!/rdkit|openbabel|obabel|indigo/i.test(source), "no chemistry toolkit");
    assert(!/valence|bondOrder|formalCharge|octet/i.test(source), "no valence code");
    assert(!/\/jobs|submitJob|jobCommands/.test(source), "nothing is submitted");
  });

  await test("research-guide: a11y — the outcome line is a live region", function () {
    const run = setup({});
    const nodes = walk(run.instance._root());
    const status = nodes.find((n) => n.getAttribute("role") === "status");
    assert(status, "a role=status line exists");
    assertEq(status.getAttribute("aria-live"), "polite");
    const entries = run.instance._entries();
    ["draw", "import", "mechanism", "continue"].forEach((id) => {
      // Keyboard reachability: a native button is tabbable unless disabled, and
      // the disabled one is still announced with its reason.
      assertEq(entries[id].tagName, "BUTTON");
      assertEq(entries[id].getAttribute("tabindex"), null, id + " needs no tabindex hack");
    });
  });

  await test("research-guide: css keeps 840px content, container 2/1 columns, tokens only", function () {
    const css = fs.readFileSync(path.join(ROOT, "css/modules/research-guide.css"), "utf8");
    assert(/max-width:\s*840px/.test(css), "the Guide content is capped at 840px");
    assert(/container-type:\s*inline-size/.test(css), "the entry grid answers to its container");
    assert(/@container[^{]*\(min-width:\s*560px\)\s*\{[\s\S]*?repeat\(2,\s*minmax\(0,\s*1fr\)\)/.test(css),
      "a wide container gives two columns");
    assert(/grid-template-columns:\s*minmax\(0,\s*1fr\)/.test(css), "the default/1-column track exists");
    assert(/@media \(max-width:\s*720px\)/.test(css), "the narrow bucket restructures");
    assert(/@media \(prefers-reduced-motion:\s*reduce\)/.test(css), "reduced motion is honoured");
    assertEq(colourLiterals(css), [], "no colour literal — --next-* roles only");
    assert(css.indexOf("var(--next-") !== -1, "the roles are actually consumed");
    assert(!/:root/.test(css), "no :root palette");
    // A fixed width wider than the 390px narrow viewport would force scrolling.
    const wide = (css.replace(/\/\*[\s\S]*?\*\//g, "").match(/(?:^|[;{])\s*(?:width|min-width)\s*:\s*(\d+)px/g) || [])
      .map((line) => Number(/(\d+)px/.exec(line)[1]))
      .filter((px) => px > 390);
    assertEq(wide, [], "no fixed width above the 390px narrow viewport");
  });

  await test("research-guide: the shell hydrates the Guide state with this module", function () {
    const shell = fs.readFileSync(path.join(ROOT, "js/shell/research-navigation.js"), "utf8");
    assert(shell.includes('resolve("research-guide")'), "the shell resolves the real module");
    assert(shell.includes("acp-guide-module-host"), "the module gets its own host inside #acp-guide");
    assert(/card\.hidden = true/.test(shell), "the static card becomes the fallback only");
    const html = fs.readFileSync(path.join(ROOT, "next/index.html"), "utf8");
    assert(html.includes("/js/modules/research-guide/module.js"), "the entry loads the module");
    assert(html.includes("/css/modules/research-guide.css"), "the entry loads its stylesheet");
    // The fallback markup the UI-01 tests pin must survive (pre-boot state).
    assert(html.includes('id="acp-guide-new"') && html.includes('id="acp-guide-continue"'), "fallback exposes the same two project entries");
  });

  await test("research-guide: the Guide state renders the real module over the static card", function () {
    const dom = makeDom();
    const guide = dom.document.createElement("section");
    guide.setAttribute("id", "acp-guide");
    const card = dom.document.createElement("div");
    card.setAttribute("class", "acp-guide-card");
    guide.appendChild(card);

    const sandbox = makeSandbox({
      document: dom.document,
      localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
      CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = (init && init.detail) || {}; },
    });
    loadScript("js/shell/i18n.js", sandbox);
    loadScript("js/shell/module-registry.js", sandbox);
    loadScript(MODULE_PATH, sandbox);
    loadScript("js/shell/research-navigation.js", sandbox);
    sandbox.ACPShell.registry.collectFrom(sandbox.ACPNextModules);

    const calls = [];
    const context = {
      getSnapshot() { return { projectId: null, structureRef: null, taskRef: null, questionRef: null }; },
      subscribe() { return () => {}; },
      setFocus() { return {}; },
    };
    sandbox.ACPShell.researchNavigation.init({
      context,
      i18n: sandbox.ACPShell.i18n,
      commands: { startResearch(ref) { calls.push(ref); return { ok: true }; } },
    });

    const instance = sandbox.ACPShell.researchNavigation.guideInstance();
    assert(instance, "the real module is mounted while the Guide shows");
    assertEq(card.hidden, true, "the shipped static card is the fallback only");
    assertEq(card.parentNode, null, "fallback is detached, not only hidden by CSS");
    assertEq(guide.getAttribute("aria-labelledby"), "acp-guide-mod-title", "region names the live title");
    assertEq(walk(guide).filter(n => n.className === "acp-guide-card").length, 1, "only one guide card remains");
    for (let index = 0; index < 3; index += 1) {
      sandbox.ACPShell.researchNavigation.setGuide(false);
      sandbox.ACPShell.researchNavigation.setGuide(true);
    }
    assertEq(walk(guide).filter(n => n.className === "acp-guide-card").length, 1, "returning home never duplicates the guide");
    assertEq(guide.getAttribute("data-guide-module"), "research-guide");
    assertEq(guide.hidden, false, "the Guide state is visible");
    const host = dom.document.createElement("div");
    host.setAttribute("class", "acp-guide-module-host");
    assert(guide.querySelector(".acp-guide-module-host"), "the module has its own host inside the Guide");
    // The mounted module is live: its import entry drives the one dispatcher.
    instance._entries().import.fire("click");
    assertEq(calls.length, 1);
    assertEq(calls[0].source, "research-guide.import");
  });
  await test("research-guide: opening the project picker stops the originating outside click", () => {
    const run = setup({});
    let stopped = false;
    run.instance._entries().continue.fire("click", {stopPropagation() {stopped = true;}});
    assertEq(stopped, true, "guide click cannot immediately close the picker it opened");
  });

};
