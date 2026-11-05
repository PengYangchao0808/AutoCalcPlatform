/* NEXT 2026-11 central-view recipes. D/G are global regions, never route panels. */
window.ACPShell = window.ACPShell || {};
ACPShell.recipes = (function () {
  "use strict";
  /*
   * ACP3 A-PR7+8 / UI-01 — three USER-FACING surfaces, two operation modes
   * (plan §13.16.2). This table is the single mapping authority; no other file
   * may keep a second surface list.
   *
   * Surface            route      what the user is doing
   * 机理绘图 Canvas     drawing    record structure + hypothesis (research-canvas,
   *                              which hosts the real structure-import panel)
   * 化学网络 Network    research   project objects / evidence gaps (default home)
   * 验证工作台 Validation execution what one calculation showed (single Viewer)
   *
   * `config` and `files` are MODES, not a fourth/fifth primary tab: config is
   * the task-configuration drawer/full-width mode, files is the professional
   * tools mode (Linux / files / task operations).
   *
   * LEGACY ROUTE IDS STAY ACCEPTED. Every recipe id above still resolves, still
   * has its own workspace section and still renders its recipe; old URLs, the
   * old view menu, `switchWorkspace("molecular")` and DSH intents keep working.
   * `molecular` is a COMPAT ALIAS of the Validation surface (its Viewer moved
   * into the shared-viewer slot the validation recipe owns) — it is not a
   * fourth surface and no new route id is introduced.
   */
  var SURFACES = [
    {
      id: "research-canvas", route: "drawing", icon: "acp-i-view-import",
      labelKey: "shell.surface.canvas", shortKey: "shell.surface.canvas.short",
      descKey: "shell.surface.canvas.desc"
    },
    {
      id: "chemical-network", route: "research", icon: "acp-i-view-network",
      labelKey: "shell.surface.network", shortKey: "shell.surface.network.short",
      descKey: "shell.surface.network.desc"
    },
    {
      id: "validation", route: "execution", icon: "acp-i-view-results",
      labelKey: "shell.surface.validation", shortKey: "shell.surface.validation.short",
      descKey: "shell.surface.validation.desc"
    }
  ];
  // route id → surface id. `molecular` → validation is the documented alias.
  var ROUTE_SURFACE = {
    drawing: "research-canvas",
    research: "chemical-network",
    execution: "validation",
    molecular: "validation",
    config: "config",
    files: "files"
  };
  // route id → operation mode. Anything not listed is a primary surface route.
  var ROUTE_MODE = { config: "config", files: "tools" };
  var SURFACE_BY_ID = {};
  SURFACES.forEach(function (surface) { SURFACE_BY_ID[surface.id] = surface; });
  var VIEWER = { instanceId: "shared-viewer", moduleId: "molecule-viewer", titleKey: "shell.module.molecule_viewer", loading: "canvas", binding: "follow-focus", flush: true };
  function recipe(id, panels) { return { id: id, workspaceId: id, panels: panels }; }
  var RECIPES = {
    research: recipe("research", [{ instanceId: "research-network", moduleId: "reaction-network", slot: "main", titleKey: "shell.module.reaction_network", loading: "canvas", binding: "follow-focus", flush: true }]),
    // ACP3 A-PR7 / UI-05a (§13.16.5): the Canvas surface hosts the REAL import
    // panel inside the `research-canvas` shell. The shell therefore has ONE
    // panel for this route — the canvas — and the canvas mounts
    // structure-import itself, so the draft/undo/dirty state it keeps belongs to
    // the surface instead of to a sibling panel. `structure.import` stays
    // provided so `commands.startResearch` still resolves this route.
    drawing: recipe("drawing", [{ instanceId: "research-canvas", moduleId: "research-canvas", slot: "main", titleKey: "shell.module.research_canvas", loading: "card", binding: "follow-focus", flush: true }]),
    molecular: recipe("molecular", [Object.assign({}, VIEWER, { slot: "main" }), { instanceId: "mol-energy", moduleId: "energy-profile", slot: "bottom", titleKey: "shell.module.energy_profile", loading: "canvas", binding: "follow-focus", flush: true }]),
    /*
     * ACP3 A-PR9 / UI-06a (§13.16.8): the configuration MODE is ONE panel.
     *
     * `config-workspace` is the single assembler and renders the six authority
     * regions itself — 问题横幅 / 推荐研究步骤 / 化学体系 / 科学预览 /
     * 执行预检 / 主操作区 — mounting the existing task-wizard, the existing
     * chemistry-diagnostics panel and the existing plan-preview panel BY
     * REFERENCE inside the 480px drawer (`--next-config-w`).
     *
     * That is why the two chemistry panels are no longer separate slots here:
     * a second slot would mean a second instance and a second compile-preview
     * read for the same question. They stay registered, pinnable modules (see
     * layout-preferences EXTRA_MODULES) — they are simply composed, not split.
     * `presentation`/`widthRole` are data for the shell/CSS layer: a drawer, not
     * a full page.
     */
    config: recipe("config", [{
      instanceId: "task-config-wizard", moduleId: "config-workspace", slot: "main",
      titleKey: "shell.module.task_wizard", loading: "card", binding: "follow-focus", flush: true,
      presentation: "drawer", widthRole: "--next-config-w"
    }]),
    // ACP3 A-PR8 / UI-04 (§13.16.7): ONE viewer, ONE current task.
    //   main = the ONE shared viewer (`shared-viewer`), showing structure /
    //          trajectory / vibration / IRC frames — the VIEWER IS ON THE LEFT
    //          (plan §13.16.7, superseding §13.13);
    //   side = the Validation composition (results-workspace): the surface
    //          header (返回网络 · 对象 · 结构 · 任务·attempt · 执行状态), the
    //          science rail (claim / criteria / provenance / artifacts), the
    //          applicable specialist result tabs and the collapsed mini network
    //          — the SCIENTIFIC CONCLUSION IS ON THE RIGHT.
    // The viewer keeps the `shared-viewer` instance id, so arriving from
    // `molecular` (the compat alias) MOVES the same instance here — a second
    // same-named viewer is never built and `execution` still hosts exactly ONE
    // viewer panel. Order matters for the focus walk (main before side).
    execution: recipe("execution", [
      Object.assign({}, VIEWER, { slot: "main" }),
      { instanceId: "exec-results", moduleId: "results-workspace", slot: "side", titleKey: "shell.module.results_workspace", loading: "canvas", binding: "follow-focus", flush: true }
    ]),
    files: recipe("files", [{ instanceId: "files-workspace", moduleId: "files-workspace", slot: "main", titleKey: "shell.module.files_workspace", loading: "list", binding: "follow-focus", flush: true }])
  };
  function getDemoRecipe() { return { id: "demo", workspaceId: "research", panels: [{ instanceId: "demo-alpha", moduleId: "mock-alpha", slot: "main", titleKey: "shell.module.agent_workspace", loading: "card", binding: "follow-focus" }, { instanceId: "demo-beta", moduleId: "mock-beta", slot: "side", titleKey: "shell.module.molecule_viewer", loading: "canvas", binding: "follow-focus", flush: true }] }; }
  function get(id) { if (id === "demo") return getDemoRecipe(); var base = RECIPES[id]; return base && window.ACPShell.preferences ? ACPShell.preferences.recipe(base) : base || null; }
  function list() { return Object.keys(RECIPES); }
  function forWorkspace(id) { return get(id); }

  // ── UI-01 surface/mode mapping (single table above) ──

  /** Three primary surfaces, in navigation order. Copies: callers cannot mutate the table. */
  function surfaces() {
    return SURFACES.map(function (s) { return { id: s.id, route: s.route, icon: s.icon, labelKey: s.labelKey, shortKey: s.shortKey, descKey: s.descKey }; });
  }
  /** A surface by surface id ("chemical-network"), or null. */
  function surface(id) { var found = SURFACE_BY_ID[id]; return found ? { id: found.id, route: found.route, icon: found.icon, labelKey: found.labelKey, shortKey: found.shortKey, descKey: found.descKey } : null; }
  /**
   * A legacy recipe/route id → its surface. `molecular` maps to validation
   * (compat alias); `config`/`files` map to null because they are modes.
   */
  function surfaceForRoute(routeId) {
    var surfaceId = ROUTE_SURFACE[routeId];
    return surfaceId ? surface(surfaceId) : null;
  }
  /** A route id → operation mode: "normal" | "config" | "tools". */
  function modeForRoute(routeId) {
    return ROUTE_MODE[routeId] || "normal";
  }
  /** A surface id → the route that renders it. */
  function routeForSurface(surfaceId) {
    var found = SURFACE_BY_ID[surfaceId];
    return found ? found.route : null;
  }
  /** Every route id the mapping knows, legacy aliases included. */
  function routes() { return Object.keys(ROUTE_SURFACE); }
  /** True when the id is a known route (recipe id or documented alias). */
  function isRoute(id) { return Object.prototype.hasOwnProperty.call(ROUTE_SURFACE, id); }
  /**
   * Any id the navigation may receive → { kind, id, surface, route }.
   * Accepts a surface id ("validation"), a legacy route id ("molecular") and
   * the two mode targets ("config"/"files"); an unknown id returns null so the
   * caller can reject it instead of guessing.
   */
  function resolveTarget(id) {
    var surf = SURFACE_BY_ID[id];
    if (surf) return { kind: "surface", id: surf.id, surface: surface(surf.id), route: surf.route };
    var aliased = surfaceForRoute(id);
    if (aliased) return { kind: "route", id: aliased.id, route: id, surface: aliased };
    if (ROUTE_MODE[id]) return { kind: "mode", id: id, surface: null, route: id };
    return null;
  }
  return { RECIPES: RECIPES, SURFACES: SURFACES, ROUTE_SURFACE: ROUTE_SURFACE, get: get, list: list, forWorkspace: forWorkspace,
    getDemoRecipe: getDemoRecipe, surfaces: surfaces, surface: surface, surfaceForRoute: surfaceForRoute,
    modeForRoute: modeForRoute, routeForSurface: routeForSurface, routes: routes, isRoute: isRoute, resolveTarget: resolveTarget };
})();
