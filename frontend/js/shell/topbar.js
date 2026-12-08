/* Topbar: three-surface navigation + one current-view menu + one settings menu;
 * no duplicated module instances.
 *
 * ACP3 A-PR7+8 (UI-01, plan §13.16.2): the topbar renders the shell's
 * three-surface nav (机理绘图 Canvas / 化学网络 Network / 验证工作台
 * Validation) from `ACPShell.recipes.surfaces()` — the single mapping table —
 * and keeps the legacy six-route menu as the compat entry. `config` and `files`
 * are MODES and are deliberately NOT surface buttons.
 *
 * The topbar owns NO navigation state: it asks
 * `ACPShell.commands.switchSurface()` (the one dispatcher) and reads the
 * current surface back from the route `layout.showWorkspace` reports. */
window.ACPShell = window.ACPShell || {};
ACPShell.topbar = (function () {
  "use strict";
  var VIEWS = {
    research: { icon: "acp-i-view-network", key: "shell.workspace.research", shortKey: "shell.workspace.short.network", short: "网络" },
    drawing: { icon: "acp-i-view-import", key: "shell.workspace.drawing", shortKey: "shell.workspace.short.drawing", short: "导入" },
    molecular: { icon: "acp-i-view-structure", key: "shell.workspace.molecular", shortKey: "shell.workspace.short.molecular", short: "3D" },
    config: { icon: "acp-i-view-config", key: "shell.workspace.config", shortKey: "shell.workspace.short.config", short: "配置" },
    execution: { icon: "acp-i-view-results", key: "shell.workspace.execution", shortKey: "shell.workspace.short.execution", short: "结果" },
    files: { icon: "acp-i-view-files", key: "shell.workspace.files", shortKey: "shell.workspace.short.files", short: "文件" }
  };
  var initialized = false, i18n = null, viewButton = null, viewMenu = null, settingsButton = null, settingsMenu = null, currentView = "research";
  var surfaceNav = null, surfaceSelectBtn = null, surfaceMenu = null, surfaceCurrentName = null, surfaceCurrentIcon = null;
  var surfaceItems = [], surfaceMenuItems = [], currentSurface = "chemical-network", surfaceMenuOpen = false, navUnsub = null;
  function doc() { return ACPShell.env ? ACPShell.env.doc() : document; }
  function t(key) { try { return i18n ? i18n.t(key) : key; } catch (e) { return key; } }
  function recipes() { return window.ACPShell && ACPShell.recipes ? ACPShell.recipes : null; }
  function commands() { return window.ACPShell && ACPShell.commands ? ACPShell.commands : null; }
  function navigation() { return window.ACPShell && ACPShell.researchNavigation ? ACPShell.researchNavigation : null; }
  /* The shell's ONE overlay owner (js/shell/overlay-manager.js). When the file
   * is absent the menus keep the historical local behaviour below, so this
   * module never depends on load order. */
  function overlays() { return window.ACPShell && ACPShell.overlayManager && typeof ACPShell.overlayManager.open === "function" ? ACPShell.overlayManager : null; }
  function menuId(menu) {
    if (menu && menu === viewMenu) return "view-menu";
    if (menu && menu === settingsMenu) return "settings-menu";
    return null;
  }
  function setOpen(menu, button, open) {
    if (!menu || !button) return;
    menu.hidden = !open;
    button.setAttribute("aria-expanded", open ? "true" : "false");
  }
  function isOpen(menu) { return !!(menu && !menu.hidden); }
  function inside(node, root) {
    var cur = node;
    while (cur) { if (cur === root) return true; cur = cur.parentNode; }
    return false;
  }
  function focusables(root) {
    if (!root || !root.querySelectorAll) return [];
    return Array.prototype.slice.call(root.querySelectorAll("button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex='0']"));
  }
  function focusMenuEntry(menu) {
    var list = focusables(menu);
    var selected = menu.querySelector ? menu.querySelector("[aria-current='page']") : null;
    if (selected && selected.focus) selected.focus();
    else if (list[0] && list[0].focus) list[0].focus();
  }
  function closeMenus(restore) {
    var viewWas = isOpen(viewMenu), settingsWas = isOpen(settingsMenu);
    var mgr = overlays();
    if (mgr) {
      // Route both menus through the owner; it is the authority on which one is
      // actually open, and it restores focus to the same trigger as below.
      if (viewWas) mgr.close("view-menu", { restoreFocus: false });
      if (settingsWas) mgr.close("settings-menu", { restoreFocus: false });
      setOpen(viewMenu, viewButton, false);
      setOpen(settingsMenu, settingsButton, false);
      if (restore && (viewWas || settingsWas)) {
        var managed = viewWas ? viewButton : settingsButton;
        if (managed && managed.focus) managed.focus();
      }
      return;
    }
    setOpen(viewMenu, viewButton, false);
    setOpen(settingsMenu, settingsButton, false);
    if (restore && (viewWas || settingsWas)) {
      var target = viewWas ? viewButton : settingsButton;
      if (target && target.focus) target.focus();
    }
  }
  function toggle(menu, button) {
    var open = !isOpen(menu);
    var otherMenu = menu === viewMenu ? settingsMenu : viewMenu;
    var otherButton = menu === viewMenu ? settingsButton : viewButton;
    var mgr = overlays(), id = menuId(menu);
    if (mgr && id) {
      if (open) {
        if (ACPShell.projectSwitcher && ACPShell.projectSwitcher.close) ACPShell.projectSwitcher.close(false);
        mgr.open(id, { trigger: button });
      } else {
        mgr.close(id, { restoreFocus: true });
      }
      return;
    }
    setOpen(otherMenu, otherButton, false);
    setOpen(menu, button, open);
    if (open) {
      if (ACPShell.projectSwitcher && ACPShell.projectSwitcher.close) ACPShell.projectSwitcher.close(false);
      focusMenuEntry(menu);
    }
  }
  function menuKeys(event, menu, button, deferArrows) {
    if (!event) return;
    if (event.key === "Escape") {
      event.preventDefault();
      var mgr = overlays(), id = menuId(menu);
      if (mgr && id) mgr.close(id, { restoreFocus: true });
      else { setOpen(menu, button, false); if (button.focus) button.focus(); }
      return;
    }
    if (deferArrows && event.key !== "Tab") return;
    var items = Array.prototype.slice.call(menu.querySelectorAll("[role='menuitem'], [role='menuitemradio']"));
    if (!items.length) return;
    var active = doc().activeElement, index = items.indexOf(active);
    var next = null;
    if (event.key === "ArrowDown") next = index < 0 ? 0 : (index + 1) % items.length;
    else if (event.key === "ArrowUp") next = index <= 0 ? items.length - 1 : index - 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else if (event.key === "Tab") {
      // Menu is a popover: keep keyboard focus inside until Escape or selection.
      var focus = focusables(menu), first = focus[0], last = focus[focus.length - 1];
      if (event.shiftKey && active === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus(); }
      return;
    }
    if (next == null) return;
    event.preventDefault();
    items[next].focus();
  }
  function syncView(wsId) {
    var view = VIEWS[wsId] || VIEWS.research;
    currentView = wsId in VIEWS ? wsId : "research";
    var name = t(view.key), short = t(view.shortKey) || view.short;
    var nameEl = doc().getElementById("acp-current-view-name"), shortEl = doc().getElementById("acp-current-view-short"), icon = doc().getElementById("acp-current-view-icon");
    if (nameEl) nameEl.textContent = name;
    if (shortEl) shortEl.textContent = short;
    if (icon && icon.setAttribute) icon.setAttribute("href", "#" + view.icon);
    if (viewButton) viewButton.setAttribute("aria-label", "当前视图：" + name);
    if (viewMenu && viewMenu.querySelectorAll) {
      Array.prototype.forEach.call(viewMenu.querySelectorAll("[data-workspace-id]"), function (item) {
        var on = item.getAttribute("data-workspace-id") === currentView;
        item.className = "acp-view-item" + (on ? " is-active" : "");
        item.setAttribute("aria-checked", on ? "true" : "false");
        if (on) item.setAttribute("aria-current", "page"); else item.removeAttribute("aria-current");
        item.tabIndex = on ? 0 : -1;
      });
    }
    syncSurface(wsId);
    return { id: currentView, name: name, short: short };
  }

  // ── ACP3 three-surface nav (UI-01) ───────────────────────────────────────

  function svgIcon(symbolId, size) {
    var d = doc(), svg = null;
    if (d && typeof d.createElementNS === "function") {
      svg = d.createElementNS("http://www.w3.org/2000/svg", "svg");
    } else if (d && d.createElement) {
      svg = d.createElement("svg");
    }
    if (!svg) return null;
    svg.setAttribute("width", String(size || 15));
    svg.setAttribute("height", String(size || 15));
    svg.setAttribute("aria-hidden", "true");
    var use = d.createElementNS ? d.createElementNS("http://www.w3.org/2000/svg", "use") : d.createElement("use");
    if (use) {
      use.setAttribute("href", "#" + symbolId);
      svg.appendChild(use);
    }
    return svg;
  }

  function surfaceTargets() {
    var table = recipes();
    if (!table || typeof table.surfaces !== "function") return [];
    return table.surfaces();
  }

  function switchToSurface(surfaceId) {
    var api = commands();
    if (api && typeof api.switchSurface === "function") {
      api.switchSurface(surfaceId, { source: "topbar" });
      return;
    }
    var table = recipes();
    if (table && typeof table.routeForSurface === "function" && ACPShell.layout && ACPShell.layout.switchWorkspace) {
      var route = table.routeForSurface(surfaceId);
      if (route) ACPShell.layout.switchWorkspace(route, { source: "tab" });
    }
  }

  function renderSurfaces() {
    var d = doc();
    if (!d || !d.getElementById) return;
    surfaceNav = d.getElementById("acp-surface-nav");
    surfaceMenu = d.getElementById("acp-surface-menu");
    surfaceSelectBtn = d.getElementById("acp-surface-select-btn");
    surfaceCurrentName = d.getElementById("acp-surface-current-name");
    surfaceCurrentIcon = d.getElementById("acp-surface-current-icon");
    var targets = surfaceTargets();
    surfaceItems = [];
    surfaceMenuItems = [];
    if (surfaceNav && targets.length) {
      while (surfaceNav.children && surfaceNav.children.length) {
        var old = surfaceNav.children[surfaceNav.children.length - 1];
        if (surfaceNav.removeChild) surfaceNav.removeChild(old); else surfaceNav.children.pop();
      }
      targets.forEach(function (surface) {
        var button = d.createElement("button");
        button.setAttribute("type", "button");
        button.setAttribute("class", "acp-surface-item");
        button.setAttribute("id", "acp-surface-" + surface.id);
        button.setAttribute("data-surface-id", surface.id);
        button.setAttribute("data-acp-focus-kind", "surface");
        button.setAttribute("aria-current", "false");
        button.setAttribute("title", t(surface.descKey));
        var icon = svgIcon(surface.icon, 15);
        if (icon) button.appendChild(icon);
        var label = d.createElement("strong");
        label.textContent = t(surface.labelKey);
        button.appendChild(label);
        button.addEventListener("click", function (event) {
          if (event && event.preventDefault) event.preventDefault();
          switchToSurface(surface.id);
        });
        surfaceNav.appendChild(button);
        surfaceItems.push({ id: surface.id, el: button });
      });
      // Arrow/Home/End move focus inside the strip; Enter/Space are native.
      surfaceNav.addEventListener("keydown", function (event) { stripKeys(event); });
    }
    if (surfaceMenu && targets.length) {
      targets.forEach(function (surface) {
        var item = d.createElement("button");
        item.setAttribute("type", "button");
        item.setAttribute("role", "menuitemradio");
        item.setAttribute("aria-checked", "false");
        item.setAttribute("class", "acp-view-item acp-surface-menu-item");
        item.setAttribute("id", "acp-surface-menu-" + surface.id);
        item.setAttribute("data-surface-id", surface.id);
        var icon = svgIcon(surface.icon, 17);
        if (icon) item.appendChild(icon);
        var copy = d.createElement("span");
        var strong = d.createElement("strong");
        strong.textContent = t(surface.labelKey);
        var small = d.createElement("small");
        small.textContent = t(surface.descKey);
        copy.appendChild(strong);
        copy.appendChild(small);
        item.appendChild(copy);
        item.addEventListener("click", function (event) {
          if (event && event.preventDefault) event.preventDefault();
          closeSurfaceMenu(true);
          switchToSurface(surface.id);
        });
        surfaceMenu.appendChild(item);
        surfaceMenuItems.push({ id: surface.id, el: item });
      });
    }
    if (surfaceSelectBtn && !surfaceSelectBtn.__acpSurfaceBound) {
      surfaceSelectBtn.__acpSurfaceBound = true;
      surfaceSelectBtn.addEventListener("click", function (event) {
        if (event && event.stopPropagation) event.stopPropagation();
        if (surfaceMenuOpen) closeSurfaceMenu(true);
        else openSurfaceMenu();
      });
      surfaceSelectBtn.addEventListener("keydown", function (event) {
        if (!event) return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          if (event.preventDefault) event.preventDefault();
          openSurfaceMenu();
        }
      });
    }
    if (surfaceMenu && !surfaceMenu.__acpSurfaceBound) {
      surfaceMenu.__acpSurfaceBound = true;
      surfaceMenu.addEventListener("keydown", function (event) { surfaceMenuKeys(event); });
    }
    syncSurface(currentView);
  }

  function openSurfaceMenu() {
    if (!surfaceMenu || !surfaceSelectBtn) return;
    var mgr = overlays();
    if (mgr && typeof mgr.open === "function" && mgr.open("surface-menu", { trigger: surfaceSelectBtn })) return;
    surfaceMenu.hidden = false;
    surfaceMenuOpen = true;
    surfaceSelectBtn.setAttribute("aria-expanded", "true");
    var selected = surfaceMenuItems.filter(function (item) { return item.id === currentSurface; })[0] || surfaceMenuItems[0];
    if (selected && selected.el.focus) selected.el.focus();
  }

  function closeSurfaceMenu(restoreFocus) {
    if (!surfaceMenu || !surfaceSelectBtn) return;
    var mgr = overlays();
    if (mgr && typeof mgr.isOpen === "function" && mgr.isOpen("surface-menu")) {
      mgr.close("surface-menu", { restoreFocus: !!restoreFocus });
      return;
    }
    var was = surfaceMenuOpen;
    surfaceMenu.hidden = true;
    surfaceMenuOpen = false;
    surfaceSelectBtn.setAttribute("aria-expanded", "false");
    if (restoreFocus && was && surfaceSelectBtn.focus) surfaceSelectBtn.focus();
  }

  function focusablesOf(root) {
    if (!root || !root.querySelectorAll) return [];
    return Array.prototype.slice.call(root.querySelectorAll("button:not([disabled]), [role='menuitemradio']"));
  }

  function stripKeys(event) {
    if (!event || !surfaceItems.length) return;
    var active = doc().activeElement, index = -1;
    surfaceItems.forEach(function (item, i) { if (item.el === active) index = i; });
    var next = null;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next = index < 0 ? 0 : (index + 1) % surfaceItems.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = index <= 0 ? surfaceItems.length - 1 : index - 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = surfaceItems.length - 1;
    if (next == null) return;
    if (event.preventDefault) event.preventDefault();
    var target = surfaceItems[next].el;
    if (target && target.focus) target.focus();
  }

  function surfaceMenuKeys(event) {
    if (!event) return;
    if (event.key === "Escape") {
      if (event.preventDefault) event.preventDefault();
      closeSurfaceMenu(true);
      return;
    }
    var items = surfaceMenuItems.map(function (item) { return item.el; });
    if (!items.length) return;
    var active = doc().activeElement, index = items.indexOf(active), next = null;
    if (event.key === "ArrowDown") next = index < 0 ? 0 : (index + 1) % items.length;
    else if (event.key === "ArrowUp") next = index <= 0 ? items.length - 1 : index - 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else if (event.key === "Tab") {
      var focus = focusablesOf(surfaceMenu), first = focus[0], last = focus[focus.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && active === first) { if (event.preventDefault) event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && active === last) { if (event.preventDefault) event.preventDefault(); first.focus(); }
      return;
    }
    if (next == null) return;
    if (event.preventDefault) event.preventDefault();
    items[next].focus();
  }

  /**
   * Reflect the active surface. A route that is a MODE (config / files) does not
   * change the highlighted surface: the config drawer is opened OVER the network,
   * which stays the user's primary view. A Guide state clears the highlight.
   */
  function syncSurface(wsId) {
    var table = recipes();
    var nav = navigation();
    var surface = table && typeof table.surfaceForRoute === "function" ? table.surfaceForRoute(wsId) : null;
    if (surface) currentSurface = surface.id;
    var inGuide = !!(nav && typeof nav.isGuide === "function" && nav.isGuide());
    var activeId = inGuide ? null : currentSurface;
    ["acp-project-btn", "acp-surface-nav", "acp-conn-status"].forEach(function (id) { var node = doc().getElementById(id); if (node) node.hidden = inGuide; });
    ["acp-surface-select-btn", "acp-view-menu-btn"].forEach(function (id) { var node = doc().getElementById(id); if (node) node.hidden = true; });
    surfaceItems.forEach(function (item) {
      var on = item.id === activeId;
      if (on) item.el.classList.add("is-active"); else item.el.classList.remove("is-active");
      item.el.setAttribute("aria-current", on ? "page" : "false");
      item.el.setAttribute("aria-pressed", on ? "true" : "false");
    });
    surfaceMenuItems.forEach(function (item) {
      var on = item.id === activeId;
      item.el.setAttribute("aria-checked", on ? "true" : "false");
      if (on) item.el.setAttribute("aria-current", "page"); else item.el.removeAttribute("aria-current");
    });
    var shown = table && typeof table.surface === "function" ? table.surface(activeId) : null;
    if (surfaceCurrentName) surfaceCurrentName.textContent = shown ? t(shown.shortKey || shown.labelKey) : t("shell.surface.none");
    if (surfaceCurrentIcon && shown) surfaceCurrentIcon.setAttribute("href", "#" + shown.icon);
    if (surfaceSelectBtn) surfaceSelectBtn.setAttribute("data-surface-id", activeId || "");
    return { surface: activeId, guide: inGuide };
  }

  function init(options) {
    if (initialized) return; initialized = true;
    options = options || {}; i18n = options.i18n || ACPShell.i18n;
    // ACP3 UI-01: the three-surface strip + compact selector are rendered from
    // the recipes surface table; they exist independently of the legacy menus.
    renderSurfaces();
    var home = doc().getElementById("acp-home");
    if (home) home.addEventListener("click", function () {
      var cmd = commands();
      if (cmd && cmd.goHome) { var moved = cmd.goHome(); if ((!moved || moved.ok !== false) && ACPShell.projectSwitcher && ACPShell.projectSwitcher.closePage) ACPShell.projectSwitcher.closePage(); }
    });
    viewButton = doc().getElementById("acp-view-menu-btn");
    viewMenu = doc().getElementById("acp-view-menu");
    settingsButton = doc().getElementById("acp-settings-btn");
    settingsMenu = doc().getElementById("acp-settings-menu");
    var nav = navigation();
    if (nav && typeof nav.subscribe === "function" && !navUnsub) {
      // A Guide/project/mode change is a navigation-state change: re-read the
      // surface highlight instead of polling the DOM.
      navUnsub = nav.subscribe(function () { syncSurface(currentView); });
    }
    if (!viewButton || !viewMenu || !settingsButton || !settingsMenu) return;
    setOpen(viewMenu, viewButton, false);
    setOpen(settingsMenu, settingsButton, false);
    // ONE overlay owner (§4 弹层): register the two topbar menus so opening one
    // closes the other, the geometry is collision-fit and Esc/focus are shared.
    var mgr = overlays();
    if (mgr && typeof mgr.register === "function") {
      mgr.register("view-menu", {
        kind: "popover", align: "left", width: 380,
        trigger: function () { return viewButton; },
        element: function () { return viewMenu; },
        onOpen: function () { setOpen(viewMenu, viewButton, true); focusMenuEntry(viewMenu); },
        onClose: function () { setOpen(viewMenu, viewButton, false); }
      });
      mgr.register("settings-menu", {
        kind: "popover", align: "right", width: 284,
        trigger: function () { return settingsButton; },
        element: function () { return settingsMenu; },
        onOpen: function () { setOpen(settingsMenu, settingsButton, true); focusMenuEntry(settingsMenu); },
        onClose: function () { setOpen(settingsMenu, settingsButton, false); }
      });
      if (surfaceMenu && surfaceSelectBtn) {
        mgr.register("surface-menu", {
          kind: "popover", align: "left", width: 300,
          trigger: function () { return surfaceSelectBtn; },
          element: function () { return surfaceMenu; },
          onOpen: function () { surfaceMenu.hidden = false; surfaceMenuOpen = true; surfaceSelectBtn.setAttribute("aria-expanded", "true"); },
          onClose: function () { surfaceMenu.hidden = true; surfaceMenuOpen = false; surfaceSelectBtn.setAttribute("aria-expanded", "false"); }
        });
      }
    }
    // Read-only host diagnostics at the bottom of Settings (js/shell/diagnostics.js).
    if (ACPShell.diagnostics && typeof ACPShell.diagnostics.mountSettingsSection === "function") {
      try { ACPShell.diagnostics.mountSettingsSection(settingsMenu); } catch (e) { /* diagnostics are additive */ }
    }
    viewButton.addEventListener("click", function (e) { e.stopPropagation(); toggle(viewMenu, viewButton); });
    settingsButton.addEventListener("click", function (e) { e.stopPropagation(); toggle(settingsMenu, settingsButton); });
    viewMenu.addEventListener("keydown", function (e) { menuKeys(e, viewMenu, viewButton, true); });
    settingsMenu.addEventListener("keydown", function (e) { menuKeys(e, settingsMenu, settingsButton); });
    viewMenu.addEventListener("click", function (e) {
      var item = e.target;
      while (item && item !== viewMenu && !(item.getAttribute && item.getAttribute("data-workspace-id"))) item = item.parentNode;
      if (!item || item === viewMenu) return;
      syncView(item.getAttribute("data-workspace-id"));
      closeMenus(false);
      if (viewButton.focus) viewButton.focus();
    });
    // Approval/system open the real platform module and then close this popover.
    ["acp-approvals-btn", "acp-system-btn"].forEach(function (id) {
      var b = doc().getElementById(id);
      if (b) b.addEventListener("click", function () { closeMenus(false); });
    });
    doc().addEventListener("click", function (e) {
      var target = e.target;
      if (inside(target, viewMenu) || inside(target, viewButton) || inside(target, settingsMenu) || inside(target, settingsButton)) return;
      closeMenus(false);
    });
    doc().addEventListener("keydown", function (e) {
      if (e.key !== "Escape" || (!isOpen(viewMenu) && !isOpen(settingsMenu))) return;
      e.preventDefault(); closeMenus(true);
    });
    doc().addEventListener("acp:langchange", onLanguageChange);
    syncView(options.layout && options.layout.getCurrentWorkspace ? options.layout.getCurrentWorkspace() : currentView);
  }
  function onLanguageChange() {
    // Surface labels are DOM built once: rebuild them so zh/en stay paired with
    // the legacy menu copy (never a half-translated topbar).
    if (surfaceNav && surfaceNav.children) {
      while (surfaceNav.children.length) {
        var old = surfaceNav.children[surfaceNav.children.length - 1];
        if (surfaceNav.removeChild) surfaceNav.removeChild(old); else surfaceNav.children.pop();
      }
      surfaceItems = [];
    }
    if (surfaceMenu && surfaceMenu.children) {
      while (surfaceMenu.children.length) {
        var oldItem = surfaceMenu.children[surfaceMenu.children.length - 1];
        if (surfaceMenu.removeChild) surfaceMenu.removeChild(oldItem); else surfaceMenu.children.pop();
      }
      surfaceMenuItems = [];
    }
    renderSurfaces();
    syncView(currentView);
    // The diagnostics block is built DOM: re-mount it so its fallback copy is
    // repainted (no i18n.js edit this round; the section re-reads t()).
    if (ACPShell.diagnostics && typeof ACPShell.diagnostics.mountSettingsSection === "function" && settingsMenu) {
      try { ACPShell.diagnostics.mountSettingsSection(settingsMenu); } catch (e) { /* additive */ }
    }
  }
  return {
    init: init,
    syncView: syncView,
    syncSurface: syncSurface,
    renderSurfaces: renderSurfaces,
    openSurfaceMenu: openSurfaceMenu,
    closeSurfaceMenu: closeSurfaceMenu,
    isSurfaceMenuOpen: function () { return surfaceMenuOpen; },
    closeMenus: closeMenus,
    isOpen: function () { return isOpen(viewMenu) || isOpen(settingsMenu) || surfaceMenuOpen; },
    _views: VIEWS,
    _surfaces: function () { return surfaceItems.map(function (item) { return item.id; }); }
  };
})();
