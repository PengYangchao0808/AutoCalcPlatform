/* ACP3 A-PR8 / UI-04 — task-sidebar visibility policy (plan §13.16.7).
 *
 * The old always-on right task list must stop duplicating the current task on
 * the Validation surface, and that decision is ONE policy in
 * shell/global-regions.js — never a CSS hide. Pinned here:
 *   1. a surface can fold the region away by policy, and the region says so via
 *      `data-task-policy` (the decision) plus the existing collapsed class (the
 *      rendering);
 *   2. while hidden the region's context subscription is DROPPED, the mounted
 *      module is suspended (its poll stops) and focus leaves the panel;
 *   3. showing it again restores the SAME instance (no second mount) and
 *      re-subscribes exactly once;
 *   4. an explicit open outranks the policy, and the next surface change
 *      re-applies that surface's default;
 *   5. no other shell file and no stylesheet carries this policy.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const FRONTEND = path.resolve(__dirname, "..", "..");

module.exports.register = async function (h) {
  const { test, assert, assertEq, loadScript, makeSandbox } = h;

  function node(id) {
    return {
      id, children: [], hidden: false, textContent: "", attrs: {}, parentNode: null,
      style: { props: {}, setProperty(k, v) { this.props[k] = v; } },
      classList: {
        values: new Set(),
        add(v) { this.values.add(v); },
        remove(v) { this.values.delete(v); },
        toggle(v, on) { if (on) this.values.add(v); else this.values.delete(v); },
        contains(v) { return this.values.has(v); }
      },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
      removeAttribute(k) { delete this.attrs[k]; },
      appendChild(n) { n.parentNode = this; this.children.push(n); return n; },
      replaceChildren(...nodes) { this.children = []; nodes.forEach((n) => this.appendChild(n)); },
      addEventListener(type, fn) { (this.listeners || (this.listeners = {}))[type] = fn; },
      removeEventListener() {},
      click() { if (this.listeners && this.listeners.click) this.listeners.click(); },
      focus() { this.focused = true; }
    };
  }

  const IDS = ["acp-shell", "acp-next-body", "acp-next-task-host", "acp-next-task-sash", "acp-next-task-mode",
    "acp-next-task-open", "acp-next-task-close", "acp-next-task-rail", "acp-next-status", "acp-shell-main", "acp-next-job-edit"];

  function setup() {
    const nodes = {};
    IDS.forEach((id) => { nodes[id] = node(id); });
    nodes["acp-shell"].clientWidth = 1302;
    const listeners = {};
    const store = {};
    const doc = {
      getElementById: (id) => nodes[id] || null,
      createElement: () => node(""),
      addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
      removeEventListener() {},
      activeElement: null
    };
    const sandbox = makeSandbox({ document: doc });
    sandbox.ACPShell = {
      env: { doc: () => doc, storage: { get: (k) => store[k], set: (k, v) => { store[k] = v; } } },
      commands: {}, i18n: {}
    };
    loadScript("js/shell/global-regions.js", sandbox);
    const subs = [];
    let snapshot = { taskRef: { jobId: "job-1", attempt: 2 }, revision: 0 };
    const context = {
      getSnapshot: () => snapshot,
      subscribe(fn) { subs.push(fn); return () => { const i = subs.indexOf(fn); if (i >= 0) subs.splice(i, 1); }; },
      set(next) { snapshot = Object.assign({}, snapshot, next); subs.slice().forEach((fn) => fn(snapshot)); },
      count: () => subs.length
    };
    const calls = { mount: 0, suspend: 0, resume: 0 };
    const loader = {
      instantiate(moduleId, instanceId) {
        return Promise.resolve({
          instance: {
            mount() { calls.mount += 1; },
            updateContext() {},
            resize() {},
            suspend() { calls.suspend += 1; },
            resume() { calls.resume += 1; },
            dispose() {}
          }
        });
      }
    };
    sandbox.ACPShell.globalRegions.init({ context, loader });
    return { sandbox, nodes, context, calls, regions: sandbox.ACPShell.globalRegions, store };
  }

  await test("UI-04 sidebar: one policy hides the task region on Validation and nothing is duplicated", async function () {
    const t = setup();
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    assertEq(t.calls.mount, 1, "the task list mounted once");
    assertEq(t.regions.lifecycle().subscribed, false, "initial dock is collapsed");
    t.regions.setTasks(true);
    assertEq(t.context.count(), 1, "explicit open subscribes");

    const applied = t.regions.setSurface("validation");
    assertEq(applied.changed, true);
    assertEq(t.regions.policy().rail, "hidden");
    assertEq(t.regions.policy().reason, "validation-owns-current-task");
    assertEq(t.regions.isVisible(), false, "the Validation surface folds the rail away");
    // The DECISION is an attribute; the class is only its rendering.
    assertEq(t.nodes["acp-shell"].getAttribute("data-task-policy"), "hidden");
    assertEq(t.nodes["acp-shell"].getAttribute("data-task-policy-reason"), "validation-owns-current-task");
    assertEq(t.nodes["acp-next-task-rail"].getAttribute("inert"), "");
    assertEq(t.nodes["acp-next-task-rail"].getAttribute("aria-hidden"), "true");
    assertEq(t.nodes["acp-next-task-open"].getAttribute("aria-expanded"), "false");
    // The lifecycle followed the policy: subscription dropped, poll suspended.
    assertEq(t.context.count(), 0, "hiding cancels the task subscription");
    assertEq(t.regions.lifecycle().subscribed, false);
    assertEq(t.calls.suspend, 2, "hiding suspends the task module (its poll stops)");
    assertEq(t.calls.mount, 1, "hiding never remounts anything");
    t.regions.dispose();
  });

  await test("UI-04 sidebar: returning to the network restores the SAME instance and one subscription", async function () {
    const t = setup();
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    t.regions.setSurface("validation");
    assertEq(t.context.count(), 0);
    t.regions.setSurface("chemical-network");
    assertEq(t.regions.isVisible(), false, "network starts collapsed too");
    assertEq(t.context.count(), 0);
    t.regions.setTasks(true);
    assertEq(t.regions.isVisible(), true);
    assertEq(t.nodes["acp-shell"].getAttribute("data-task-policy"), "hidden");
    assertEq(t.nodes["acp-next-task-rail"].getAttribute("aria-hidden"), null);
    assertEq(t.calls.mount, 1, "still ONE task-list instance");
    assertEq(t.context.count(), 1, "exactly one subscription again");
    assertEq(t.calls.resume, 1, "the module resumed rather than remounting");
    // Repeating the same surface is a no-op (no extra subscribe/suspend churn).
    t.regions.setSurface("chemical-network");
    assertEq(t.context.count(), 1);
    assertEq(t.calls.resume, 1);
    t.regions.dispose();
  });

  await test("UI-04 sidebar: an explicit open outranks the policy until the surface changes", async function () {
    const t = setup();
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    t.regions.setSurface("validation");
    assertEq(t.regions.isVisible(), false);
    t.regions.setTasks(true);
    assertEq(t.regions.isVisible(), true, "the user can always open the task list");
    assertEq(t.regions.policy().override, true);
    assertEq(t.context.count(), 1, "the subscription comes back with it");
    t.regions.setTasks(false);
    assertEq(t.regions.isVisible(), false);
    // The next surface change re-applies that surface's own default.
    t.regions.setSurface("validation");
    assertEq(t.regions.policy().override, false);
    t.regions.setTasks(true);
    t.regions.setSurface("research-canvas");
    assertEq(t.regions.policy().rail, "hidden");
    assertEq(t.regions.isVisible(), false);
    t.regions.setSurface("validation");
    assertEq(t.regions.policy().override, false, "a surface change clears the override");
    t.regions.dispose();
  });

  await test("UI-04 sidebar: focus leaves a hidden region instead of staying on an inert panel", async function () {
    const t = setup();
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    const inside = node("row");
    inside.focus = function () { this.focused = true; };
    t.nodes["acp-next-task-rail"].appendChild(inside);
    // The fake document reports the rail row as the active element.
    const doc = t.sandbox.document;
    doc.activeElement = inside;
    t.regions.setSurface("validation");
    assertEq(t.regions.isVisible(), false);
    assertEq(t.nodes["acp-next-task-open"].focused, true, "focus moved to the opener");
    t.regions.dispose();
  });

  await test("UI-04 sidebar: the policy is one shell decision, not a CSS hide", function () {
    const shellDir = path.join(FRONTEND, "js", "shell");
    const owners = fs.readdirSync(shellDir)
      .filter((name) => name.endsWith(".js"))
      .filter((name) => fs.readFileSync(path.join(shellDir, name), "utf8").indexOf("validation-owns-current-task") !== -1);
    assertEq(owners, ["global-regions.js"], "only global-regions.js owns the visibility policy");
    const cssDir = path.join(FRONTEND, "css", "shell");
    const offenders = fs.readdirSync(cssDir)
      .filter((name) => name.endsWith(".css"))
      .filter((name) => {
        const css = fs.readFileSync(path.join(cssDir, name), "utf8");
        return /data-workspace="execution"[^{]*acp-next-task-rail/.test(css);
      });
    assertEq(offenders, [], "no stylesheet hides the task rail on the Validation surface");
    // The region exposes the decision + lifecycle, so a test (or the next
    // surface) can read it without scraping classes.
    const t = setup();
    const api = t.regions.lifecycle();
    assert(api.surfacePolicy.validation, "the policy table is published");
    assertEq(api.surfacePolicy.validation.rail, "hidden");
    t.regions.dispose();
  });
};
