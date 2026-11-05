/* ACP3 A-PR7+8 / UI-02 — the NEXT V3.1 design-token layer (plan §13.16.4).
 *
 * Static CSS/JS audit + a real theme-apply run. Pinned here:
 *
 *   1. the `--next-*` role table is declared on the `.acp-shell` scope and
 *      NOWHERE else — never `:root`, never a DSH global selector — and every
 *      role is declared exactly once in that token block;
 *   2. `css/shell/next-layout.css` carries no colour literal at all (the roles
 *      are the only colour source, so a light theme reaches the whole layout
 *      without a second stylesheet and without relying on cascade order);
 *   3. the three font roles are distinct families (UI / chem / number), and no
 *      role ships an external font request;
 *   4. the z-index layers are declared in the documented order inside the ACP
 *      stacking context (canvas 0 → controls 10 → detail 20 → dock 30 →
 *      config 40 → confirm 50 → notify 60) and the shell isolates itself
 *      instead of trying to out-rank DSH chrome;
 *   5. `js/adapters/dsh/theme.js` maps the DSH theme onto EVERY role, writes
 *      only to the `.acp-shell` scope, keeps dark values as ACP token
 *      references (base.css stays the single dark palette) and supplies the
 *      light values — including the light 2D plate `--next-bg-structure`;
 *   6. the module alias layer (`--net-*` in css/modules/reaction-network.css)
 *      now resolves to the `--next-*` roles, so the light plate reaches the
 *      hover / inspector plate;
 *   7. the four container buckets exist (≥1200 / 1024—1199 / 850—1023 / <850)
 *      and the viewer / science-rail widths are expressed in roles, never as
 *      literals;
 *   8. motion stays colour/border/opacity only and reduced motion is honoured.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const FRONTEND = path.resolve(__dirname, "..", "..");
const SHELL_CSS = path.join(FRONTEND, "css", "shell", "shell.css");
const LAYOUT_CSS = path.join(FRONTEND, "css", "shell", "next-layout.css");
const NETWORK_CSS = path.join(FRONTEND, "css", "modules", "reaction-network.css");

/* The §13.16.4 role table as the plan states it (role → what it must be). */
const ROLE_TABLE = {
  // surfaces
  "--next-bg-canvas": "var(--bg-base)",
  "--next-bg-panel": "var(--bg-panel)",
  "--next-bg-inset": "var(--bg-elevated)",
  "--next-bg-structure": "#f8fafc",
  // text
  "--next-fg": "var(--text-primary)",
  "--next-fg-secondary": "var(--text-secondary)",
  // focus + state ramps
  "--next-focus": "#38bdf8",
  "--next-sci-supported": "#10b981",
  "--next-sci-refuted": "#f43f5e",
  "--next-sci-inconclusive": "#f59e0b",
  "--next-sci-unchecked": "#94a3b8",
  "--next-exec-running": "#3b82f6",
  "--next-exec-success": "#059669",
  "--next-exec-failed": "#ef4444",
  "--next-exec-neutral": "#94a3b8",
  // sizes
  "--next-topbar-h": "48px",
  "--next-footer-h": "32px",
  "--next-inspector-w": "360px",
  "--next-config-w": "480px",
  "--next-viewer-min-w": "480px",
};

/* Every role that must exist, including the ones the table leaves implicit. */
const REQUIRED_ROLES = Object.keys(ROLE_TABLE).concat([
  "--next-bg-plate-field",
  "--next-fg-tertiary",
  "--next-fg-on-structure",
  "--next-border-subtle",
  "--next-border",
  "--next-border-strong",
  "--next-border-on-structure",
  "--next-accent",
  "--next-accent-deep",
  "--next-accent-soft",
  "--next-accent-border",
  "--next-accent-strong",
  "--next-wash",
  "--next-danger",
  "--next-warn",
  "--next-shadow-pop",
  "--next-shadow-drawer",
  "--next-font-ui",
  "--next-font-chem",
  "--next-font-number",
  "--next-task-w",
  "--next-task-h",
  "--next-mini-net-w",
  "--next-mini-net-h",
  "--next-space-1",
  "--next-space-2",
  "--next-space-3",
  "--next-space-4",
  "--next-space-5",
  "--next-space-6",
  "--next-radius-control",
  "--next-radius-object",
  "--next-radius-panel",
  "--next-control-primary-h",
  "--next-control-submit-h",
  "--next-control-secondary-h",
  "--next-control-ghost-h",
  "--next-control-pill-h",
  "--next-tap-target",
  "--next-icon-size",
  "--next-icon-stroke",
  "--next-motion",
  "--next-z-canvas",
  "--next-z-controls",
  "--next-z-detail",
  "--next-z-dock",
  "--next-z-config",
  "--next-z-confirm",
  "--next-z-notify",
]);

const Z_LAYERS = [
  ["--next-z-canvas", "0"],
  ["--next-z-controls", "10"],
  ["--next-z-detail", "20"],
  ["--next-z-dock", "30"],
  ["--next-z-config", "40"],
  ["--next-z-confirm", "50"],
  ["--next-z-notify", "60"],
];

function read(file) { return fs.readFileSync(file, "utf8"); }

function stripComments(css) { return css.replace(/\/\*[\s\S]*?\*\//g, ""); }

/** Body of the first top-level block whose selector text contains `selector`. */
function blockBody(css, selector) {
  const start = css.indexOf(selector);
  if (start === -1) return "";
  const open = css.indexOf("{", start);
  if (open === -1) return "";
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  return "";
}

/** Custom-property declarations in a block (name → value), comments stripped. */
function declarations(body) {
  const out = {};
  const re = /(?<=[;{])\s*(--[a-zA-Z0-9-]+)\s*:\s*([^;{}]+);/g;
  const text = ";" + body.replace(/\/\*[\s\S]*?\*\//g, "");
  let match;
  while ((match = re.exec(text))) out[match[1]] = match[2].trim();
  return out;
}

/** How many times a custom property is declared in a block (duplicate guard). */
function declarationCount(body, name) {
  const re = new RegExp("(?<=[;{])\\s*" + name.replace(/[-]/g, "\\-") + "\\s*:", "g");
  return (((";" + body).match(re)) || []).length;
}

/** Container-query bodies, keyed by their max-width, in document order. */
function containerBuckets(css) {
  const buckets = {};
  const re = /@container\s*\(max-width:\s*(\d+)px\)\s*\{/g;
  let match;
  while ((match = re.exec(css))) {
    const open = css.indexOf("{", match.index);
    let depth = 0;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === "{") depth += 1;
      else if (css[i] === "}") {
        depth -= 1;
        if (depth === 0) {
          buckets[match[1]] = (buckets[match[1]] || "") + css.slice(open + 1, i);
          break;
        }
      }
    }
  }
  return buckets;
}

function colourLiterals(text) {
  const found = [];
  let m;
  const hex = /#[0-9a-fA-F]{3,8}\b/g;
  while ((m = hex.exec(text))) found.push(m[0]);
  const fn = /\b(?:rgba?|hsla?)\(\s*[\d.]/gi;
  while ((m = fn.exec(text))) found.push(m[0]);
  return found;
}

module.exports.register = async function (h) {
  const { test, assert, assertEq, loadScript, makeSandbox } = h;

  const shellRaw = read(SHELL_CSS);
  const layoutRaw = read(LAYOUT_CSS);
  const shellTokens = declarations(blockBody(stripComments(shellRaw), ".acp-shell"));

  function loadTheme() {
    const sb = makeSandbox({});
    loadScript("js/adapters/dsh/theme.js", sb);
    return sb.ACPAdapters.dsh.theme;
  }

  await test("UI-02 tokens: the whole role table lives on the .acp-shell scope, once per role", function () {
    assert(Object.keys(shellTokens).length >= 40, "the token block is populated");
    REQUIRED_ROLES.forEach(function (role) {
      assert(Object.prototype.hasOwnProperty.call(shellTokens, role),
        "role missing from the .acp-shell token block: " + role);
      assertEq(declarationCount(blockBody(stripComments(shellRaw), ".acp-shell"), role), 1,
        "role declared exactly once: " + role);
    });
    // The documented values / aliases.
    Object.keys(ROLE_TABLE).forEach(function (role) {
      assertEq(shellTokens[role].replace(/\s+/g, " ").toLowerCase(), ROLE_TABLE[role],
        role + " keeps its §13.16.4 value/alias");
    });
    // Never :root, never a DSH global selector, never a second declaration site.
    const cssDir = path.join(FRONTEND, "css");
    const offenders = [];
    (function walk(dir) {
      fs.readdirSync(dir, { withFileTypes: true }).forEach(function (entry) {
        const absolute = path.join(dir, entry.name);
        if (entry.isDirectory()) return walk(absolute);
        if (!entry.name.endsWith(".css")) return;
        const css = stripComments(read(absolute));
        const rel = path.relative(FRONTEND, absolute).split(path.sep).join("/");
        const rootBlocks = [];
        const re = /(^|\})\s*(:root|html|body|\.dsh-[a-z-]+)\s*\{/g;
        let m;
        while ((m = re.exec(css))) rootBlocks.push(blockBody(css.slice(m.index), m[2]));
        rootBlocks.forEach(function (body) {
          assert(!/--next-/.test(body), rel + " must not put a --next-* role on a global scope");
        });
      });
    })(cssDir);
    assertEq(offenders, []);
  });

  await test("UI-02 tokens: next-layout.css carries no colour literal — roles only", function () {
    const bare = stripComments(layoutRaw);
    assertEq(colourLiterals(bare), [], "no hex / rgb() / hsl() colour in next-layout.css");
    // Named colours are only a problem as a property value.
    const propertyValues = bare.match(/(?:^|[;{])\s*[a-z-]+\s*:\s*[^;{}]+/g) || [];
    const named = propertyValues.filter(function (declaration) {
      return /\b(white|black|silver|gray|grey|red|green|blue|orange|yellow|purple)\b/i.test(
        declaration.replace(/white-space/g, "").replace(/white-space/g, "").replace(/[a-z-]*white-space/g, "")
      );
    });
    assertEq(named, [], "no named colour used as a value in next-layout.css");
    // ...and the layout really consumes the roles.
    ["--next-bg-canvas", "--next-bg-panel", "--next-fg", "--next-focus", "--next-border",
      "--next-inspector-w", "--next-viewer-min-w", "--next-z-dock"].forEach(function (role) {
      assert(layoutRaw.indexOf("var(" + role + ")") !== -1, "next-layout.css consumes " + role);
    });
  });

  await test("UI-02 tokens: three distinct font roles, no external font request", function () {
    const ui = shellTokens["--next-font-ui"] || "";
    const chem = shellTokens["--next-font-chem"] || "";
    const number = shellTokens["--next-font-number"] || "";
    assert(/^Inter,/.test(ui) && /system-ui/.test(ui) && /PingFang SC/.test(ui) && /Microsoft YaHei/.test(ui),
      "UI family is Inter → system-ui → PingFang SC → Microsoft YaHei");
    assert(/STIX Two Text/.test(chem) && /Times New Roman/.test(chem) && /serif/.test(chem),
      "chem family is STIX Two Text → Times New Roman → serif");
    assert(/JetBrains Mono/.test(number) && /Consolas/.test(number) && /monospace/.test(number),
      "number family is JetBrains Mono → Consolas → monospace");
    assert(new Set([ui, chem, number]).size === 3, "the three font roles are distinct");
    assert(!/@font-face/.test(shellRaw) && !/@import/.test(shellRaw.replace(/@import\s+url\([^)]*base[^)]*\)/g, "")),
      "no web-font request is introduced by the token layer");
    // Values and logs keep tabular figures and stay copyable.
    assert(/font-variant-numeric:\s*tabular-nums/.test(layoutRaw), "numbers use tabular figures");
    assert(layoutRaw.indexOf("select-none") === -1, "no global select-none on values/names/logs");
  });

  await test("UI-02 tokens: z layers are declared in the documented order inside the ACP context", function () {
    Z_LAYERS.forEach(function (pair) {
      assertEq(shellTokens[pair[0]], pair[1], pair[0] + " is " + pair[1]);
    });
    const values = Z_LAYERS.map(function (pair) { return Number(shellTokens[pair[0]]); });
    assertEq(values, values.slice().sort(function (a, b) { return a - b; }), "layers ascend canvas → notify");
    assert(/isolation:\s*isolate/.test(blockBody(read(SHELL_CSS), ".acp-shell")),
      "the shell isolates its own stacking context instead of out-ranking DSH");
    // No raw z-index number survives in the layout: layers are roles.
    const layoutNumbers = (stripComments(layoutRaw).match(/z-index:\s*-?\d+/g) || []);
    assertEq(layoutNumbers, [], "no literal z-index in next-layout.css");
  });

  await test("UI-02 tokens: theme.js maps the DSH theme onto every role (dark aliases + light values)", function () {
    const theme = loadTheme();
    const mapped = theme.NEXT_ROLES.map(function (row) { return row.role; });
    assertEq(new Set(mapped).size, mapped.length, "each role appears once in the theme map");
    assertEq(REQUIRED_ROLES.filter(function (role) { return mapped.indexOf(role) === -1; }), [],
      "the theme map covers the whole role table");

    // Every theme-dependent role has BOTH values; the light plate is fixed.
    theme.NEXT_COLOR_ROLES.forEach(function (row) {
      assert(row.dark && row.light, row.role + " has a dark and a light value");
    });
    const plate = theme.NEXT_ROLES.filter(function (row) { return row.role === "--next-bg-structure"; })[0];
    assertEq(plate.dark, "#f8fafc", "the 2D plate is light in a dark host");
    assertEq(plate.light, "#f8fafc", "the 2D plate is light in a light host");
    // Dark values are ACP token references, never hex copies of base.css.
    ["--next-bg-canvas", "--next-bg-panel", "--next-bg-inset", "--next-fg", "--next-fg-secondary"]
      .forEach(function (role) {
        const row = theme.NEXT_ROLES.filter(function (r) { return r.role === role; })[0];
        assert(/^var\(--/.test(row.dark), role + " aliases the ACP palette in a dark host");
      });

    // A dark host: the role writes stay aliases.
    const darkWritten = {};
    const darkShell = { style: { setProperty: function (n, v) { darkWritten[n] = v; } } };
    const rootWritten = {};
    const darkDoc = {
      documentElement: {
        style: { setProperty: function (n, v) { rootWritten[n] = v; } },
        querySelector: function (selector) { return selector === ".acp-shell" ? darkShell : null; },
        getAttribute: function () { return null; },
      },
      defaultView: { getComputedStyle: function () { return { getPropertyValue: function () { return ""; } }; } },
    };
    const dark = theme.applyNextRoles(darkDoc, {});
    assertEq([dark.ok, dark.scheme, dark.scope], [true, "dark", "acp-shell"]);
    assertEq(darkWritten["--next-bg-canvas"], "var(--bg-base)");
    assertEq(darkWritten["--next-bg-structure"], "#f8fafc");
    assertEq(Object.keys(rootWritten), [], "nothing is written to :root (the host page)");

    // A light host: the same roles resolve to the light palette.
    const lightWritten = {};
    const lightShell = { style: { setProperty: function (n, v) { lightWritten[n] = v; } } };
    const lightDoc = {
      documentElement: {
        querySelector: function () { return lightShell; },
        getAttribute: function (name) { return name === "data-theme" ? "light" : null; },
      },
      defaultView: { getComputedStyle: function () { return { getPropertyValue: function () { return ""; } }; } },
    };
    const light = theme.applyNextRoles(lightDoc, {});
    assertEq([light.ok, light.scheme], [true, "light"]);
    assertEq(lightWritten["--next-bg-canvas"], "#f1f5f9", "light canvas");
    assertEq(lightWritten["--next-fg"], "#0f172a", "light ink");
    assertEq(lightWritten["--next-bg-panel"], "#ffffff", "light panel");
    assertEq(lightWritten["--next-bg-structure"], "#f8fafc", "the plate stays light");
    assertEq(lightWritten["--next-focus"], "#0284c7", "light focus keeps contrast");
    theme.NEXT_COLOR_ROLES.forEach(function (row) {
      assert(lightWritten[row.role] !== undefined, "light theme writes " + row.role);
    });

    // A host surface rather than an attribute decides the scheme too.
    const probed = {
      documentElement: { querySelector: function () { return lightShell; }, getAttribute: function () { return null; } },
      defaultView: {
        getComputedStyle: function () {
          return { getPropertyValue: function (name) { return name === "--dsh-bg" ? "#ffffff" : ""; } };
        },
      },
    };
    assertEq(theme.applyNextRoles(probed, {}).scheme, "light", "a light host surface is detected");
    assertEq(theme.detectScheme(probed, { scheme: "dark" }), "dark", "an explicit scheme wins");

    // No shell in the DOM: skip cleanly, never fall back to :root.
    const missing = theme.applyNextRoles({ documentElement: {} }, {});
    assertEq([missing.ok, missing.reason], [false, "no_shell_scope"]);
    assertEq(missing.applied, [], "no role is written without the shell scope");
  });

  await test("UI-02 tokens: the module alias layer resolves to the --next-* roles", function () {
    const css = read(NETWORK_CSS);
    const local = declarations(blockBody(stripComments(css), ".acp-net"));
    const expected = {
      "--net-bg-canvas": "--next-bg-canvas",
      "--net-bg-panel": "--next-bg-panel",
      "--net-bg-inset": "--next-bg-inset",
      "--net-bg-structure": "--next-bg-structure",
      "--net-fg": "--next-fg",
      "--net-fg-secondary": "--next-fg-secondary",
      "--net-fg-tertiary": "--next-fg-tertiary",
      "--net-focus": "--next-focus",
      "--net-sci-supported": "--next-sci-supported",
      "--net-sci-refuted": "--next-sci-refuted",
      "--net-sci-inconclusive": "--next-sci-inconclusive",
      "--net-sci-unchecked": "--next-sci-unchecked",
      "--net-exec-running": "--next-exec-running",
      "--net-exec-success": "--next-exec-success",
      "--net-exec-failed": "--next-exec-failed",
      "--net-exec-neutral": "--next-exec-neutral",
      "--net-font-number": "--next-font-number",
      "--net-font-chem": "--next-font-chem",
    };
    Object.keys(expected).forEach(function (alias) {
      assertEq((local[alias] || "").replace(/\s+/g, ""), "var(" + expected[alias] + ")",
        alias + " resolves to " + expected[alias]);
      assert(Object.prototype.hasOwnProperty.call(shellTokens, expected[alias]),
        expected[alias] + " is a declared shell role");
    });
    // The hover preview and the fixed inspector share the ONE light plate rule,
    // so the light role reaches both (the inspector variant only overrides width).
    const plateRule = /\.acp-net-hover-2d,\s*\.acp-net-inspector-2d\s*\{[^}]*\}/.exec(css);
    assert(plateRule, "both 2D plates share one plate rule");
    assert(/background:\s*var\(--net-bg-structure\)/.test(plateRule[0]),
      "the 2D plate uses the structure role");
    assert(/height:\s*136px/.test(plateRule[0]) && /width:\s*216px/.test(plateRule[0]),
      "the plate keeps its fixed 216×136 slot");
  });

  await test("UI-02 layout: four container buckets, widths in roles not literals", function () {
    const buckets = containerBuckets(stripComments(layoutRaw));
    // ≥1200 is the base (no query), then the three documented steps.
    assert(buckets["1199"], "bucket 2 (1024—1199) exists");
    assert(buckets["1023"], "bucket 3 (850—1023) exists");
    assert(buckets["849"], "bucket 4 (<850) exists");
    assert(/bucket 1 is the base above \(≥1200\)/.test(layoutRaw), "bucket 1 (≥1200) is documented");
    ["bucket 2: 1024—1199", "bucket 3: 850—1023", "bucket 4: <850"].forEach(function (label) {
      assert(layoutRaw.indexOf(label) !== -1, "the " + label + " bucket is marked in the sheet");
    });

    // Container-driven, never window-driven, for the shell layout.
    const mediaBlocks = stripComments(layoutRaw).match(/@media\s*\(([^)]*)\)/g) || [];
    mediaBlocks.forEach(function (media) {
      assert(!/max-width:\s*\d+px/.test(media),
        "layout breakpoints are container queries, not window media queries: " + media);
    });

    // The validation split reads its widths from the roles.
    const split = /\.acp-shell\[data-workspace="execution"\] \.acp-workspace\s*\{([^}]*)\}/.exec(layoutRaw);
    assert(split, "the validation column geometry is declared");
    assert(/--shell-side-w:\s*var\(--next-inspector-w\)/.test(split[1]),
      "the science rail width is the --next-inspector-w role");
    assert(/grid-template-columns:\s*minmax\(var\(--next-viewer-min-w\), 1fr\) var\(--shell-side-w\)/.test(split[1]),
      "the viewer keeps the --next-viewer-min-w floor on the left");

    // Buckets only redefine roles — never a pixel width on the rail.
    assert(/--next-inspector-w:\s*320px/.test(buckets["1199"]), "1024—1199 narrows the rail role to 320");
    assert(/--next-inspector-w:\s*300px/.test(buckets["1023"]), "850—1023 narrows the rail role to 300");
    assert(/width:\s*min\(var\(--next-inspector-w\), 100%\)/.test(buckets["849"]),
      "<850 the rail goes near full width through the role");
    const literalRailWidth = /\.acp-slot\[data-slot="side"\][^{]*\{[^}]*(?:^|;)\s*width:\s*\d+px/m.test(layoutRaw);
    assertEq(literalRailWidth, false, "no literal px width on the science rail");
    // Grid/flex children may shrink.
    assert(/\.acp-next-body > \*, \.acp-shell-main > \*, \.acp-workspace > \*, \.acp-next-task-rail > \* \{ min-width: 0; min-height: 0; \}/.test(layoutRaw),
      "grid/flex children carry min-width/min-height 0");
    // The drawer / tool-surface z layers are roles too.
    assert(/z-index:\s*var\(--next-z-dock\)/.test(layoutRaw), "the dock drawer uses the dock layer");
    assert(/z-index:\s*var\(--next-z-detail\)/.test(layoutRaw), "the science drawer uses the detail layer");
  });

  await test("UI-02 motion: colour/border/opacity only, reduced motion honoured", function () {
    const transitions = stripComments(layoutRaw).match(/transition:[^;]+;/g) || [];
    assert(transitions.length > 0, "at least one transition is declared");
    transitions.forEach(function (rule) {
      assert(!/\ball\b|width|height|margin|padding|transform|filter|background-position/.test(rule),
        "a transition animates only colour/border/opacity: " + rule);
    });
    assert(/@media \(prefers-reduced-motion: reduce\)/.test(layoutRaw), "reduced motion block exists");
    // 2px focus ring, 2px offset, everywhere it is declared.
    const offsets = stripComments(layoutRaw).match(/outline:\s*2px solid var\(--next-focus\)/g) || [];
    assert(offsets.length >= 2, "focus rings use the --next-focus role");
    const badOffset = /outline:\s*2px solid var\(--next-focus\);\s*outline-offset:\s*1px/.test(layoutRaw);
    assertEq(badOffset, false, "focus offset is 2px, not 1px");
  });
};
