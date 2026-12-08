/*
 * ACP Studio — Recursive Chemical Space V1.0: Cluster Layout
 *
 * Consumes precomputed world coordinates from the backend ChemicalSpaceSnapshot
 * when present, or performs deterministic bottom-up recursive embedding with
 * strict parent containment and finite overlap resolution, then freezes all
 * coordinates + reaction event hub positions.
 *
 * Strictly forbidden to run on wheel, zoom, pan, hover, selection, themeChange,
 * or colorMappingChange.
 */
(function (global) {
  "use strict";

  function clip(val, minVal, maxVal) {
    return Math.max(minVal, Math.min(maxVal, val));
  }

  function adaptiveRadius(nChildren, r0, rMin, rMax) {
    return clip(r0 * Math.sqrt(Math.max(1, nChildren)), rMin, rMax);
  }

  function resolveOverlap(items, minGap, maxIters) {
    var n = items.length;
    if (n <= 1) return;
    var gap = typeof minGap === "number" ? minGap : 16;
    var iters = typeof maxIters === "number" ? maxIters : 16;
    for (var iter = 0; iter < iters; iter++) {
      var moved = false;
      for (var i = 0; i < n; i++) {
        for (var j = i + 1; j < n; j++) {
          var dx = items[j].x - items[i].x;
          var dy = items[j].y - items[i].y;
          var dist = Math.hypot(dx, dy);
          var req = items[i].r + items[j].r + gap;
          if (dist < req) {
            var ux, uy;
            if (dist < 1e-6) {
              var angle = ((i * 137.5 + j * 43.0) % 360) * Math.PI / 180;
              ux = Math.cos(angle);
              uy = Math.sin(angle);
            } else {
              ux = dx / dist;
              uy = dy / dist;
            }
            var push = 0.5 * (req - dist);
            items[i].x -= ux * push;
            items[i].y -= uy * push;
            items[j].x += ux * push;
            items[j].y += uy * push;
            moved = true;
          }
        }
      }
      if (!moved) break;
    }
  }

  /**
   * Bottom-up local layout for clusters missing precomputed positions.
   * Ensures every child cluster fits strictly inside its parent's radius.
   */
  function layoutBottomUp(model, cluster) {
    var children = model.getChildren(cluster.id);
    if (!children.length) {
      if (!cluster.radius) {
        cluster.radius = cluster.level === 0 ? 7 : cluster.level === 1 ? 28 : 120;
      }
      return { r: cluster.radius, localOffsets: [] };
    }

    // Check if all children already carry frozen backend world coordinates
    var hasAllWorld = true;
    for (var i = 0; i < children.length; i++) {
      if (!children[i].position || typeof children[i].position.x !== "number") {
        hasAllWorld = false;
        break;
      }
    }
    if (hasAllWorld && cluster.position && typeof cluster.position.x === "number") {
      for (var c = 0; c < children.length; c++) {
        layoutBottomUp(model, children[c]);
      }
      return { r: cluster.radius, localOffsets: null };
    }

    // Compute child subtrees first
    var subPlans = [];
    for (var j = 0; j < children.length; j++) {
      subPlans.push(layoutBottomUp(model, children[j]));
    }

    var n = children.length;
    var baseR = cluster.level === 4
      ? adaptiveRadius(n, 420, 480, 1800)
      : cluster.level === 3
      ? adaptiveRadius(n, 280, 240, 1100)
      : cluster.level === 2
      ? adaptiveRadius(n, 95, 110, 340)
      : adaptiveRadius(n, 22, 26, 58);

    var spread = baseR * 0.62;
    var items = [];
    for (var k = 0; k < n; k++) {
      var child = children[k];
      var rChild = subPlans[k].r || child.radius || 28;
      var angle = (2 * Math.PI * k) / Math.max(1, n);
      var ring = n === 1 ? 0 : spread * (0.45 + 0.35 * ((k % 3) / 2));
      items.push({
        ref: child,
        sub: subPlans[k],
        x: ring * Math.cos(angle),
        y: ring * Math.sin(angle),
        r: rChild
      });
    }

    var minGap = cluster.level === 4 ? 120 : cluster.level === 3 ? 44 : cluster.level === 2 ? 18 : 4;
    resolveOverlap(items, minGap, 20);

    // Center centroid and compute strict enclosing radius
    var cx = 0, cy = 0;
    for (var m = 0; m < items.length; m++) { cx += items[m].x; cy += items[m].y; }
    cx /= items.length; cy /= items.length;
    var maxExtent = 0;
    for (var p = 0; p < items.length; p++) {
      items[p].x -= cx;
      items[p].y -= cy;
      var ext = Math.hypot(items[p].x, items[p].y) + items[p].r;
      if (ext > maxExtent) maxExtent = ext;
    }
    var enclosingR = Math.max(baseR, maxExtent * 1.12);
    cluster.radius = enclosingR;
    return { r: enclosingR, localOffsets: items };
  }

  function applyWorldPositions(model, cluster, wx, wy, plan) {
    cluster.position = { x: wx, y: wy };
    cluster.radius = plan.r || cluster.radius;
    cluster.bounds = {
      xMin: wx - cluster.radius,
      xMax: wx + cluster.radius,
      yMin: wy - cluster.radius,
      yMax: wy + cluster.radius
    };
    if (plan.localOffsets) {
      for (var i = 0; i < plan.localOffsets.length; i++) {
        var item = plan.localOffsets[i];
        applyWorldPositions(model, item.ref, wx + item.x, wy + item.y, item.sub);
      }
    }
  }

  /**
   * Position reaction event hubs at the weighted centroid of participant
   * species without ever moving species positions.
   */
  function computeConnectionHubs(model) {
    if (!model || !Array.isArray(model.connections)) return;
    for (var i = 0; i < model.connections.length; i++) {
      var conn = model.connections[i];
      var pViews = conn.participantViewIds || [];
      if (pViews.length === 0) continue;
      var sx = 0, sy = 0, count = 0;
      var pts = [];
      for (var j = 0; j < pViews.length; j++) {
        var node = model.getCluster(pViews[j]);
        if (node && node.position) {
          sx += node.position.x;
          sy += node.position.y;
          pts.push(node);
          count += 1;
        }
      }
      if (!count) continue;
      var hx = sx / count;
      var hy = sy / count;
      // Nudge hub slightly perpendicular if it overlaps any participant circle
      for (var k = 0; k < pts.length; k++) {
        var n = pts[k];
        var d = Math.hypot(hx - n.position.x, hy - n.position.y);
        if (d < (n.radius || 26) * 0.85) {
          hy -= (n.radius || 26) * 0.95;
          break;
        }
      }
      conn.eventPosition = { x: hx, y: hy };
    }
  }

  /**
   * Freeze all world coordinates once for a ClusterModel.
   */
  function freezeLayout(model) {
    if (!model || !model.rootClusterId) return model;
    var root = model.getCluster(model.rootClusterId);
    if (!root) return model;
    var rootPlan = layoutBottomUp(model, root);
    if (rootPlan.localOffsets) {
      applyWorldPositions(model, root, 0, 0, rootPlan);
    }
    computeConnectionHubs(model);
    model.frozen = true;
    return model;
  }

  global.ACPClusterLayout = {
    adaptiveRadius: adaptiveRadius,
    resolveOverlap: resolveOverlap,
    freezeLayout: freezeLayout
  };
})(typeof window !== "undefined" ? window : globalThis);
