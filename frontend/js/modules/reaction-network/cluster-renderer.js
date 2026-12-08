/*
 * ACP Studio — Deep Space Nebula V1.2: Emissive Star & Nebula Renderer
 *
 * Replaces opaque sphere/card circles with cached multi-layer emissive star
 * sprites, pre-rendered organic nebula cloud textures, fine reaction filaments
 * with linear end-to-center gradients, parallax dust starfield, and continuous
 * LOD material evolution (2-8px core -> 8-24px halo -> 24-64px atmospheric
 * transition -> 64-140px 2D structure -> 140-240+px L0 conformers).
 *
 * Zero layout recomputation on zoom/pan/hover/selection/theme/metric.
 */
(function (global) {
  "use strict";

  var NEBULA_PALETTES = {
    oxyallyl: {
      coreHex: "#F0FDFA", coreRgb: "240,253,250",
      innerRgb: "153,246,228",
      mainHex: "#2DD4BF", mainRgb: "45,212,191",
      coronaRgb: "15,118,110",
      mistRgb: "5,47,48"
    },
    nitrone: {
      coreHex: "#EFF6FF", coreRgb: "239,246,255",
      innerRgb: "191,219,254",
      mainHex: "#3B82F6", mainRgb: "59,130,246",
      coronaRgb: "29,78,216",
      mistRgb: "16,31,80"
    },
    violet: {
      coreHex: "#F5F3FF", coreRgb: "245,243,255",
      innerRgb: "221,214,254",
      mainHex: "#A78BFA", mainRgb: "167,139,250",
      coronaRgb: "109,40,217",
      mistRgb: "40,19,75"
    },
    amber: {
      coreHex: "#FFFBEB", coreRgb: "255,251,235",
      innerRgb: "253,230,138",
      mainHex: "#F59E0B", mainRgb: "245,158,11",
      coronaRgb: "180,83,9",
      mistRgb: "61,38,11"
    }
  };

  var METRIC_RGB = {
    coverage_high: "45,212,191",
    coverage_mid: "245,158,11",
    coverage_low: "100,116,139",
    claim_ok: "45,212,191",
    claim_bad: "244,114,182",
    claim_part: "245,158,11",
    claim_unk: "96,165,250"
  };

  var THEMES = {
    dark: {
      bgInner: "#0B1426",
      bgOuter: "#02050B",
      text: "#E2ECF8",
      muted: "#8BA2BE",
      selected: "#93C5FD",
      minimapBg: "rgba(7, 13, 24, 0.82)",
      minimapBorder: "rgba(148, 163, 184, 0.22)",
      minimapViewport: "#60A5FA"
    },
    light: {
      bgInner: "#F8FAFC",
      bgOuter: "#EEF2F6",
      text: "#1E293B",
      muted: "#64748B",
      selected: "#2563EB",
      minimapBg: "rgba(255, 255, 255, 0.88)",
      minimapBorder: "rgba(100, 116, 139, 0.28)",
      minimapViewport: "#2563EB"
    }
  };

  function smoothstep(d0, d1, d) {
    if (d1 <= d0) return d >= d1 ? 1 : 0;
    var t = Math.max(0, Math.min(1, (d - d0) / (d1 - d0)));
    return t * t * (3 - 2 * t);
  }

  function hashStr(str) {
    var h = 2166136261;
    var s = String(str || "");
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function seededRand(seed) {
    var x = (seed >>> 0) || 1;
    return function () {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      return (x >>> 0) / 4294967296;
    };
  }

  function createViewport() {
    return {
      zoom: 0.25,
      pan: { x: 0, y: 0 },
      selectedViewId: null,
      selectedConnectionId: null,
      selectedEntityId: null,
      colorMetric: "cluster",
      theme: "dark",
      noGlowMode: false,
      filters: {
        showConnections: true,
        showShared: true,
        text: ""
      }
    };
  }

  function worldToScreen(wx, wy, viewport, width, height) {
    return {
      x: (wx - viewport.pan.x) * viewport.zoom + width * 0.5,
      y: (wy - viewport.pan.y) * viewport.zoom + height * 0.5
    };
  }

  function screenToWorld(sx, sy, viewport, width, height) {
    return {
      x: (sx - width * 0.5) / viewport.zoom + viewport.pan.x,
      y: (sy - height * 0.5) / viewport.zoom + viewport.pan.y
    };
  }

  function recolorSvgForTheme(svgText, themeName) {
    if (!svgText || typeof svgText !== "string") return "";
    var out = svgText;
    out = out.replace(/<rect[^>]*style=['"][^'"]*fill:#FFFFFF[^'"]*['"][^>]*\/?>/gi, "");
    out = out.replace(/<rect[^>]*fill=['"]#ffffff['"][^>]*\/?>/gi, "");
    if (themeName === "dark") {
      out = out
        .replace(/#000000/gi, "#E2ECF8")
        .replace(/#000(?=[;'"\s])/gi, "#E2ECF8")
        .replace(/#0000FF/gi, "#7DD3FC")
        .replace(/#FF0000/gi, "#FB7185")
        .replace(/#00CC00/gi, "#4ADE80")
        .replace(/#CCCC00/gi, "#FACC15");
    } else {
      out = out
        .replace(/#000000/gi, "#1E293B")
        .replace(/#000(?=[;'"\s])/gi, "#1E293B");
    }
    return out;
  }

  function createOffscreenCanvas(w, h) {
    if (typeof document !== "undefined" && typeof document.createElement === "function") {
      var c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      return c;
    }
    return null;
  }

  function drawRadialGlow(ctx, x, y, radius, rgb, alpha) {
    if (radius <= 0 || alpha <= 0) return;
    var g = ctx.createRadialGradient(x, y, 0, x, y, radius);
    g.addColorStop(0.00, "rgba(" + rgb + "," + alpha + ")");
    g.addColorStop(0.18, "rgba(" + rgb + "," + (alpha * 0.70) + ")");
    g.addColorStop(0.43, "rgba(" + rgb + "," + (alpha * 0.25) + ")");
    g.addColorStop(0.75, "rgba(" + rgb + "," + (alpha * 0.045) + ")");
    g.addColorStop(1.00, "rgba(" + rgb + ",0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawAmbientHighlight(ctx, x, y, rx, ry, rgb, alpha) {
    if (rx <= 0 || ry <= 0 || alpha <= 0) return;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1, ry / Math.max(1, rx));
    var g = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
    g.addColorStop(0.00, "rgba(" + rgb + "," + alpha + ")");
    g.addColorStop(0.45, "rgba(" + rgb + "," + (alpha * 0.82) + ")");
    g.addColorStop(0.68, "rgba(" + rgb + "," + (alpha * 0.45) + ")");
    g.addColorStop(0.86, "rgba(" + rgb + "," + (alpha * 0.14) + ")");
    g.addColorStop(1.00, "rgba(" + rgb + ",0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function createRenderer(canvas, model, callbacks) {
    var ctx = canvas.getContext("2d");
    var viewport = createViewport();
    var cb = callbacks || {};
    var rafId = null;
    var animRafId = null;
    var isDragging = false;
    var didDrag = false;
    var dragStart = { x: 0, y: 0, panX: 0, panY: 0 };
    var hoveredClusterId = null;
    var hoveredConnId = null;
    var svgImageCache = Object.create(null);
    var starSpriteCache = Object.create(null);
    var nebulaTextureCache = Object.create(null);
    var userMovedCamera = false;
    var resizeObserver = null;

    // Subtle parallax dust starfield (deterministic, non-interactive)
    var dustStars = (function () {
      var rand = seededRand(42073);
      var arr = [];
      for (var i = 0; i < 150; i++) {
        arr.push({
          x: rand(),
          y: rand(),
          size: 0.45 + rand() * 0.65,
          alpha: 0.08 + rand() * 0.16,
          tint: i % 5 === 0 ? "191,219,254" : i % 7 === 0 ? "153,246,228" : "226,232,240"
        });
      }
      return arr;
    })();

    function themePalette() {
      return THEMES[viewport.theme] || THEMES.dark;
    }

    function paletteForCluster(cluster) {
      var key = (cluster && cluster.nebulaKey) || "nitrone";
      return NEBULA_PALETTES[key] || NEBULA_PALETTES.nitrone;
    }

    function metricRgbForCluster(cluster) {
      var pal = paletteForCluster(cluster);
      var metric = viewport.colorMetric || "cluster";
      if (metric === "cluster") return pal.mainRgb;
      var m = cluster.metrics || {};
      if (metric === "coverage") {
        var cov = m.coverage;
        if (cov == null || !isFinite(Number(cov))) return METRIC_RGB.coverage_low;
        return Number(cov) >= 0.8 ? METRIC_RGB.coverage_high : Number(cov) > 0 ? METRIC_RGB.coverage_mid : METRIC_RGB.coverage_low;
      }
      if (metric === "claim") {
        var cs = String(m.claimStatus || (cluster.sciMeta && cluster.sciMeta.claimStatus) || "").toUpperCase();
        if (cs === "READY" || cs === "SUPPORTED") return METRIC_RGB.claim_ok;
        if (cs === "UNSUPPORTED" || cs === "REFUTED") return METRIC_RGB.claim_bad;
        if (cs === "PARTIAL" || cs === "INCONCLUSIVE") return METRIC_RGB.claim_part;
        return METRIC_RGB.claim_unk;
      }
      if (metric === "conformers") {
        var cnt = m.conformerCount;
        if (cnt == null || Number(cnt) === 0) return METRIC_RGB.coverage_low;
        return Number(cnt) <= 3 ? METRIC_RGB.claim_unk : METRIC_RGB.coverage_high;
      }
      if (metric === "energy") {
        var rel = m.relativeEnergy;
        if (rel == null || !isFinite(Number(rel))) return METRIC_RGB.coverage_low;
        var v = Math.min(1, Math.max(0, Number(rel) / 5.0));
        return v < 0.3 ? METRIC_RGB.coverage_high : v < 0.7 ? METRIC_RGB.coverage_mid : METRIC_RGB.claim_bad;
      }
      return pal.mainRgb;
    }

    /**
     * Star magnitude radius: R_i = clip(3.0 + 1.1 * sqrt(deg(v_i)), 3.0, 6.0)
     */
    function starMagnitudeRadius(cluster) {
      var deg = (model.getDegree && model.getDegree(cluster.id)) || 0;
      var r = 3.0 + 1.1 * Math.sqrt(Math.max(0, deg));
      return Math.max(3.0, Math.min(6.0, r));
    }

    /**
     * Pre-rendered multi-layer Emissive Star Sprite cache (zero per-frame gradient alloc).
     */
    function getStarSprite(mainRgb, coreRgb, tierRadius, boost, themeName, noGlow) {
      var key = [mainRgb, coreRgb, tierRadius.toFixed(1), boost.toFixed(2), themeName, noGlow ? "1" : "0"].join("|");
      if (starSpriteCache[key]) return starSpriteCache[key];

      var dpr = 2;
      var reach = noGlow ? tierRadius * 1.4 : tierRadius * 5.6;
      var size = Math.ceil(reach * 2 + 4);
      var off = createOffscreenCanvas(size * dpr, size * dpr);
      if (!off) return null;
      var octx = off.getContext("2d");
      octx.scale(dpr, dpr);
      var cx = size * 0.5;
      var cy = size * 0.5;

      if (themeName === "light") {
        // Light Scientific Paper: crisp tinted ink core + gentle watercolor halo
        if (!noGlow) {
          drawRadialGlow(octx, cx, cy, tierRadius * 3.2, mainRgb, Math.min(0.45, 0.16 * boost));
          drawRadialGlow(octx, cx, cy, tierRadius * 1.6, mainRgb, Math.min(0.75, 0.35 * boost));
        }
        drawRadialGlow(octx, cx, cy, tierRadius * 0.9, mainRgb, Math.min(0.95, 0.85 * boost));
        octx.fillStyle = "rgba(15, 23, 42, 0.85)";
        octx.beginPath();
        octx.arc(cx, cy, tierRadius * 0.38, 0, Math.PI * 2);
        octx.fill();
      } else if (noGlow) {
        // High-contrast scientific no-glow mode
        octx.fillStyle = "rgba(" + mainRgb + ", 0.85)";
        octx.beginPath();
        octx.arc(cx, cy, tierRadius * 0.72, 0, Math.PI * 2);
        octx.fill();
        octx.fillStyle = "rgba(" + coreRgb + ", 0.96)";
        octx.beginPath();
        octx.arc(cx, cy, tierRadius * 0.32, 0, Math.PI * 2);
        octx.fill();
      } else {
        // Dark Deep Space Nebula: 4-layer emissive star decay (no hard edge, no sphere)
        octx.globalCompositeOperation = "lighter";
        drawRadialGlow(octx, cx, cy, tierRadius * 5.2, mainRgb, Math.min(0.14, 0.035 * boost));
        drawRadialGlow(octx, cx, cy, tierRadius * 3.1, mainRgb, Math.min(0.32, 0.12 * boost));
        drawRadialGlow(octx, cx, cy, tierRadius * 1.45, mainRgb, Math.min(0.85, 0.55 * boost));
        drawRadialGlow(octx, cx, cy, tierRadius * 0.38, coreRgb, Math.min(1.0, 0.96 * boost));
      }

      var entry = { canvas: off, logicalSize: size };
      starSpriteCache[key] = entry;
      return entry;
    }

    /**
     * Pre-rendered organic irregular nebula cloud texture per L3 mechanism cluster.
     * Synthesized from overlapping rotated elliptical radial gradients anchored
     * around the cluster's real internal L2 sub-cluster positions (never a hard circle).
     */
    function getNebulaTexture(l3Cluster, themeName) {
      var key = l3Cluster.id + "::" + themeName;
      if (nebulaTextureCache[key]) return nebulaTextureCache[key];

      var texSize = 512;
      var off = createOffscreenCanvas(texSize, texSize);
      if (!off) return null;
      var octx = off.getContext("2d");

      var pal = paletteForCluster(l3Cluster);
      var worldR = Math.max(200, l3Cluster.radius || 400);
      var worldSpan = worldR * 3.0; // generous padding so cloud fades smoothly to 0
      var scale = texSize / worldSpan;
      var cx = texSize * 0.5;
      var cy = texSize * 0.5;

      var rand = seededRand(hashStr(l3Cluster.id));
      var l2Children = model.getChildren(l3Cluster.id);
      var seeds = [];
      for (var i = 0; i < l2Children.length; i++) {
        var ch = l2Children[i];
        if (!ch.position) continue;
        seeds.push({
          dx: (ch.position.x - l3Cluster.position.x) * scale,
          dy: (ch.position.y - l3Cluster.position.y) * scale,
          r: Math.max(40, (ch.radius || 120) * scale * 1.55)
        });
      }
      if (!seeds.length) {
        seeds.push({ dx: 0, dy: 0, r: worldR * scale * 1.05 });
      }

      var isLight = themeName === "light";
      // Add organic multi-lobe elliptical clouds around real sub-cluster density
      for (var s = 0; s < seeds.length; s++) {
        var sd = seeds[s];
        var lobes = 3;
        for (var l = 0; l < lobes; l++) {
          var ox = sd.dx + (rand() - 0.5) * sd.r * 0.75;
          var oy = sd.dy + (rand() - 0.5) * sd.r * 0.75;
          var rx = sd.r * (0.9 + rand() * 0.85);
          var ry = rx * (0.52 + rand() * 0.35);
          var angle = rand() * Math.PI * 2;

          octx.save();
          octx.translate(cx + ox, cy + oy);
          octx.rotate(angle);
          octx.scale(1, ry / Math.max(1, rx));

          var mistAlpha = isLight ? 0.045 : 0.085;
          var coronaAlpha = isLight ? 0.032 : 0.068;
          var useRgb = l === 0 ? pal.coronaRgb : pal.mistRgb;
          var useAlpha = l === 0 ? coronaAlpha : mistAlpha;

          var g = octx.createRadialGradient(0, 0, 0, 0, 0, rx);
          g.addColorStop(0.0, "rgba(" + useRgb + "," + useAlpha + ")");
          g.addColorStop(0.42, "rgba(" + pal.mistRgb + "," + (useAlpha * 0.52) + ")");
          g.addColorStop(0.78, "rgba(" + pal.mistRgb + "," + (useAlpha * 0.14) + ")");
          g.addColorStop(1.0, "rgba(" + pal.mistRgb + ",0)");
          octx.fillStyle = g;
          octx.beginPath();
          octx.arc(0, 0, rx, 0, Math.PI * 2);
          octx.fill();
          octx.restore();
        }
      }

      var entry = { canvas: off, worldSpan: worldSpan };
      nebulaTextureCache[key] = entry;
      return entry;
    }

    function getDepictionImage(entityId, svgText) {
      if (!svgText || typeof global.Image !== "function") return null;
      var key = viewport.theme + "::" + entityId;
      var cached = svgImageCache[key];
      if (cached) return cached.loaded ? cached.img : null;
      var themed = recolorSvgForTheme(svgText, viewport.theme);
      var img = new global.Image();
      var entry = { img: img, loaded: false };
      svgImageCache[key] = entry;
      img.onload = function () {
        entry.loaded = true;
        scheduleDraw();
      };
      img.onerror = function () {
        entry.loaded = false;
      };
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(themed);
      return null;
    }

    function activeFocusSets() {
      var focusView = hoveredClusterId || viewport.selectedViewId || null;
      var focusConn = hoveredConnId || viewport.selectedConnectionId || null;
      if (!focusView && !focusConn) return null;

      var activeViews = Object.create(null);
      var activeConns = Object.create(null);

      if (focusConn) {
        activeConns[focusConn] = true;
        for (var i = 0; i < model.connections.length; i++) {
          if (model.connections[i].id === focusConn) {
            var pvs = model.connections[i].participantViewIds || [];
            for (var k = 0; k < pvs.length; k++) activeViews[pvs[k]] = true;
            break;
          }
        }
        return { views: activeViews, conns: activeConns, hasFocus: true };
      }

      var cl = model.getCluster(focusView);
      if (!cl) return null;

      if (cl.level === 1) {
        activeViews[cl.id] = true;
        var relV = model.relatedViewsByViewId && model.relatedViewsByViewId[cl.id];
        if (relV) {
          var vk = Object.keys(relV);
          for (var a = 0; a < vk.length; a++) activeViews[vk[a]] = true;
        }
        var relC = model.relatedConnsByViewId && model.relatedConnsByViewId[cl.id];
        if (relC) {
          var ck = Object.keys(relC);
          for (var b = 0; b < ck.length; b++) activeConns[ck[b]] = true;
        }
      } else if (cl.level === 2 || cl.level === 3) {
        // Highlight entire reaction system / mechanism constellation
        var stack = [cl.id];
        while (stack.length) {
          var cur = stack.pop();
          activeViews[cur] = true;
          var chs = model.getChildren(cur);
          for (var m = 0; m < chs.length; m++) stack.push(chs[m].id);
          var cns = model.getConnectionsForOwner(cur);
          for (var n = 0; n < cns.length; n++) activeConns[cns[n].id] = true;
        }
      } else {
        activeViews[cl.id] = true;
      }
      return { views: activeViews, conns: activeConns, hasFocus: true };
    }

    function stopAnimation() {
      if (animRafId !== null) {
        global.cancelAnimationFrame(animRafId);
        animRafId = null;
      }
    }

    function animateCameraTo(targetX, targetY, targetZoom) {
      stopAnimation();
      var startX = viewport.pan.x;
      var startY = viewport.pan.y;
      var startZ = viewport.zoom;
      var startTime = (global.performance && global.performance.now()) || Date.now();
      var duration = 260;

      function step() {
        var now = (global.performance && global.performance.now()) || Date.now();
        var t = Math.min(1, (now - startTime) / duration);
        var ease = 1 - Math.pow(1 - t, 3);
        viewport.pan.x = startX + (targetX - startX) * ease;
        viewport.pan.y = startY + (targetY - startY) * ease;
        viewport.zoom = startZ + (targetZoom - startZ) * ease;
        scheduleDraw();
        if (t < 1) {
          animRafId = global.requestAnimationFrame(step);
        } else {
          animRafId = null;
        }
      }
      animRafId = global.requestAnimationFrame(step);
    }

    function computeProjectBounds() {
      var root = model.getCluster(model.rootClusterId);
      if (!root) return null;
      var l3s = model.getChildren(root.id);
      if (!l3s.length) return root.bounds || null;
      var xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
      for (var i = 0; i < l3s.length; i++) {
        var c = l3s[i];
        if (!c.position) continue;
        var r = c.radius || 100;
        if (c.position.x - r < xMin) xMin = c.position.x - r;
        if (c.position.x + r > xMax) xMax = c.position.x + r;
        if (c.position.y - r < yMin) yMin = c.position.y - r;
        if (c.position.y + r > yMax) yMax = c.position.y + r;
      }
      if (!isFinite(xMin)) return root.bounds || null;
      return { xMin: xMin, xMax: xMax, yMin: yMin, yMax: yMax };
    }

    function fitToProject(animate) {
      var b = computeProjectBounds();
      var w = canvas.clientWidth || canvas.width || 800;
      var h = canvas.clientHeight || canvas.height || 600;
      if (!b || w <= 0 || h <= 0) {
        viewport.pan = { x: 0, y: 0 };
        viewport.zoom = 0.25;
        scheduleDraw();
        return;
      }
      var bw = Math.max(120, b.xMax - b.xMin);
      var bh = Math.max(120, b.yMax - b.yMin);
      var tx = (b.xMin + b.xMax) * 0.5;
      var ty = (b.yMin + b.yMax) * 0.5;
      var tz = Math.max(0.03, Math.min((w * 0.82) / bw, (h * 0.82) / bh));
      if (animate) animateCameraTo(tx, ty, tz);
      else {
        viewport.pan = { x: tx, y: ty };
        viewport.zoom = tz;
        scheduleDraw();
      }
    }

    function focusCluster(clusterId, animate) {
      var c = model.getCluster(clusterId);
      if (!c || !c.position) return;
      var w = canvas.clientWidth || canvas.width || 800;
      var h = canvas.clientHeight || canvas.height || 600;
      var targetDiameter = Math.min(w, h) * 0.56;
      var tz = Math.max(0.04, Math.min(18, targetDiameter / Math.max(24, (c.radius || 32) * 2)));
      if (animate !== false) animateCameraTo(c.position.x, c.position.y, tz);
      else {
        viewport.pan = { x: c.position.x, y: c.position.y };
        viewport.zoom = tz;
        scheduleDraw();
      }
    }

    function intersectsViewport(sx, sy, sr, w, h) {
      return sx + sr >= -48 && sx - sr <= w + 48 && sy + sr >= -48 && sy - sr <= h + 48;
    }

    function matchesSearch(cluster) {
      var q = viewport.filters && viewport.filters.text ? String(viewport.filters.text).trim().toLowerCase() : "";
      if (!q) return true;
      var hay = [
        cluster.label,
        cluster.id,
        cluster.entityRef,
        cluster.sciMeta && cluster.sciMeta.formula,
        cluster.metrics && cluster.metrics.family
      ].filter(Boolean).join(" ").toLowerCase();
      return hay.indexOf(q) !== -1;
    }

    /* ── 01 Deep Space Background & 02 Subtle Dust Starfield ─────────────── */

    function drawDeepSpaceBackground(w, h, pal) {
      var cx = w * 0.5;
      var cy = h * 0.5;
      var bgGrad = ctx.createRadialGradient(cx, cy * 0.85, 0, cx, cy, Math.max(w, h) * 0.78);
      bgGrad.addColorStop(0.0, pal.bgInner);
      bgGrad.addColorStop(1.0, pal.bgOuter);
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      if (viewport.noGlowMode || viewport.theme === "light") return;

      // Subtle parallax background micro-dust (non-interactive)
      ctx.save();
      var pxOff = -viewport.pan.x * viewport.zoom * 0.12;
      var pyOff = -viewport.pan.y * viewport.zoom * 0.12;
      for (var i = 0; i < dustStars.length; i++) {
        var st = dustStars[i];
        var sx = ((st.x * w + pxOff) % w + w) % w;
        var sy = ((st.y * h + pyOff) % h + h) % h;
        ctx.fillStyle = "rgba(" + st.tint + "," + st.alpha + ")";
        ctx.beginPath();
        ctx.arc(sx, sy, st.size, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    /* ── 03 Nebula Cloud Textures (Organic Irregular Diffusion) ──────────── */

    function drawNebulaClouds(root, w, h) {
      if (viewport.noGlowMode) return;
      var l3s = model.getChildren(root.id);
      for (var i = 0; i < l3s.length; i++) {
        var c = l3s[i];
        if (!c.position) continue;
        var pos = worldToScreen(c.position.x, c.position.y, viewport, w, h);
        var tex = getNebulaTexture(c, viewport.theme);
        if (!tex) continue;
        var drawSpan = tex.worldSpan * viewport.zoom;
        if (!intersectsViewport(pos.x, pos.y, drawSpan * 0.5, w, h)) continue;
        ctx.save();
        ctx.globalAlpha = 1.0;
        ctx.drawImage(tex.canvas, pos.x - drawSpan * 0.5, pos.y - drawSpan * 0.5, drawSpan, drawSpan);
        ctx.restore();
      }
    }

    /* ── 04 Reaction Filaments (Curved End-to-Center Gradients) ──────────── */

    function drawCurvedFilament(ax, ay, bx, by, rgb, endAlpha, midAlpha, width, dashed, seedKey) {
      var dx = bx - ax;
      var dy = by - ay;
      var len = Math.hypot(dx, dy);
      if (len < 1) return;
      var sign = (hashStr(seedKey) % 2 === 0) ? 1 : -1;
      var curve = Math.min(28, len * 0.14) * sign;
      var cx = 0.5 * (ax + bx) - (dy / len) * curve;
      var cy = 0.5 * (ay + by) + (dx / len) * curve;

      var grad = ctx.createLinearGradient(ax, ay, bx, by);
      grad.addColorStop(0.00, "rgba(" + rgb + "," + endAlpha + ")");
      grad.addColorStop(0.50, "rgba(" + rgb + "," + midAlpha + ")");
      grad.addColorStop(1.00, "rgba(" + rgb + "," + endAlpha + ")");

      ctx.strokeStyle = grad;
      ctx.lineWidth = width;
      ctx.lineCap = "round";
      ctx.setLineDash(dashed ? [4, 4] : []);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.quadraticCurveTo(cx, cy, bx, by);
      ctx.stroke();
      return { cx: cx, cy: cy };
    }

    function drawReactionFilaments(w, h, focusSets) {
      if (viewport.filters && viewport.filters.showConnections === false) return;
      var isLight = viewport.theme === "light";

      for (var i = 0; i < model.connections.length; i++) {
        var conn = model.connections[i];
        var isShared = conn.kind === "shared_species";
        if (isShared && viewport.filters && viewport.filters.showShared === false) continue;

        var isSelected = viewport.selectedConnectionId === conn.id;
        var isHovered = hoveredConnId === conn.id;
        var isRelated = focusSets && focusSets.conns[conn.id];
        var isDimmed = focusSets && focusSets.hasFocus && !isRelated;

        var owner = model.getCluster(conn.ownerClusterId);
        var scaleFade = 1.0;
        if (!isShared && owner && !isSelected && !isHovered && !isRelated) {
          var ownerDiam = (owner.radius || 100) * 2 * viewport.zoom;
          if (ownerDiam < 18) continue;
          scaleFade = 0.38 + 0.62 * smoothstep(18, 68, ownerDiam);
        }

        var pViews = conn.participantViewIds || [];
        if (pViews.length < 2) continue;
        var pts = [];
        for (var j = 0; j < pViews.length; j++) {
          var node = model.getCluster(pViews[j]);
          if (node && node.position) {
            var sp = worldToScreen(node.position.x, node.position.y, viewport, w, h);
            sp.node = node;
            sp.role = (conn.participants && conn.participants[j] && conn.participants[j].role) || "other";
            pts.push(sp);
          }
        }
        if (pts.length < 2) continue;

        var ownerPal = paletteForCluster(owner || pts[0].node);
        var rgb = isLight ? "37,99,235" : ownerPal.mainRgb;
        var endAlpha = (isSelected || isHovered ? 0.92 : isRelated ? 0.82 : isDimmed ? 0.08 : (isShared ? 0.35 : 0.56)) * scaleFade;
        var midAlpha = (isSelected || isHovered ? 0.46 : isRelated ? 0.38 : isDimmed ? 0.03 : (isShared ? 0.12 : 0.18)) * scaleFade;
        var lineW = (isSelected || isHovered || isRelated) ? 1.45 : (isShared ? 0.7 : 0.85);
        var isCandidate = conn.status === "candidate" || conn.status === "unverified" || conn.status === "not_evaluated";

        ctx.save();
        if (!isLight && !viewport.noGlowMode && (isSelected || isHovered || isRelated)) {
          ctx.globalCompositeOperation = "lighter";
        }

        if (isShared) {
          for (var s = 1; s < pts.length; s++) {
            drawCurvedFilament(pts[0].x, pts[0].y, pts[s].x, pts[s].y, isLight ? "100,116,139" : "148,163,184", endAlpha, midAlpha, lineW, true, conn.id + s);
          }
          ctx.restore();
          continue;
        }

        var hub = conn.eventPosition
          ? worldToScreen(conn.eventPosition.x, conn.eventPosition.y, viewport, w, h)
          : { x: 0.5 * (pts[0].x + pts[1].x), y: 0.5 * (pts[0].y + pts[1].y) };

        for (var m = 0; m < pts.length; m++) {
          var curveInfo = drawCurvedFilament(pts[m].x, pts[m].y, hub.x, hub.y, rgb, endAlpha, midAlpha, lineW, isCandidate, conn.id + m);
          // Optional subtle directional glow marker ONLY on selected reactions with known product role
          if (isSelected && pts[m].role === "product" && curveInfo) {
            var qx = 0.25 * pts[m].x + 0.5 * curveInfo.cx + 0.25 * hub.x;
            var qy = 0.25 * pts[m].y + 0.5 * curveInfo.cy + 0.25 * hub.y;
            drawRadialGlow(ctx, qx, qy, 4.5, ownerPal.coreRgb, 0.85);
          }
        }

        // Subtle luminous reaction intersection stardust
        if (!isDimmed) {
          drawRadialGlow(ctx, hub.x, hub.y, (isSelected || isHovered) ? 5.5 : 3.0, isLight ? rgb : ownerPal.coreRgb, (isSelected || isHovered) ? 0.90 : 0.55);
        }
        ctx.restore();
      }
    }

    /* ── 05-08 Emissive Star Sprites & Continuous Semantic Zoom Materials ─ */

    function drawL1Molecule(cluster, w, h, pal, focusSets) {
      var pos = worldToScreen(cluster.position.x, cluster.position.y, viewport, w, h);
      var screenRadius = (cluster.radius || 26) * viewport.zoom;
      var diameter = screenRadius * 2;
      var isSelected = viewport.selectedViewId === cluster.id;
      var isHovered = hoveredClusterId === cluster.id;
      if (!intersectsViewport(pos.x, pos.y, Math.max(24, screenRadius * 1.6, (isSelected || isHovered) ? 240 : 0), w, h)) return;

      var matched = matchesSearch(cluster);
      var isRelated = focusSets && focusSets.views[cluster.id];
      var isDimmed = (focusSets && focusSets.hasFocus && !isRelated && !isSelected && !isHovered) || !matched;

      var cPal = paletteForCluster(cluster);
      var mainRgb = metricRgbForCluster(cluster);
      var baseR = starMagnitudeRadius(cluster);
      var boost = isSelected ? 1.5 : (isHovered || isRelated) ? 1.25 : 1.0;

      // Material evolution across screen diameter:
      // 2-28px: pure emissive star; 28-64px: core softens + atmospheric halo;
      // 64-140px: 2D molecular structure takes over; 140-240+px: conformers appear.
      var hasChildren = cluster.children && cluster.children.length > 0;
      var structIn = smoothstep(42, 86, diameter);
      var confIn = hasChildren ? smoothstep(135, 220, diameter) : 0;
      var starFadeOut = 1.0 - 0.78 * smoothstep(32, 92, diameter);
      var alphaMult = isDimmed ? 0.18 : 1.0;

      // Pre-resolve 2D depiction dimensions so the ambient highlight wraps the full molecular footprint
      var svgAlpha = structIn * (hasChildren ? (1.0 - confIn * 0.85) : 1.0) * alphaMult;
      var svgImg = null;
      var drawW = 0;
      var drawH = 0;
      if (svgAlpha > 0.04) {
        var svgText = cluster.sciMeta && cluster.sciMeta.depictionSvg;
        if (svgText) {
          svgImg = getDepictionImage(cluster.entityRef || cluster.id, svgText);
          if (svgImg) {
            var boxSize = Math.min(180, Math.max(36, screenRadius * 1.48));
            var aspect = (svgImg.naturalWidth && svgImg.naturalHeight) ? (svgImg.naturalWidth / svgImg.naturalHeight) : 1.58;
            drawW = aspect >= 1 ? boxSize : boxSize * aspect;
            drawH = aspect >= 1 ? boxSize / aspect : boxSize;
          }
        }
      }

      // Soft ambient background highlight sized to envelop the whole molecule/node on hover or selection (no hard circle border)
      if (isSelected || isHovered) {
        var hlRx;
        var hlRy;
        if (drawW > 0 && confIn < 0.35) {
          hlRx = Math.max(44, drawW * 0.94 + 42);
          hlRy = Math.max(44, drawH * 1.08 + 42, hlRx * 0.60);
        } else if (confIn >= 0.35 || (diameter >= 52 && !svgImg)) {
          hlRx = Math.min(260, Math.max(42, screenRadius * 1.25));
          hlRy = hlRx;
        } else {
          hlRx = Math.max(24, baseR * 5.2);
          hlRy = hlRx;
        }
        var hlRgb = viewport.theme === "light" ? "37,99,235" : "147,197,253";
        ctx.save();
        if (viewport.theme !== "light" && !viewport.noGlowMode) ctx.globalCompositeOperation = "lighter";
        var hlAlpha = isSelected ? (viewport.theme === "light" ? 0.17 : 0.25) : (viewport.theme === "light" ? 0.10 : 0.16);
        drawAmbientHighlight(ctx, pos.x, pos.y, hlRx, hlRy, hlRgb, hlAlpha);
        if (isSelected) {
          drawAmbientHighlight(ctx, pos.x, pos.y, hlRx * 0.80, hlRy * 0.80, mainRgb, viewport.theme === "light" ? 0.08 : 0.11);
        }
        ctx.restore();
      }

      // 05-07 Emissive Star Sprite (additive in dark mode, attenuated on zoom)
      if (starFadeOut > 0.04) {
        var spriteRadius = baseR * (1.0 + 0.55 * smoothstep(8, 38, diameter));
        var sprite = getStarSprite(mainRgb, cPal.coreRgb, spriteRadius, boost, viewport.theme, viewport.noGlowMode);
        if (sprite) {
          ctx.save();
          if (viewport.theme !== "light" && !viewport.noGlowMode) {
            ctx.globalCompositeOperation = "lighter";
          }
          ctx.globalAlpha = starFadeOut * alphaMult;
          var s = sprite.logicalSize;
          ctx.drawImage(sprite.canvas, pos.x - s * 0.5, pos.y - s * 0.5, s, s);
          ctx.restore();
        }
      }

      // Brief atmospheric transition veil (24-64px, soft radial glow — zero hard circles)
      var atmosAlpha = smoothstep(24, 44, diameter) * (1.0 - smoothstep(75, 130, diameter));
      if (atmosAlpha > 0.03 && !viewport.noGlowMode) {
        ctx.save();
        if (viewport.theme !== "light") ctx.globalCompositeOperation = "lighter";
        drawRadialGlow(ctx, pos.x, pos.y, Math.max(14, screenRadius * 0.95), mainRgb, atmosAlpha * alphaMult * 0.14);
        ctx.restore();
      }

      // 08 Molecular Structure (source-over, NO additive blending)
      if (svgAlpha > 0.04) {
        if (svgImg && drawW > 0 && drawH > 0) {
          ctx.save();
          ctx.globalAlpha = svgAlpha;
          ctx.drawImage(svgImg, pos.x - drawW * 0.5, pos.y - drawH * 0.5, drawW, drawH);
          ctx.restore();
        }
        if (!hasChildren && diameter >= 165) {
          ctx.save();
          ctx.globalAlpha = alphaMult * 0.62;
          ctx.fillStyle = pal.muted;
          ctx.font = "10px system-ui, -apple-system, sans-serif";
          ctx.textAlign = "center";
          ctx.fillText("未登记三维构象", pos.x, pos.y + Math.min(95, screenRadius * 0.78));
          ctx.restore();
        }
      }

      // L0 Conformer stars & 3D thumbnails when zoomed > 140px
      if (confIn > 0.04) {
        drawL0Conformers(cluster, confIn * alphaMult, w, h, pal);
      }

      if (diameter >= 48 && !isDimmed) {
        ctx.save();
        ctx.globalAlpha = Math.min(1, smoothstep(48, 72, diameter) * 0.92);
        ctx.fillStyle = pal.text;
        ctx.font = "500 11px system-ui, -apple-system, sans-serif";
        ctx.textAlign = "center";
        var labelY = pos.y + Math.min(96, screenRadius * 0.85) + 14;
        ctx.fillText(cluster.label || cluster.id, pos.x, labelY);
        ctx.restore();
      }
    }

    function drawL0Conformers(l1Cluster, alpha, w, h, pal) {
      var children = model.getChildren(l1Cluster.id);
      if (!children.length) return;
      var cPal = paletteForCluster(l1Cluster);
      for (var i = 0; i < children.length; i++) {
        var g = children[i];
        if (!g.position) continue;
        var gp = worldToScreen(g.position.x, g.position.y, viewport, w, h);
        var gr = Math.max(4, (g.radius || 7) * viewport.zoom);
        var isLowest = g.metrics && g.metrics.isLowestEnergy;
        var isSel = viewport.selectedViewId === g.id;
        var rgb = isLowest ? METRIC_RGB.coverage_high : cPal.mainRgb;

        var sprite = getStarSprite(rgb, cPal.coreRgb, 3.2, isSel ? 1.5 : 1.0, viewport.theme, viewport.noGlowMode);
        if (sprite) {
          ctx.save();
          if (viewport.theme !== "light" && !viewport.noGlowMode) ctx.globalCompositeOperation = "lighter";
          ctx.globalAlpha = alpha;
          var s = sprite.logicalSize;
          ctx.drawImage(sprite.canvas, gp.x - s * 0.5, gp.y - s * 0.5, s, s);
          ctx.restore();
        }

        // Orthogonal 3D stick projection thumbnail if coordinates exist
        var coords = g.metrics && g.metrics.coordinates;
        if (Array.isArray(coords) && coords.length >= 2 && gr >= 12) {
          ctx.save();
          ctx.globalAlpha = alpha;
          var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
          for (var a = 0; a < coords.length; a++) {
            if (coords[a][0] < minX) minX = coords[a][0];
            if (coords[a][0] > maxX) maxX = coords[a][0];
            if (coords[a][1] < minY) minY = coords[a][1];
            if (coords[a][1] > maxY) maxY = coords[a][1];
          }
          var span = Math.max(0.5, maxX - minX, maxY - minY);
          var sScale = (gr * 1.15) / span;
          var midX = 0.5 * (minX + maxX);
          var midY = 0.5 * (minY + maxY);
          ctx.strokeStyle = pal.text;
          ctx.lineWidth = 1.25;
          for (var p = 0; p < coords.length; p++) {
            for (var q = p + 1; q < coords.length; q++) {
              var d3 = Math.hypot(coords[p][0] - coords[q][0], coords[p][1] - coords[q][1], coords[p][2] - coords[q][2]);
              if (d3 < 1.85) {
                ctx.beginPath();
                ctx.moveTo(gp.x + (coords[p][0] - midX) * sScale, gp.y - (coords[p][1] - midY) * sScale);
                ctx.lineTo(gp.x + (coords[q][0] - midX) * sScale, gp.y - (coords[q][1] - midY) * sScale);
                ctx.stroke();
              }
            }
          }
          ctx.restore();
        }

        if (gr >= 13) {
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.fillStyle = pal.text;
          ctx.font = "10px system-ui, sans-serif";
          ctx.textAlign = "center";
          var eText = (g.metrics && g.metrics.relativeEnergy != null)
            ? (isLowest ? "★ 0.0" : "+" + Number(g.metrics.relativeEnergy).toFixed(1)) + " kcal/mol"
            : (g.label || "");
          ctx.fillText(eText, gp.x, gp.y + Math.max(14, gr) + 10);
          ctx.restore();
        }
      }
    }

    function drawClusterLabels(root, w, h, pal, focusSets) {
      var l3s = model.getChildren(root.id).slice().sort(function (a, b) {
        return (b.children ? b.children.length : 0) - (a.children ? a.children.length : 0);
      });
      var placedBoxes = [];
      function overlapsBox(box) {
        for (var b = 0; b < placedBoxes.length; b++) {
          var p = placedBoxes[b];
          if (!(box.x2 < p.x1 || box.x1 > p.x2 || box.y2 < p.y1 || box.y1 > p.y2)) return true;
        }
        return false;
      }

      for (var i = 0; i < l3s.length; i++) {
        var l3 = l3s[i];
        if (!l3.position) continue;
        var pos3 = worldToScreen(l3.position.x, l3.position.y, viewport, w, h);
        var r3 = (l3.radius || 200) * viewport.zoom;
        var d3 = r3 * 2;
        if (!intersectsViewport(pos3.x, pos3.y, r3, w, h)) continue;

        // L3 label subtly appears in macro/meso view without colliding with neighbors
        var l3Alpha = smoothstep(42, 70, d3) * (1.0 - smoothstep(480, 760, d3));
        if (l3Alpha > 0.05) {
          var l3Text = l3.label || l3.id;
          ctx.save();
          ctx.font = "600 12px system-ui, -apple-system, sans-serif";
          var tw = ctx.measureText(l3Text).width;
          var ly = pos3.y - r3 * 0.78;
          var box = { x1: pos3.x - tw * 0.5 - 6, x2: pos3.x + tw * 0.5 + 6, y1: ly - 13, y2: ly + 4 };
          if (!overlapsBox(box)) {
            placedBoxes.push(box);
            ctx.globalAlpha = l3Alpha * (focusSets && focusSets.hasFocus ? 0.55 : 0.85);
            ctx.fillStyle = pal.text;
            ctx.textAlign = "center";
            ctx.fillText(l3Text, pos3.x, ly);
          }
          ctx.restore();
        }

        // L2 labels appear only when zoomed comfortably into the mechanism cluster
        var l2s = model.getChildren(l3.id);
        for (var j = 0; j < l2s.length; j++) {
          var l2 = l2s[j];
          if (!l2.position) continue;
          var pos2 = worldToScreen(l2.position.x, l2.position.y, viewport, w, h);
          var r2 = (l2.radius || 80) * viewport.zoom;
          var d2 = r2 * 2;
          if (d2 < 85 || !intersectsViewport(pos2.x, pos2.y, r2, w, h)) continue;
          var l2Alpha = smoothstep(85, 130, d2) * (1.0 - smoothstep(460, 720, d2));
          if (l2Alpha > 0.05) {
            var lbl = l2.label || l2.id;
            if (lbl.indexOf(" · ") !== -1) lbl = lbl.split(" · ").pop();
            ctx.save();
            ctx.globalAlpha = l2Alpha * 0.78;
            ctx.fillStyle = pal.muted;
            ctx.font = "500 11px system-ui, -apple-system, sans-serif";
            ctx.textAlign = "center";
            ctx.fillText(lbl, pos2.x, pos2.y - r2 * 0.72);
            ctx.restore();
          }
        }
      }
    }

    /* ── 10 Floating Minimap ───────────────────────────────────────────── */

    function drawMinimap(w, h, pal) {
      if (w < 540 || h < 340) return;
      var b = computeProjectBounds();
      var root = model.getCluster(model.rootClusterId);
      if (!b || !root) return;
      var mw = 132;
      var mh = 92;
      var mx = w - mw - 14;
      var my = h - mh - 14;
      var bw = Math.max(100, b.xMax - b.xMin);
      var bh = Math.max(100, b.yMax - b.yMin);
      var mScale = Math.min((mw - 18) / bw, (mh - 18) / bh);
      var cx = 0.5 * (b.xMin + b.xMax);
      var cy = 0.5 * (b.yMin + b.yMax);

      ctx.save();
      ctx.fillStyle = pal.minimapBg;
      ctx.strokeStyle = pal.minimapBorder;
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(mx, my, mw, mh, 6);
      else ctx.rect(mx, my, mw, mh);
      ctx.fill();
      ctx.stroke();

      for (var i = 0; i < model.clusters.length; i++) {
        var c = model.clusters[i];
        if (c.level !== 1 || !c.position) continue;
        var px = mx + mw * 0.5 + (c.position.x - cx) * mScale;
        var py = my + mh * 0.5 + (c.position.y - cy) * mScale;
        var p = paletteForCluster(c);
        ctx.fillStyle = p.mainHex;
        ctx.globalAlpha = 0.85;
        ctx.beginPath();
        ctx.arc(px, py, 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1.0;

      var tl = screenToWorld(0, 0, viewport, w, h);
      var br = screenToWorld(w, h, viewport, w, h);
      var rx = mx + mw * 0.5 + (tl.x - cx) * mScale;
      var ry = my + mh * 0.5 + (tl.y - cy) * mScale;
      var rw = Math.max(6, (br.x - tl.x) * mScale);
      var rh = Math.max(6, (br.y - tl.y) * mScale);
      ctx.save();
      ctx.beginPath();
      ctx.rect(mx + 1, my + 1, mw - 2, mh - 2);
      ctx.clip();
      ctx.strokeStyle = pal.minimapViewport;
      ctx.lineWidth = 1.25;
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.restore();
      ctx.restore();
    }

    /* ── Main 10-Layer Render Loop ─────────────────────────────────────── */

    function draw() {
      rafId = null;
      var pal = themePalette();
      var dpr = global.devicePixelRatio || 1;
      var w = canvas.clientWidth || 800;
      var h = canvas.clientHeight || 600;
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }

      ctx.save();
      ctx.scale(dpr, dpr);

      // 01 Deep Space Background + 02 Subtle Dust Starfield
      drawDeepSpaceBackground(w, h, pal);

      var root = model.getCluster(model.rootClusterId);
      if (root) {
        var focusSets = activeFocusSets();

        // 03 Nebula Cloud Textures (organic irregular gradients, zero hard borders)
        drawNebulaClouds(root, w, h);

        // 04 Reaction Filaments (end-to-center gradient filaments)
        drawReactionFilaments(w, h, focusSets);

        // 05-08 Emissive Star Sprites + Molecular Structures / Conformers
        for (var i = 0; i < model.clusters.length; i++) {
          var cl = model.clusters[i];
          if (cl && cl.level === 1 && cl.position) {
            drawL1Molecule(cl, w, h, pal, focusSets);
          }
        }

        // 09 Labels
        drawClusterLabels(root, w, h, pal, focusSets);
      }

      // 10 Floating Workbench UI (Minimap)
      drawMinimap(w, h, pal);

      ctx.restore();
    }

    function scheduleDraw() {
      if (rafId === null) {
        rafId = global.requestAnimationFrame(draw);
      }
    }

    function hitTestConnection(sx, sy, w, h) {
      if (!viewport.filters || viewport.filters.showConnections === false) return null;
      for (var i = 0; i < model.connections.length; i++) {
        var conn = model.connections[i];
        if (!conn.eventPosition) continue;
        var hp = worldToScreen(conn.eventPosition.x, conn.eventPosition.y, viewport, w, h);
        if (Math.hypot(sx - hp.x, sy - hp.y) <= 10) return conn;
      }
      return null;
    }

    function hitTestCluster(sx, sy, w, h) {
      var world = screenToWorld(sx, sy, viewport, w, h);
      // Priority: L0 (when zoomed) -> L1 species -> L2 system -> L3 mechanism
      var best = null;
      var bestLevel = 99;
      for (var i = 0; i < model.clusters.length; i++) {
        var c = model.clusters[i];
        if (!c.position || c.level === 4) continue;
        if (c.level === 0) {
          var p = model.getCluster(c.parentId);
          if (!p || (p.radius * 2 * viewport.zoom) < 140) continue;
        }
        var dist = Math.hypot(world.x - c.position.x, world.y - c.position.y);
        var hitR = c.level === 1
          ? Math.max(c.radius || 20, 12 / viewport.zoom)
          : (c.radius || 20);
        if (dist <= hitR && c.level <= bestLevel) {
          best = c;
          bestLevel = c.level;
        }
      }
      return best;
    }

    function onWheel(ev) {
      ev.preventDefault();
      userMovedCamera = true;
      stopAnimation();
      var rect = canvas.getBoundingClientRect();
      var sx = ev.clientX - rect.left;
      var sy = ev.clientY - rect.top;
      var w = canvas.clientWidth || 800;
      var h = canvas.clientHeight || 600;
      var before = screenToWorld(sx, sy, viewport, w, h);
      var factor = ev.deltaY < 0 ? 1.15 : 1 / 1.15;
      viewport.zoom = Math.max(0.02, Math.min(40, viewport.zoom * factor));
      var after = screenToWorld(sx, sy, viewport, w, h);
      viewport.pan.x += before.x - after.x;
      viewport.pan.y += before.y - after.y;
      scheduleDraw();
    }

    function onMouseDown(ev) {
      userMovedCamera = true;
      stopAnimation();
      isDragging = true;
      didDrag = false;
      dragStart = { x: ev.clientX, y: ev.clientY, panX: viewport.pan.x, panY: viewport.pan.y };
    }

    function onMouseMove(ev) {
      if (isDragging) {
        if (Math.hypot(ev.clientX - dragStart.x, ev.clientY - dragStart.y) > 3) didDrag = true;
        viewport.pan.x = dragStart.panX - (ev.clientX - dragStart.x) / viewport.zoom;
        viewport.pan.y = dragStart.panY - (ev.clientY - dragStart.y) / viewport.zoom;
        scheduleDraw();
        return;
      }
      var rect = canvas.getBoundingClientRect();
      var sx = ev.clientX - rect.left;
      var sy = ev.clientY - rect.top;
      if (sx < 0 || sy < 0 || sx > rect.width || sy > rect.height) return;
      var w = canvas.clientWidth || 800;
      var h = canvas.clientHeight || 600;
      var hitConn = hitTestConnection(sx, sy, w, h);
      var hitCluster = hitConn ? null : hitTestCluster(sx, sy, w, h);
      var nextHoverC = hitCluster ? hitCluster.id : null;
      var nextHoverE = hitConn ? hitConn.id : null;
      if (nextHoverC !== hoveredClusterId || nextHoverE !== hoveredConnId) {
        hoveredClusterId = nextHoverC;
        hoveredConnId = nextHoverE;
        canvas.style.cursor = (hitCluster || hitConn) ? "pointer" : "grab";
        if (cb.onHover) {
          cb.onHover(hitCluster, hitConn, {
            x: ev.clientX,
            y: ev.clientY,
            screenDiameter: hitCluster ? hitCluster.radius * 2 * viewport.zoom : 0
          });
        }
        scheduleDraw();
      }
    }

    function onMouseUp() {
      isDragging = false;
    }

    function onClick(ev) {
      if (didDrag) return;
      var rect = canvas.getBoundingClientRect();
      var sx = ev.clientX - rect.left;
      var sy = ev.clientY - rect.top;
      var w = canvas.clientWidth || 800;
      var h = canvas.clientHeight || 600;
      var hitConn = hitTestConnection(sx, sy, w, h);
      if (hitConn) {
        viewport.selectedConnectionId = hitConn.id;
        viewport.selectedViewId = null;
        viewport.selectedEntityId = (hitConn.reactionRefs && hitConn.reactionRefs[0]) || hitConn.id;
        if (cb.onSelect) cb.onSelect(null, hitConn);
        scheduleDraw();
        return;
      }
      var hit = hitTestCluster(sx, sy, w, h);
      viewport.selectedConnectionId = null;
      viewport.selectedViewId = hit ? hit.id : null;
      viewport.selectedEntityId = hit ? hit.entityRef : null;
      if (cb.onSelect) cb.onSelect(hit, null);
      scheduleDraw();
    }

    function onDblClick(ev) {
      var rect = canvas.getBoundingClientRect();
      var w = canvas.clientWidth || 800;
      var h = canvas.clientHeight || 600;
      var hit = hitTestCluster(ev.clientX - rect.left, ev.clientY - rect.top, w, h);
      if (hit) {
        userMovedCamera = true;
        focusCluster(hit.id, true);
      }
    }

    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("mousedown", onMouseDown);
    global.addEventListener("mousemove", onMouseMove);
    global.addEventListener("mouseup", onMouseUp);
    canvas.addEventListener("click", onClick);
    canvas.addEventListener("dblclick", onDblClick);

    fitToProject(false);
    if (typeof global.ResizeObserver === "function" && canvas.parentNode) {
      resizeObserver = new global.ResizeObserver(function () {
        if (!userMovedCamera) fitToProject(false);
        else scheduleDraw();
      });
      resizeObserver.observe(canvas.parentNode);
    }

    return {
      viewport: viewport,
      fitToProject: function (animate) {
        userMovedCamera = false;
        fitToProject(animate);
      },
      focusCluster: function (clusterId, animate) {
        userMovedCamera = true;
        focusCluster(clusterId, animate);
      },
      setTheme: function (themeName) {
        viewport.theme = themeName === "light" ? "light" : "dark";
        scheduleDraw();
      },
      setNoGlowMode: function (flag) {
        viewport.noGlowMode = !!flag;
        scheduleDraw();
      },
      setColorMetric: function (metric) {
        viewport.colorMetric = metric || "cluster";
        scheduleDraw();
      },
      setFilter: function (key, val) {
        viewport.filters[key] = val;
        scheduleDraw();
      },
      zoomBy: function (factor) {
        userMovedCamera = true;
        viewport.zoom = Math.max(0.02, Math.min(40, viewport.zoom * factor));
        scheduleDraw();
      },
      scheduleDraw: scheduleDraw,
      destroy: function () {
        stopAnimation();
        if (resizeObserver) { try { resizeObserver.disconnect(); } catch (e) { /* ignored */ } }
        if (rafId !== null) global.cancelAnimationFrame(rafId);
        canvas.removeEventListener("wheel", onWheel);
        canvas.removeEventListener("mousedown", onMouseDown);
        global.removeEventListener("mousemove", onMouseMove);
        global.removeEventListener("mouseup", onMouseUp);
        canvas.removeEventListener("click", onClick);
        canvas.removeEventListener("dblclick", onDblClick);
      }
    };
  }

  global.ACPClusterRenderer = {
    THEMES: THEMES,
    NEBULA_PALETTES: NEBULA_PALETTES,
    smoothstep: smoothstep,
    createViewport: createViewport,
    createRenderer: createRenderer,
    recolorSvgForTheme: recolorSvgForTheme
  };
})(typeof window !== "undefined" ? window : globalThis);
