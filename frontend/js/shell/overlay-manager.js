/* ACP Next Shell — unified overlay owner (ACP-NEXT §4 弹层).
 *
 * ONE owner for the shell popovers and panels: the settings menu, the current
 * view menu, the layout editor dialog and the platform panels. The rules are
 * the same for every owner, so no button invents its own positioning, focus or
 * escape handling:
 *
 *   - MUTUAL EXCLUSION: opening one overlay closes whichever one was open. The
 *     shell never stacks a menu on top of a dialog or a panel.
 *   - COLLISION FIT: a popover is placed against the trigger's viewport rect
 *     and clamped inside the `.acp-shell` container with at least 8 px on both
 *     sides, never above the container's top edge. Its height is capped at
 *     `min(70dvh, 560px)` and the overflow scrolls inside the popover.
 *   - NARROW PANE: below 480 px (container OR window) a popover/panel becomes a
 *     bottom sheet and a modal stays a centred dialog. No control is ever
 *     clipped out of the pane.
 *   - FOCUS: the trigger is remembered, Tab is trapped inside the active
 *     overlay, and closing restores focus to the trigger (or to the trigger of
 *     the menu the opener lived in).
 *   - ESCAPE: one document-level handler closes the active overlay; a dirty
 *     layout draft asks first.
 *
 * Owners register a spec instead of touching these rules:
 *
 *   overlayManager.register("settings-menu", {
 *     kind: "menu", align: "right", width: 284,
 *     trigger: function () { return settingsButton; },
 *     element: function () { return settingsMenu; },
 *     onOpen: function () { ... },       // owner applies its open state
 *     onClose: function () { ... },      // owner applies its closed state
 *     isDirty: function () { return false; } // optional: confirm before close
 *   });
 *
 * Every hook is optional; the manager never reaches into an owner's markup.
 * Without this file the shell modules keep their local fallbacks, so the file
 * is additive and never a boot prerequisite.
 */
window.ACPShell = window.ACPShell || {};
ACPShell.overlayManager = (function () {
  "use strict";

  var MIN_EDGE = 8;            // px between an overlay and the container edge
  var GAP = 7;                 // px between the trigger and its popover
  var NARROW_BREAKPOINT = 480; // container OR window width below this → sheet
  var MAX_VIEWPORT_RATIO = 0.70;
  var MAX_OVERLAY_HEIGHT = 560;

  var registry = {};           // id -> registered spec
  var active = null;           // { id, opener, placement }
  var initialized = false;
  var trapHandler = null, escHandler = null, resizeHandler = null;

  function docRoot() {
    return ACPShell.env ? ACPShell.env.doc() : (typeof document !== "undefined" ? document : null);
  }
  function winRoot() {
    return ACPShell.env ? ACPShell.env.win() : (typeof window !== "undefined" ? window : null);
  }
  function byId(id) {
    var d = docRoot();
    return d && typeof d.getElementById === "function" ? d.getElementById(id) : null;
  }
  function toNumber(value, fallback) {
    var number = Number(value);
    return isFinite(number) ? number : fallback;
  }
  function clamp(value, min, max) {
    if (max < min) return min;
    if (value < min) return min;
    if (value > max) return max;
    return value;
  }
  function round(value) { return Math.round(toNumber(value, 0)); }

  /* ── geometry ──────────────────────────────────────────────────────── */

  function rectOf(node) {
    if (!node || typeof node.getBoundingClientRect !== "function") return null;
    var raw = null;
    try { raw = node.getBoundingClientRect(); } catch (error) { return null; }
    if (!raw) return null;
    var left = toNumber(raw.left, 0), top = toNumber(raw.top, 0);
    var width = toNumber(raw.width, toNumber(raw.right, left) - left);
    var height = toNumber(raw.height, toNumber(raw.bottom, top) - top);
    return { left: left, top: top, width: width, height: height, right: left + width, bottom: top + height };
  }
  function viewportRect() {
    var w = winRoot(), d = docRoot();
    var width = toNumber(w && w.innerWidth, 0);
    var height = toNumber(w && w.innerHeight, 0);
    if (!width && d && d.documentElement) width = toNumber(d.documentElement.clientWidth, 0);
    if (!height && d && d.documentElement) height = toNumber(d.documentElement.clientHeight, 0);
    if (!width) width = 1024;
    if (!height) height = 768;
    return { left: 0, top: 0, width: width, height: height, right: width, bottom: height };
  }
  function containerRect() {
    var rect = rectOf(byId("acp-shell"));
    if (rect && rect.width > 0 && rect.height > 0) return rect;
    return viewportRect();
  }

  /**
   * Pure placement decision (the test seam): no DOM writes, deterministic.
   * `spec` = { viewport, container, trigger, width, kind, align, margin, gap }.
   * Returns { mode: "popover"|"sheet"|"dialog", left, top, width, maxHeight }.
   * In sheet/dialog mode `left`/`width` describe the overlays inside the
   * container and `bottom` is the sheet's offset; popover mode has `top`.
   */
  function computePlacement(spec) {
    spec = spec || {};
    var viewport = spec.viewport || viewportRect();
    var container = spec.container || viewport;
    var trigger = spec.trigger || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    var margin = spec.margin != null ? toNumber(spec.margin, MIN_EDGE) : MIN_EDGE;
    var gap = spec.gap != null ? toNumber(spec.gap, GAP) : GAP;
    var kind = spec.kind === "dialog" || spec.kind === "panel" ? spec.kind : "popover";
    var align = spec.align === "left" ? "left" : "right";
    var innerWidth = Math.max(0, container.width - margin * 2);
    var innerHeight = Math.max(0, container.height - margin * 2);
    var heightCap = Math.min(Math.round(viewport.height * MAX_VIEWPORT_RATIO), MAX_OVERLAY_HEIGHT);
    var narrow = viewport.width < NARROW_BREAKPOINT || container.width < NARROW_BREAKPOINT;
    var wanted = toNumber(spec.width, kind === "popover" ? 284 : 400);
    var width = Math.max(0, Math.min(wanted, innerWidth));

    if (narrow && kind === "dialog") {
      // A modal never turns into a bottom sheet: it stays a centred dialog
      // that fits the pane.
      return {
        mode: "dialog", kind: kind,
        left: container.left + margin,
        top: container.top + margin,
        width: width,
        maxHeight: Math.min(heightCap, innerHeight)
      };
    }
    if (narrow) {
      // Menu/panel → bottom sheet pinned to the container's lower edge.
      return {
        mode: "sheet", kind: kind,
        left: container.left + margin,
        width: innerWidth,
        bottom: margin,
        maxHeight: Math.min(heightCap, innerHeight)
      };
    }
    if (kind === "dialog") {
      // A modal is always a centred dialog (wide and narrow alike); only its
      // height is capped so it fits the pane.
      return {
        mode: "dialog", kind: kind,
        left: container.left + margin,
        top: container.top + margin,
        width: Math.min(width, innerWidth),
        maxHeight: Math.min(heightCap, innerHeight)
      };
    }
    if (kind === "panel") {
      // The platform panel has its own (wide) side-sheet geometry in CSS; the
      // owner only has to know it is not an anchored popover.
      return { mode: "panel", kind: kind, width: innerWidth, maxHeight: Math.min(heightCap, innerHeight) };
    }

    // Desktop popover: right-aligned to the trigger for settings-style menus,
    // left-aligned for the current-view menu. Then clamp inside the container.
    var left = align === "right" ? trigger.right - width : trigger.left;
    var minLeft = container.left + margin;
    var maxLeft = container.left + container.width - margin - width;
    left = clamp(left, minLeft, Math.max(minLeft, maxLeft));

    var minTop = container.top + margin;
    var bottomLimit = container.top + container.height - margin;
    var top = Math.max(trigger.bottom + gap, minTop);
    var spaceBelow = bottomLimit - top;
    var spaceAbove = trigger.top - gap - minTop;
    if (spaceBelow < Math.min(160, heightCap) && spaceAbove > spaceBelow) {
      // Flip above the trigger when there is no usable room below (a topbar
      // button near the bottom of a very short pane still opens upward).
      top = Math.max(minTop, trigger.top - gap - Math.min(heightCap, spaceAbove));
      spaceBelow = trigger.top - gap - top;
    }
    var maxHeight = Math.max(0, Math.min(heightCap, spaceBelow));
    return {
      mode: "popover", kind: kind,
      left: left,
      top: Math.max(top, minTop),
      width: width,
      maxHeight: maxHeight,
      align: align
    };
  }

  /**
   * Write a placement onto an element. `originRect` is the offset parent's
   * rect, used to translate viewport coordinates into absolute coordinates for
   * anchored popovers. Sheet/dialog modes are pure CSS: only the mode flag is
   * written, so the stylesheet owns the responsive geometry.
   */
  function applyPlacement(el, placement, originRect) {
    if (!el) return placement;
    if (el.setAttribute) {
      el.setAttribute("data-acp-overlay-mode", placement.mode);
      el.setAttribute("data-acp-overlay-kind", placement.kind || "popover");
    }
    var style = el.style;
    if (!style) return placement;
    if (placement.mode === "popover") {
      var originLeft = originRect ? toNumber(originRect.left, 0) : 0;
      var originTop = originRect ? toNumber(originRect.top, 0) : 0;
      style.position = "absolute";
      style.right = "auto";
      style.left = round(placement.left - originLeft) + "px";
      style.top = round(placement.top - originTop) + "px";
      style.width = round(placement.width) + "px";
      style.maxHeight = round(placement.maxHeight) + "px";
      style.overflowY = "auto";
    } else {
      // Responsive CSS owns sheet/dialog geometry; clear any anchored inline
      // geometry a previous (wide) pass may have left behind.
      style.position = "";
      style.left = "";
      style.right = "";
      style.top = "";
      style.bottom = "";
      style.width = "";
      style.maxHeight = "";
      style.overflowY = "";
    }
    return placement;
  }

  /* ── focus helpers ─────────────────────────────────────────────────── */

  function isHidden(node) {
    var current = node, guard = 0;
    while (current && guard < 200) {
      if (current.hidden) return true;
      if (current.getAttribute && current.getAttribute("aria-hidden") === "true") return true;
      current = current.parentNode;
      guard += 1;
    }
    return false;
  }
  function contains(root, node) {
    var current = node, guard = 0;
    while (current && guard < 400) {
      if (current === root) return true;
      current = current.parentNode;
      guard += 1;
    }
    return false;
  }
  function focusNode(node) {
    if (!node || typeof node.focus !== "function" || isHidden(node)) return false;
    try { node.focus(); return true; } catch (error) { return false; }
  }
  function focusableSelector() {
    return "button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex='0']";
  }
  function focusables(root) {
    if (!root || typeof root.querySelectorAll !== "function") return [];
    var list = [];
    try { list = Array.prototype.slice.call(root.querySelectorAll(focusableSelector())); } catch (error) { list = []; }
    return list.filter(function (node) { return !isHidden(node); });
  }
  /**
   * Resolve the element focus should return to. If the opener lived inside a
   * registered overlay that is now closed (a settings-menu item, for instance),
   * the overlay's own trigger is the visible place to land instead.
   */
  function restoreTarget(opener) {
    if (!opener) return null;
    var node = opener;
    Object.keys(registry).forEach(function (id) {
      var spec = registry[id];
      if (!spec || typeof spec.element !== "function") return;
      var element = null;
      try { element = spec.element(); } catch (error) { element = null; }
      if (!element || !contains(element, node)) return;
      var trigger = null;
      try { trigger = spec.trigger ? spec.trigger() : null; } catch (error) { trigger = null; }
      if (trigger) node = trigger;
    });
    return isHidden(node) ? null : node;
  }
  function restoreFocus(opener) {
    var target = restoreTarget(opener);
    if (target) return focusNode(target);
    return false;
  }

  /* ── registry / lifecycle ──────────────────────────────────────────── */

  function overlayElement(id) {
    var spec = registry[id];
    if (!spec) return null;
    try { return typeof spec.element === "function" ? spec.element() : spec.element || null; } catch (error) { return null; }
  }
  function overlayTrigger(id) {
    var spec = registry[id];
    if (!spec) return null;
    try { return typeof spec.trigger === "function" ? spec.trigger() : spec.trigger || null; } catch (error) { return null; }
  }
  function openOverlay(id, options) {
    options = options || {};
    // Single-layer rule: an open task drawer is an overlay too, so it yields to
    // the menu/dialog/panel the user just asked for.
    var regions = window.ACPShell && ACPShell.globalRegions;
    if (regions && typeof regions.isVisible === "function" && typeof regions.setTasks === "function"
      && regions.isVisible() && typeof regions.mode === "function" && regions.mode() === "drawer") {
      regions.setTasks(false);
    }
    if (active && active.id !== id) close(active.id, { force: true, restoreFocus: false });
    var spec = registry[id];
    if (!spec) return false;
    var element = overlayElement(id);
    if (!element) return false;
    var placement = null;
    if (typeof spec.onOpen === "function") {
      try { spec.onOpen({ id: id, trigger: options.trigger || null }); } catch (error) { /* owner state only */ }
    }
    // The owner may (re)create its element inside onOpen.
    element = overlayElement(id) || element;
    if (spec.position !== false && element) {
      var trigger = options.trigger || overlayTrigger(id);
      var triggerRect = rectOf(trigger);
      var container = containerRect();
      var origin = rectOf(element.parentNode);
      placement = computePlacement({
        viewport: viewportRect(),
        container: container,
        trigger: triggerRect || { left: container.left, top: container.top, right: container.left, bottom: container.top },
        width: spec.width,
        kind: spec.kind,
        align: spec.align,
        margin: spec.margin,
        gap: spec.gap
      });
      applyPlacement(element, placement, origin);
    }
    active = { id: id, opener: options.trigger || overlayTrigger(id), placement: placement };
    if (options.focus !== false) trapFocus(element);
    return true;
  }

  function close(id, options) {
    options = options || {};
    if (!active || (id && active.id !== id)) {
      // Closing an owner that the manager is not tracking: let the owner put
      // its own state back without stealing the active overlay.
      var spec = registry[id];
      if (spec && !options.viaManager && typeof spec.onClose === "function") {
        try { spec.onClose({ id: id, reason: options.reason || "close" }); } catch (error) { /* owner state only */ }
      }
      return false;
    }
    var current = active;
    var spec = registry[current.id];
    if (spec && typeof spec.isDirty === "function" && !options.force) {
      var dirty = false;
      try { dirty = !!spec.isDirty(); } catch (error) { dirty = false; }
      if (dirty) {
        var w = winRoot();
        var confirm = w && typeof w.confirm === "function" ? w.confirm : null;
        var question = (spec.dirtyMessage && spec.dirtyMessage()) || "Discard unsaved changes?";
        var proceed = confirm ? !!confirm(question) : true;
        if (!proceed) return false;
      }
    }
    releaseTrap();
    active = null;
    if (spec && typeof spec.onClose === "function") {
      try { spec.onClose({ id: current.id, reason: options.reason || "close" }); } catch (error) { /* owner state only */ }
    }
    if (options.restoreFocus !== false) restoreFocus(current.opener);
    return true;
  }

  function toggle(id, trigger) {
    if (active && active.id === id) return close(id);
    return openOverlay(id, { trigger: trigger || overlayTrigger(id) });
  }

  function closeAll(options) {
    if (!active) return false;
    return close(active.id, options);
  }

  function repristinate(id) {
    // Re-place an overlay after a resize: geometry is a read, never a relayout.
    if (!active || active.id !== id) return null;
    var element = overlayElement(id);
    var spec = registry[id];
    if (!element || !spec) return null;
    var placement = computePlacement({
      viewport: viewportRect(),
      container: containerRect(),
      trigger: rectOf(active.opener) || { left: 0, top: 0, right: 0, bottom: 0 },
      width: spec.width,
      kind: spec.kind,
      align: spec.align,
      margin: spec.margin,
      gap: spec.gap
    });
    applyPlacement(element, placement, rectOf(element.parentNode));
    active.placement = placement;
    return placement;
  }

  /* ── focus trap + Escape ───────────────────────────────────────────── */

  function releaseTrap() {
    var d = docRoot();
    if (d) {
      if (trapHandler && typeof d.removeEventListener === "function") d.removeEventListener("keydown", trapHandler);
      if (escHandler && typeof d.removeEventListener === "function") d.removeEventListener("keydown", escHandler);
    }
    trapHandler = null;
    escHandler = null;
  }
  function trapFocus(element) {
    releaseTrap();
    var d = docRoot();
    if (!element || !d || typeof d.addEventListener !== "function") return;
    trapHandler = function (event) {
      if (!event || !active) return;
      if (event.key !== "Tab") return;
      if (event.defaultPrevented) return; // an owner-level trap already handled it
      var target = overlayElement(active.id);
      if (!target) return;
      var list = focusables(target);
      if (!list.length) return;
      var activeElement = d.activeElement;
      var first = list[0], last = list[list.length - 1];
      var inside = contains(target, activeElement);
      if (event.shiftKey) {
        if (!inside || activeElement === first) {
          if (typeof event.preventDefault === "function") event.preventDefault();
          focusNode(last);
        }
      } else if (!inside || activeElement === last) {
        if (typeof event.preventDefault === "function") event.preventDefault();
        focusNode(first);
      }
    };
    escHandler = function (event) {
      if (!event || event.key !== "Escape" || !active) return;
      if (event.defaultPrevented) return;
      if (typeof event.preventDefault === "function") event.preventDefault();
      if (typeof event.stopPropagation === "function") event.stopPropagation();
      closeAll({ restoreFocus: true, reason: "escape" });
    };
    d.addEventListener("keydown", trapHandler);
    d.addEventListener("keydown", escHandler);
  }

  function onResize() {
    if (!active) return;
    repristinate(active.id);
  }

  /* ── public API ────────────────────────────────────────────────────── */

  function register(id, spec) {
    if (!id || !spec) return null;
    registry[id] = spec;
    return function unregister() {
      if (active && active.id === id) close(id, { force: true, restoreFocus: false });
      delete registry[id];
    };
  }
  function init() {
    if (initialized) return api;
    initialized = true;
    var w = winRoot();
    if (w && typeof w.addEventListener === "function") w.addEventListener("resize", onResize);
    return api;
  }
  function dispose() {
    closeAll({ force: true, restoreFocus: false });
    releaseTrap();
    var w = winRoot();
    if (w && typeof w.removeEventListener === "function") w.removeEventListener("resize", onResize);
    registry = {};
    initialized = false;
  }

  var api = {
    init: init,
    dispose: dispose,
    register: register,
    open: openOverlay,
    close: close,
    toggle: toggle,
    closeAll: closeAll,
    isOpen: function (id) { return !!active && (!id || active.id === id); },
    activeId: function () { return active ? active.id : null; },
    placement: function () { return active ? active.placement : null; },
    reposition: function (id) { return repristinate(id || (active && active.id)); },
    // pure seams (tests + owners)
    _computePlacement: computePlacement,
    _applyPlacement: applyPlacement,
    _geometry: function () { return { viewport: viewportRect(), container: containerRect() }; },
    _constants: Object.freeze({
      MIN_EDGE: MIN_EDGE,
      NARROW_BREAKPOINT: NARROW_BREAKPOINT,
      MAX_OVERLAY_HEIGHT: MAX_OVERLAY_HEIGHT,
      MAX_VIEWPORT_RATIO: MAX_VIEWPORT_RATIO
    })
  };
  return api;
})();
