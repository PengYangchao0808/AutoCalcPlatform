/*
 * ACP adapter layer — DSH theme variables → ACP custom properties.
 *
 * Mapping table (DSH source property → ACP target property). Every ACP name
 * below is an EXISTING definition in the Workbench stylesheets:
 *   frontend/css/workbench/base.css   : --bg-*, --border-*, --text-*, --accent*,
 *                                       --green, --amber, --red, --radius*
 *   frontend/css/shell/shell.css      : --shell-topbar-h, --shell-side-w, --shell-violet
 *
 *   --dsh-bg               → --bg-base
 *   --dsh-surface          → --bg-panel
 *   --dsh-surface-raised   → --bg-elevated
 *   --dsh-canvas           → --bg-canvas
 *   --dsh-border           → --border-default
 *   --dsh-border-subtle    → --border-subtle
 *   --dsh-text             → --text-primary
 *   --dsh-text-muted       → --text-secondary
 *   --dsh-text-faint       → --text-tertiary
 *   --dsh-accent           → --accent
 *   --dsh-accent-rgb       → --accent-rgb
 *   --dsh-success          → --green
 *   --dsh-warning          → --amber
 *   --dsh-danger           → --red
 *   --dsh-radius           → --radius
 *   --dsh-radius-sm        → --radius-sm
 *   --dsh-topbar-h         → --shell-topbar-h
 *   --dsh-sidebar-w        → --shell-side-w
 *   --dsh-violet           → --shell-violet
 *
 * Documented fallbacks (only these two; used when options.fallback !== false
 * and the DSH variable is absent/empty — those values equal the ACP defaults):
 *   --dsh-accent = #4ea1ff, --dsh-radius = 10px
 *
 * Writes go to the TARGET element only (default documentElement), never to
 * :root through a separate code path. No DOM access at load time.
 *
 * ── NEXT V3.1 roles (plan §13.16.4, UI-02) ──────────────────────────────
 * `NEXT_ROLES` is the theme map for the `--next-*` role table declared once on
 * the `.acp-shell` scope in css/shell/shell.css. `apply()` runs both maps:
 * the classic one above writes the target element (the ACP token layer), and
 * `applyNextRoles()` writes THE SHELL SCOPE — never :root, never a DSH global.
 * Dark values are references to the ACP palette tokens, so base.css remains
 * the single dark palette; light values live only in this table because the
 * plan rejects a second dark stylesheet and base.css has no light palette.
 * The 2D depiction plate (`--next-bg-structure`) is #F8FAFC in BOTH schemes:
 * a black-line drawing never inverts its molecule colours.
 */
window.ACPAdapters = window.ACPAdapters || {};
ACPAdapters.dsh = ACPAdapters.dsh || {};

ACPAdapters.dsh.theme = (function () {
  "use strict";

  var MAPPING = [
    ["--dsh-bg", "--bg-base"],
    ["--dsh-surface", "--bg-panel"],
    ["--dsh-surface-raised", "--bg-elevated"],
    ["--dsh-canvas", "--bg-canvas"],
    ["--dsh-border", "--border-default"],
    ["--dsh-border-subtle", "--border-subtle"],
    ["--dsh-text", "--text-primary"],
    ["--dsh-text-muted", "--text-secondary"],
    ["--dsh-text-faint", "--text-tertiary"],
    ["--dsh-accent", "--accent"],
    ["--dsh-accent-rgb", "--accent-rgb"],
    ["--dsh-success", "--green"],
    ["--dsh-warning", "--amber"],
    ["--dsh-danger", "--red"],
    ["--dsh-radius", "--radius"],
    ["--dsh-radius-sm", "--radius-sm"],
    ["--dsh-topbar-h", "--shell-topbar-h"],
    ["--dsh-sidebar-w", "--shell-side-w"],
    ["--dsh-violet", "--shell-violet"]
  ];

  var DEFAULT_VALUES = {
    "--dsh-accent": "#4ea1ff",
    "--dsh-radius": "10px"
  };

  var DEFAULT_LINKS = [
    "css/workbench/base.css",
    "css/shell/shell.css"
  ];

  /*
   * ── NEXT V3.1 role table (§13.16.4, UI-02) ───────────────────────────────
   *
   * Every `--next-*` role is DECLARED once on the `.acp-shell` scope in
   * css/shell/shell.css (never `:root`, never a DSH global). This table is the
   * theme map for those roles: it can only be here, because a stylesheet
   * cannot see the host scheme and the plan explicitly rejects a second dark
   * stylesheet. Each row is
   *   role    the shell role name
   *   dsh     the DSH custom property to read, when the host publishes one
   *   dark    the dark value — a REFERENCE to the ACP palette token, so
   *           base.css stays the single dark palette (never a hex copy)
   *   light   the light value — the one place light colours live, because
   *           base.css has no light palette
   * `dark`/`light` are null for roles that do not depend on the scheme
   * (typography, sizes, spacing, radii, control scale, z layers): those keep
   * their stylesheet declaration and are never rewritten from JS.
   *
   * Science state and execution state stay two separate dimensions: the light
   * ramp is darker on purpose so a claim or a task pill keeps >= 4.5:1 on a
   * white panel.
   */
  var NEXT_ROLES = [
    /* surfaces */
    { role: "--next-bg-canvas", dsh: "--dsh-bg", dark: "var(--bg-base)", light: "#f1f5f9" },
    { role: "--next-bg-panel", dsh: "--dsh-surface", dark: "var(--bg-panel)", light: "#ffffff" },
    { role: "--next-bg-inset", dsh: "--dsh-surface-raised", dark: "var(--bg-elevated)", light: "#e2e8f0" },
    /* the fixed light 2D depiction plate: identical in both schemes */
    { role: "--next-bg-structure", dsh: null, dark: "#f8fafc", light: "#f8fafc" },
    { role: "--next-bg-plate-field", dsh: null, dark: "#ffffff", light: "#ffffff" },
    /* text */
    { role: "--next-fg", dsh: "--dsh-text", dark: "var(--text-primary)", light: "#0f172a" },
    { role: "--next-fg-secondary", dsh: "--dsh-text-muted", dark: "var(--text-secondary)", light: "#475569" },
    { role: "--next-fg-tertiary", dsh: "--dsh-text-faint", dark: "var(--text-tertiary)", light: "#64748b" },
    { role: "--next-fg-on-structure", dsh: null, dark: "#1e293b", light: "#1e293b" },
    /* lines */
    { role: "--next-border-subtle", dsh: "--dsh-border-subtle", dark: "var(--border-subtle)", light: "#e2e8f0" },
    { role: "--next-border", dsh: "--dsh-border", dark: "var(--border-default)", light: "#cbd5e1" },
    { role: "--next-border-strong", dsh: null, dark: "#30363d", light: "#94a3b8" },
    { role: "--next-border-on-structure", dsh: null, dark: "#cbd5e1", light: "#cbd5e1" },
    /* focus + accent tints */
    { role: "--next-focus", dsh: "--dsh-accent", dark: "#38bdf8", light: "#0284c7" },
    { role: "--next-accent", dsh: "--dsh-accent", dark: "var(--accent)", light: "#1d4ed8" },
    { role: "--next-accent-deep", dsh: null, dark: "#2d6cdf", light: "#1e3a8a" },
    { role: "--next-accent-soft", dsh: null, dark: "rgba(var(--accent-rgb), 0.12)", light: "rgba(29, 78, 216, 0.1)" },
    { role: "--next-accent-border", dsh: null, dark: "rgba(var(--accent-rgb), 0.4)", light: "rgba(29, 78, 216, 0.38)" },
    { role: "--next-accent-strong", dsh: null, dark: "rgba(var(--accent-rgb), 0.22)", light: "rgba(29, 78, 216, 0.22)" },
    { role: "--next-wash", dsh: null, dark: "rgba(var(--white-rgb), 0.06)", light: "rgba(15, 23, 42, 0.05)" },
    /* science claim state */
    { role: "--next-sci-supported", dsh: "--dsh-success", dark: "#10b981", light: "#047857" },
    { role: "--next-sci-refuted", dsh: "--dsh-danger", dark: "#f43f5e", light: "#be123c" },
    { role: "--next-sci-inconclusive", dsh: "--dsh-warning", dark: "#f59e0b", light: "#b45309" },
    { role: "--next-sci-unchecked", dsh: null, dark: "#94a3b8", light: "#64748b" },
    /* execution state — never mixed with the science ramp */
    { role: "--next-exec-running", dsh: null, dark: "#3b82f6", light: "#1d4ed8" },
    { role: "--next-exec-success", dsh: "--dsh-success", dark: "#059669", light: "#047857" },
    { role: "--next-exec-failed", dsh: "--dsh-danger", dark: "#ef4444", light: "#b91c1c" },
    { role: "--next-exec-neutral", dsh: null, dark: "#94a3b8", light: "#64748b" },
    /* semantic smoke */
    { role: "--next-danger", dsh: "--dsh-danger", dark: "var(--red)", light: "#b91c1c" },
    { role: "--next-warn", dsh: "--dsh-warning", dark: "var(--amber)", light: "#b45309" },
    /* elevation */
    { role: "--next-shadow-pop", dsh: null, dark: "0 14px 38px rgba(2, 6, 23, 0.65)", light: "0 14px 38px rgba(15, 23, 42, 0.18)" },
    { role: "--next-shadow-drawer", dsh: null, dark: "-16px 0 40px rgba(2, 6, 23, 0.55)", light: "-16px 0 40px rgba(15, 23, 42, 0.16)" },
    /* scheme-independent roles: the stylesheet declaration stands */
    { role: "--next-font-ui", dsh: null, dark: null, light: null },
    { role: "--next-font-chem", dsh: null, dark: null, light: null },
    { role: "--next-font-number", dsh: null, dark: null, light: null },
    { role: "--next-topbar-h", dsh: "--dsh-topbar-h", dark: null, light: null },
    { role: "--next-footer-h", dsh: null, dark: null, light: null },
    { role: "--next-inspector-w", dsh: null, dark: null, light: null },
    { role: "--next-config-w", dsh: null, dark: null, light: null },
    { role: "--next-viewer-min-w", dsh: null, dark: null, light: null },
    { role: "--next-task-w", dsh: null, dark: null, light: null },
    { role: "--next-task-h", dsh: null, dark: null, light: null },
    { role: "--next-mini-net-w", dsh: null, dark: null, light: null },
    { role: "--next-mini-net-h", dsh: null, dark: null, light: null },
    { role: "--next-space-1", dsh: null, dark: null, light: null },
    { role: "--next-space-2", dsh: null, dark: null, light: null },
    { role: "--next-space-3", dsh: null, dark: null, light: null },
    { role: "--next-space-4", dsh: null, dark: null, light: null },
    { role: "--next-space-5", dsh: null, dark: null, light: null },
    { role: "--next-space-6", dsh: null, dark: null, light: null },
    { role: "--next-radius-control", dsh: "--dsh-radius-sm", dark: null, light: null },
    { role: "--next-radius-object", dsh: "--dsh-radius", dark: null, light: null },
    { role: "--next-radius-panel", dsh: "--dsh-radius", dark: null, light: null },
    { role: "--next-control-primary-h", dsh: null, dark: null, light: null },
    { role: "--next-control-submit-h", dsh: null, dark: null, light: null },
    { role: "--next-control-secondary-h", dsh: null, dark: null, light: null },
    { role: "--next-control-ghost-h", dsh: null, dark: null, light: null },
    { role: "--next-control-pill-h", dsh: null, dark: null, light: null },
    { role: "--next-tap-target", dsh: null, dark: null, light: null },
    { role: "--next-icon-size", dsh: null, dark: null, light: null },
    { role: "--next-icon-stroke", dsh: null, dark: null, light: null },
    { role: "--next-motion", dsh: null, dark: null, light: null },
    { role: "--next-z-canvas", dsh: null, dark: null, light: null },
    { role: "--next-z-controls", dsh: null, dark: null, light: null },
    { role: "--next-z-detail", dsh: null, dark: null, light: null },
    { role: "--next-z-dock", dsh: null, dark: null, light: null },
    { role: "--next-z-config", dsh: null, dark: null, light: null },
    { role: "--next-z-confirm", dsh: null, dark: null, light: null },
    { role: "--next-z-notify", dsh: null, dark: null, light: null }
  ];

  /** The roles that actually change with the host scheme. */
  var NEXT_COLOR_ROLES = NEXT_ROLES.filter(function (row) {
    return row.dark !== null || row.light !== null;
  });

  function trim(value) {
    if (typeof value !== "string") return "";
    return value.replace(/^[\s]+|[\s]+$/g, "");
  }

  function resolveStyleReader(doc, options) {
    if (typeof options.getComputedStyle === "function") return options.getComputedStyle;
    var view = doc && doc.defaultView;
    if (view && typeof view.getComputedStyle === "function") return view.getComputedStyle;
    /* bare `typeof` on an undeclared identifier is safe in every realm */
    if (typeof getComputedStyle === "function") return getComputedStyle;
    return null;
  }

  function allTargets() {
    return MAPPING.map(function (pair) { return pair[1]; });
  }

  function apply(doc, options) {
    options = options || {};
    var result = { ok: true, applied: [], skipped: [] };
    if (!doc || !doc.documentElement) {
      result.ok = false;
      result.skipped = allTargets();
      return result;
    }
    var reader = resolveStyleReader(doc, options);
    if (!reader) {
      result.ok = false;
      result.skipped = allTargets();
      return result;
    }

    var view = doc.defaultView || null;
    var probe = options.probe || doc.documentElement;
    var target = options.target || doc.documentElement;
    var probeStyle = reader.call(view, probe);
    var targetStyle = (target === probe) ? probeStyle : reader.call(view, target);
    var writer = (target && target.style && typeof target.style.setProperty === "function")
      ? target.style
      : targetStyle;
    if (!writer || typeof writer.setProperty !== "function") {
      result.ok = false;
      result.skipped = allTargets();
      return result;
    }

    var fallback = options.fallback !== false;
    MAPPING.forEach(function (pair) {
      var dshName = pair[0];
      var acpName = pair[1];
      var value = (probeStyle && typeof probeStyle.getPropertyValue === "function")
        ? trim(probeStyle.getPropertyValue(dshName))
        : "";
      if (!value && fallback && Object.prototype.hasOwnProperty.call(DEFAULT_VALUES, dshName)) {
        value = DEFAULT_VALUES[dshName];
      }
      if (!value) { result.skipped.push(acpName); return; }
      writer.setProperty(acpName, value);
      result.applied.push(acpName);
    });
    /* The classic palette map writes :root; the NEXT role map writes the
     * `.acp-shell` scope. Both run from here so a host calls one function. */
    result.nextRoles = applyNextRoles(doc, options);
    return result;
  }

  /* ── NEXT role application (§13.16.4, UI-02) ───────────────────────────── */

  function allNextRoles() {
    return NEXT_ROLES.map(function (row) { return row.role; });
  }

  /**
   * The ONE place a role may be written: the `.acp-shell` element.
   * A missing shell is a clean skip — writing to :root or to a DSH global
   * would leak the ACP namespace into the host page.
   */
  function findShellScope(doc, options) {
    if (options && options.shellTarget) return options.shellTarget;
    var root = doc && doc.documentElement;
    if (root && typeof root.querySelector === "function") {
      var found = root.querySelector(".acp-shell");
      if (found) return found;
    }
    if (doc && typeof doc.querySelector === "function") {
      var direct = doc.querySelector(".acp-shell");
      if (direct) return direct;
    }
    return null;
  }

  /** #rgb / #rrggbb / rgb() / rgba() → is it a light surface? */
  function isLightColor(value) {
    var text = trim(value || "").toLowerCase();
    if (!text) return false;
    var hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text);
    if (hex) {
      var body = hex[1];
      if (body.length === 3) body = body.charAt(0) + body.charAt(0) + body.charAt(1) + body.charAt(1) + body.charAt(2) + body.charAt(2);
      var channels = [0, 2, 4].map(function (offset) { return parseInt(body.slice(offset, offset + 2), 16); });
      return (0.299 * channels[0] + 0.587 * channels[1] + 0.114 * channels[2]) > 150;
    }
    var rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(text);
    if (rgb) {
      return (0.299 * Number(rgb[1]) + 0.587 * Number(rgb[2]) + 0.114 * Number(rgb[3])) > 150;
    }
    return false;
  }

  /**
   * Which scheme is the host in? An explicit `options.scheme` wins; then the
   * documented DSH theme attributes; then the brightness of the host surface.
   * Dark is the default (the ACP palette is dark).
   */
  function detectScheme(doc, options, readVar) {
    if (options && (options.scheme === "light" || options.scheme === "dark")) return options.scheme;
    var root = doc && doc.documentElement;
    var attributes = ["data-theme", "data-dsh-theme", "data-color-scheme", "data-mode", "data-appearance"];
    if (root && typeof root.getAttribute === "function") {
      for (var i = 0; i < attributes.length; i += 1) {
        var value = trim(root.getAttribute(attributes[i]) || "");
        if (/light|day/i.test(value)) return "light";
        if (/dark|night/i.test(value)) return "dark";
      }
    }
    var probe = readVar ? (readVar("--dsh-bg") || readVar("--dsh-canvas") || readVar("--bg-base")) : "";
    if (probe && isLightColor(probe)) return "light";
    return "dark";
  }

  /**
   * Map the host theme onto the NEXT role table, on the shell scope only.
   * A role writes: the DSH value when the host publishes that property, else
   * the light value in a light host, else the dark value (an ACP token
   * reference, so base.css keeps owning the dark palette).
   * Scheme-independent roles are reported as skipped and keep their
   * stylesheet declaration — the table is still the complete role map.
   */
  function applyNextRoles(doc, options) {
    options = options || {};
    var result = { ok: true, scope: null, scheme: null, applied: [], skipped: [] };
    var target = findShellScope(doc, options);
    if (!target) {
      result.ok = false;
      result.reason = "no_shell_scope";
      result.skipped = allNextRoles();
      return result;
    }
    var writer = (target.style && typeof target.style.setProperty === "function")
      ? target.style
      : (typeof target.setProperty === "function" ? target : null);
    if (!writer) {
      result.ok = false;
      result.reason = "no_writer";
      result.skipped = allNextRoles();
      return result;
    }
    var reader = resolveStyleReader(doc, options);
    var view = doc && doc.defaultView ? doc.defaultView : null;
    var style = reader ? reader.call(view, target) : null;
    function readVar(name) {
      if (!style || typeof style.getPropertyValue !== "function") return "";
      return trim(style.getPropertyValue(name));
    }

    var scheme = detectScheme(doc, options, readVar);
    result.scheme = scheme;
    result.scope = "acp-shell";

    NEXT_ROLES.forEach(function (row) {
      var fromHost = row.dsh ? readVar(row.dsh) : "";
      var value = fromHost || (scheme === "light" ? row.light : row.dark);
      if (!value) { result.skipped.push(row.role); return; }
      writer.setProperty(row.role, value);
      result.applied.push(row.role);
    });
    return result;
  }

  function normaliseHref(href, base) {
    var value = String(href);
    if (/^https?:\/\//i.test(value) || value.charAt(0) === "/") return value;
    var b = normalizeBase(base);
    if (!b) return "/" + value;
    return b + "/" + value;
  }

  function normalizeBase(base) {
    var b = (typeof base === "string") ? base : "/acp";
    b = b.replace(/\/{2,}/g, "/");
    if (b.length > 1 && b.charAt(b.length - 1) === "/") b = b.slice(0, -1);
    if (b === "/") return "";
    return b;
  }

  function existingHrefs(doc, marker) {
    var found = [];
    var nodes = null;
    if (doc.head && typeof doc.querySelectorAll === "function") {
      nodes = doc.querySelectorAll("link[" + marker + "]");
    } else if (doc.head && doc.head.children) {
      nodes = doc.head.children;
    }
    if (!nodes) return found;
    var length = nodes.length || 0;
    for (var i = 0; i < length; i += 1) {
      var node = nodes[i];
      if (!node) continue;
      var attr = (typeof node.getAttribute === "function") ? node.getAttribute(marker) : null;
      if (attr === null && nodes !== doc.head.children) continue;
      var href = (typeof node.getAttribute === "function") ? node.getAttribute("href") : node.href;
      if (typeof href === "string") found.push(href);
    }
    return found;
  }

  function linkStyles(doc, options) {
    options = options || {};
    var result = { ok: true, added: [], skipped: [] };
    var hrefs = Array.isArray(options.hrefs) ? options.hrefs : DEFAULT_LINKS;
    var marker = (typeof options.marker === "string" && options.marker) ? options.marker : "data-acp-dsh-css";
    if (!doc || !doc.head || typeof doc.createElement !== "function") {
      result.ok = false;
      result.skipped = hrefs.slice();
      return result;
    }
    var base = (options.base === undefined) ? "/acp" : options.base;
    var seen = existingHrefs(doc, marker);

    hrefs.forEach(function (href) {
      var full = normaliseHref(href, base);
      if (seen.indexOf(full) !== -1) { result.skipped.push(full); return; }
      var link = doc.createElement("link");
      if (link && typeof link.setAttribute === "function") {
        link.setAttribute("rel", "stylesheet");
        link.setAttribute("href", full);
        link.setAttribute(marker, "1");
      } else if (link) {
        link.rel = "stylesheet";
        link.href = full;
      }
      doc.head.appendChild(link);
      seen.push(full);
      result.added.push(full);
    });
    return result;
  }

  return {
    MAPPING: MAPPING,
    DEFAULT_VALUES: DEFAULT_VALUES,
    DEFAULT_LINKS: DEFAULT_LINKS,
    NEXT_ROLES: NEXT_ROLES,
    NEXT_COLOR_ROLES: NEXT_COLOR_ROLES,
    apply: apply,
    applyNextRoles: applyNextRoles,
    detectScheme: detectScheme,
    linkStyles: linkStyles
  };
})();
