/* ACP3 A-PR8 / UI-04 — the ONE shared viewer (plan §13.16.7).
 *
 * Pinned here:
 *   1. `molecular` is a compat ALIAS of Validation: both recipes resolve the
 *      viewer to the SAME `shared-viewer` instance id, and `execution` hosts
 *      exactly ONE viewer panel (never a second same-named viewer) — and, since
 *      §13.16.7, that ONE viewer is the `main` (left) column while
 *      `results-workspace` is the `side` (science) column;
 *   2. the shell loader creates exactly ONE instance for that instance id, and
 *      a second different id would be the only way to build a second one;
 *   3. the explicit ownership model — acquire / attach / detach / release —
 *      refuses a second live owner, records a detach BEFORE every re-attach,
 *      and keeps the viewer alive between detach and re-attach;
 *   4. exactly ONE result subscription exists at any time: consumers multiplex
 *      over it and the underlying subscription is dropped with the last one;
 *   5. the 3D "save as new initial structure" flow writes ONLY the
 *      structure-asset route — it never writes back the original output.xyz —
 *      and keeps the parent job/entry linkage and the edit operations.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const FRONTEND = path.resolve(__dirname, "..", "..");
const VIEWER_MODULE = "js/modules/molecule-viewer/module.js";

function readFrontend(rel) {
  return fs.readFileSync(path.join(FRONTEND, rel), "utf8");
}

module.exports.register = async function (h) {
  const { test, assert, assertEq, loadScript, makeSandbox } = h;

  function loadViewer(sandbox) {
    const box = sandbox || makeSandbox({});
    box.ACPNextModules = box.ACPNextModules || {};
    loadScript(VIEWER_MODULE, box);
    return box;
  }

  await test("UI-04 recipes: molecular is the Validation alias, not a second viewer", function () {
    const s = makeSandbox();
    loadScript("js/shell/recipes.js", s);
    const recipes = s.ACPShell.recipes;
    const execution = recipes.RECIPES.execution;
    const molecular = recipes.RECIPES.molecular;
    const execViewers = execution.panels.filter((p) => p.moduleId === "molecule-viewer");
    const molViewers = molecular.panels.filter((p) => p.moduleId === "molecule-viewer");
    assertEq(execViewers.length, 1, "execution hosts exactly one viewer panel");
    assertEq(molViewers.length, 1, "molecular hosts exactly one viewer panel");
    assertEq(execViewers[0].instanceId, "shared-viewer");
    assertEq(molViewers[0].instanceId, "shared-viewer", "same instance id → the same instance");
    // §13.16.7 (V3.1, supersedes §13.13): the viewer is the LEFT column.
    assertEq(execViewers[0].slot, "main", "the ONE viewer is the main column");
    assertEq(molecular.panels.filter((p) => p.slot === "side").length, 0, "molecular has no side viewer");
    // The validation composition owns the surface header and the science
    // column; the viewer is its sibling, never inside it.
    assertEq(execution.panels[0].moduleId, "molecule-viewer", "main is the viewer");
    assertEq(execution.panels.filter((p) => p.slot === "side")[0].moduleId, "results-workspace",
      "the science rail is the side column");
    assertEq(execution.panels.filter((p) => p.slot === "side").length, 1, "one side panel only");
    assertEq(execution.panels.length, 2, "one viewer + one science rail, nothing else");
    assertEq(recipes.surfaceForRoute("molecular").id, "validation", "molecular maps to Validation");
    assertEq(recipes.surfaceForRoute("execution").id, "validation");

    // The flip must not weaken single ownership: no recipe gained a second
    // viewer, and no other panel claims the viewer module or instance id.
    ["research", "drawing", "molecular", "config", "execution", "files"].forEach(function (id) {
      const panels = recipes.RECIPES[id].panels;
      assert(panels.filter((p) => p.moduleId === "molecule-viewer").length <= 1,
        id + " hosts at most one viewer panel");
      assert(panels.filter((p) => p.instanceId === "shared-viewer").length <= 1,
        id + " hosts at most one shared-viewer instance");
    });
    // Nor did the science rail become an `<aside>`-hosted second viewer: it is
    // the results-workspace module, on the side column.
    const rail = execution.panels.filter((p) => p.slot === "side")[0];
    assertEq(rail.moduleId, "results-workspace");
    assertEq(rail.instanceId, "exec-results");
    assert(rail.provides !== "viewer", "the science rail is not a viewer provider");
  });

  await test("UI-04 loader: one instance for one instance id, so a switch cannot build a second viewer", async function () {
    const s = makeSandbox();
    loadScript("js/shell/module-registry.js", s);
    loadScript("js/shell/module-loader.js", s);
    let created = 0;
    const mounted = [];
    const registered = s.ACPShell.registry.register(
      { id: "molecule-viewer", interfaceVersion: 1, version: "0.2.0", provides: ["structure.render"], binds: ["structureRef"] },
      function () {
        created += 1;
        return { mount() { mounted.push(created); }, updateContext() {}, suspend() {}, resume() {}, dispose() {} };
      }
    );
    assertEq(registered.ok, true, JSON.stringify(registered));
    const a = await s.ACPShell.loader.instantiate("molecule-viewer", "shared-viewer", {});
    const b = await s.ACPShell.loader.instantiate("molecule-viewer", "shared-viewer", {});
    assertEq(created, 1, "the factory ran once for the shared viewer");
    assertEq(a.instance === b.instance, true, "both surfaces receive the SAME instance");
    // A second instance id is the only thing that would create a second viewer —
    // which is exactly why both recipes must keep `shared-viewer`.
    await s.ACPShell.loader.instantiate("molecule-viewer", "shared-viewer-2", {});
    assertEq(created, 2, "a different instance id would be a second viewer");
  });

  await test("UI-04 slot: acquire / attach / detach / release with exactly one live owner", function () {
    const box = loadViewer();
    const slot = box.ACPViewerSlot;
    assert(!!slot, "the shared viewer slot is published");
    assertEq(slot.SLOT_ID, "shared-viewer");
    assertEq(slot.MODULE_ID, "molecule-viewer");
    slot.reset();

    const lease = slot.acquire("validation");
    assertEq(lease.ok, true);
    assertEq(slot.attach(lease.token).ok, true);
    assertEq(slot.stats().active, true);
    assertEq(slot.stats().instancesCreated, 1);

    // A second live owner is REFUSED instead of silently sharing the scene.
    const second = slot.acquire("molecular");
    assertEq(second.ok, false);
    assertEq(second.code, "E_VIEWER_HELD");
    assertEq(second.holder, "validation");
    assertEq(slot.stats().refusals, 1);
    assertEq(slot.stats().instancesCreated, 1, "a refusal never creates a second viewer");

    // Detach keeps the instance (the camera/frames survive) and only the
    // "active" flag moves.
    assertEq(slot.detach(lease.token, "workspace-hidden").ok, true);
    assertEq(slot.stats().active, false);
    assertEq(slot.stats().instancesCreated, 1, "detach does not dispose the viewer");

    assertEq(slot.attach(lease.token).ok, true);
    assertEq(slot.release(lease.token).ok, true);
    assertEq(slot.stats().holder, null);
    assertEq(slot.stats().releases, 1);
    // A released lease cannot act any more.
    assertEq(slot.attach(lease.token).ok, false);
    assertEq(slot.attach(lease.token).code, "E_NOT_OWNER");
  });

  await test("UI-04 slot: every re-attach is preceded by a detach (no overlap)", function () {
    const box = loadViewer();
    const slot = box.ACPViewerSlot;
    slot.reset();
    const lease = slot.acquire("validation");
    slot.attach(lease.token);
    // validation → network (panel suspended) → molecular (panel resumed) → …
    slot.detach(lease.token, "workspace-hidden");
    slot.attach(lease.token, "host-molecular");
    slot.detach(lease.token, "workspace-hidden");
    slot.attach(lease.token, "host-validation");
    const events = slot.events().map((e) => e.type);
    assertEq(events, ["acquire", "attach", "detach", "attach", "detach", "attach"]);
    for (let i = 1; i < events.length; i += 1) {
      if (events[i] !== "attach") continue;
      assert(events[i - 1] === "detach" || events[i - 1] === "acquire",
        "attach #" + i + " must follow a detach (got " + events[i - 1] + ")");
    }
    assertEq(slot.stats().attaches, 3);
    assertEq(slot.stats().detaches, 2);
    assertEq(slot.stats().instancesCreated, 1);
  });

  await test("UI-04 slot: ONE result subscription, multiplexed across surface switches", function () {
    const box = loadViewer();
    const slot = box.ACPViewerSlot;
    slot.reset();
    const seen = [];
    let underlying = 0;
    const listeners = [];
    const context = {
      getSnapshot: () => ({ revision: 0 }),
      subscribe(fn) { underlying += 1; listeners.push(fn); return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; }
    };
    const railConsumer = (snap) => seen.push(["rail", snap.revision]);
    const viewerConsumer = (snap) => seen.push(["viewer", snap.revision]);

    const offRail = slot.subscribeResults(railConsumer, context);
    const offViewer = slot.subscribeResults(viewerConsumer, context);
    assertEq(underlying, 1, "two consumers share ONE underlying subscription");
    assertEq(slot.stats().resultSubscriptions, 1);
    assertEq(slot.stats().resultConsumers, 2);

    // Re-subscribing the same listener (a remount of the rail) is a no-op.
    const offAgain = slot.subscribeResults(railConsumer, context);
    assertEq(underlying, 1);
    assertEq(slot.stats().resultConsumers, 2, "duplicate listener never doubles the fan-out");
    offAgain();

    listeners.forEach((fn) => fn({ revision: 7 }));
    assertEq(seen, [["rail", 7], ["viewer", 7]], "both consumers received the same snapshot once");

    // A surface switch: the rail unmounts (network) and comes back
    // (validation) while the viewer stays. The subscription is REUSED.
    offRail();
    assertEq(slot.stats().resultConsumers, 1);
    assertEq(underlying, 1, "the viewer keeps the one subscription alive");
    const offBack = slot.subscribeResults(railConsumer, context);
    assertEq(underlying, 1, "returning to Validation reuses the same subscription");
    assertEq(slot.stats().resultSubscriptions, 1);
    assertEq(slot.stats().resultConsumers, 2);

    // Only the LAST consumer releases it — and the next mount opens exactly one
    // again (never two).
    offBack();
    offViewer();
    assertEq(slot.stats().resultSubscriptions, 0, "the last consumer releases the subscription");
    const offFresh = slot.subscribeResults(railConsumer, context);
    assertEq(underlying, 2, "one new subscription, not a second live one");
    assertEq(slot.stats().resultSubscriptions, 1);
    offFresh();
  });

  await test("UI-04 slot: the viewer instance takes and releases the lease", function () {
    // Source-level wiring proof: the instance surface is the only writer of the
    // lease, and dispose releases it (so a later surface can acquire again).
    const source = readFrontend(VIEWER_MODULE);
    ["slot.acquire(", "slot.attach(", "slot.detach(", "slot.release("].forEach(function (needle) {
      assert(source.indexOf(needle) !== -1, "viewer wires " + needle);
    });
    assert(/mount: function[\s\S]{0,2600}slot\.acquire\(/.test(source), "mount acquires the lease");
    assert(/suspend: function[\s\S]{0,600}slot\.detach\(/.test(source), "suspend detaches");
    assert(/resume: function[\s\S]{0,600}slot\.attach\(/.test(source), "resume re-attaches");
    assert(/dispose: function[\s\S]{0,400}slot\.release\(/.test(source), "dispose releases");
    assert(source.indexOf("rootElement: function") !== -1, "the host can reach the rendered root");
    assert(source.indexOf("structureSource: function") !== -1, "the host can label the structure source");
  });

  await test("UI-04 viewer: an unsaved 3D edit is resolved before navigation", function () {
    // §13.16.7: "3D 编辑沿用不可变结果帧与另存新初始结构流程；离开前处理 dirty".
    const source = readFrontend(VIEWER_MODULE);
    assert(source.indexOf("registerDirtyProvider(") !== -1, "the viewer registers a dirty provider");
    const start = source.indexOf("function registerDirtyProvider()");
    assert(start > 0, "the registration is a named seam");
    const block = source.slice(start, source.indexOf("function cleanupMount()"));
    assertEq(/id:\s*"molecule-viewer"/.test(block), true, "it is registered under the module id");
    assert(/dirty:\s*function \(\) \{ return alive && hasLocalEditGeometry\(\); \}/.test(block),
      "the pending/applied local edit is the dirty state");
    assert(/decide:\s*function \(\) \{ return "keep-draft"; \}/.test(block),
      "leaving keeps the editable copy (the Viewer is only suspended, never disposed)");
    assert(/decision !== "discard"/.test(block), "a discard decision restores the immutable frame");
    assert(/rebuildOriginalFrameGeometry\(\)/.test(block), "the restore uses the existing frame rebuild");
    assert(block.indexOf("request") === -1, "the dirty path never writes anything");
    // …and the registration is torn down with the mount.
    const cleanup = source.slice(source.indexOf("function cleanupMount()"));
    assert(cleanup.indexOf("unregisterDirty()") !== -1, "dispose unregisters the provider");
  });

  await test("UI-04 3D edit: save-as-new-initial-structure never writes output.xyz", function () {
    const box = loadViewer();
    const p = box.ACPNextModules["molecule-viewer"]._internals;
    const source = readFrontend(VIEWER_MODULE);

    // 1. The asset route is the ONLY write target, and it is not a job path.
    assertEq(p.STRUCTURE_ASSETS_PATH, "/structure-assets");
    assert(p.STRUCTURE_ASSETS_PATH.indexOf("/jobs") === -1, "never a job-file route");
    assert(source.indexOf("output.xyz") === -1, "the module never names a job output file");
    assert(!/method:\s*["'](?:PUT|PATCH|DELETE)["']/.test(source), "no in-place edit route exists");
    // Exactly ONE write request exists in the whole module, and its URL is the
    // structure-asset route (every other request is a read).
    const posts = source.match(/method:\s*["']POST["']/g) || [];
    assertEq(posts.length, 1, "a single POST site");
    const postIndex = source.indexOf('method: "POST"');
    const postWindow = source.slice(Math.max(0, postIndex - 900), postIndex + 900);
    assert(postWindow.indexOf("requestFn(structureAssetsUrl(), options)") !== -1,
      "the only POST goes to the structure-asset route");

    // 2. A local edit is saved as a NEW asset: original geometry is untouched,
    //    the payload keeps the parent job/entry linkage and the edit operations.
    const atoms = [
      { elem: "C", x: 0, y: 0, z: 0 },
      { elem: "O", x: 1.2, y: 0, z: 0 }
    ];
    const edited = [
      { elem: "C", x: 0, y: 0, z: 0 },
      { elem: "O", x: 1.4, y: 0, z: 0 }
    ];
    const transaction = {
      type: "distance",
      atomIds: [0, 1],
      beforeAtoms: atoms,
      afterAtoms: edited,
      movedAtomIds: [1]
    };
    const built = p.buildStructureAssetPayload({
      atoms: edited,
      transactions: [transaction],
      parentJobId: "20261030_001_optimize_demo",
      parentEntryId: "opt-frame-0",
      projectId: "proj-a",
      name: "edited structure",
      createdAt: "2026-11-05T00:00:00Z"
    });
    assertEq(built.ok, true, JSON.stringify(built));
    assert(built.body.xyz_text.indexOf("C") === 0 || /\n/.test(built.body.xyz_text), "a new xyz body was built");
    assert(built.body.xyz_text.indexOf("1.40") !== -1, "the edited coordinate is the one written");
    assertEq(built.body.parent_job_id, "20261030_001_optimize_demo", "the original task stays linked");
    assertEq(built.body.parent_entry_id, "opt-frame-0", "the original frame stays linked");
    assertEq(built.body.project_id, "proj-a");
    assertEq(built.body.edit_operations.length, 1);
    assertEq(built.body.delete_allowed, undefined, "no destructive field is sent");
    assertEq(atoms[1].x, 1.2, "the source geometry was not mutated");

    // 3. Saving the untouched original is refused: there is no "overwrite the
    //    result frame" path at all.
    const refused = p.buildStructureAssetPayload({ atoms: atoms, transactions: [] });
    assertEq(refused.ok, false);
    assertEq(refused.reason, "no_committed_edit");
  });
};
