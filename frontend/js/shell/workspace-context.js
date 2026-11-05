/*
 * ACP Next Shell — WorkspaceContext (UI-01).
 * Authority: ACP_Frontend_UI01_Shell_Design_20261030.md + UI-00 module recipe
 * contract (embedded) + ACP_Frontend_DSH_Pluginization_Plan_20261102.md §13.16.9.
 *
 * The single source of truth for "what the user is looking at": projectId,
 * researchRef, taskRef {jobId, attempt}, structureRef, networkNodeId, the ACP3
 * `objectFocus` / `questionRef` pair, plus a monotonic `revision` and the
 * `source` of the last write.
 *
 * Rules (pinned by acp2_shell_context.test.js):
 *   - getSnapshot() returns a FROZEN shallow copy (object refs cloned) so module
 *     code cannot mutate the store;
 *   - subscribe(fn) → unsubscribe function; a throwing subscriber never
 *     breaks the others;
 *   - setFocus(patch, source) merges atomically and bumps revision exactly
 *     once per effective change;
 *   - a projectId change CLEARS taskRef / structureRef / researchRef /
 *     networkNodeId / objectFocus / questionRef (cross-project references are
 *     never carried over);
 *   - a setFocus whose values all equal the current snapshot does NOT bump
 *     revision and does NOT notify (prevents write-back feedback loops when a
 *     panel echoes the context it was handed).
 *
 * ACP3 (UI-01) EXTENSION — additive, never a second store:
 *   - `objectFocus: {kind, id, revision}` is the one object the user picked in
 *     the network/validation surface. `kind` uses WIRE names; see
 *     OBJECT_FOCUS_KINDS below. `networkNodeId` stays readable/writable for the
 *     legacy panels and is kept in sync by the navigation commands.
 *   - `questionRef` is the claim/question the task configuration was opened
 *     for. The task/structure/project facts stay here — never in
 *     research-navigation.js, which only reads snapshots of this store.
 */
window.ACPShell = window.ACPShell || {};
ACPShell.context = (function () {
  "use strict";

  var FOCUS_KEYS = ["researchRef", "taskRef", "structureRef", "networkNodeId", "editRef", "objectFocus", "questionRef"];
  // Ref-valued fields are handed out as clones (a caller mutating its copy
  // must never reach the store); scalars/strings are copied by value.
  var CLONE_KEYS = { taskRef: true, editRef: true, objectFocus: true, questionRef: true };

  /**
   * WIRE names for `objectFocus.kind`. The graph layer calls a transition state
   * `transition_state`; the UI label for it is "TS". The two names must never be
   * mixed: state is written/read with the wire name, and only the label helper
   * below turns it into user copy. No member of this map may be "ts".
   */
  var OBJECT_FOCUS_KINDS = {
    species: "species",
    structure: "structure",
    conformer: "conformer",
    transition_state: "transition_state",
    reaction: "reaction",
    task: "task"
  };
  // UI labels ONLY (rendered text, never stored, never sent to a server).
  var OBJECT_KIND_LABELS = { transition_state: "TS" };

  var state = {
    projectId: null,
    researchRef: null,
    taskRef: null,
    structureRef: null,
    networkNodeId: null,
    editRef: null,
    objectFocus: null,
    questionRef: null,
    revision: 0,
    source: "init"
  };

  var subscribers = [];

  function cloneRef(ref) {
    return ref && typeof ref === "object" ? Object.assign({}, ref) : ref;
  }

  function freezeSnapshot(s) {
    return Object.freeze({
      projectId: s.projectId,
      researchRef: s.researchRef,
      taskRef: cloneRef(s.taskRef),
      structureRef: s.structureRef,
      networkNodeId: s.networkNodeId,
      editRef: cloneRef(s.editRef),
      objectFocus: cloneRef(s.objectFocus),
      questionRef: cloneRef(s.questionRef),
      revision: s.revision,
      source: s.source
    });
  }

  function getSnapshot() {
    return freezeSnapshot(state);
  }

  function subscribe(fn) {
    if (typeof fn !== "function") return function () {};
    subscribers.push(fn);
    return function unsubscribe() {
      var idx = subscribers.indexOf(fn);
      if (idx >= 0) subscribers.splice(idx, 1);
    };
  }

  function sameValue(a, b) {
    if (a === b) return true;
    if (a == null || b == null) return a == b; // eslint-disable-line eqeqeq
    if (typeof a !== "object" || typeof b !== "object") return false;
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch (e) {
      return false;
    }
  }

  function notify(snapshot) {
    // Copy: a subscriber may unsubscribe (itself or others) mid-notify.
    subscribers.slice().forEach(function (fn) {
      try {
        fn(snapshot);
      } catch (error) {
        if (typeof console !== "undefined" && console.error) {
          console.error("WorkspaceContext subscriber failed", error);
        }
      }
    });
  }

  /**
   * Atomically merge `patch` into the focus snapshot.
   * Returns the new frozen snapshot (even when unchanged). Notifies only on
   * an effective change; revision increments exactly once per change.
   */
  function setFocus(patch, source) {
    patch = patch || {};
    var next = {
      projectId: state.projectId,
      researchRef: state.researchRef,
      taskRef: state.taskRef,
      structureRef: state.structureRef,
      networkNodeId: state.networkNodeId,
      editRef: state.editRef,
      objectFocus: state.objectFocus,
      questionRef: state.questionRef,
      revision: state.revision,
      source: state.source
    };
    var changed = false;

    if ("projectId" in patch && !sameValue(patch.projectId, next.projectId)) {
      next.projectId = patch.projectId == null ? null : patch.projectId;
      // Cross-project refs are never carried over.
      next.researchRef = null;
      next.taskRef = null;
      next.structureRef = null;
      next.networkNodeId = null;
      next.editRef = null;
      next.objectFocus = null;
      next.questionRef = null;
      changed = true;
    }

    FOCUS_KEYS.forEach(function (key) {
      if (!(key in patch)) return;
      var value = patch[key] == null ? null : patch[key];
      if (sameValue(value, next[key])) return;
      next[key] = CLONE_KEYS[key] ? cloneRef(value) : value;
      changed = true;
    });

    if (!changed) return freezeSnapshot(state);

    next.revision = state.revision + 1;
    next.source = typeof source === "string" && source ? source : "setFocus";
    state = next;
    var snapshot = freezeSnapshot(state);
    notify(snapshot);
    return snapshot;
  }

  /**
   * The cross-project reset as a patch — one write, used by the navigation
   * model when a project switch is confirmed. The projectId change already
   * clears these; this helper exists so a caller can also clear them WITHOUT
   * changing project (e.g. dropping a stale focus on an explicit "clear").
   */
  function clearedFocus() {
    return { researchRef: null, taskRef: null, structureRef: null, networkNodeId: null, editRef: null, objectFocus: null, questionRef: null };
  }

  /** Wire name check — an unknown kind is rejected rather than stored. */
  function isObjectFocusKind(kind) {
    return Object.prototype.hasOwnProperty.call(OBJECT_FOCUS_KINDS, String(kind));
  }

  /** UI label for a wire kind ("transition_state" → "TS"); unknown → the raw kind. */
  function objectFocusLabel(kind) {
    if (kind == null || kind === "") return "";
    var wire = String(kind);
    return Object.prototype.hasOwnProperty.call(OBJECT_KIND_LABELS, wire) ? OBJECT_KIND_LABELS[wire] : wire;
  }

  return {
    getSnapshot: getSnapshot,
    subscribe: subscribe,
    setFocus: setFocus,
    clearedFocus: clearedFocus,
    isObjectFocusKind: isObjectFocusKind,
    objectFocusLabel: objectFocusLabel,
    OBJECT_FOCUS_KINDS: OBJECT_FOCUS_KINDS
  };
})();
