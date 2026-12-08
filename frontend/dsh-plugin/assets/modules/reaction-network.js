/* file: js/modules/reaction-network/cluster-model.js */
/*
 * ACP Studio — Recursive Chemical Space V1.0: Cluster Data Model
 *
 * Manages the 4-level recursive cluster hierarchy (L4 Project -> L3 Mechanism ->
 * L2 Reaction -> L1 Molecular -> L0 Geometry), scientific object references,
 * statistics aggregation, and search without mutating underlying identities.
 */
(function (global) {
  "use strict";

  var CLUSTER_COLORS = {
    blue: "#3B82F6",
    sage: "#2DD4BF",
    lavender: "#A78BFA",
    sand: "#F59E0B",
    rose: "#A78BFA",
    cyan: "#2DD4BF",
    olive: "#2DD4BF",
    slate: "#3B82F6"
  };

  var COLOR_KEYS = Object.keys(CLUSTER_COLORS);

  function resolveNebulaKey(cluster, parentCluster) {
    var fam = String((cluster && cluster.metrics && cluster.metrics.family) ||
      (cluster && cluster.label) ||
      (parentCluster && parentCluster.label) || "").toLowerCase();
    if (fam.indexOf("oxyallyl") !== -1) return "oxyallyl";
    if (fam.indexOf("nitrone") !== -1) return "nitrone";
    var ck = (cluster && cluster.colorKey) || (parentCluster && parentCluster.colorKey) || "blue";
    if (ck === "sage" || ck === "cyan" || ck === "olive") return "oxyallyl";
    if (ck === "lavender" || ck === "rose") return "violet";
    if (ck === "sand") return "amber";
    return "nitrone";
  }

  function createClusterModel(snapshot, graphData) {
    var clusters = Array.isArray(snapshot && snapshot.clusters) ? snapshot.clusters.slice() : [];
    var connections = Array.isArray(snapshot && snapshot.connections) ? snapshot.connections.slice() : [];
    var byId = Object.create(null);
    var byEntityId = Object.create(null);
    var childrenById = Object.create(null);
    var connectionsByOwner = Object.create(null);

    // Build lookup for raw graph nodes (depictions, conformers, claims, smiles)
    var graphNodesById = Object.create(null);
    if (graphData && graphData.byId) {
      graphNodesById = graphData.byId;
    } else if (graphData && Array.isArray(graphData.nodes)) {
      for (var g = 0; g < graphData.nodes.length; g++) {
        var gn = graphData.nodes[g];
        if (gn && gn.node_id) graphNodesById[gn.node_id] = gn;
      }
    }

    for (var i = 0; i < clusters.length; i++) {
      var c = clusters[i];
      if (!c || !c.id) continue;
      // Enrich display node with read-only scientific metadata references
      var raw = c.entityRef ? graphNodesById[c.entityRef] : null;
      if (raw) {
        var rMeta = raw.metadata || {};
        c.sciMeta = {
          depictionSvg: (rMeta.depiction && rMeta.depiction.svg) || null,
          smiles: rMeta.canonical_smiles || rMeta.smiles || (c.metrics && c.metrics.smiles) || "",
          formula: rMeta.formula || (c.metrics && c.metrics.formula) || "",
          role: rMeta.role || (c.metrics && c.metrics.role) || "",
          conformerStatus: rMeta.conformer_status || "not_registered",
          keyConformers: Array.isArray(rMeta.key_conformers) ? rMeta.key_conformers : [],
          dft: rMeta.dft || null,
          claimStatus: raw.claim_status || (c.metrics && c.metrics.claimStatus) || null
        };
      } else if (!c.sciMeta) {
        c.sciMeta = {
          depictionSvg: null,
          smiles: (c.metrics && c.metrics.smiles) || "",
          formula: (c.metrics && c.metrics.formula) || "",
          role: (c.metrics && c.metrics.role) || "",
          conformerStatus: "not_registered",
          keyConformers: [],
          dft: null,
          claimStatus: (c.metrics && c.metrics.claimStatus) || null
        };
      }
      byId[c.id] = c;
      childrenById[c.id] = Array.isArray(c.children) ? c.children.slice() : [];
      if (c.entityRef) {
        if (!byEntityId[c.entityRef]) byEntityId[c.entityRef] = [];
        byEntityId[c.entityRef].push(c.id);
      }
    }

    // Attach L0 Geometry conformers from raw graph metadata if backend snapshot didn't include them
    for (var idx = 0; idx < clusters.length; idx++) {
      var l1 = clusters[idx];
      if (!l1 || l1.level !== 1 || (l1.children && l1.children.length > 0)) continue;
      var confs = l1.sciMeta && l1.sciMeta.keyConformers;
      if (!confs || !confs.length) continue;
      var gIds = [];
      var minE = null;
      for (var eIdx = 0; eIdx < confs.length; eIdx++) {
        var ev = Number(confs[eIdx] && (confs[eIdx].energy_hartree != null ? confs[eIdx].energy_hartree : confs[eIdx].energy));
        if (isFinite(ev) && (minE === null || ev < minE)) minE = ev;
      }
      for (var k = 0; k < confs.length; k++) {
        var cf = confs[k] || {};
        var gId = String(cf.conformer_id || cf.id || (l1.id + ":geom:" + k));
        var rawE = cf.energy_hartree != null ? cf.energy_hartree : cf.energy;
        var relE = (minE !== null && rawE != null && isFinite(Number(rawE)))
          ? (Number(rawE) - minE) * 627.5095 : null;
        var gNode = {
          id: gId,
          level: 0,
          parentId: l1.id,
          label: String(cf.label || cf.conformer_id || ("Conf " + (k + 1))),
          entityRef: gId,
          children: [],
          representativeId: null,
          position: null,
          radius: 7,
          localScale: 1,
          bounds: null,
          colorKey: l1.colorKey,
          metrics: {
            energy: rawE != null ? Number(rawE) : null,
            relativeEnergy: relE,
            isLowestEnergy: relE === 0,
            coordinates: cf.coordinates || null,
            symbols: cf.symbols || null,
            source: cf.source || "Confsearch"
          },
          sciMeta: { conformer: cf },
          statisticsRef: null,
          status: "ready"
        };
        gIds.push(gId);
        clusters.push(gNode);
        byId[gId] = gNode;
        childrenById[gId] = [];
      }
      l1.children = gIds;
      childrenById[l1.id] = gIds.slice();
      l1.representativeId = gIds[0] || null;
      l1.status = "ready";
      if (l1.metrics) {
        l1.metrics.conformerCount = gIds.length;
        l1.metrics.coverage = 1.0;
      }
    }

    for (var j = 0; j < connections.length; j++) {
      var conn = connections[j];
      if (!conn || !conn.id) continue;
      var owner = conn.ownerClusterId || (snapshot && snapshot.rootClusterId) || "";
      if (!connectionsByOwner[owner]) connectionsByOwner[owner] = [];
      connectionsByOwner[owner].push(conn);
    }

    // Assign semantic nebula palette key, topological degree, and reaction cluster index
    var degreeByViewId = Object.create(null);
    var relatedViewsByViewId = Object.create(null);
    var relatedConnsByViewId = Object.create(null);

    function linkRelated(a, b, connId) {
      if (!relatedViewsByViewId[a]) relatedViewsByViewId[a] = Object.create(null);
      if (!relatedViewsByViewId[b]) relatedViewsByViewId[b] = Object.create(null);
      relatedViewsByViewId[a][a] = true;
      relatedViewsByViewId[a][b] = true;
      relatedViewsByViewId[b][b] = true;
      relatedViewsByViewId[b][a] = true;
      if (connId) {
        if (!relatedConnsByViewId[a]) relatedConnsByViewId[a] = Object.create(null);
        if (!relatedConnsByViewId[b]) relatedConnsByViewId[b] = Object.create(null);
        relatedConnsByViewId[a][connId] = true;
        relatedConnsByViewId[b][connId] = true;
      }
    }

    for (var cIdx = 0; cIdx < clusters.length; cIdx++) {
      var cl = clusters[cIdx];
      if (!cl || !cl.id) continue;
      var parentCl = cl.parentId ? byId[cl.parentId] : null;
      cl.nebulaKey = resolveNebulaKey(cl, parentCl);
      if (cl.level === 2 && Array.isArray(cl.children) && cl.children.length > 0) {
        // Every species sharing an L2 reaction system forms a subtle reaction constellation
        for (var pA = 0; pA < cl.children.length; pA++) {
          for (var pB = pA; pB < cl.children.length; pB++) {
            linkRelated(cl.children[pA], cl.children[pB], null);
          }
        }
      }
    }

    for (var cj = 0; cj < connections.length; cj++) {
      var cn = connections[cj];
      if (!cn || !cn.id) continue;
      var pv = cn.participantViewIds || [];
      for (var va = 0; va < pv.length; va++) {
        degreeByViewId[pv[va]] = (degreeByViewId[pv[va]] || 0) + 1;
        for (var vb = 0; vb < pv.length; vb++) {
          linkRelated(pv[va], pv[vb], cn.id);
        }
      }
    }

    return {
      schemaVersion: (snapshot && snapshot.schemaVersion) || "acp.chemical-space.v1",
      projectId: (snapshot && snapshot.projectId) || "default",
      analysisId: (snapshot && snapshot.analysisId) || "",
      rootClusterId: (snapshot && snapshot.rootClusterId) || null,
      clusters: clusters,
      connections: connections,
      byId: byId,
      byEntityId: byEntityId,
      childrenById: childrenById,
      connectionsByOwner: connectionsByOwner,
      degreeByViewId: degreeByViewId,
      relatedViewsByViewId: relatedViewsByViewId,
      relatedConnsByViewId: relatedConnsByViewId,
      excludedEntities: Array.isArray(snapshot && snapshot.excludedEntities) ? snapshot.excludedEntities : [],
      status: (snapshot && snapshot.status) || "ready",
      getCluster: function (id) { return byId[id] || null; },
      getDegree: function (id) { return degreeByViewId[id] || 0; },
      getChildren: function (id) {
        var ids = childrenById[id] || [];
        var out = [];
        for (var m = 0; m < ids.length; m++) {
          if (byId[ids[m]]) out.push(byId[ids[m]]);
        }
        return out;
      },
      getConnectionsForOwner: function (ownerId) {
        return connectionsByOwner[ownerId] || [];
      },
      findViewsForEntity: function (entityId) {
        return byEntityId[entityId] || [];
      }
    };
  }

  /**
   * Client fallback builder: constructs a 4-level ChemicalSpaceSnapshot from
   * `acp3.chemistry.graph.v1/v2` when the backend did not supply `chemical_space`.
   */
  function buildSnapshotFromGraph(graph, projectId, systemsSummary) {
    var nodes = Array.isArray(graph && graph.nodes) ? graph.nodes : [];
    var edges = Array.isArray(graph && graph.edges) ? graph.edges : [];
    var pid = projectId || (graph && graph.project_id) || "project";
    var rootId = "l4:" + pid;

    var speciesById = Object.create(null);
    var stepById = Object.create(null);
    var confBySpecies = Object.create(null);
    var systems = Object.create(null);

    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (!n || !n.node_id) continue;
      if (n.layer === "species") {
        speciesById[n.node_id] = n;
        var sysList = (n.metadata && Array.isArray(n.metadata.systems) && n.metadata.systems.length)
          ? n.metadata.systems
          : [(n.metadata && n.metadata.system_id) || "sys:default"];
        for (var s = 0; s < sysList.length; s++) {
          var sysId = String(sysList[s] || "sys:default");
          if (!systems[sysId]) {
            systems[sysId] = { id: sysId, label: sysId, family: "", species: [], steps: [] };
          }
          systems[sysId].species.push(n);
        }
      } else if (n.layer === "reaction_step") {
        stepById[n.node_id] = n;
        var sSysId = String((n.metadata && n.metadata.system_id) || "sys:default");
        if (!systems[sSysId]) {
          systems[sSysId] = { id: sSysId, label: sSysId, family: "", species: [], steps: [] };
        }
        systems[sSysId].steps.push(n);
      } else if (n.layer === "conformer" || n.layer === "structure") {
        var parentRef = (n.metadata && (n.metadata.species_id || n.metadata.species_ref)) || n.parent_id;
        if (parentRef) {
          if (!confBySpecies[parentRef]) confBySpecies[parentRef] = [];
          confBySpecies[parentRef].push(n);
        }
      }
    }

    if (Array.isArray(systemsSummary)) {
      for (var si = 0; si < systemsSummary.length; si++) {
        var sr = systemsSummary[si];
        if (!sr || !sr.system_id) continue;
        if (!systems[sr.system_id]) {
          systems[sr.system_id] = { id: sr.system_id, label: sr.system_id, family: sr.family || "", species: [], steps: [] };
        }
        systems[sr.system_id].family = sr.family || "";
        systems[sr.system_id].label = (sr.family ? sr.family + " · " : "") + sr.system_id;
      }
    }

    var sysKeys = Object.keys(systems).sort();
    if (sysKeys.length === 0) {
      sysKeys = ["sys:default"];
      systems["sys:default"] = { id: "sys:default", label: "Default System", family: "", species: [], steps: [] };
    }

    // Group L2 systems into L3 mechanism clusters by family (fallback deterministic grouping)
    var mechGroups = Object.create(null);
    for (var k = 0; k < sysKeys.length; k++) {
      var sys = systems[sysKeys[k]];
      var fam = sys.family || "default";
      if (!mechGroups[fam]) mechGroups[fam] = [];
      mechGroups[fam].push(sys);
    }

    var mechKeys = Object.keys(mechGroups).sort();
    var clusters = [];
    var connections = [];
    var l3Ids = [];
    var viewsBySpecies = Object.create(null);

    // Map edges by step_id
    var partsByStep = Object.create(null);
    for (var eIdx = 0; eIdx < edges.length; eIdx++) {
      var edge = edges[eIdx];
      if (edge && edge.relation === "reaction_participant" && edge.from && edge.to) {
        if (!partsByStep[edge.from]) partsByStep[edge.from] = [];
        partsByStep[edge.from].push({ entityId: edge.to, role: edge.role || "other" });
      }
    }

    for (var mIdx = 0; mIdx < mechKeys.length; mIdx++) {
      var mKey = mechKeys[mIdx];
      var mSystems = mechGroups[mKey];
      var l3Id = "l3:mech:" + mIdx;
      var colorKey = COLOR_KEYS[mIdx % COLOR_KEYS.length];
      l3Ids.push(l3Id);
      var l2Ids = [];

      for (var sIdx = 0; sIdx < mSystems.length; sIdx++) {
        var sysObj = mSystems[sIdx];
        var l2Id = "l2:" + sysObj.id;
        l2Ids.push(l2Id);
        var l1Ids = [];
        var viewBySpecies = Object.create(null);

        for (var spIdx = 0; spIdx < sysObj.species.length; spIdx++) {
          var sp = sysObj.species[spIdx];
          var l1Id = "l1:" + sysObj.id + ":" + sp.node_id;
          if (viewBySpecies[sp.node_id]) continue;
          l1Ids.push(l1Id);
          viewBySpecies[sp.node_id] = l1Id;
          if (!viewsBySpecies[sp.node_id]) viewsBySpecies[sp.node_id] = [];
          viewsBySpecies[sp.node_id].push(l1Id);

          var confs = confBySpecies[sp.node_id] || [];
          var geomIds = [];
          for (var cIdx = 0; cIdx < confs.length; cIdx++) {
            var gId = confs[cIdx].node_id;
            geomIds.push(gId);
            clusters.push({
              id: gId,
              level: 0,
              parentId: l1Id,
              label: confs[cIdx].label || gId,
              entityRef: gId,
              children: [],
              representativeId: null,
              position: null,
              radius: 7,
              localScale: 1,
              bounds: null,
              colorKey: colorKey,
              metrics: { source: "ACP" },
              statisticsRef: null,
              status: "ready"
            });
          }

          var spMeta = sp.metadata || {};
          clusters.push({
            id: l1Id,
            level: 1,
            parentId: l2Id,
            label: sp.label || sp.node_id,
            entityRef: sp.node_id,
            children: geomIds,
            representativeId: geomIds[0] || null,
            position: null,
            radius: 28,
            localScale: 28,
            bounds: null,
            colorKey: colorKey,
            metrics: {
              smiles: spMeta.canonical_smiles || spMeta.smiles || "",
              formula: spMeta.formula || "",
              role: spMeta.role || "",
              family: sysObj.family,
              conformerCount: geomIds.length,
              coverage: geomIds.length > 0 ? 1.0 : 0.0,
              claimStatus: sp.claim_status || null
            },
            statisticsRef: null,
            status: geomIds.length > 0 ? "ready" : "partial"
          });
        }

        for (var stIdx = 0; stIdx < sysObj.steps.length; stIdx++) {
          var st = sysObj.steps[stIdx];
          var parts = partsByStep[st.node_id] || [];
          var pViews = [];
          for (var pIdx = 0; pIdx < parts.length; pIdx++) {
            var vId = viewBySpecies[parts[pIdx].entityId];
            if (vId) pViews.push(vId);
          }
          if (pViews.length > 0) {
            connections.push({
              id: "conn:" + st.node_id,
              kind: "reaction",
              ownerClusterId: l2Id,
              participantViewIds: pViews,
              reactionRefs: [st.node_id],
              label: st.label || st.node_id,
              participants: parts,
              status: st.claim_status || "observed"
            });
          }
        }

        clusters.push({
          id: l2Id,
          level: 2,
          parentId: l3Id,
          label: sysObj.label,
          entityRef: sysObj.id,
          children: l1Ids,
          representativeId: l1Ids[0] || null,
          position: null,
          radius: 140,
          localScale: 140,
          bounds: null,
          colorKey: colorKey,
          metrics: {
            family: sysObj.family,
            speciesCount: l1Ids.length,
            reactionCount: sysObj.steps.length,
            conformerCount: 0,
            coverage: sysObj.steps.length > 0 ? 0.5 : 0.0
          },
          statisticsRef: null,
          status: sysObj.steps.length > 0 ? "ready" : "partial"
        });
      }

      clusters.push({
        id: l3Id,
        level: 3,
        parentId: rootId,
        label: "Mechanism Cluster " + (mIdx + 1) + (mKey !== "default" ? " (" + mKey + ")" : ""),
        entityRef: mSystems[0] ? mSystems[0].id : null,
        children: l2Ids,
        representativeId: l2Ids[0] || null,
        position: null,
        radius: 420,
        localScale: 420,
        bounds: null,
        colorKey: colorKey,
        metrics: { systemCount: l2Ids.length, coverage: 0.5 },
        statisticsRef: null,
        status: "ready"
      });
    }

    var spKeys = Object.keys(viewsBySpecies);
    for (var vIdx = 0; vIdx < spKeys.length; vIdx++) {
      var sid = spKeys[vIdx];
      if (viewsBySpecies[sid].length > 1) {
        connections.push({
          id: "shared:" + sid,
          kind: "shared_species",
          ownerClusterId: rootId,
          participantViewIds: viewsBySpecies[sid],
          reactionRefs: [],
          participants: [{ entityId: sid, role: "other" }],
          status: "observed"
        });
      }
    }

    clusters.push({
      id: rootId,
      level: 4,
      parentId: null,
      label: "Project " + pid,
      entityRef: pid,
      children: l3Ids,
      representativeId: l3Ids[0] || null,
      position: { x: 0, y: 0 },
      radius: 1200,
      localScale: 1,
      bounds: { xMin: -1200, xMax: 1200, yMin: -1200, yMax: 1200 },
      colorKey: "slate",
      statisticsRef: null,
      status: "ready"
    });

    return {
      schemaVersion: "acp.chemical-space.v1",
      projectId: pid,
      analysisId: "client-fallback",
      inputDigest: "",
      rootClusterId: rootId,
      clusters: clusters,
      connections: connections,
      layoutConfig: {
        algorithm: "mds",
        randomSeed: 42,
        fingerprintVersion: "morgan_r2_2048_chiral",
        distanceVersion: "client_fallback_v1"
      },
      excludedEntities: [],
      createdAt: new Date().toISOString(),
      status: "ready"
    };
  }

  function searchClusters(model, queryText) {
    if (!model || !queryText) return [];
    var q = String(queryText).trim().toLowerCase();
    if (!q) return [];
    var matches = [];
    for (var i = 0; i < model.clusters.length; i++) {
      var c = model.clusters[i];
      if (!c || c.level === 4) continue;
      var hay = [
        c.label,
        c.id,
        c.entityRef,
        c.sciMeta && c.sciMeta.formula,
        c.sciMeta && c.sciMeta.smiles,
        c.metrics && c.metrics.family
      ].filter(Boolean).join(" ").toLowerCase();
      if (hay.indexOf(q) !== -1) matches.push(c);
    }
    matches.sort(function (a, b) { return a.level - b.level; });
    return matches;
  }

  function collectLeafSpecies(model, clusterId, seenEntities) {
    var out = [];
    var c = model.getCluster(clusterId);
    if (!c) return out;
    if (c.level === 1) {
      var key = c.entityRef || c.id;
      if (!seenEntities[key]) {
        seenEntities[key] = true;
        out.push(c);
      }
      return out;
    }
    var children = model.getChildren(clusterId);
    for (var i = 0; i < children.length; i++) {
      var sub = collectLeafSpecies(model, children[i].id, seenEntities);
      for (var j = 0; j < sub.length; j++) out.push(sub[j]);
    }
    return out;
  }

  /**
   * Compute ClusterStatistic on demand using unique scientific entities.
   */
  function computeClusterStatistic(model, clusterId, metricName) {
    var c = model.getCluster(clusterId);
    if (!c) return null;
    var leaves = collectLeafSpecies(model, clusterId, Object.create(null));
    var values = [];
    for (var i = 0; i < leaves.length; i++) {
      var m = leaves[i].metrics || {};
      var val = null;
      if (metricName === "coverage") val = m.coverage;
      else if (metricName === "conformers") val = m.conformerCount;
      else if (metricName === "energy") val = m.relativeEnergy != null ? m.relativeEnergy : m.energy;
      if (val != null && isFinite(Number(val))) values.push(Number(val));
    }
    values.sort(function (a, b) { return a - b; });
    var validCount = values.length;
    var mean = null, median = null, std = null, q25 = null, q75 = null, min = null, max = null;
    if (validCount > 0) {
      var sum = 0;
      for (var k = 0; k < validCount; k++) sum += values[k];
      mean = sum / validCount;
      median = validCount % 2 === 1
        ? values[(validCount - 1) >> 1]
        : 0.5 * (values[validCount / 2 - 1] + values[validCount / 2]);
      var sq = 0;
      for (var s = 0; s < validCount; s++) sq += (values[s] - mean) * (values[s] - mean);
      std = Math.sqrt(sq / validCount);
      q25 = values[Math.floor((validCount - 1) * 0.25)];
      q75 = values[Math.floor((validCount - 1) * 0.75)];
      min = values[0];
      max = values[validCount - 1];
    }
    return {
      metric: metricName,
      unit: metricName === "energy" ? "kcal/mol" : null,
      totalCount: leaves.length,
      validCount: validCount,
      mean: mean,
      median: median,
      std: std,
      q25: q25,
      q75: q75,
      min: min,
      max: max,
      sourceRefs: leaves.map(function (l) { return l.entityRef || l.id; }),
      comparableGroup: metricName === "energy" ? "relative_energy_kcal" : "default"
    };
  }

  global.ACPClusterModel = {
    CLUSTER_COLORS: CLUSTER_COLORS,
    COLOR_KEYS: COLOR_KEYS,
    createClusterModel: createClusterModel,
    buildSnapshotFromGraph: buildSnapshotFromGraph,
    searchClusters: searchClusters,
    computeClusterStatistic: computeClusterStatistic
  };
})(typeof window !== "undefined" ? window : globalThis);

;
/* file: js/modules/reaction-network/cluster-layout.js */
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

;
/* file: js/modules/reaction-network/cluster-renderer.js */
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

;
/* file: js/modules/reaction-network/module.js */
/*
 * ACP Next — reaction-network panel (UI-04, read-only).
 *
 * SOURCE A — the layered chemistry graph (`acp3.chemistry.graph.v1`), read
 * through `deps.graphSource` / `ACPClient.chemistryGraph`
 * (js/client/chemistry-graph-query.js), which owns the route, the 404/405
 * feature probe and the fallback to SOURCE B. Rendering (this file):
 *   - a deterministic layered layout: species lanes with their structures /
 *     conformers nested inside, transition states in their own band and task
 *     attempts in a tertiary band. Geometry is computed ONCE from the model, so
 *     expanding a species, filtering or selecting never re-runs a layout;
 *   - the four relations and the five claim states are encoded by style AND
 *     text (never colour alone); a persistent legend names each one;
 *   - selecting shows an inspector (layer, identity level, molecule key /
 *     structure checksum, revision, claim, task/attempt, evidence reference);
 *     nothing is navigated away implicitly;
 *   - an equivalent accessible tree view carries the same data for keyboard
 *     users, with aria-live announcements for selection changes.
 *
 * SOURCE B — the B0/B1 project network (contract
 * docs/reference/next-change/ACP_Chemistry_Network_Contract_20261103.md §4/§6):
 *   GET /api/v2/projects/{projectId}/chemistry-network?limit=200[&cursor=...]
 * Nodes are STRUCTURE VERSIONS keyed by `content_checksum`, not molecules; the
 * identity banner is driven by `identity_kind` and must not upgrade the claim.
 * Plug in `deps.networkSource.fetchNetwork({projectId, projectName, cursor,
 * limit})` to replace the HTTP read (same wire payload) — no other seam.
 *
 * LEGACY FALLBACK — only when the workspace has NO projectId (a standalone task
 * view). The `mechanism` workflow is retired, so this is historical display:
 *   GET /api/v1/mechanism-studies?job_id=...   -> studies for one task
 *   GET /api/v1/mechanism-studies/{id}/report  -> { reaction_network, ... }
 * That path is labelled `source: "legacy_mechanism"` in the banner.
 *
 * Cytoscape.js renders the real node/edge graph; cytoscape-elk + elkjs provide
 * deterministic left-to-right layered positioning. Isolated nodes are excluded
 * from ELK and placed in a deterministic grid below the connected components.
 * A compact SVG/preset fallback remains for a missing browser dependency:
 *   - no chemistry is inferred here: nodes/edges/names are rendered verbatim,
 *     unknown relations are dropped, a node without `node_id` is dropped
 *     (an identity is never invented);
 *   - four states are distinct: 未连接 (transport/503), 空态, 就绪, 错误+重试.
 *     A rejected read is NEVER rendered as an empty success;
 *   - node click publishes `networkNodeId` + navigates via
 *     `commands.openStructure`; edge click navigates via `commands.openTask`.
 *     Every command call is guarded — a handler never throws.
 *   - read-only: no submit, no candidate write, no polling timer.
 *
 * Shell wiring: descriptor provides `network.read`, binds `networkNodeId`;
 * `ACPShell.commands.openNetwork(ref)` resolves the panel.
 */
(function () {
  "use strict";

  var MODULE_ID = "reaction-network";
  var LIMIT = 200;
  var VIEW_STORAGE_PREFIX = "acp.network.view:";
  var VIEW_STORAGE_VERSION = 1;
  var VIEW_LAYOUT_VERSION = 3;
  var SPACE_LAYOUT_SCALE = 900;
  var SPACE_LANE_CLEARANCE = 24;
  var REACTION_STEP_CLEARANCE = 34;
  var VIEW_STORAGE_MAX_CHARS = 1000000;
  var COL_W = 220;
  var ROW_H = 96;
  var NODE_W = 136;
  var NODE_H = 52;
  var PAD = 24;
  var GRID_COL_W = 144;
  var GRID_ROW_H = 84;
  var GRID_GAP = 112;
  var FIT_PAD = 40;
  var elkRegistration = { cytoscape: null, extension: null };

  /* ── layered graph (acp3.chemistry.graph.v1) constants ──────────────── */

  var GRAPH_SCHEMA = "acp3.chemistry.graph.v1";
  // Closed enums of the wire contract. Anything else is DROPPED (never guessed
  // into a layer, an edge or a claim) and reported in `dropped`.
  var LAYER_KEYS = ["species", "structure", "conformer", "transition_state", "task_attempt", "reaction_step", "task_record", "reference"];
  var RELATION_KEYS = ["lineage", "shared_structure", "verified_relation", "hypothesis"];
  var UNIFIED_RELATION_KEYS = RELATION_KEYS.concat(["reaction_participant"]);
  // Display-only relations the wire never carries: a similarity neighbour pair
  // from the current analysis report and the sampling order of a scan task's
  // candidates. They are reading aids, never chemical or kinetic facts, and are
  // filtered like any other relation.
  var DISPLAY_RELATION_KEYS = ["similarity", "scan_order"];
  var TOGGLE_RELATION_KEYS = UNIFIED_RELATION_KEYS.concat(DISPLAY_RELATION_KEYS);
  var CLAIM_KEYS = ["supported", "refuted", "inconclusive", "not_evaluated"];
  // Deterministic geometry. NOTHING here reads the viewport: a resize re-fits the
  // camera, it never re-computes positions (no layout thrash on select/filter).
  var LANE_W = 244;
  var LANE_GAP_X = 24;
  var LANE_GAP_Y = 28;
  var LANE_PAD = 12;

  /* ── NEXT V3.1 §13.16.6: minimal main graph + two-level detail ───────── */

  // Main-graph object box: 120—220 × 42 px. The species node fills the lane's
  // inner width (LANE_W − 2·LANE_PAD = 220), the maximum of the spec range.
  var SPECIES_W = 220;
  var SPECIES_MIN_W = 120;
  var SPECIES_H = 42;
  var CARD_W = 176;
  var CARD_H = 136;
  var CARD_FIT_MAX = 1.25;
  var UNIFIED_GRAPH_SCHEMA = "acp3.chemistry.graph.v2";
  var HEADER_H = SPECIES_H;
  // Hover: the pointer must rest 180 ms; the preview is 240 px wide with a
  // 216×136 2D depiction on a light plate.
  var HOVER_DELAY_MS = 180;
  var HOVER_W = 240;
  var DEPICTION_W = 216;
  var DEPICTION_H = 136;
  var HOVER_CACHE_MAX = 64;
  /* ── ACP-NEXT P3: molecule balls + hover card + conformer window ──────── */
  // Main-graph species are a FIXED-diameter circle: size never encodes energy,
  // charge or any other scientific quantity. 60 px sits inside the 56—64 px
  // spec range (§四 "一个分子一个圆球").
  var SPECIES_BALL_D = 60;
  // A reaction step is a small diamond / rounded square, never a molecule ball.
  var STEP_GLYPH_D = 46;
  // Hover card: 180—250 ms pointer rest, then a 240 px card. The card is placed
  // from the node's rendered box with viewport collision detection; `HOVER_EST_H`
  // is only the fallback height when the host cannot measure the card.
  var HOVER_GAP = 12;
  var HOVER_MARGIN = 8;
  var HOVER_EST_H = 300;
  var HOVER_HIDE_GRACE_MS = 160;
  // Contract A: at most three key conformers; the frontend never adds one.
  var MAX_KEY_CONFORMERS = 3;
  // Presentation transform. Expert-only layers/relations are hidden in the main
  // graph — the model and the accessible tree keep every record regardless.
  var PRESENTATIONS = ["main", "expert"];
  var EXPERT_ONLY_LAYERS = { structure: true, conformer: true, task_attempt: true, task_record: true };
  var EXPERT_ONLY_RELATIONS = { lineage: true, shared_structure: true };
  // Click semantics. "focus_only" is the UI-03 default (selecting only sets the
  // object focus); "legacy" restores the pre-UI-03 publish/navigate behaviour so
  // the B0/B1 acceptance path can run until the new semantics are accepted.
  var CLICK_COMPAT_MODES = { focus_only: true, legacy: true };
  var DEFAULT_CLICK_COMPAT = "focus_only";
  // Small status marker glyphs. A claim the backend never set draws NOTHING —
  // "no marker" is the honest rendering of "no claim".
  var STATUS_GLYPH = {
    supported: "✓",
    refuted: "✕",
    inconclusive: "?",
    not_evaluated: "·",
  };
  var CHILD_W = 104;
  var CHILD_H = 42;
  var TASK_ATTACHMENT_H = 22;
  var TASK_ATTACHMENT_GAP = 4;
  // One card per task, not one summary per structure. Bounded so a structure
  // with many tasks cannot grow its lane without limit.
  var MAX_TASK_CARDS = 4;
  var CHILD_COLS = 2;
  var CHILD_GAP_X = 8;
  var CHILD_GAP_Y = 8;
  var CHILD_TOP = 10;
  var LANE_COLS_MAX = 4;
  var BAND_TITLE_H = 26;
  var BAND_GAP_Y = 26;
  var BAND_CELL_GAP_X = 12;
  var BAND_CELL_GAP_Y = 8;
  var TASK_W = 116;
  var TASK_H = 36;
  // A species with more children than this starts collapsed (its children are
  // laid out anyway, so expanding it is instant and moves nothing else).
  var COLLAPSE_THRESHOLD = 8;
  var WIDTH_BUCKETS = [
    { min: 1200, name: "wide" },
    { min: 1024, name: "mid" },
    { min: 850, name: "narrow" },
    { min: 0, name: "compact" },
  ];

  // Stable input order + a fixed seed make ELK repeatable. Connected components
  // are separated by ELK itself; no synthetic component edges are introduced.
  var ELK_OPTIONS = {
    "elk.algorithm": "layered",
    "elk.direction": "RIGHT",
    "elk.separateConnectedComponents": true,
    "elk.randomSeed": 1,
    "elk.spacing.componentComponent": 96,
    "elk.spacing.nodeNode": 42,
    "elk.layered.spacing.nodeNodeBetweenLayers": 92,
    "elk.layered.spacing.edgeNodeBetweenLayers": 32,
    "elk.layered.spacing.edgeEdgeBetweenLayers": 24,
  };

  var DESCRIPTOR = {
    id: MODULE_ID,
    interfaceVersion: 1,
    // 0.6.0 (ACP-NEXT P3): fixed-diameter molecule balls in the main graph,
    // expert card retained, TS asset gate, contract-A hover card (formula/charge/
    // spin + <=3 key conformers + cache-only 2D), pinned/Esc/keyboard/touch entry,
    // conformer mini window that navigates the single Viewer, and the empty state
    // with 绘制分子 / 导入结构 and collapsed technical details.
    // 0.5.0 (§13.16.7 mini network): publishes `window.ACPNetworkCache` so the
    // Validation surface can reuse the rendered graph — cache-only `peek`, no
    // second project-network request, no second layout. 0.4.0 (UI-03 / A-PR8):
    // minimal main graph (species name + marks only), two-level detail (hover 2D
    // preview + fixed inspector), presentation transform for the structure/task
    // layers, TS capsules + reaction junctions, patch-only graph updates,
    // focus-only selection. The B0/B1 structure-version renderer is unchanged
    // behind the same contract.
    version: "0.6.0",
    provides: ["network.read"],
    binds: ["networkNodeId"],
    capabilities: { requires: [], provides: ["network.read"] },
    hosts: ["acp-web"],
    supportedInstancing: "single",
    configSchemaVersion: 0,
    error: { titleKey: "next.network.errorTitle", messageKey: "next.network.errorMessage" },
  };

  var ZH = {
    "next.network.count.reaction_steps": "{count} 反应步骤",
    "next.network.count.historical_records": "{count} 历史任务",
    "next.network.count.unresolved_references": "{count} 待关联引用",
    "next.network.declare": "声明反应假设",
    "next.network.declare_name": "反应名称",
    "next.network.declare_hint": "选择参与物种、角色与计量。保存为未评估假设，不提交计算。",
    "next.network.declare_save": "检查并保存假设",
    "next.network.declare_cancel": "取消",
    "next.network.declare_error": "无法保存：请检查参与者、计量、守恒和项目版本。草稿已保留。",
    "next.network.role.reactant": "反应物",
    "next.network.role.product": "产物",
    "next.network.role.catalyst": "催化剂",
    "next.network.role.solvent": "溶剂",
    "next.network.role.spectator": "旁观物种",
    "next.network.layer.reaction_step": "反应步骤",
    "next.network.layer.task_record": "历史任务",
    "next.network.layer.reference": "待关联引用",
    "next.network.band.reactions": "反应假设 · 方向与证据待核验",
    "next.network.band.references": "待关联参与者",
    "next.network.relation.reaction_participant": "反应参与者",
    "next.network.relation.reaction_participant.note": "声明记录中的参与角色、计量和方向。科学结论见证据。",
    "next.network.trace.conditions": "反应条件",
    "next.network.trace.direction": "声明方向",
    "next.network.trace.direction.forward": "正向",
    "next.network.trace.direction.reverse": "反向",
    "next.network.trace.direction.reversible": "可逆",
    "next.network.trace.direction.unspecified": "未指定",
    "next.network.trace.participant": "{role} ×{count}",
    "next.network.trace.competing": "竞争步骤",
    "next.network.trace.irc": "IRC 端点观测",
    "next.network.trace.claim": "科学声明",
    "next.network.trace.conflict": "当前科学结论存在冲突",
    "next.network.trace.task": "证据任务",
    "next.network.trace.artifact": "证据工件",
    "next.network.trace.materials": "扫描与来源工件",
    "next.network.trace.scan_order": "扫描采样顺序，仅表示采样编号",
    "next.network.trace.similarity": "相似邻居 · 原始 Tanimoto 距离",
    "next.network.trace.frame": "源帧 {index}",
    "next.network.trace.read_failed": "工件当前不可读或与索引版本不符",
    "next.network.trace.reading": "正在读取已索引工件",
    "next.network.conformer_report.title": "恢复构象分析报告",
    "next.network.conformer_report.resource": "报告资源 ID",
    "next.network.conformer_report.generation": "工件代次",
    "next.network.conformer_report.digest": "报告 SHA-256 摘要",
    "next.network.conformer_report.computed": "已计算",
    "next.network.conformer_report.no_eligible_members": "无符合比较条件的构象",
    "next.network.conformer_report.details": "查看完整报告与来源",
    "next.network.conformer_report.versions": "可读取的报告版本",
    "next.network.conformer_report.empty": "此尝试没有可读取的报告版本",
    "next.network.frequency.title": "频率证据",
    "next.network.frequency.read": "已读取已登记频率产物",
    "next.network.frequency.absent": "此尝试没有已登记的频率产物",
    "next.network.frequency.unavailable": "频率产物存在但当前不可读",
    "next.network.frequency.no_directory": "任务目录不在本机，无法读取已登记频率产物（不会自动取回）",
    "next.network.frequency.modes": "{count} 个模式",
    "next.network.frequency.imaginary": "虚频 {count} 个",
    "next.network.frequency.imaginary_values": "虚频值 (cm⁻¹)",
    "next.network.frequency.lowest": "最低模式 (cm⁻¹)",
    "next.network.frequency.source": "产物",
    "next.network.frequency.reasons": "读取原因",
    "next.network.frequency.note": "这是已登记产物中的事实，不是 TS / 极小值判定",
    "next.network.energy.title": "能量证据",
    "next.network.energy.read": "已读取已登记能量产物",
    "next.network.energy.absent": "此尝试没有已登记的能量产物",
    "next.network.energy.unavailable": "能量产物存在但当前不可读",
    "next.network.energy.no_directory": "任务目录不在本机，无法读取已登记能量产物（不会自动取回）",
    "next.network.energy.method": "登记方法",
    "next.network.energy.conditions": "登记条件",
    "next.network.energy.digest": "条件摘要",
    "next.network.energy.note": "只有条件摘要与能量种类都一致才可比较；是否可比由验证器判定，本面板不做减法",
    "next.network.trace.state.current": "当前",
    "next.network.trace.state.historical": "历史",
    "next.network.trace.state.unverified": "未核验",
    "next.network.analyze": "分析结构相似性",
    "next.network.analysis_done": "相似性分析 · {groups} 组 · {excluded} 未投影",
    "next.network.analysis_error": "相似性分析不可用 · 点击重试",
    "next.network.space_restore": "恢复相似性报告",
    "next.network.space_digest": "报告摘要",
    "next.network.space_digest_required": "请输入报告摘要，或先在此项目保存一份分析",
    "next.network.space_loading": "正在读取相似性报告…",
    "next.network.space_saved": "相似性报告已保存",
    "next.network.space_current": "已恢复相似性报告",
    "next.network.space_stale": "报告已过期 · 可查看原始距离，重新分析可更新布局",
    "next.network.space_unverified": "当前输入无法核验 · 可查看保存的原始距离",
    "next.network.space_missing": "该摘要的报告不可访问或已不存在。",
    "next.network.space_read_denied": "当前连接无权读取该报告。",
    "next.network.space_read_failed": "报告读取暂时失败，可使用同一摘要重试。",
    "next.network.space_distance": "原始 Tanimoto 距离",
    "next.network.space_first": "第一个结构",
    "next.network.space_second": "第二个结构",
    "next.network.cluster_heading": "相似组 · 边框为显示范围",
    "next.network.space_layout_note": "画布位置经过避让调整。定量比较请查看报告中的原始距离。",
    "next.network.cluster_label": "{name} · {count} 个成员",
    "next.network.cluster_internal": "组内 {count} 条关系",
    "next.network.cluster_unassigned": "未分组 {count} 个",
    "next.network.capability.unknown": "能力未确认；请连接支持网络能力发现的后端版本",
    "next.network.capability.missing": "当前后端未提供此接口；需升级后端并重新连接",
    "next.network.capability.host": "当前宿主仅提供网络读取；此操作需要可写连接",
    "next.network.backend": "后端 {version} · 网络 {schema}",
    "next.network.discovery.unknown": "后端版本与扩展能力未确认 · 保留只读浏览",
    "next.network.contract.candidate": "冻结契约候选 {revision}",
    "next.network.title": "反应网络",
    "next.network.empty": "选择项目后查看项目化学网络。",
    "next.network.empty_hint": "反应网络来自历史 mechanism 研究；现役工作流不产出该数据。",
    "next.network.empty.import": "绘制 / 导入研究对象",
    "next.network.empty.project": "尚无可展示的网络节点",
    "next.network.loading": "正在读取反应网络…",
    "next.network.disconnected": "未连接：{message}",
    "next.network.truncated": "已截断",
    "next.network.skipped": "跳过 {count} 条记录",
    "next.network.source.structure_content_v1": "结构版本网络 · 未做分子归集",
    "next.network.source.molecule_v1": "分子网络",
    "next.network.source.mixed": "分子网络（含未识别结构）",
    "next.network.source.legacy_mechanism": "遗留机理记录",
    "next.network.identified": "{count} 个已识别",
    "next.network.unidentified": "{count} 个未识别",
    "next.network.no_study": "该任务没有关联的 mechanism 研究。",
    "next.network.no_network": "研究报告未包含 reaction_network。",
    "next.network.error": "反应网络加载失败：{message}",
    "next.network.retry": "重试",
    "next.network.node": "节点",
    "next.network.role": "角色",
    "next.network.energy": "能量",
    "next.network.step": "步骤",
    "next.network.barrier": "正向能垒",
    "next.network.fidelity": "保真度",
    "next.network.status": "状态",
    "next.network.formula": "化学式",
    "next.network.smiles": "规范 SMILES",
    "next.network.atoms": "原子数",
    "next.network.tasks": "引用任务",
    "next.network.edge_from": "上游任务",
    "next.network.edge_to": "下游任务",
    "next.network.fit": "适应画布",
    "next.network.fit_view": "适应视图",
    "next.network.relayout": "重新布局",
    "next.network.zoom_in": "放大",
    "next.network.zoom_out": "缩小",
    "next.network.hint": "滚轮缩放，拖动空白区域平移；点击节点或箭头查看冻结字段。",
    "next.network.hint.graph": "滚轮缩放，拖动空白区域平移；悬停 180ms 显示二维预览，单击节点或边进入固定详情；Esc 关闭预览。",
    "next.network.errorTitle": "反应网络不可用",
    "next.network.errorMessage": "reaction-network 模块加载失败，请查看控制台。",
    // Layered graph vocabulary. Mirrors the shell dictionary (i18n.js); this copy
    // is the standalone/test fallback when the shell i18n is not loaded.
    "next.network.layer.species": "物种",
    "next.network.layer.structure": "结构",
    "next.network.layer.conformer": "构象",
    "next.network.layer.transition_state": "过渡态",
    "next.network.layer.task_attempt": "任务/尝试",
    "next.network.relation.lineage": "谱系",
    "next.network.relation.shared_structure": "同结构",
    "next.network.relation.verified_relation": "已验证",
    "next.network.relation.hypothesis": "假设",
    "next.network.relation.lineage.note": "任务上下游，不是反应路径",
    "next.network.relation.shared_structure.note": "两个任务引用同一结构版本",
    "next.network.relation.verified_relation.note": "有证据记录的化学关系",
    "next.network.relation.hypothesis.note": "未验证的研究假设",
    "next.network.relation.similarity": "相似邻居（显示）",
    "next.network.relation.similarity.note": "当前分析报告内、阈值内的原始 Tanimoto 距离；不是化学键",
    "next.network.relation.scan_order": "采样顺序（显示）",
    "next.network.relation.scan_order.note": "同一扫描任务的候选编号顺序；不是 IRC 或动力学路径",
    "next.network.scan.step": "采样 {index}",
    "next.network.claim.supported": "已支持",
    "next.network.claim.refuted": "已反驳",
    "next.network.claim.inconclusive": "未定论",
    "next.network.claim.not_evaluated": "未评估",
    "next.network.claim.none": "无声明记录",
    "next.network.claim.unknown": "{value}（未登记声明状态）",
    "next.network.identity.molecule_v1": "分子身份",
    "next.network.identity.structure_content_v1": "结构内容哈希",
    "next.network.identity.unidentified": "未识别身份",
    "next.network.legend": "图例",
    "next.network.legend.edges": "边类型",
    "next.network.legend.claims": "声明状态",
    "next.network.legend.layers": "层级",
    "next.network.legend.show": "展开图例",
    "next.network.legend.hide": "收起图例",
    "next.network.filter.layers": "层级筛选",
    "next.network.filter.relations": "边类型筛选",
    "next.network.filter.search": "按标签过滤",
    "next.network.filter.search_placeholder": "输入标签片段",
    "next.network.filter.empty": "没有匹配的节点。",
    "next.network.view.graph": "图视图",
    "next.network.view.list": "列表视图",
    "next.network.focus.on": "聚焦邻域",
    "next.network.focus.off": "显示全部",
    "next.network.expand_all": "展开全部",
    "next.network.collapse_all": "折叠全部",
    "next.network.expand": "展开",
    "next.network.collapse": "折叠",
    "next.network.count.species": "{count} 物种",
    "next.network.count.structures": "{count} 结构",
    "next.network.count.conformers": "{count} 构象",
    "next.network.count.transition_states": "{count} 过渡态",
    "next.network.count.task_attempts": "{count} 任务/尝试",
    "next.network.count.edges": "{count} 边",
    "next.network.band.tasks": "任务与尝试",
    "next.network.band.structures": "未归属结构",
    "next.network.band.conformers": "未归属构象",
    "next.network.band.ts": "过渡态",
    "next.network.inspector": "检查器",
    "next.network.inspector.empty": "选择节点或边查看详情。",
    "next.network.inspector.layer": "层级",
    "next.network.inspector.identity": "身份层级",
    "next.network.inspector.molecule_key": "分子身份键",
    "next.network.inspector.checksum": "结构校验和",
    "next.network.inspector.revision": "修订",
    "next.network.inspector.claim": "声明状态",
    "next.network.inspector.task": "关联任务",
    "next.network.inspector.attempt": "尝试",
    "next.network.inspector.task_id": "任务标识",
    "next.network.inspector.evidence": "证据引用",
    "next.network.inspector.no_evidence": "无证据记录",
    "next.network.inspector.relation": "关系类型",
    "next.network.inspector.from": "起点",
    "next.network.inspector.to": "终点",
    "next.network.inspector.node_id": "节点标识",
    "next.network.inspector.open_structure": "打开分子工作区",
    "next.network.inspector.open_task": "打开任务",
    "next.network.inspector.clear": "清除选择",
    "next.network.inspector.children": "{count} 个结构归属该物种",
    "next.network.partial.title": "部分结果",
    "next.network.partial.message": "当前显示 {shown} 个节点，还有更多可加载。",
    "next.network.partial.load_more": "加载更多",
    "next.network.partial.loading": "正在加载更多…",
    "next.network.partial.dismiss": "关闭提示",
    "next.network.partial.exhausted": "当前接口没有提供更多页。",
    "next.network.dropped": "已忽略 {nodes} 个节点、{edges} 条边（未知枚举或缺少标识）",
    "next.network.renderer.list_only": "画布不可用，已切换为列表视图。",
    "next.network.aria.graph": "化学网络画布",
    "next.network.aria.list": "化学网络列表",
    "next.network.aria.selected_node": "已选择{layer}：{label}",
    "next.network.aria.selected_edge": "已选择关系 {relation}：{from} → {to}",
    "next.network.aria.cleared": "已清除选择",
    "next.network.aria.missing": "之前选择的项目已不在当前数据中",
    "next.network.load_more_error": "加载更多失败：{message}",
    // UI-03 (A-PR8) — contractual copy mirrored 1:1 with shell i18n (zh + en).
    "next.network.unnamed": "未命名物种",
    "next.network.identity_hint": "只读标识：{id}",
    "next.network.presentation.more": "更多层级",
    "next.network.presentation.fewer": "收起到主图",
    "next.network.presentation.main": "主图",
    "next.network.presentation.expert": "专家层",
    "next.network.presentation.main_note": "主图只显示物种名称与后端已持久化的关系；结构、构象和任务层是可恢复的呈现变换，数据与可访问树不被删除。",
    "next.network.presentation.expert_note": "专家层恢复现有全部层级：结构、构象、任务/尝试与谱系。",
    "next.network.conformer.none": "结构记录，尚未构象聚类",
    "next.network.ts.capsule": "过渡态",
    "next.network.ts.evidence_missing": "TS 证据待补",
    "next.network.ts.energy_incomparable": "能量不可比较",
    "next.network.ts.evidence_source": "来源：{source}",
    "next.network.ts.junction": "反应连接点",
    "next.network.ts.junction_note": "多反应物/产物经连接点汇合，不压成不守计量的二元箭头",
    "next.network.ts.multiple_note": "每个过渡态是独立对象，从不合并",
    "next.network.barrier.kind": "能量类型：{kind}",
    "next.network.barrier.reference": "参考态：{reference}",
    "next.network.barrier.method": "方法入口：{method}",
    "next.network.hover.region": "悬停预览：{label}",
    "next.network.hover.unavailable": "二维结构暂不可用",
    "next.network.hover.unavailable_note": "不以三维视图替代。",
    "next.network.hover.structures": "结构 {count}",
    "next.network.hover.tasks": "任务 {count}",
    "next.network.hover.claim": "声明：{claim}",
    "next.network.hover.missing": "缺证据：{items}",
    "next.network.hover.escape": "按 Esc 关闭预览",
    "next.network.hover.cached": "只读缓存 · 不触发准备/质检",
    "next.network.inspector.view_3d": "查看 3D",
    "next.network.inspector.view_task": "查看任务",
    "next.network.inspector.section_missing": "缺证据清单",
    "next.network.inspector.no_missing": "后端未登记缺证据项",
    "next.network.inspector.section_structures": "结构/构象",
    "next.network.inspector.section_tasks": "Task Pills",
    "next.network.task_attachment.count": "计算 {count} 项",
    "next.network.task_card.more": "另有 {count} 项任务",
    "next.network.task_attachment.input": "输入",
    "next.network.task_attachment.output": "输出",
    "next.network.task_attachment.observed": "观察",
    "next.network.task_attachment.unknown": "来源 attempt 未核验",
    "next.network.task_attachment.current": "查看当前 attempt {attempt}",
    "next.network.inspector.no_tasks": "无关联任务",
    "next.network.inspector.section_source": "来源与 claim 版本",
    "next.network.inspector.ids": "标识（可复制）",
    "next.network.inspector.ids_show": "展开标识",
    "next.network.inspector.ids_hide": "收起标识",
    "next.network.inspector.copy": "复制",
    "next.network.inspector.copied": "已复制",
    "next.network.inspector.copy_failed": "复制不可用",
    "next.network.inspector.focus_only": "选择只改变焦点，不跳转页面。",
    "next.network.inspector.structure_of": "结构 {index}/{total}",
    "next.network.focus.missing_title": "原聚焦对象已不在当前图中",
    "next.network.focus.missing_note": "不会按名称自动跳到另一个对象；请从下列可用替代中选择。",
    "next.network.focus.alternatives": "可用替代",
    "next.network.focus.no_alternatives": "当前图没有可用替代。",
    "next.network.legend.menu": "图例菜单",
    "next.network.legend.menu_open": "打开图例菜单",
    "next.network.legend.menu_close": "关闭图例菜单",
    "next.network.aria.hover": "预览 {label}",
    "next.network.aria.hover_closed": "预览已关闭",
    "next.network.aria.presentation": "已显示{layer}",
    "next.network.aria.selected_node_id": "已选择{layer}：{label}（只读标识 {identity}）",
    "next.network.aria.focus_missing": "原聚焦对象 {label} 已不在图中，未按名称跳转",
    "next.network.aria.snapshot_view_reset": "网络快照已变化，已按当前图重新定位",
    "next.network.snapshot.loaded": "已读取 {nodes} 节点 / {edges} 关系",
    "next.network.snapshot.project": "项目共 {nodes} 节点 / {edges} 关系",
    "next.network.snapshot.project_unknown": "项目总量未核验",
    "next.network.snapshot.visible": "当前显示 {nodes} 节点 / {edges} 关系",
    "next.network.snapshot.excluded": "投影排除 {count} 节点",
    "next.network.snapshot.details": "快照诊断与未解析引用",
    "next.network.snapshot.partial": "已读取可用页，项目快照仍不完整。",
    "next.network.snapshot.resume": "继续读取快照",
    "next.network.snapshot.interrupted": "已核对 {pages} 页，可继续读取。快照变更或过期时会从首页重新读取。",
    "next.network.snapshot.continued": "已继续读取并核对同一快照。",
    "next.network.snapshot.restarted": "已从首页重新读取快照（{reason}）。",
    "next.network.snapshot.snapshot_changed": "项目数据已变化",
    "next.network.snapshot.snapshot_expired": "游标已过期",
    "next.network.snapshot.snapshot_cursor_reset_required": "服务端需要重置游标",
    // ACP-NEXT P3 — molecule balls, hover card, conformer window, empty actions.
    // Local fallbacks only: frontend/js/shell/i18n.js is another owner's file.
    "next.network.hover.identity": "分子式 {formula} · 电荷 {charge} · 多重度 {multiplicity}",
    "next.network.hover.unregistered": "未登记",
    "next.network.hover.conformers": "关键构象",
    "next.network.hover.conformer": "{label} · rank {rank} · ΔE {energy} kJ/mol",
    "next.network.hover.conformer_no_rank": "{label} · 来源顺序",
    "next.network.hover.conformer_no_energy": "{label} · rank {rank} · 能量未登记",
    "next.network.hover.conformer_no_energy_no_rank": "{label} · 能量未登记",
    "next.network.hover.conformer_source": "{source} · {reason}",
    "next.network.hover.conformer_open": "查看构象 {label}",
    "next.network.hover.no_conformers": "未登记构象",
    "next.network.hover.pinned": "已固定 · 点击空白或按 Esc 关闭",
    "next.network.hover.close": "关闭悬停卡",
    "next.network.hover.identity_source": "只读 metadata · 不预取 XYZ",
    "next.network.conformer.title": "{name} / 构象 {label}",
    "next.network.conformer.title_short": "构象详情",
    "next.network.conformer.source": "来源",
    "next.network.conformer.rank": "rank",
    "next.network.conformer.status": "状态",
    "next.network.conformer.status.available": "可用",
    "next.network.conformer.status.pending": "待定",
    "next.network.conformer.status.unreadable": "不可读",
    "next.network.conformer.geometry": "几何引用",
    "next.network.conformer.digest": "结构摘要",
    "next.network.conformer.dft": "DFT",
    "next.network.conformer.method": "方法",
    "next.network.conformer.note": "小窗不创建 WebGL；三维只在唯一 Viewer 中打开。",
    "next.network.conformer.open_3d": "在 3D VIEW 中打开",
    "next.network.conformer.no_geometry": "未登记几何引用，无法在 3D VIEW 中定位该构象",
    "next.network.conformer.external_unavailable": "外部 RPH-P 快照未提供 ACP 结构引用，无法进入 3D VIEW；请先在 ACP 项目登记结构",
    "next.network.conformer.close": "关闭",
    "next.network.dft.not_connected": "DFT 结果尚未接入",
    "next.network.dft.not_planned": "DFT 未计划",
    "next.network.dft.not_computed": "DFT 未计算",
    "next.network.dft.failed": "DFT 计算失败",
    "next.network.dft.partial": "DFT 部分可用",
    "next.network.dft.synthetic": "合成演示，不是真实 DFT 结果",
    "next.network.dft.available": "已登记 DFT 资产",
    "next.network.dft.unknown": "DFT 状态未登记",
    "next.network.ts.asset_missing": "未登记 TS 资产",
    "next.network.empty.draw": "绘制分子",
    "next.network.empty.import_structure": "导入结构",
    "next.network.empty.import_rph": "导入 RPH 结果",
    "next.network.empty.draw_hint": "在 2D 编辑器中绘制",
    "next.network.empty.import_hint": "SMILES · MOL · XYZ · 任务",
    "next.network.empty.rph_hint": "扫描并登记为独立项目",
    "next.network.empty.projects_label": "已登记项目",
    "next.network.empty.refresh": "重新读取",
    "next.network.empty.task": "打开当前任务",
    "next.network.empty.next": "绘制分子、导入结构，或将 RPH 结果登记为独立项目。",
    "next.network.empty.project": "尚无可展示的网络节点",
  };

  function t(key, vars) {
    var shell = typeof window !== "undefined" && window.ACPShell ? window.ACPShell.i18n : null;
    if (shell && typeof shell.t === "function") {
      var translated = shell.t(key, vars);
      if (translated && translated !== key) return translated;
    }
    var value = Object.prototype.hasOwnProperty.call(ZH, key) ? ZH[key] : key;
    if (vars) {
      Object.keys(vars).forEach(function (name) {
        value = value.split("{" + name + "}").join(String(vars[name]));
      });
    }
    return value;
  }

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function el(doc, tag, cls, text) {
    var node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function describeError(error) {
    if (!error) return "unknown error";
    var body = error.body;
    if (body && typeof body === "object") {
      var detail = body.detail;
      if (detail && typeof detail === "object" && detail.message) {
        return (detail.code ? detail.code + " — " : "") + detail.message;
      }
      if (typeof detail === "string") return detail;
    }
    return error.message ? String(error.message) : String(error);
  }

  function numberText(value, digits) {
    var n = Number(value);
    if (!isFinite(n)) return "—";
    return n.toFixed(digits == null ? 2 : digits);
  }

  function roleKind(role) {
    var text = String(role || "").toLowerCase();
    if (text.indexOf("ts") !== -1 || text.indexOf("transition") !== -1) return "ts";
    if (text.indexOf("react") !== -1 || text.indexOf("start") !== -1) return "reactant";
    if (text.indexOf("prod") !== -1 || text.indexOf("end") !== -1) return "product";
    if (text.indexOf("inter") !== -1 || text.indexOf("int") !== -1) return "intermediate";
    return "unknown";
  }

  /* ── pure layout ───────────────────────────────────────────────────── */

  /**
   * Deterministic centre positions for isolated nodes. The column count depends
   * only on the number of nodes, never on viewport size or Math.random().
   */
  function isolatedGrid(ids, origin) {
    ids = Array.isArray(ids) ? ids : [];
    origin = origin || {};
    var startX = Number(origin.x) || 0;
    var startY = Number(origin.y) || 0;
    var columns = Math.max(1, Math.ceil(Math.sqrt(ids.length)));
    var positions = {};
    ids.forEach(function (id, index) {
      positions[id] = {
        x: startX + (index % columns) * GRID_COL_W,
        y: startY + Math.floor(index / columns) * GRID_ROW_H,
        column: index % columns,
        row: Math.floor(index / columns),
      };
    });
    return { positions: positions, columns: columns, rows: Math.ceil(ids.length / columns) };
  }

  function elkOptions() {
    var copy = {};
    Object.keys(ELK_OPTIONS).forEach(function (key) { copy[key] = ELK_OPTIONS[key]; });
    return copy;
  }

  /**
   * Single-component BFS fallback. Cycles degrade to declaration-order roots;
   * unknown endpoints are dropped. The outer layout owns component/grid bands.
   */
  function layoutComponent(network) {
    var nodes = (network && Array.isArray(network.nodes)) ? network.nodes.slice() : [];
    var edges = (network && Array.isArray(network.edges)) ? network.edges.slice() : [];
    var byId = Object.create(null);
    var order = [];
    nodes.forEach(function (node, index) {
      var id = String(node && node.state_id != null ? node.state_id : "node_" + index);
      byId[id] = node;
      order.push(id);
    });
    var incoming = Object.create(null);
    var outgoing = Object.create(null);
    order.forEach(function (id) { incoming[id] = 0; outgoing[id] = []; });
    edges.forEach(function (edge) {
      var from = String(edge && edge.source_state_id);
      var to = String(edge && edge.sink_state_id);
      if (!byId[from] || !byId[to]) return;
      incoming[to] += 1;
      outgoing[from].push(to);
    });
    var depth = Object.create(null);
    var queue = [];
    order.forEach(function (id) { if (!incoming[id]) queue.push(id); });
    if (!queue.length && order.length) queue.push(order[0]);
    queue.forEach(function (id) { depth[id] = 0; });
    while (queue.length) {
      var current = queue.shift();
      (outgoing[current] || []).forEach(function (next) {
        var candidate = depth[current] + 1;
        if (depth[next] == null || candidate < depth[next]) {
          depth[next] = candidate;
          queue.push(next);
        }
      });
    }
    order.forEach(function (id) { if (depth[id] == null) depth[id] = 0; });
    var rows = Object.create(null);
    var positions = {};
    order.forEach(function (id) {
      var d = depth[id];
      rows[d] = (rows[d] || 0) + 1;
      positions[id] = {
        id: id,
        depth: d,
        x: PAD + d * COL_W,
        y: PAD + (rows[d] - 1) * ROW_H,
        w: NODE_W,
        h: NODE_H,
        node: byId[id],
      };
    });
    var maxDepth = 0;
    order.forEach(function (id) { if (depth[id] > maxDepth) maxDepth = depth[id]; });
    var maxRows = 0;
    Object.keys(rows).forEach(function (d) { if (rows[d] > maxRows) maxRows = rows[d]; });
    return {
      nodes: order.map(function (id) { return positions[id]; }),
      edges: edges.map(function (edge, index) {
        return { edge: edge, index: index, from: positions[String(edge.source_state_id)], to: positions[String(edge.sink_state_id)] };
      }).filter(function (item) { return item.from && item.to; }),
      width: PAD * 2 + maxDepth * COL_W + NODE_W,
      height: PAD * 2 + Math.max(1, maxRows) * ROW_H - (ROW_H - NODE_H),
    };
  }

  /**
   * Component-aware deterministic fallback/model. ELK replaces the connected
   * bands in the primary renderer; zero-degree nodes always use this grid.
   */
  function layout(network) {
    var nodes = (network && Array.isArray(network.nodes)) ? network.nodes.slice() : [];
    var edges = (network && Array.isArray(network.edges)) ? network.edges.slice() : [];
    var byId = Object.create(null);
    var order = [];
    nodes.forEach(function (node, index) {
      var id = String(node && node.state_id != null ? node.state_id : "node_" + index);
      byId[id] = node;
      order.push(id);
    });
    var adjacent = Object.create(null);
    var degree = Object.create(null);
    order.forEach(function (id) { adjacent[id] = []; degree[id] = 0; });
    var validEdges = [];
    edges.forEach(function (edge, index) {
      var from = String(edge && edge.source_state_id);
      var to = String(edge && edge.sink_state_id);
      if (!byId[from] || !byId[to]) return;
      adjacent[from].push(to);
      adjacent[to].push(from);
      degree[from] += 1;
      degree[to] += 1;
      validEdges.push({ edge: edge, index: index, fromId: from, toId: to });
    });

    var components = [];
    var visited = Object.create(null);
    order.forEach(function (id) {
      if (!degree[id] || visited[id]) return;
      var component = [];
      var queue = [id];
      visited[id] = true;
      while (queue.length) {
        var current = queue.shift();
        component.push(current);
        adjacent[current].forEach(function (next) {
          if (!visited[next]) { visited[next] = true; queue.push(next); }
        });
      }
      components.push(component);
    });

    var positions = {};
    var nextY = PAD;
    components.forEach(function (component, componentIndex) {
      var member = Object.create(null);
      component.forEach(function (id) { member[id] = true; });
      var subNetwork = {
        nodes: component.map(function (id) { return byId[id]; }),
        edges: validEdges.filter(function (item) { return member[item.fromId] && member[item.toId]; })
          .map(function (item) { return item.edge; }),
      };
      var sub = layoutComponent(subNetwork);
      sub.nodes.forEach(function (item) {
        item.y += nextY - PAD;
        item.component = componentIndex;
        item.isolated = false;
        positions[item.id] = item;
      });
      nextY += Math.max(ROW_H, sub.height);
    });

    var isolatedIds = order.filter(function (id) { return !degree[id]; });
    var grid = isolatedGrid(isolatedIds, { x: PAD, y: components.length ? nextY + GRID_GAP : PAD });
    isolatedIds.forEach(function (id) {
      var p = grid.positions[id];
      positions[id] = {
        id: id, depth: 0, component: null, isolated: true,
        x: p.x, y: p.y, w: NODE_W, h: NODE_H, node: byId[id],
      };
    });
    var maxRight = NODE_W + PAD * 2;
    var maxBottom = NODE_H + PAD * 2;
    order.forEach(function (id) {
      var item = positions[id];
      if (!item) return;
      maxRight = Math.max(maxRight, item.x + item.w + PAD);
      maxBottom = Math.max(maxBottom, item.y + item.h + PAD);
    });
    return {
      nodes: order.map(function (id) { return positions[id]; }),
      edges: validEdges.map(function (item) {
        return { edge: item.edge, index: item.index, from: positions[item.fromId], to: positions[item.toId] };
      }),
      isolated: isolatedIds,
      isolatedGrid: grid,
      width: maxRight,
      height: maxBottom,
    };
  }

  /** Cytoscape projection: identities and edges come only from the real graph.
   * Labels are plain text, never HTML. */
  function cytoscapeElements(network) {
    var graph = layout(network);
    var elements = graph.nodes.map(function (item) {
      var node = item.node || {};
      var kind = roleKind(node.role);
      return {
        group: "nodes",
        data: { id: item.id, nodeId: item.id, label: String(node.label || item.id), kind: kind },
        classes: "is-" + kind + (item.isolated ? " is-isolated" : ""),
        position: { x: item.x + item.w / 2, y: item.y + item.h / 2 },
      };
    });
    graph.edges.forEach(function (item) {
      elements.push({
        group: "edges",
        data: {
          id: "edge_" + String(item.index),
          source: item.from.id,
          target: item.to.id,
          edgeIndex: item.index,
          label: barrierLabel(item.edge),
        },
      });
    });
    return elements;
  }

  /** Deterministic SVG string; `options.selectedNodeId/selectedEdgeIndex`. */
  function buildSvg(network, options) {
    options = options || {};
    var graph = layout(network);
    var parts = [];
    parts.push('<svg class="acp-net-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
      String(Math.max(graph.width, 320)) + " " + String(Math.max(graph.height, 200)) + '" role="img">');
    parts.push('<defs><marker id="acp-net-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">' +
      '<path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor"/></marker></defs>');

    graph.edges.forEach(function (item) {
      var from = item.from;
      var to = item.to;
      var x1 = from.x + from.w;
      var y1 = from.y + from.h / 2;
      var x2 = to.x;
      var y2 = to.y + to.h / 2;
      var mid = x1 + (x2 - x1) / 2;
      var selected = options.selectedEdgeIndex === item.index ? " is-selected" : "";
      parts.push('<g class="acp-net-edge' + selected + '" data-edge="' + String(item.index) + '">');
      parts.push('<path d="M ' + String(x1) + " " + String(y1) + " C " + String(mid) + " " + String(y1) +
        ", " + String(mid) + " " + String(y2) + ", " + String(x2) + " " + String(y2) +
        '" fill="none" stroke="currentColor" stroke-width="1.4" marker-end="url(#acp-net-arrow)"/>');
      var label = barrierLabel(item.edge);
      if (label) {
        parts.push('<text class="acp-net-edge-label" x="' + String(mid) + '" y="' + String((y1 + y2) / 2 - 6) +
          '" text-anchor="middle">' + esc(label) + "</text>");
      }
      parts.push("</g>");
    });

    graph.nodes.forEach(function (item) {
      var node = item.node || {};
      var kind = roleKind(node.role);
      var selected = options.selectedNodeId && String(options.selectedNodeId) === item.id ? " is-selected" : "";
      parts.push('<g class="acp-net-node is-' + kind + selected + '" data-node="' + esc(item.id) + '">');
      if (kind === "ts") {
        var cx = item.x + item.w / 2;
        var cy = item.y + item.h / 2;
        var points = [
          String(cx) + "," + String(item.y),
          String(item.x + item.w) + "," + String(cy),
          String(cx) + "," + String(item.y + item.h),
          String(item.x) + "," + String(cy),
        ].join(" ");
        parts.push('<polygon points="' + points + '" class="acp-net-shape"/>');
      } else {
        parts.push('<rect x="' + String(item.x) + '" y="' + String(item.y) + '" width="' + String(item.w) +
          '" height="' + String(item.h) + '" rx="7" class="acp-net-shape"/>');
      }
      parts.push('<text class="acp-net-node-label" x="' + String(item.x + item.w / 2) + '" y="' +
        String(item.y + item.h / 2 - 2) + '" text-anchor="middle">' + esc(node.label || item.id) + "</text>");
      var energy = node.energy_hartree != null ? numberText(node.energy_hartree, 4) + " Ha" : String(node.role || "");
      parts.push('<text class="acp-net-node-meta" x="' + String(item.x + item.w / 2) + '" y="' +
        String(item.y + item.h / 2 + 13) + '" text-anchor="middle">' + esc(energy) + "</text>");
      parts.push("</g>");
    });

    parts.push("</svg>");
    return { svg: parts.join(""), graph: graph };
  }

  function barrierLabel(edge) {
    var barrier = edge && edge.barrier_forward_kcal;
    if (barrier == null || !isFinite(Number(barrier))) return "";
    return numberText(barrier, 1) + " kcal/mol";
  }

  /* ── wire → internal graph (contract §4) ───────────────────────────── */

  var RELATIONS = { lineage: true };
  // `mixed` = some structures carry a molecule identity, some only a content
  // hash (contract §4). It must stay visible — never folded into molecule_v1.
  var IDENTITY_KINDS = { structure_content_v1: true, molecule_v1: true, mixed: true, legacy_mechanism: true };

  function text(value) {
    return value == null ? "" : String(value);
  }

  function textList(value) {
    if (!Array.isArray(value)) return [];
    return value.filter(function (item) { return item != null && String(item) !== ""; })
      .map(function (item) { return String(item); });
  }

  /** Non-negative count from the wire, or null when the field is absent. */
  function countOrNull(value) {
    var n = Number(value);
    if (value == null || typeof value === "boolean" || !isFinite(n) || n < 0) return null;
    return Math.floor(n);
  }

  /**
   * Pure mapping of the project chemistry-network payload into the internal
   * renderer shape (`state_id`/`role`/`label`), keeping the identity fields so
   * a click can navigate. Discipline (contract §2/§3/§7):
   *   - `node_id` is the only identity: a node without it is dropped, never
   *     replaced by a name, formula, SMILES or index;
   *   - `relation` is a closed enum: an unknown relation is dropped, never
   *     guessed into an edge;
   *   - a lineage edge is only drawn when BOTH tasks resolve to a rendered
   *     node (i.e. the reference is persisted) — no speculative edges;
   *   - `canonical_smiles`/`inchikey` are display metadata only, never an
   *     identity key (contract §7.1/§7.2);
   *   - extra wire fields are ignored.
   */
  function mapWireNetwork(payload) {
    payload = payload && typeof payload === "object" ? payload : {};
    var identityKind = text(payload.identity_kind);
    var nodes = [];
    var byTask = Object.create(null);
    (Array.isArray(payload.nodes) ? payload.nodes : []).forEach(function (raw) {
      if (!raw || typeof raw !== "object") return;
      var nodeId = text(raw.node_id);
      if (!nodeId) return;
      var taskIds = textList(raw.task_ids);
      var names = textList(raw.molecule_names);
      var formula = text(raw.formula);
      var canonicalSmiles = text(raw.canonical_smiles);
      var nodeKind = text(raw.identity_kind) || identityKind;
      var label = names.length ? names[0] : (formula || "");
      // A molecule-identity node may have no display name and no formula; its
      // SMILES is the next honest display key before the raw node id.
      if (!label && nodeKind === "molecule_v1") label = canonicalSmiles;
      if (!label) label = nodeId;
      var node = {
        state_id: nodeId,
        node_id: nodeId,
        identity_kind: nodeKind,
        scheme: text(raw.scheme),
        task_ids: taskIds,
        molecule_names: names,
        canonical_smiles: canonicalSmiles,
        inchikey: text(raw.inchikey),
        formula: formula,
        charge: typeof raw.charge === "number" ? raw.charge : null,
        multiplicity: typeof raw.multiplicity === "number" ? raw.multiplicity : null,
        atom_count: typeof raw.atom_count === "number" ? raw.atom_count : null,
        role: "structure",
        label: label,
      };
      taskIds.forEach(function (taskId) { if (!byTask[taskId]) byTask[taskId] = nodeId; });
      nodes.push(node);
    });
    var edges = [];
    (Array.isArray(payload.edges) ? payload.edges : []).forEach(function (raw) {
      if (!raw || typeof raw !== "object") return;
      var relation = text(raw.relation);
      if (!RELATIONS[relation]) return;
      var fromTask = text(raw.from_task);
      var toTask = text(raw.to_task);
      if (!fromTask || !toTask) return;
      var fromNode = byTask[fromTask];
      var toNode = byTask[toTask];
      if (!fromNode || !toNode || fromNode === toNode) return;
      edges.push({
        source_state_id: fromNode,
        sink_state_id: toNode,
        relation: relation,
        from_task: fromTask,
        to_task: toTask,
        depth: typeof raw.depth === "number" ? raw.depth : 1,
      });
    });
    return {
      nodes: nodes,
      edges: edges,
      identity_kind: identityKind,
      // Identity-level counts (contract §4): only the mixed banner reports them.
      identified_nodes: countOrNull(payload.identified_nodes),
      unidentified_nodes: countOrNull(payload.unidentified_nodes),
      truncated: payload.truncated === true,
      next_cursor: payload.next_cursor == null ? null : String(payload.next_cursor),
      skipped: Array.isArray(payload.skipped) ? payload.skipped.slice() : [],
    };
  }

  /* ── layered graph: wire → model → geometry ─────────────────────────── */

  /** Every layer/relation is visible by default; chips only ever narrow. */
  function freshFilters() {
    var layers = Object.create(null);
    LAYER_KEYS.forEach(function (key) { layers[key] = true; });
    var relations = Object.create(null);
    TOGGLE_RELATION_KEYS.forEach(function (key) { relations[key] = true; });
    return { layers: layers, relations: relations, text: "" };
  }

  /** Identity abbreviations are display-only; the full id stays authoritative. */
  function abbreviated(id) {
    var value = text(id);
    if (/^sha256:/.test(value) && value.length > 20) return value.slice(0, 19) + "…";
    if (/^mol_/.test(value) && value.length > 15) return value.slice(0, 14) + "…";
    return value;
  }

  /**
   * Claim status is a closed enum plus "none". An unregistered value is kept RAW
   * (never silently folded into "not evaluated") so the panel cannot invent a
   * scientific judgement the backend did not make.
   */
  function claimInfo(value) {
    var raw = text(value);
    if (!raw) return { key: "none", raw: "" };
    if (CLAIM_KEYS.indexOf(raw) !== -1) return { key: raw, raw: raw };
    return { key: "unknown", raw: raw };
  }

  function claimText(claim) {
    if (!claim || claim.key === "none") return "";
    if (claim.key === "unknown") return t("next.network.claim.unknown", { value: claim.raw });
    return t("next.network.claim." + claim.key);
  }

  function isGraphPayload(payload) {
    return !!payload && typeof payload === "object" && !Array.isArray(payload) &&
      (text(payload.schema) === GRAPH_SCHEMA || text(payload.schema) === "acp3.chemistry.graph.v2");
  }

  /**
   * A comparable barrier needs every field a reader must see: the energy kind
   * (ΔE / ΔH / ΔG), the numeric value, the unit, the reference state and the
   * method entry point. A partial object is NOT comparable — the caller then
   * renders "TS 证据待补 · 能量不可比较" instead of a number it cannot defend.
   * @returns {{kind:string,value:number,unit:string,reference_state:string,method_ref:string,source:string}|null}
   */
  function comparableBarrier(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    if (raw.value == null || raw.value === "") return null;
    var value = Number(raw.value);
    if (!isFinite(value)) return null;
    var kind = text(raw.kind);
    var unit = text(raw.unit);
    var reference = text(raw.reference_state);
    var method = text(raw.method_ref) || text(raw.method);
    if (!kind || !unit || !reference || !method) return null;
    return {
      kind: kind,
      value: value,
      unit: unit,
      reference_state: reference,
      method_ref: method,
      source: text(raw.source),
    };
  }

  /** Named-or-unnamed display rule (§13.16.6): a missing name is stated, never
   *  replaced by an id, an index or a formula. */
  function displayName(node) {
    if (!node) return "";
    if (node.labelled === false) return t("next.network.unnamed");
    return node.label;
  }

  /** The type / charge-spin corner mark: only what the wire actually carries. */
  function cornerMark(node) {
    var meta = (node && node.metadata) || {};
    var bits = [];
    if (meta.similarity_group) bits.push("G" + String(meta.similarity_group));
    if (meta.charge != null && meta.charge !== "") {
      var charge = Number(meta.charge);
      if (isFinite(charge) && charge !== 0) bits.push(charge > 0 ? "+" + charge : String(charge));
    }
    if (meta.multiplicity != null && meta.multiplicity !== "") {
      var multiplicity = Number(meta.multiplicity);
      if (isFinite(multiplicity) && multiplicity !== 1) bits.push("M" + multiplicity);
    }
    return bits.join("·");
  }

  /** Small status marker: a claim the backend never set draws nothing. */
  function statusMark(node) {
    var key = node && node.claim ? node.claim.key : "";
    return STATUS_GLYPH[key] || "";
  }

  function centroid(ids, positions) {
    var x = 0;
    var y = 0;
    var n = 0;
    (ids || []).forEach(function (id) {
      var point = positions && positions[id];
      if (!point) return;
      x += point.x;
      y += point.y;
      n += 1;
    });
    return n ? { x: x / n, y: y / n } : null;
  }

  function midpointOf(a, b) {
    if (!a || !b) return a || b || null;
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  /**
   * One reaction per transition state. `verified_relation` edges incident to a
   * TS split into a reactant side (`→ TS`) and a product side (`TS →`). A side
   * with more than one participant needs a reaction junction: the graph must
   * not compress it into a binary arrow that breaks stoichiometry. Multiple
   * TSs are never merged — the key is the TS id.
   */
  function tsReactions(grouped) {
    grouped = grouped || {};
    var edges = grouped.edges || [];
    var byId = grouped.byId || {};
    return (grouped.nodes || []).filter(function (node) {
      return node.layer === "transition_state";
    }).map(function (node) {
      var reactants = [];
      var products = [];
      var barrier = null;
      edges.forEach(function (edge) {
        if (edge.relation !== "verified_relation") return;
        if (edge.to === node.id && byId[edge.from]) {
          if (reactants.indexOf(edge.from) === -1) reactants.push(edge.from);
          if (!barrier && edge.barrier) barrier = edge.barrier;
        } else if (edge.from === node.id && byId[edge.to]) {
          if (products.indexOf(edge.to) === -1) products.push(edge.to);
          if (!barrier && edge.barrier) barrier = edge.barrier;
        }
      });
      return {
        id: node.id,
        ts: node,
        reactants: reactants,
        products: products,
        participants: reactants.length + products.length,
        is_reaction: reactants.length > 0 || products.length > 0,
        junction: reactants.length > 1 || products.length > 1,
        barrier: barrier,
      };
    });
  }

  function reactionById(reactions, tsId) {
    var list = Array.isArray(reactions) ? reactions : [];
    for (var index = 0; index < list.length; index += 1) {
      if (list[index].id === tsId) return list[index];
    }
    return null;
  }

  /**
   * Capsule copy for one transition state. With a comparable barrier the text
   * names ΔE/ΔH/ΔG, the unit, the reference state and the method entry; without
   * one it names BOTH missing facts and never shows 0 or an example number.
   */
  function capsuleLabel(reaction) {
    var lines = [t("next.network.ts.capsule")];
    var barrier = reaction ? reaction.barrier : null;
    if (barrier) {
      lines.push(barrier.kind + " " + numberText(barrier.value, 1) + " " + barrier.unit);
      lines.push(t("next.network.barrier.reference", { reference: barrier.reference_state }));
    } else {
      lines.push(t("next.network.ts.evidence_missing") + " · " + t("next.network.ts.energy_incomparable"));
    }
    return lines.join("\n");
  }

  /** Missing-evidence list for one object (§13.16.6). Every entry names the
   *  source of the gap; an empty list is reported as "not recorded", never as
   *  "no gap exists". */
  function missingEvidence(node, options) {
    options = options || {};
    var reaction = options.reaction || null;
    var items = [];
    if (node && node.layer === "transition_state" && (!reaction || !reaction.barrier)) {
      items.push(t("next.network.ts.evidence_missing") + " · " + t("next.network.ts.energy_incomparable"));
      items.push(t("next.network.ts.evidence_source", {
        source: reaction && reaction.is_reaction
          ? t("next.network.relation.verified_relation.note")
          : t("next.network.inspector.no_evidence"),
      }));
    }
    if (options.conformers === 0) items.push(t("next.network.conformer.none"));
    return items;
  }

  /** Cache key of a prepared 2D depiction: structure digest + depiction version
   *  + theme. No prepare, no QC, no full-graph scan is ever keyed off this. */
  function depictionKey(node, theme) {
    if (!node) return "";
    var digest = text(node.structure_checksum) || text(node.molecule_key) || text(node.id);
    if (!digest) return "";
    var depiction = node.metadata && node.metadata.depiction ? node.metadata.depiction : null;
    var version = depiction ? text(depiction.version) || "0" : "0";
    return digest + "|" + version + "|" + text(theme || "dark");
  }

  /**
   * Sanitise a prepared SVG depiction before it is shown. This is not a full
   * parser: it is a closed allowlist that REJECTS anything active (script,
   * handler attributes, foreignObject, javascript: URLs, external references).
   * A rejected or absent depiction renders the explicit unavailable state — the
   * 3D view is never substituted.
   */
  function safeDepictionSvg(svg) {
    var value = text(svg);
    if (!value) return null;
    if (value.indexOf("<svg") === -1) return null;
    if (/<\s*script/i.test(value)) return null;
    if (/<\s*foreignObject/i.test(value)) return null;
    if (/<\s*image\b/i.test(value)) return null;
    if (/javascript\s*:/i.test(value)) return null;
    if (/\son[a-z]+\s*=/i.test(value)) return null;
    if (/\s(href|xlink:href)\s*=\s*["']\s*(?!#)/i.test(value)) return null;
    return value;
  }

  var COUNT_FIELDS = ["species", "structures", "conformers", "transition_states", "task_attempts", "edges"];
  var COUNT_LABEL_KEYS = {
    species: "next.network.count.species",
    structures: "next.network.count.structures",
    conformers: "next.network.count.conformers",
    transition_states: "next.network.count.transition_states",
    task_attempts: "next.network.count.task_attempts",
    edges: "next.network.count.edges",
  };

  /* ── ACP-NEXT P3 pure helpers (contract A consumption only) ───────────── */

  /**
   * Contract A `metadata.key_conformers` (with a compatibility read of the
   * top-level `key_conformers`). This is a DISPLAY projection, not a chemical
   * computation: values are copied verbatim, at most three survive, and the
   * deterministic order is the contract's (source_task_id, rank, conformer_id).
   * `relative_energy_kj` is never compared across methods and `rank` is never
   * upgraded to "lowest energy".
   */
  function conformerList(node) {
    if (!node) return [];
    var metadata = node.metadata && typeof node.metadata === "object" && !Array.isArray(node.metadata)
      ? node.metadata : {};
    // Contract A keeps conformers in species.metadata; a few producers still put
    // the array on the node itself, so read that as a fallback — never infer.
    var raw = Array.isArray(metadata.key_conformers) ? metadata.key_conformers
      : (Array.isArray(node.key_conformers) ? node.key_conformers : []);
    var rows = [];
    raw.forEach(function (item) {
      if (!item || typeof item !== "object" || Array.isArray(item)) return;
      rows.push({
        conformer_id: text(item.conformer_id),
        label: text(item.label) || text(item.conformer_id),
        rank: typeof item.rank === "number" && isFinite(item.rank) ? item.rank : null,
        relative_energy_kj: typeof item.relative_energy_kj === "number" && isFinite(item.relative_energy_kj)
          ? item.relative_energy_kj : null,
        boltzmann_weight: typeof item.boltzmann_weight === "number" && isFinite(item.boltzmann_weight)
          ? item.boltzmann_weight : null,
        geometry_ref: (item.geometry_ref && typeof item.geometry_ref === "object")
          ? Object.assign({}, item.geometry_ref)
          : (text(item.geometry_ref) || text(item.xyz_file)),
        geometry_sha256: text(item.geometry_sha256),
        source_task_id: text(item.source_task_id),
        source_label: text(item.source_label),
        method_label: text(item.method_label),
        status: text(item.status),
        selection_reason: text(item.selection_reason),
      });
    });
    rows.sort(function (left, right) {
      var leftTask = left.source_task_id, rightTask = right.source_task_id;
      if (leftTask !== rightTask) return leftTask < rightTask ? -1 : 1;
      var leftRank = left.rank == null ? Infinity : left.rank;
      var rightRank = right.rank == null ? Infinity : right.rank;
      if (leftRank !== rightRank) return leftRank - rightRank;
      if (left.conformer_id !== right.conformer_id) return left.conformer_id < right.conformer_id ? -1 : 1;
      return 0;
    });
    return rows.slice(0, MAX_KEY_CONFORMERS);
  }

  /** Formula / charge / multiplicity exactly as contract A carries them. A
   *  missing value stays `null` (rendered as 未登记) — it is never 0 or 1. */
  function speciesFacts(node) {
    var metadata = node && node.metadata && typeof node.metadata === "object" && !Array.isArray(node.metadata)
      ? node.metadata : {};
    function present(value) {
      return value === null || value === undefined || value === "" ? null : value;
    }
    return {
      formula: text(metadata.formula),
      charge: present(metadata.charge),
      multiplicity: present(metadata.multiplicity),
    };
  }

  /** Display text for a contract-A scalar; absent is named, never invented. */
  function factText(value) {
    if (value === null || value === undefined || value === "") return t("next.network.hover.unregistered");
    return String(value);
  }

  /**
   * DFT status. `not_connected` is the honest default when the adapter has not
   * attached a `metadata.dft` block yet; NO energy / gradient is ever shown for
   * an unavailable state.
   */
  function dftInfo(node) {
    var metadata = node && node.metadata && typeof node.metadata === "object" && !Array.isArray(node.metadata)
      ? node.metadata : {};
    var dft = metadata.dft && typeof metadata.dft === "object" && !Array.isArray(metadata.dft)
      ? metadata.dft : null;
    var status = dft ? (text(dft.status) || "not_connected") : "not_connected";
    var known = {
      not_connected: true, not_planned: true, not_computed: true,
      failed: true, partial: true, synthetic: true, available: true,
    };
    var key = "next.network.dft." + (known[status] ? status : "unknown");
    var label = dft ? text(dft.label) : "";
    return { status: status, label: label || t(key) };
  }

  /**
   * Is a transition state a REAL asset the wire attests? A TS node alone is not
   * proof of a computed TS: only an explicit geometry/asset reference makes it
   * appear in the main graph. Anything else stays in the expert layers with an
   * explicit 未登记 TS 资产 class — the frontend never invents the asset, and it
   * never merges the TS into a species either.
   */
  function tsAssetPresent(node) {
    if (!node) return false;
    var metadata = node.metadata && typeof node.metadata === "object" && !Array.isArray(node.metadata)
      ? node.metadata : {};
    if (metadata.has_ts_asset === true || metadata.ts_asset_status === "available") return true;
    if (text(metadata.geometry_ref) || text(metadata.geometry_sha256) || text(metadata.asset_id) ||
        text(metadata.xyz_file)) return true;
    if (metadata.geometry && typeof metadata.geometry === "object" &&
        (text(metadata.geometry.geometry_ref) || text(metadata.geometry.asset_id))) return true;
    var guesses = metadata.initial_guess_geometries;
    if (Array.isArray(guesses) && guesses.some(function (g) { return !!(g && g.geometry_ref); })) return true;
    return false;
  }

  /**
   * Place the hover card in VIEWPORT coordinates (the caller converts the node's
   * rendered position into the same space):
   *   - prefer the right of the node, then the left; if neither fits, centre it
   *     horizontally under/over the node;
   *   - never leave the viewport (8 px margin on every side);
   *   - never cover the node the card describes (the rect is pushed away from
   *     the anchor when it would overlap).
   * `card.width`/`card.height` are the measured card box when available.
   */
  function hoverPlacement(anchor, viewport, card) {
    anchor = anchor || {};
    viewport = viewport || {};
    card = card || {};
    var width = Number(card.width) > 0 ? Number(card.width) : HOVER_W;
    var height = Number(card.height) > 0 ? Number(card.height) : HOVER_EST_H;
    var viewW = Number(viewport.width) > 0 ? Number(viewport.width) : 0;
    var viewH = Number(viewport.height) > 0 ? Number(viewport.height) : 0;
    var radius = Number(anchor.radius) >= 0 ? Number(anchor.radius) : SPECIES_BALL_D / 2;
    var x = Number(anchor.x) || 0;
    var y = Number(anchor.y) || 0;
    var left = x + radius + HOVER_GAP;
    var side = "right";
    if (viewW && left + width > viewW - HOVER_MARGIN) {
      left = x - radius - HOVER_GAP - width;
      side = "left";
    }
    if (viewW && left < HOVER_MARGIN) {
      // Neither side fits: centre under the object and clamp inside the view.
      left = x - width / 2;
      side = "center";
    }
    if (viewW) left = Math.max(HOVER_MARGIN, Math.min(left, viewW - width - HOVER_MARGIN));
    else left = Math.max(0, left);
    var top = y - height / 2;
    if (viewH) top = Math.max(HOVER_MARGIN, Math.min(top, viewH - height - HOVER_MARGIN));
    else top = Math.max(0, top);
    // Never sit on top of the object being described.
    var covers = left < x + radius + HOVER_GAP && left + width > x - radius - HOVER_GAP &&
      top < y + radius + HOVER_MARGIN && top + height > y - radius - HOVER_MARGIN;
    if (covers) {
      var below = y + radius + HOVER_GAP;
      var above = y - radius - HOVER_GAP - height;
      if (!viewH || below + height <= viewH - HOVER_MARGIN) top = below;
      else if (above >= HOVER_MARGIN) top = above;
      if (viewH) top = Math.max(HOVER_MARGIN, Math.min(top, viewH - height - HOVER_MARGIN));
    }
    return { left: left, top: top, side: side, width: width, height: height };
  }

  function graphCounts(raw) {
    if (!raw || typeof raw !== "object") return null;
    var out = {};
    var any = false;
    COUNT_FIELDS.forEach(function (field) {
      var n = countOrNull(raw[field]);
      out[field] = n;
      if (n !== null) any = true;
    });
    ["reaction_steps", "historical_records", "unresolved_references"].forEach(function (key) {
      if (raw[key] != null) out[key] = countOrNull(raw[key]);
    });
    return any ? out : null;
  }

  /** Only fields the wire actually sent are reported — no derived totals. */
  function countsText(counts) {
    if (!counts) return "";
    var parts = [];
    COUNT_FIELDS.forEach(function (field) {
      if (counts[field] == null) return;
      parts.push(t(COUNT_LABEL_KEYS[field], { count: counts[field] }));
    });
    ["reaction_steps", "historical_records", "unresolved_references"].forEach(function (key) {
      if (counts[key] != null) parts.push(t("next.network.count." + key, { count: counts[key] }));
    });
    return parts.join(" · ");
  }

  /**
   * Pure mapping of the layered graph payload. Discipline (contract §2/§3/§7):
   *   - `node_id` is the only identity: a node without it is dropped and
   *     counted, never replaced by a name, formula, SMILES or index;
   *   - `layer` and `relation` are closed enums: an unknown value is dropped
   *     and counted, never guessed into the graph;
   *   - an edge needs BOTH endpoints to be rendered nodes and is not a
   *     self-loop; duplicate `edge_id`s are dropped, not merged;
   *   - `claim_status` outside the enum stays raw (see claimInfo);
   *   - `label` is display-only; a missing label falls back to the abbreviated
   *     node id, never to a chemical guess.
   */
  function mapGraphPayload(payload) {
    var out = {
      ok: false,
      schema: "",
      discovery: null,
      wireSchema: "",
      capabilityControls: [],
      project_id: "",
      identity_kind: "",
      nodes: [],
      edges: [],
      counts: null,
      truncated: false,
      next_cursor: null,
      has_more: false,
      dropped: { nodes: 0, edges: 0 },
      claimRecords: Object.create(null),
    };
    if (!payload || typeof payload !== "object") return out;
    out.schema = text(payload.schema);
    if (!isGraphPayload(payload)) return out;
    out.ok = true;
    out.project_id = text(payload.project_id);
    out.identity_kind = text(payload.identity_kind);
    if (out.schema === UNIFIED_GRAPH_SCHEMA && Array.isArray(payload.claim_records)) {
      payload.claim_records.forEach(function (record) {
        if (record && text(record.claim_id)) out.claimRecords[record.claim_id] = record;
      });
    }

    var seenNodes = Object.create(null);
    (Array.isArray(payload.nodes) ? payload.nodes : []).forEach(function (raw) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) { out.dropped.nodes += 1; return; }
      var nodeId = text(raw.node_id);
      if (!nodeId || seenNodes[nodeId]) { out.dropped.nodes += 1; return; }
      var layer = text(raw.layer);
      if (LAYER_KEYS.indexOf(layer) === -1 || (out.schema === GRAPH_SCHEMA &&
          ["reaction_step", "task_record", "reference"].indexOf(layer) !== -1)) { out.dropped.nodes += 1; return; }
      seenNodes[nodeId] = true;
      var task = raw.task_ref && typeof raw.task_ref === "object" && !Array.isArray(raw.task_ref) ? raw.task_ref : null;
      var wireLabel = text(raw.label);
      out.nodes.push({
        id: nodeId,
        node_id: nodeId,
        layer: layer,
        // `labelled` keeps the difference between "the backend sent no name" and
        // "the backend sent this name": the main graph shows 未命名物种 for the
        // former instead of promoting the abbreviated id to a user name.
        labelled: wireLabel !== "",
        label: wireLabel || abbreviated(nodeId),
        main_label: wireLabel,
        identity_kind: text(raw.identity_kind),
        molecule_key: text(raw.molecule_identity_key),
        structure_checksum: text(raw.structure_checksum),
        revision: (typeof raw.revision === "number" && isFinite(raw.revision)) ? raw.revision : null,
        claim: claimInfo(raw.claim_status),
        task: task ? {
          jobId: text(task.job_id),
          attempt: (typeof task.attempt === "number" && isFinite(task.attempt)) ? task.attempt : null,
          taskId: text(task.task_id),
        } : null,
        metadata: (raw.metadata && typeof raw.metadata === "object" && !Array.isArray(raw.metadata)) ? raw.metadata : {},
        parent: null,
      });
    });

    var seenEdges = Object.create(null);
    (Array.isArray(payload.edges) ? payload.edges : []).forEach(function (raw) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) { out.dropped.edges += 1; return; }
      var relation = text(raw.relation);
      if ((out.schema === GRAPH_SCHEMA ? RELATION_KEYS : UNIFIED_RELATION_KEYS).indexOf(relation) === -1) { out.dropped.edges += 1; return; }
      var from = text(raw.from);
      var to = text(raw.to);
      if (!seenNodes[from] || !seenNodes[to] || from === to) { out.dropped.edges += 1; return; }
      var edgeId = text(raw.edge_id) || (relation + ":" + from + ">" + to);
      if (seenEdges[edgeId]) { out.dropped.edges += 1; return; }
      seenEdges[edgeId] = true;
      out.edges.push({
        id: edgeId,
        edge_id: text(raw.edge_id),
        relation: relation,
        from: from,
        to: to,
        label: text(raw.label),
        evidence_ref: text(raw.evidence_ref),
        claimRef: raw.metadata ? text(raw.metadata.claim_ref) : "",
        direction: relation === "reaction_participant" && raw.metadata &&
          raw.metadata.direction_known === true ? text(raw.metadata.direction) : "",
        // A comparable barrier is ONLY the one the backend persisted with every
        // field a reader needs (kind, value, unit, reference state, method
        // entry). Anything less maps to null and the capsule says the evidence
        // is missing — never 0, never an example value.
        barrier: comparableBarrier(raw.barrier),
      });
    });

    out.counts = graphCounts(payload.counts);
    out.truncated = payload.truncated === true;
    out.next_cursor = payload.next_cursor == null || payload.next_cursor === ""
      ? null : String(payload.next_cursor);
    out.has_more = out.truncated === true && out.next_cursor !== null;
    return out;
  }

  /** Distinct referencing task ids of one or more nodes, in wire order. */
  function taskJobIds() {
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < arguments.length; i += 1) {
      var value = arguments[i];
      if (!value) continue;
      var nodes = Array.isArray(value) ? value : [value];
      nodes.forEach(function (node) {
        var jobId = node && node.task ? node.task.jobId : "";
        if (jobId && !seen[jobId]) { seen[jobId] = true; out.push(jobId); }
      });
    }
    return out;
  }

  /**
   * Species lanes + their members. Nesting uses ONLY the identity the backend
   * already grouped by (`molecule_identity_key` equality) — never a name,
   * SMILES or InChIKey comparison (contract §7.1/§7.2). A node whose key is
   * absent, or whose key has no species anchor, stays in the unassigned band:
   * membership is never inferred. `task_attempt` nodes are never nested; they are
   * the tertiary band.
   */
  function groupGraph(mapped) {
    mapped = mapped || {};
    var nodes = Array.isArray(mapped.nodes) ? mapped.nodes : [];
    var edges = Array.isArray(mapped.edges) ? mapped.edges : [];
    var byId = Object.create(null);
    var laneById = Object.create(null);
    var lanes = [];
    nodes.forEach(function (node) {
      byId[node.id] = node;
      if (node.layer !== "species") return;
      var lane = { id: node.id, node: node, children: [] };
      laneById[node.id] = lane;
      lanes.push(lane);
    });
    var anchorByKey = Object.create(null);
    lanes.forEach(function (lane) {
      var key = lane.node.molecule_key;
      if (key && !anchorByKey[key]) anchorByKey[key] = lane;
    });
    var orphans = { structure: [], conformer: [], transition_state: [], reaction_step: [], reference: [] };
    var tasks = [];
    nodes.forEach(function (node) {
      if (node.layer === "species") return;
      if (node.layer === "task_attempt" || node.layer === "task_record") { tasks.push(node); return; }
      var anchor = node.molecule_key ? anchorByKey[node.molecule_key] : null;
      if (anchor && anchor.id !== node.id) {
        node.parent = anchor.id;
        anchor.children.push(node);
        return;
      }
      node.parent = null;
      if (orphans[node.layer]) orphans[node.layer].push(node);
    });
    return {
      schema: mapped.schema,
      project_id: mapped.project_id,
      identity_kind: mapped.identity_kind,
      counts: mapped.counts || null,
      nodes: nodes,
      edges: edges,
      lanes: lanes,
      orphans: orphans,
      tasks: tasks,
      byId: byId,
      laneById: laneById,
      truncated: mapped.truncated === true,
      next_cursor: mapped.next_cursor || null,
      dropped: mapped.dropped || { nodes: 0, edges: 0 },
      claimRecords: mapped.claimRecords || Object.create(null),
    };
  }

  /** Height of one species lane: header + a 2-column child grid. */
  function laneHeight(childCount, headerHeight) {
    var rows = Math.ceil((Number(childCount) || 0) / CHILD_COLS);
    if (!rows) return LANE_PAD * 2 + headerHeight;
    return LANE_PAD * 2 + headerHeight + CHILD_TOP + rows * CHILD_H + (rows - 1) * CHILD_GAP_Y;
  }

  function structureTaskBindings(node) {
    var rows = node.metadata && node.metadata.task_bindings;
    return Array.isArray(rows) ? rows.filter(function (row) {
      return row && typeof row.task_id === "string" && row.task_id &&
        ["input", "output", "observed"].indexOf(row.structure_role) >= 0;
    }) : [];
  }

  /**
   * One card per TASK, not per file alias: several files of the same task are
   * one card, roles are merged, and the order is the task id so the same model
   * always draws the same stack. Attempts are the binding's real attempt or null
   * — never guessed from the structure.
   */
  function taskCards(node) {
    var byTask = Object.create(null);
    structureTaskBindings(node).forEach(function (binding) {
      var key = String(binding.task_id || "");
      if (!key) return;
      var card = byTask[key];
      if (!card) {
        card = byTask[key] = { taskId: key, label: "", workflow: "", attempt: null, roles: [] };
      }
      if (!card.label && binding.label) card.label = String(binding.label);
      if (!card.workflow && binding.workflow) card.workflow = String(binding.workflow);
      var ref = binding.current_task_ref;
      if (card.attempt == null && ref && Number.isSafeInteger(ref.attempt) && ref.attempt > 0) {
        card.attempt = ref.attempt;
      }
      if (card.roles.indexOf(binding.structure_role) < 0) card.roles.push(binding.structure_role);
    });
    return Object.keys(byTask).sort().map(function (key) { return byTask[key]; });
  }

  /** Slots a structure needs: one per shown card plus one overflow marker. */
  function taskCardSlots(node) {
    var count = taskCards(node).length;
    if (!count) return 0;
    return Math.min(count, MAX_TASK_CARDS) + (count > MAX_TASK_CARDS ? 1 : 0);
  }

  function taskCardIds(node) {
    var ids = taskCards(node).slice(0, MAX_TASK_CARDS).map(function (card) {
      return "task-card:" + node.id + ":" + card.taskId;
    });
    if (taskCards(node).length > MAX_TASK_CARDS) ids.push("task-card:" + node.id + ":more");
    return ids;
  }

  function taskCardLabel(card, ordinal) {
    var name = card.workflow || card.label || card.taskId;
    return "#" + ordinal + " " + name + (card.attempt == null ? "" : " · a" + card.attempt);
  }

  function laneBits(lane) {
    var bits = [];
    if (lane.children.length) {
      bits.push(t("next.network.count.structures", { count: lane.children.length }));
    }
    var jobs = taskJobIds(lane.node, lane.children);
    if (jobs.length) bits.push(t("next.network.count.task_attempts", { count: jobs.length }));
    var claim = claimText(lane.node.claim);
    if (claim) bits.push(claim);
    return bits;
  }

  // Find the closest free point on either axis through a desired anchor.
  // Obstacles are reservations in display coordinates, with padding for labels.
  function placeNear(point, occupied, gap) {
    function limits(axis, cross, size, crossSize) {
      var intervals = [];
      occupied.forEach(function (box) {
        if (Math.abs(box[cross] - point[cross]) >= (box[crossSize] + point[crossSize]) / 2 + gap) return;
        var clearance = (box[size] + point[size]) / 2 + gap;
        intervals.push([box[axis] - clearance, box[axis] + clearance]);
      });
      intervals.sort(function (a, b) { return a[0] - b[0]; });
      var lo = -Infinity, hi = -Infinity;
      for (var index = 0; index < intervals.length; index += 1) {
        var interval = intervals[index];
        if (interval[0] >= hi) {
          if (lo < point[axis] && point[axis] < hi) return [lo, hi];
          lo = interval[0];
        }
        hi = Math.max(hi, interval[1]);
      }
      return lo < point[axis] && point[axis] < hi ? [lo, hi] : [point[axis], point[axis]];
    }
    var x = limits("x", "y", "w", "h"), y = limits("y", "x", "h", "w");
    var candidates = [[x[0], point.y], [x[1], point.y], [point.x, y[0]], [point.x, y[1]]];
    var best = candidates.reduce(function (closest, candidate) {
      var distance = Math.abs(candidate[0] - point.x) + Math.abs(candidate[1] - point.y);
      return distance < closest.distance ? { coordinates: candidate, distance: distance } : closest;
    }, { distance: Infinity });
    return Object.assign({}, point, { x: best.coordinates[0], y: best.coordinates[1] });
  }

  /**
   * Deterministic geometry for the whole graph: species lanes around soft anchors,
   * their members nested inside, then the unassigned structure / conformer /
   * transition-state bands and finally the tertiary task band.
   *
   * Called ONCE per payload. It reads no viewport value, no selection and no
   * expansion state, so selecting, filtering or expanding cannot move a node
   * (that is the whole "no layout thrash" requirement, structurally).
   */
  function layoutLayered(grouped, options) {
    grouped = grouped || {};
    options = options || {};
    var reference = options.reference || {};
    var fixed = options.fixed || {};
    var lanes = Array.isArray(grouped.lanes) ? grouped.lanes : [];
    var orphans = grouped.orphans || { structure: [], conformer: [], transition_state: [] };
    var tasks = Array.isArray(grouped.tasks) ? grouped.tasks : [];
    var positions = Object.create(null);
    var laneBoxes = [];
    var bands = [];
    var width = 0;
    var height = 0;
    var laneCols = Math.max(1, Math.min(LANE_COLS_MAX, lanes.length));
    var cardMode = grouped.schema === UNIFIED_GRAPH_SCHEMA;
    var headerHeight = cardMode ? CARD_H : HEADER_H;
    var laneWidth = cardMode && lanes.every(function (lane) { return lane.children.length <= 1; })
      ? CARD_W + LANE_PAD * 2 : LANE_W;

    var cells = lanes.map(function (lane, index) {
      // Reserve room for the DEEPEST task stack in the lane, so a structure with
      // several tasks never collides with the next grid row.
      var slots = 0;
      lane.children.forEach(function (child) {
        slots = Math.max(slots, taskCardSlots(child));
      });
      var reserve = slots ? slots * (TASK_ATTACHMENT_H + TASK_ATTACHMENT_GAP) : 0;
      return {
        lane: lane,
        col: index % laneCols,
        row: Math.floor(index / laneCols),
        height: laneHeight(lane.children.length, headerHeight) + Math.ceil(lane.children.length / CHILD_COLS) * reserve,
        reserve: reserve,
      };
    });
    var rowHeights = [];
    cells.forEach(function (cell) {
      rowHeights[cell.row] = Math.max(rowHeights[cell.row] || 0, cell.height);
    });
    var rowTops = [];
    var cursorY = 0;
    for (var row = 0; row < rowHeights.length; row += 1) {
      rowTops[row] = cursorY;
      cursorY += (rowHeights[row] || 0) + LANE_GAP_Y;
    }

    cells.forEach(function (cell) {
      var lane = cell.lane;
      var x = cell.col * (laneWidth + LANE_GAP_X);
      var top = rowTops[cell.row] || 0;
      laneBoxes.push({ id: lane.id, x: x, y: top, w: laneWidth, h: cell.height });
      positions[lane.id] = {
        x: x + laneWidth / 2,
        y: top + LANE_PAD + headerHeight / 2,
        w: cardMode ? CARD_W : SPECIES_W,
        h: headerHeight,
      };
      positions["lane:" + lane.id] = {
        x: x + laneWidth / 2,
        y: top + cell.height / 2,
        w: laneWidth,
        h: cell.height,
      };
      var cols = Math.min(CHILD_COLS, Math.max(1, lane.children.length));
      var innerW = laneWidth - LANE_PAD * 2;
      var gridW = cols * CHILD_W + (cols - 1) * CHILD_GAP_X;
      var startX = x + LANE_PAD + (innerW - gridW) / 2;
      lane.children.forEach(function (child, index) {
        var childRow = Math.floor(index / CHILD_COLS);
        var childCol = index % CHILD_COLS;
        positions[child.id] = {
          x: startX + childCol * (CHILD_W + CHILD_GAP_X) + CHILD_W / 2,
          y: top + LANE_PAD + headerHeight + CHILD_TOP +
            childRow * (CHILD_H + CHILD_GAP_Y + cell.reserve) + CHILD_H / 2,
          w: CHILD_W,
          h: CHILD_H,
        };
      });
      width = Math.max(width, x + laneWidth);
      height = Math.max(height, top + cell.height);
    });

    var occupied = [];
    var embedding = Object.create(null);
    var displacements = Object.create(null);
    if (cardMode) (orphans.reaction_step || []).forEach(function (step) {
      if (fixed[step.id]) occupied.push(Object.assign({}, fixed[step.id], { w: CHILD_W, h: CHILD_H }));
    });
    function moveLane(lane, box, target) {
      var center = positions["lane:" + lane.id];
      var dx = target.x - center.x, dy = target.y - center.y;
      [lane.id, "lane:" + lane.id].concat(lane.children.map(function (child) { return child.id; }))
        .forEach(function (id) {
          positions[id].x += dx;
          positions[id].y += dy;
        });
      box.x += dx;
      box.y += dy;
      occupied.push(target);
    }
    if (cardMode || options.reference) {
      var movable = [];
      cells.forEach(function (cell, index) {
        var lane = cell.lane, box = laneBoxes[index], center = positions["lane:" + lane.id];
        var anchor = reference[lane.id];
        if (Array.isArray(anchor) && Number.isFinite(anchor[0]) && Number.isFinite(anchor[1])) {
          embedding[lane.id] = anchor.slice(0, 2);
        }
        if (fixed["lane:" + lane.id]) {
          moveLane(lane, box, Object.assign({}, center, fixed["lane:" + lane.id], { w: center.w, h: center.h }));
        } else {
          movable.push({ lane: lane, box: box, center: center });
        }
      });
      movable.sort(function (a, b) {
        return Number(!!embedding[b.lane.id]) - Number(!!embedding[a.lane.id]);
      }).forEach(function (item) {
        var center = item.center, id = item.lane.id, anchor = embedding[id];
        var target = anchor ? Object.assign({}, center, {
          x: anchor[0] * SPACE_LAYOUT_SCALE,
          y: anchor[1] * SPACE_LAYOUT_SCALE + center.y - positions[id].y,
        }) : center;
        moveLane(item.lane, item.box, placeNear(target, occupied, SPACE_LANE_CLEARANCE));
      });
      Object.keys(embedding).forEach(function (id) {
        var point = positions[id], anchor = embedding[id];
        displacements[id] = { x: point.x - anchor[0] * SPACE_LAYOUT_SCALE, y: point.y - anchor[1] * SPACE_LAYOUT_SCALE };
      });
      laneBoxes.forEach(function (box) {
        width = Math.max(width, box.x + box.w);
        height = Math.max(height, box.y + box.h);
      });
    }

    var laneRowWidth = laneCols * LANE_W + Math.max(0, laneCols - 1) * LANE_GAP_X;
    var bandWidth = Math.max(laneRowWidth, 720);
    var bandY = lanes.length ? height + LANE_GAP_Y + BAND_GAP_Y : 0;

    function placeBand(key, items, cellW, cellH) {
      if (!items.length) return;
      var cols = Math.max(1, Math.floor((bandWidth + BAND_CELL_GAP_X) / (cellW + BAND_CELL_GAP_X)));
      var rows = Math.ceil(items.length / cols);
      var bandH = BAND_TITLE_H + rows * cellH + (rows - 1) * BAND_CELL_GAP_Y + 8;
      bands.push({ key: key, x: 0, y: bandY, w: bandWidth, h: bandH, count: items.length });
      occupied.push({ x: bandWidth / 2, y: bandY + bandH / 2, w: bandWidth, h: bandH });
      items.forEach(function (item, index) {
        var itemRow = Math.floor(index / cols);
        var itemCol = index % cols;
        positions[item.id] = {
          x: itemCol * (cellW + BAND_CELL_GAP_X) + cellW / 2,
          y: bandY + BAND_TITLE_H + itemRow * (cellH + BAND_CELL_GAP_Y) + cellH / 2,
          w: cellW,
          h: cellH,
        };
      });
      bandY += bandH + BAND_GAP_Y;
      width = Math.max(width, bandWidth);
      height = Math.max(height, bandY - BAND_GAP_Y);
    }

    placeBand("structures", orphans.structure || [], CHILD_W, CHILD_H);
    placeBand("conformers", orphans.conformer || [], CHILD_W, CHILD_H);
    placeBand("ts", orphans.transition_state || [], CHILD_W, CHILD_H);
    var stepEnds = Object.create(null);
    if (cardMode) grouped.edges.forEach(function (edge) {
      if (edge.relation !== "reaction_participant") return;
      var step = grouped.byId[edge.from].layer === "reaction_step" ? edge.from : edge.to;
      var other = edge.from === step ? edge.to : edge.from;
      if (grouped.byId[step].layer !== "reaction_step" || !grouped.laneById[other]) return;
      if (!stepEnds[step]) stepEnds[step] = new Set();
      stepEnds[step].add(other);
    });
    var steps = orphans.reaction_step || [];
    placeBand("reactions", steps.filter(function (step) { return !stepEnds[step.id]; }), CHILD_W, CHILD_H);
    placeBand("references", orphans.reference || [], CHILD_W, CHILD_H);
    placeBand("tasks", tasks, TASK_W, TASK_H);
    var connected = steps.filter(function (step) { return stepEnds[step.id]; }).sort(function (a, b) {
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    connected.forEach(function (step) {
      if (!fixed[step.id]) return;
      positions[step.id] = Object.assign({}, fixed[step.id], { w: CHILD_W, h: CHILD_H });
    });
    connected.forEach(function (step) {
      if (positions[step.id]) return;
      var points = Array.from(stepEnds[step.id]).sort().map(function (id) { return positions[id]; });
      var center = points.reduce(function (sum, point) {
        return { x: sum.x + point.x / points.length, y: sum.y + point.y / points.length };
      }, { x: 0, y: 0 });
      positions[step.id] = placeNear(Object.assign(center, { w: CHILD_W, h: CHILD_H }), occupied, REACTION_STEP_CLEARANCE);
      occupied.push(positions[step.id]);
    });

    return {
      positions: positions,
      embedding: embedding,
      displacements: displacements,
      lanes: laneBoxes,
      bands: bands,
      width: Math.max(width, 320),
      height: Math.max(height, 200),
    };
  }

  function nodeLabelText(node, lane) {
    var lines = [];
    if (node.layer === "species") {
      lines.push("▾ " + node.label);
      var bits = lane ? laneBits(lane) : [];
      if (bits.length) lines.push(bits.join(" · "));
      return lines.join("\n");
    }
    lines.push(node.label);
    var meta = [t("next.network.layer." + node.layer)];
    var claim = claimText(node.claim);
    if (claim) meta.push(claim);
    lines.push(meta.join(" · "));
    return lines.join("\n");
  }

  /** Collapsed lanes keep their at-a-glance counts — that is the point of them. */
  function collapsedLabelText(node, lane) {
    if (node.layer !== "species" || !lane) return "";
    var bits = laneBits(lane);
    var lines = ["▸ " + node.label];
    if (bits.length) lines.push(bits.join(" · "));
    return lines.join("\n");
  }

  /** Accessible name: the user name PLUS a read-only identifier, so duplicate
   *  names stay distinguishable in the a11y tree. A name never participates in
   *  identity — the identifier is display-only and the id stays authoritative. */
  function accessibleName(node) {
    if (!node) return "";
    var name = displayName(node);
    var identity = text(node.id);
    if (!identity || identity === name) return name;
    return name + " · " + t("next.network.identity_hint", { id: abbreviated(identity) });
  }

  /** Presentation classes of one element: `is-main` XOR `is-expert`, plus the
   *  one view the element belongs to.
   *  @param {"expert"|"mark"|null} layerOf "expert" = only in the expert layers,
   *    "mark" = main-graph decoration only, null = visible in BOTH views. */
  function presentationClasses(classes, presentation, layerOf) {
    var list = Array.isArray(classes) ? classes : [];
    if (presentation === "expert") list.push("is-expert");
    else list.push("is-main");
    if (layerOf === "expert") list.push("is-expert-only");
    if (layerOf === "mark") list.push("is-main-only");
    return list;
  }

  function cardArtwork(node, lane, theme) {
    var metadata = node.metadata || {};
    var depiction = metadata.depiction || {};
    var svg = depiction.state === "ready" ? safeDepictionSvg(depiction.svg) : null;
    var light = theme === "light";
    var ink = light ? "#182734" : "#e5edf5";
    var muted = light ? "#40586a" : "#afc1d0";
    var surface = light ? "#edf3f8" : "#16222f";
    var conformers = lane.children.filter(function (child) { return child.layer === "conformer"; }).length;
    var jobs = Array.isArray(metadata.task_ids)
      ? Array.from(new Set(metadata.task_ids.filter(function (id) { return typeof id === "string" && id; })))
      : taskJobIds(node, lane.children);
    var left = conformers ? t("next.network.count.conformers", { count: conformers }) : "构象待索引";
    var right = jobs.length ? jobs.length + " 项任务" : "任务待关联";
    var reason = {
      unknown_topology: "拓扑待确认", provider_unavailable: "绘图依赖缺失",
      source_unavailable: "结构来源缺失", drawing_refused: "结构暂无法绘制"
    }[depiction.state] || "二维图待准备";
    var name = displayName(node);
    if (name.length > 17) name = name.slice(0, 16) + "…";
    var drawing = svg
      ? '<image x="8" y="27" width="160" height="82" href="data:image/svg+xml,' + encodeURIComponent(svg) + '"/>'
      : '<text x="88" y="72" text-anchor="middle" fill="#40586a" font-size="12">' + esc(reason) + '</text>';
    var size = 'width="' + CARD_W + '" height="' + CARD_H + '"';
    var artwork = '<svg xmlns="http://www.w3.org/2000/svg" ' + size +
      ' viewBox="0 0 ' + CARD_W + ' ' + CARD_H + '" font-family="sans-serif">' +
      '<rect ' + size + ' rx="8" fill="' + surface + '"/>' +
      '<text x="10" y="18" fill="' + ink + '" font-size="14" font-weight="600">' + esc(name) + '</text>' +
      '<rect x="8" y="27" width="160" height="82" rx="4" fill="#f8fafc"/>' + drawing +
      '<text x="10" y="126" fill="' + muted + '" font-size="11">' + esc(left) + '</text>' +
      '<text x="166" y="126" text-anchor="end" fill="' + muted + '" font-size="11">' + esc(right) + '</text></svg>';
    return "data:image/svg+xml," + encodeURIComponent(artwork);
  }

  /** Cytoscape projection of the layered graph (preset positions, no layout).
   *
   * `options.presentation` ("main" default | "expert") is a PRESENTATION
   * transform only: every node and edge is still emitted, the expert-only ones
   * simply carry `is-expert-only` and are hidden by CSS in the main graph. No
   * record is dropped from the model and the accessible tree keeps them all.
   *
   * Marks are real canvas objects too — the alternative (drawing corners inside
   * a Cytoscape label) would put the status into the name, which is exactly
   * what the main graph must not do.
   */
  function clusterDisplay(grouped, layout, clusters, collapsed, overview) {
    var regions = [], byMember = Object.create(null), routes = Object.create(null);
    (clusters || []).forEach(function (cluster) {
      if (!cluster || !Array.isArray(cluster.members)) return;
      var representative = grouped.byId[cluster.representative];
      if (!representative || representative.layer !== "species" || !layout.positions[representative.id]) return;
      var members = Array.from(new Set(cluster.members)).filter(function (id) {
        return grouped.byId[id] && grouped.byId[id].layer === "species" && layout.positions[id] && !byMember[id];
      });
      if (members.length < 2 || members.indexOf(representative.id) < 0) return;
      var id = "similarity-region:" + representative.id;
      if (grouped.byId[id]) return;
      var region = { id: id, representative: representative, members: members,
        collapsed: collapsed[id] == null ? overview : collapsed[id], internal: 0 };
      members.forEach(function (member) { byMember[member] = region; });
      regions.push(region);
    });
    function regionOf(id) {
      var node = grouped.byId[id];
      return node && byMember[node.parent || id];
    }
    grouped.edges.forEach(function (edge) {
      var left = regionOf(edge.from), right = regionOf(edge.to);
      if (left && left === right) left.internal += 1;
      if (left && left.collapsed || right && right.collapsed) {
        var source = left && left.collapsed ? left.id : edge.from;
        var target = right && right.collapsed ? right.id : edge.to;
        routes[edge.id] = {
          source: source,
          target: target,
          visualId: "cluster-edge:" + JSON.stringify([edge.id, source, target]),
          internal: !!(left && left === right),
        };
      }
    });
    return { regions: regions, byMember: byMember, routes: routes };
  }

  function routeParticipantPorts(edges, points) {
    var sectors = new Map();
    edges.forEach(function (edge) {
      var data = edge.data;
      [["source", "target"], ["target", "source"]].forEach(function (ends) {
        var from = points.get(data[ends[0]]), to = points.get(data[ends[1]]);
        if (!from || !to) return;
        var angle = (Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI + 450) % 360;
        var sector = Math.round(angle / 30) % 12;
        var key = JSON.stringify([data[ends[0]], sector]);
        if (!sectors.has(key)) sectors.set(key, []);
        sectors.get(key).push({ data: data, port: ends[0] + "Port", angle: (angle - sector * 30 + 540) % 360 - 180 });
      });
    });
    sectors.forEach(function (members, key) {
      var center = JSON.parse(key)[1] * 30;
      members.sort(function (a, b) {
        return a.angle - b.angle || (a.data.id < b.data.id ? -1 : a.data.id > b.data.id ? 1 : 0);
      });
      members.forEach(function (member, index) {
        var spread = members.length > 1 ? Math.min(9, 24 / (members.length - 1)) : 0;
        var angle = members.length > 1 ? center + (index - (members.length - 1) / 2) * spread : center + member.angle;
        member.data[member.port] = angle.toFixed(2) + "deg";
      });
    });
  }

  /**
   * Display-only relations: similarity neighbours from the CURRENT analysis
   * report and the sampling order of a scan task's own candidates.
   *
   * Nothing here is invented. A similarity pair needs both member ids in this
   * graph, a finite matrix entry and the report's own threshold. A scan edge
   * needs a candidate whose own content checksum resolves to exactly one
   * structure node — an ambiguous or missing match draws no edge, because a
   * wrong endpoint would read as a chemical link.
   */
  function relationOverlay(grouped, layout, options) {
    options = options || {};
    var rows = [];
    if (!grouped || !layout) return rows;
    var positions = layout.positions || Object.create(null);
    var analysis = options.similarity;
    if (analysis && typeof analysis === "object" &&
        analysis.method === "morgan_tanimoto_butina" &&
        Array.isArray(analysis.object_ids) && Array.isArray(analysis.distance_matrix)) {
      var threshold = analysis.config && analysis.config.distance_threshold;
      if (Number.isFinite(threshold)) {
        var ids = analysis.object_ids;
        for (var left = 0; left < ids.length; left += 1) {
          var leftNode = grouped.byId[ids[left]];
          if (!leftNode || leftNode.layer !== "species" || !positions[leftNode.id]) continue;
          var row = analysis.distance_matrix[left];
          if (!Array.isArray(row)) continue;
          for (var right = left + 1; right < ids.length; right += 1) {
            var rightNode = grouped.byId[ids[right]];
            var distance = row[right];
            if (!rightNode || rightNode.layer !== "species" || !positions[rightNode.id]) continue;
            if (!Number.isFinite(distance) || distance > threshold) continue;
            rows.push({
              id: "similarity:" + leftNode.id + "|" + rightNode.id,
              relation: "similarity",
              from: leftNode.id,
              to: rightNode.id,
              label: numberText(distance, 4),
              proxyNodeId: rightNode.id,
              threshold: threshold,
            });
          }
        }
      }
    }
    var byChecksum = Object.create(null);
    grouped.nodes.forEach(function (node) {
      if (!positions[node.id]) return;
      var checksum = node.structure_checksum || (node.layer === "structure" ? node.id : "");
      if (!checksum) return;
      if (!byChecksum[checksum]) byChecksum[checksum] = [];
      byChecksum[checksum].push(node.id);
    });
    grouped.nodes.forEach(function (node) {
      if (node.layer !== "task_attempt" || !positions[node.id]) return;
      var materials = node.metadata && node.metadata.research_materials &&
        node.metadata.research_materials.materials;
      if (!Array.isArray(materials)) return;
      var candidates = materials.filter(function (item) {
        return item && item.role === "candidate" && Number.isSafeInteger(item.frame_index) &&
          typeof item.sha256 === "string";
      }).sort(function (a, b) { return a.frame_index - b.frame_index; });
      candidates.forEach(function (item, index) {
        var targets = byChecksum[item.sha256] || [];
        if (targets.length !== 1) return;
        rows.push({
          id: "scan:" + node.id + ":" + index,
          relation: "scan_order",
          from: node.id,
          to: targets[0],
          label: t("next.network.scan.step", { index: index + 1 }),
          proxyNodeId: node.id,
          frame_index: item.frame_index,
        });
      });
    });
    return rows;
  }

  /**
   * Parallel edges between the same pair of nodes must not sit on one line:
   * each member of the group gets a deterministic lateral offset, ordered by id
   * so the same model always draws the same picture. A single edge keeps the
   * default curve exactly as before.
   */
  function routeParallelEdges(edges) {
    var groups = new Map();
    (edges || []).forEach(function (edge) {
      var data = edge && edge.data;
      if (!data || data.displayProxy === "true") return;
      if (!data.source || !data.target) return;
      var key = [String(data.source), String(data.target)].sort().join("\u0000");
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(edge);
    });
    groups.forEach(function (members) {
      if (members.length < 2) return;
      members.sort(function (left, right) {
        return left.data.id < right.data.id ? -1 : left.data.id > right.data.id ? 1 : 0;
      });
      var step = Math.min(14, 42 / (members.length - 1));
      members.forEach(function (member, index) {
        var offset = (index - (members.length - 1) / 2) * step * 2;
        if (offset === 0) offset = step;
        member.data.curveStyle = "bezier";
        member.data.controlPointDistance = String(Math.round(offset * 100) / 100);
      });
    });
    return edges;
  }

  /**
   * Label avoidance: an edge whose midpoint falls inside a THIRD node box has
   * its label pushed off the box (the line may still cross it). Only real
   * record nodes count — lanes, bands, regions and marks are containers, and a
   * label inside its own endpoint's box is already handled by the card layout.
   */
  function avoidLabelCollisions(elements) {
    var boxes = [];
    elements.forEach(function (item) {
      var data = item && item.data;
      if (!item || item.group !== "nodes" || !item.position || !data || !data.layer) return;
      if (!Number.isFinite(data.w) || !Number.isFinite(data.h)) return;
      boxes.push({ id: data.id, x: item.position.x, y: item.position.y, w: data.w, h: data.h });
    });
    if (!boxes.length) return elements;
    var points = new Map();
    elements.forEach(function (item) {
      if (item.group === "nodes" && item.position && item.data) points.set(item.data.id, item.position);
    });
    elements.forEach(function (item) {
      var data = item && item.data;
      if (!item || item.group !== "edges" || !data) return;
      var source = points.get(data.source), target = points.get(data.target);
      if (!source || !target) return;
      var midX = (source.x + target.x) / 2, midY = (source.y + target.y) / 2;
      var blocked = boxes.some(function (box) {
        if (box.id === data.source || box.id === data.target) return false;
        return Math.abs(midX - box.x) < box.w / 2 && Math.abs(midY - box.y) < box.h / 2;
      });
      if (blocked) data.labelOffset = "-10";
    });
    return elements;
  }

  function layeredElements(grouped, layout, options) {
    options = options || {};
    var presentation = options.presentation === "expert" ? "expert" : "main";
    var reactions = Array.isArray(options.reactions) ? options.reactions : tsReactions(grouped);
    var junctionTs = Object.create(null);
    reactions.forEach(function (reaction) { if (reaction.junction) junctionTs[reaction.id] = true; });
    var elements = [];
    layout = layout || { positions: Object.create(null), lanes: [], bands: [] };
    var clusters = options.clusterDisplay;
    if (clusters) clusters.regions.forEach(function (region) {
      var points = (region.collapsed ? [region.representative.id] : region.members).map(function (id) {
        return region.collapsed ? layout.positions[id] : layout.positions["lane:" + id] || layout.positions[id];
      });
      var left = Math.min.apply(null, points.map(function (p) { return p.x - p.w / 2; })) - 10;
      var right = Math.max.apply(null, points.map(function (p) { return p.x + p.w / 2; })) + 10;
      var top = Math.min.apply(null, points.map(function (p) { return p.y - p.h / 2; })) - 26;
      var bottom = Math.max.apply(null, points.map(function (p) { return p.y + p.h / 2; })) + 10;
      elements.push({ group: "nodes", classes: "is-similarity-region", selectable: false, grabbable: false,
        data: { id: region.id, kind: "similarity_region", w: right - left, h: bottom - top,
          label: t("next.network.cluster_label", { name: displayName(region.representative), count: region.members.length }) },
        position: { x: (left + right) / 2, y: (top + bottom) / 2 },
      });
    });
    (layout.lanes || []).forEach(function (box) {
      var point = layout.positions["lane:" + box.id];
      elements.push({
        group: "nodes",
        data: { id: "lane:" + box.id, kind: "lane", w: box.w, h: box.h, label: "" },
        classes: presentationClasses(["is-lane"], presentation, "expert"),
        selectable: false,
        position: { x: point.x, y: point.y },
      });
    });
    (layout.bands || []).forEach(function (band) {
      elements.push({
        group: "nodes",
        data: { id: "bandbox:" + band.key, kind: "band", w: band.w, h: band.h, label: "" },
        classes: presentationClasses(["is-band-box"], presentation, "expert"),
        selectable: false,
        position: { x: band.x + band.w / 2, y: band.y + band.h / 2 },
      });
      elements.push({
        group: "nodes",
        data: {
          id: "band:" + band.key,
          kind: "band",
          w: band.w,
          h: BAND_TITLE_H,
          label: t("next.network.band." + band.key),
        },
        classes: presentationClasses(["is-band-title"], presentation, "expert"),
        selectable: false,
        position: { x: band.x + band.w / 2, y: band.y + BAND_TITLE_H / 2 },
      });
    });
    grouped.nodes.forEach(function (node) {
      var point = layout.positions[node.id];
      if (!point) return;
      var lane = node.parent ? grouped.laneById[node.parent]
        : (node.layer === "species" ? grouped.laneById[node.id] : null);
      var reaction = node.layer === "transition_state" ? reactionById(reactions, node.id) : null;
      var card = grouped.schema === UNIFIED_GRAPH_SCHEMA && node.layer === "species" && lane;
      var classes = ["is-" + node.layer, "is-claim-" + node.claim.key];
      if (card) classes.push("is-molecule-card");
      // ACP-NEXT P3 main-graph vocabulary: one fixed circle per molecule, an
      // explicit dashed circle for an unidentified identity, a small glyph for a
      // reaction step, and a TS that is only drawn when the wire attests a real
      // asset. These are class/text facts — none of them sizes an object by a
      // scientific quantity.
      if (node.identity_kind === "unidentified") classes.push("is-unidentified");
      if (node.layer === "reaction_step") classes.push("is-step-glyph");
      // Contract-A graphs (unified v2) can attest a TS asset; the legacy v1 wire
      // carries no such field, so the gate only applies where the evidence model
      // exists. A v1 TS keeps its shipped capsule (never silently dropped).
      if (grouped.schema === UNIFIED_GRAPH_SCHEMA && node.layer === "transition_state") {
        classes.push(tsAssetPresent(node) ? "is-ts-asset" : "is-ts-unverified");
      }
      elements.push({
        group: "nodes",
        data: {
          id: node.id,
          nodeId: node.id,
          w: point.w,
          h: point.h,
          // `label` keeps the expert text in BOTH presentations (the inspector
          // and the tree read it); the main graph swaps to `mainLabel`/`capsuleLabel`
          // through CSS, so switching never rewrites data.
          label: nodeLabelText(node, lane),
          collapsedLabel: collapsedLabelText(node, lane),
          mainLabel: displayName(node),
          cardImage: card ? cardArtwork(node, lane, options.theme) : "",
          ariaLabel: accessibleName(node),
          capsuleLabel: node.layer === "transition_state" ? capsuleLabel(reaction) : "",
          junction: reaction && reaction.junction ? "true" : "",
          layer: node.layer,
          claim: node.claim.key,
        },
        classes: presentationClasses(
          classes,
          presentation,
          EXPERT_ONLY_LAYERS[node.layer] ? "expert" : null
        ),
        position: { x: point.x, y: point.y },
      });

      // One card per task. A card selects the real task node when this graph has
      // it; otherwise it falls back to the structure (never a fabricated task).
      var cards = node.parent ? taskCards(node) : [];
      cards.slice(0, MAX_TASK_CARDS).forEach(function (card, index) {
        var proxy = grouped.byId[card.taskId] ? card.taskId : node.id;
        elements.push({
          group: "nodes",
          data: {
            id: "task-card:" + node.id + ":" + card.taskId,
            kind: "task_card",
            proxyNodeId: proxy,
            taskId: card.taskId,
            roles: card.roles.join(","),
            w: point.w,
            h: TASK_ATTACHMENT_H,
            label: taskCardLabel(card, index + 1),
          },
          classes: "is-task-card is-hidden",
          position: {
            x: point.x,
            y: point.y + point.h / 2 + TASK_ATTACHMENT_GAP +
              index * (TASK_ATTACHMENT_H + TASK_ATTACHMENT_GAP) + TASK_ATTACHMENT_H / 2,
          },
          selectable: false,
          grabbable: false,
        });
      });
      if (cards.length > MAX_TASK_CARDS) {
        elements.push({
          group: "nodes",
          data: {
            id: "task-card:" + node.id + ":more",
            kind: "task_card",
            proxyNodeId: node.id,
            w: point.w,
            h: TASK_ATTACHMENT_H,
            label: t("next.network.task_card.more", { count: cards.length - MAX_TASK_CARDS }),
          },
          classes: "is-task-card is-more is-hidden",
          position: {
            x: point.x,
            y: point.y + point.h / 2 + TASK_ATTACHMENT_GAP +
              MAX_TASK_CARDS * (TASK_ATTACHMENT_H + TASK_ATTACHMENT_GAP) + TASK_ATTACHMENT_H / 2,
          },
          selectable: false,
          grabbable: false,
        });
      }

      if (node.layer !== "species") return;
      // Corner mark (type / charge-spin) and status marker: separate, small,
      // non-selectable canvas objects so the node label stays the plain name.
      var corner = cornerMark(node);
      if (corner) {
        elements.push({
          group: "nodes",
          data: {
            id: "mark:corner:" + node.id, kind: "mark", w: 22, h: 14, label: corner,
            proxyNodeId: node.id, mark: "corner",
          },
          classes: presentationClasses(["is-mark", "is-mark-corner"], presentation, "mark"),
          selectable: false,
          // The main graph draws a 60 px ball, not the 220 px expert card: the
          // mark hugs the ball's top-right quadrant instead of the card corner.
          position: { x: point.x + SPECIES_BALL_D / 2 - 7, y: point.y - SPECIES_BALL_D / 2 + 7 },
        });
      }
      var status = statusMark(node);
      if (status) {
        elements.push({
          group: "nodes",
          data: {
            id: "mark:status:" + node.id, kind: "mark", w: 18, h: 14, label: status,
            proxyNodeId: node.id, mark: "status",
          },
          classes: presentationClasses(["is-mark", "is-mark-status"], presentation, "mark"),
          selectable: false,
          position: { x: point.x + SPECIES_BALL_D / 2 - 7, y: point.y + SPECIES_BALL_D / 2 - 7 },
        });
      }
    });

    // Reaction junctions: one per multi-participant reaction, at the meeting
    // point between the two sides. It never merges two transition states.
    reactions.forEach(function (reaction) {
      if (!reaction.junction) return;
      // The junction is a main-graph decoration of a TS; a v2 TS without an
      // attested asset is not drawn in the main graph, so its junction would be
      // a floating mark. It stays out until the asset exists.
      if (grouped.schema === UNIFIED_GRAPH_SCHEMA && reaction.ts && !tsAssetPresent(reaction.ts)) return;
      var left = midpointOf(centroid(reaction.reactants, layout.positions),
        layout.positions[reaction.id]);
      var right = midpointOf(centroid(reaction.products, layout.positions),
        layout.positions[reaction.id]);
      var point = midpointOf(left, right) || layout.positions[reaction.id];
      if (!point) return;
      elements.push({
        group: "nodes",
        data: {
          id: "junction:" + reaction.id, kind: "junction", w: 104, h: 22,
          label: t("next.network.ts.junction"), note: t("next.network.ts.junction_note"),
          proxyNodeId: reaction.id, mark: "junction",
        },
        classes: presentationClasses(["is-junction-mark"], presentation, "mark"),
        selectable: false,
        position: { x: point.x, y: point.y },
      });
    });

    var routedParticipants = [];
    grouped.edges.forEach(function (edge) {
      var classes = ["is-relation-" + edge.relation];
      // A junction reaction edge carries no binary arrowhead: the stoichometry
      // is expressed by the junction, not by compressing it into one arrow.
      if (junctionTs[edge.from] || junctionTs[edge.to]) classes.push("is-junction");
      elements.push({
        group: "edges",
        data: {
          id: edge.id,
          edgeId: edge.id,
          source: edge.from,
          target: edge.to,
          relation: edge.relation,
          label: edge.relation === "reaction_participant" ? edge.label : t("next.network.relation." + edge.relation),
          direction: edge.direction,
          junction: junctionTs[edge.from] || junctionTs[edge.to] ? "true" : "",
        },
        classes: presentationClasses(
          classes,
          presentation,
          EXPERT_ONLY_RELATIONS[edge.relation] ? "expert" : null
        ),
      });
      var route = clusters && clusters.routes[edge.id];
      var original = elements[elements.length - 1];
      if (route && !route.internal) {
        elements.push({ group: "edges", classes: original.classes + " is-cluster-proxy",
          data: Object.assign({}, original.data, {
            id: route.visualId, source: route.source, target: route.target,
            originalSource: edge.from, originalTarget: edge.to,
          }),
        });
      }
      if (edge.relation === "reaction_participant" && (!route || !route.internal)) {
        routedParticipants.push(elements[elements.length - 1]);
      }
    });
    if (routedParticipants.length) {
      var points = new Map();
      elements.forEach(function (item) {
        if (item.position) points.set(item.data.id, item.position);
      });
      routeParticipantPorts(routedParticipants, points);
    }
    // Display-only relations render after the wire edges so they sit on top, and
    // are explicitly marked: a reader must never mis-take them for chemistry.
    (options.overlay || []).forEach(function (row) {
      if (!row || !layout.positions[row.from] || !layout.positions[row.to]) return;
      elements.push({
        group: "edges",
        data: {
          id: row.id,
          edgeId: row.id,
          source: row.from,
          target: row.to,
          relation: row.relation,
          label: row.label,
          direction: "unspecified",
          displayProxy: "true",
          proxyNodeId: row.proxyNodeId || "",
        },
        classes: presentationClasses(["is-relation-" + row.relation, "is-display-proxy"], presentation, null),
        selectable: false,
        grabbable: false,
      });
    });
    routeParallelEdges(elements.filter(function (item) { return item.group === "edges"; }));
    avoidLabelCollisions(elements);
    return elements;
  }

  /** Undirected adjacency of rendered nodes (focus-neighbourhood lookups). */
  function adjacencyOf(grouped) {
    var map = Object.create(null);
    (grouped.edges || []).forEach(function (edge) {
      (map[edge.from] || (map[edge.from] = [])).push(edge.to);
      (map[edge.to] || (map[edge.to] = [])).push(edge.from);
    });
    return map;
  }

  function matchesQuery(node, query) {
    if (!query) return true;
    var label = node.label || "";
    var id = node.id || "";
    return label.toLowerCase().indexOf(query) !== -1 || id.toLowerCase().indexOf(query) !== -1;
  }

  /**
   * Visibility model for one interaction state (layer chips, relation chips,
   * label text, per-species expansion, focus neighbourhood). Pure and cheap; the
   * canvas turns it into `is-hidden` / `is-dimmed` classes, so filtering and
   * expanding never run a layout.
   */
  function visibleState(grouped, options) {
    options = options || {};
    var layers = options.layers || {};
    var relations = options.relations || {};
    var expanded = options.expanded || {};
    var query = String(options.text || "").trim().toLowerCase();
    var hiddenNodes = Object.create(null);
    var hiddenEdges = Object.create(null);
    var dimNodes = Object.create(null);
    var dimEdges = Object.create(null);

    grouped.nodes.forEach(function (node) {
      if (layers[node.layer] === false) { hiddenNodes[node.id] = true; return; }
      if (node.parent && expanded[node.parent] === false) { hiddenNodes[node.id] = true; return; }
      if (!matchesQuery(node, query)) {
        // A species stays visible when one of its members matches the query, so
        // a hit is never shown without its anchor.
        var lane = node.layer === "species" ? grouped.laneById[node.id] : null;
        var memberHit = false;
        if (lane) {
          for (var i = 0; i < lane.children.length; i += 1) {
            if (matchesQuery(lane.children[i], query)) { memberHit = true; break; }
          }
        }
        if (!memberHit) hiddenNodes[node.id] = true;
      }
    });

    grouped.edges.forEach(function (edge) {
      if (relations[edge.relation] === false) { hiddenEdges[edge.id] = true; return; }
      if (hiddenNodes[edge.from] || hiddenNodes[edge.to]) hiddenEdges[edge.id] = true;
    });
    // Display-only relations obey the same filters as the wire edges.
    (options.overlayEdges || []).forEach(function (edge) {
      if (relations[edge.relation] === false) { hiddenEdges[edge.id] = true; return; }
      if (hiddenNodes[edge.from] || hiddenNodes[edge.to]) hiddenEdges[edge.id] = true;
    });

    if (options.focus && options.focusId) {
      var keep = Object.create(null);
      keep[options.focusId] = true;
      var neighbours = adjacencyOf(grouped);
      (neighbours[options.focusId] || []).forEach(function (id) { keep[id] = true; });
      var focusNode = grouped.byId[options.focusId];
      if (focusNode && focusNode.parent) keep[focusNode.parent] = true;
      var lane = grouped.laneById[options.focusId];
      if (lane) lane.children.forEach(function (child) { keep[child.id] = true; });
      grouped.nodes.forEach(function (node) { if (!keep[node.id]) dimNodes[node.id] = true; });
      grouped.edges.forEach(function (edge) {
        if (hiddenEdges[edge.id]) return;
        if (!keep[edge.from] && !keep[edge.to]) dimEdges[edge.id] = true;
      });
    }

    return {
      hiddenNodes: hiddenNodes,
      hiddenEdges: hiddenEdges,
      dimNodes: dimNodes,
      dimEdges: dimEdges,
      overlayEdges: options.overlayEdges || [],
      visibleCount: grouped.nodes.length - Object.keys(hiddenNodes).length,
    };
  }

  /** Transport failure (no HTTP answer) or an explicit 503 → 未连接, not empty. */
  function isDisconnected(error) {
    if (!error) return false;
    if (error.acpShell && ["E_SCHEMA", "E_SNAPSHOT", "E_CONNECTION_CHANGED"].indexOf(error.acpShell.code) >= 0) return false;
    var status = error.status != null ? Number(error.status)
      : (error.body && error.body.status != null ? Number(error.body.status) : NaN);
    if (status !== status) return true; // NaN: no HTTP response at all
    if (status === 0 || status === 503) return true;
    var code = typeof error.code === "string" ? error.code : "";
    return code === "unavailable" || code === "ECONNREFUSED" || code === "ENOTFOUND";
  }

  /* ── mini network cache: the single publisher (plan §13.16.7) ─────────
   *
   * The Validation surface draws a 260×180 first-order neighbourhood of the
   * focused object from data that is ALREADY on screen here. It must never
   * issue a second project-network request and never run a second layout.
   *
   * `window.ACPNetworkCache` is published exactly like `window.ACPViewerSlot`
   * (molecule-viewer) and `window.ACPGeometryStore`: this module is the only
   * WRITER, a consumer only calls `peek`. Consequences that are part of the
   * contract:
   *   - `peek` is SYNCHRONOUS and cache-only. No transport call, no promise, no
   *     retry lives on that path: a miss is a miss;
   *   - the entry is scoped to ONE project. A `peek` for another project is a
   *     miss even when a clear point was somehow skipped, so project A's graph
   *     can never be served to project B;
   *   - `version` only moves when the payload really changes (the same payload
   *     re-rendered keeps its version); `updatedAt` is informational only and
   *     is never read to make a decision;
   *   - `clear(reason)` drops the entry on a project switch, on unmount and on
   *     an error where the graph is unknown.
   */
  var CACHE_ID_MAX = 160;
  var CACHE_LABEL_MAX = 120;
  var CACHE_KIND_MAX = 40;
  // Defensive bound. A project graph is read page by page (LIMIT per page), so
  // the cache never has to hold more than this; a runaway payload is truncated
  // rather than kept whole.
  var CACHE_MAX_NODES = 1024;
  var CACHE_MAX_EDGES = 2048;

  function cacheText(value, max) {
    if (value == null) return "";
    var out = String(value);
    return out.length > max ? out.slice(0, max) : out;
  }

  /** `focus` may be `{kind, id}`, a bare id, or nothing. Always normalized. */
  function cacheFocus(focus) {
    if (focus == null) return null;
    if (typeof focus === "object" && !Array.isArray(focus)) {
      var id = focus.id == null ? "" : String(focus.id);
      if (!id) return null;
      return { kind: cacheText(focus.kind, CACHE_KIND_MAX), id: cacheText(id, CACHE_ID_MAX) };
    }
    var raw = String(focus);
    return raw ? { kind: "", id: cacheText(raw, CACHE_ID_MAX) } : null;
  }

  function cacheNodeEntry(raw) {
    if (!raw || typeof raw !== "object") return null;
    var id = cacheText(raw.id, CACHE_ID_MAX).trim();
    if (!id) return null;
    return { id: id, label: cacheText(raw.label, CACHE_LABEL_MAX), kind: cacheText(raw.kind, CACHE_KIND_MAX) };
  }

  function cacheEdgeEntry(raw, ids) {
    if (!raw || typeof raw !== "object") return null;
    var source = cacheText(raw.source, CACHE_ID_MAX).trim();
    var target = cacheText(raw.target, CACHE_ID_MAX).trim();
    if (!source || !target || source === target) return null;
    if (ids && (!ids[source] || !ids[target])) return null;
    return { source: source, target: target, label: cacheText(raw.label, CACHE_LABEL_MAX) };
  }

  /**
   * The published object. One instance per page: the module owns it, the
   * Validation mini map only reads it.
   */
  function createNetworkCache() {
    var entry = null;
    var version = 0;
    var signature = "";
    var reads = 0;
    var misses = 0;
    var puts = 0;
    var clears = 0;
    var lastClear = "";

    function projectScope(value) {
      return value == null ? "" : String(value);
    }
    function stamp() {
      try { return new Date().toISOString(); } catch (error) { return ""; }
    }
    function copyNodes(list) {
      return list.map(function (node) { return { id: node.id, label: node.label, kind: node.kind }; });
    }
    function copyEdges(list) {
      return list.map(function (edge) { return { source: edge.source, target: edge.target, label: edge.label }; });
    }
    function stats() {
      return {
        reads: reads,
        misses: misses,
        puts: puts,
        clears: clears,
        version: version,
        projectId: entry ? entry.projectId : null,
        nodes: entry ? entry.nodes.length : 0,
        edges: entry ? entry.edges.length : 0,
        lastClear: lastClear,
      };
    }

    return {
      /**
       * Cache-only read. NEVER issues a request: when the entry is missing, the
       * project does not match, or no project was named, the answer is `null`.
       */
      peek: function (query) {
        query = query || {};
        var projectId = projectScope(query.projectId);
        if (!entry || !projectId || entry.projectId !== projectId) {
          misses += 1;
          return null;
        }
        reads += 1;
        return {
          projectId: entry.projectId,
          version: entry.version,
          updatedAt: entry.updatedAt,
          // The query is echoed back so a caller can confirm which focus the
          // neighbourhood it draws belongs to.
          focus: cacheFocus(query.focus),
          nodes: copyNodes(entry.nodes),
          edges: copyEdges(entry.edges),
        };
      },
      /**
       * Store the last successfully rendered graph payload. An empty graph IS a
       * rendered answer (the surface states "no objects"), so it is stored too;
       * a payload with no project scope is not stored at all.
       */
      put: function (payload) {
        payload = payload || {};
        var projectId = projectScope(payload.projectId);
        if (!projectId) return null;
        var ids = Object.create(null);
        var nodes = [];
        (Array.isArray(payload.nodes) ? payload.nodes : []).forEach(function (raw) {
          if (nodes.length >= CACHE_MAX_NODES) return;
          var node = cacheNodeEntry(raw);
          if (!node || ids[node.id]) return;
          ids[node.id] = true;
          nodes.push(node);
        });
        var edges = [];
        (Array.isArray(payload.edges) ? payload.edges : []).forEach(function (raw) {
          if (edges.length >= CACHE_MAX_EDGES) return;
          var edge = cacheEdgeEntry(raw, ids);
          if (edge) edges.push(edge);
        });
        var next = JSON.stringify({ projectId: projectId, nodes: nodes, edges: edges });
        if (next !== signature) {
          version += 1;
          signature = next;
        }
        entry = {
          projectId: projectId,
          version: version,
          updatedAt: stamp(),
          nodes: nodes,
          edges: edges,
        };
        puts += 1;
        return { projectId: projectId, version: version };
      },
      /** Drop the entry. Reasons are diagnostic only — never a decision input. */
      clear: function (reason) {
        entry = null;
        signature = "";
        clears += 1;
        lastClear = reason == null ? "" : String(reason);
        return stats();
      },
      stats: stats,
    };
  }

  var networkCache = createNetworkCache();
  // Published like `window.ACPViewerSlot`: one writer, read-only consumers.
  window.ACPNetworkCache = networkCache;

  /** The cached shape of a rendered graph.v1 model (display fields only). */
  function cacheNodesFromMapped(nodes) {
    return (Array.isArray(nodes) ? nodes : []).map(function (node) {
      return { id: node.id, label: node.label, kind: node.layer };
    });
  }
  function cacheEdgesFromMapped(edges) {
    return (Array.isArray(edges) ? edges : []).map(function (edge) {
      return { source: edge.from, target: edge.to, label: edge.label || edge.relation };
    });
  }
  /** The cached shape of a rendered legacy B0/B1 projection. */
  function cacheNodesFromLegacy(nodes) {
    return (Array.isArray(nodes) ? nodes : []).map(function (node) {
      return { id: node.node_id, label: node.label, kind: node.role || node.identity_kind };
    });
  }
  function cacheEdgesFromLegacy(edges) {
    return (Array.isArray(edges) ? edges : []).map(function (edge) {
      return { source: edge.source_state_id, target: edge.sink_state_id, label: edge.relation };
    });
  }

  /* ── module ────────────────────────────────────────────────────────── */

  function createReactionNetwork(deps) {
    deps = deps || {};
    var doc = deps.doc || (typeof document !== "undefined" ? document : null);
    var requestFn = deps.request || (typeof window !== "undefined" && window.ACPClient && window.ACPClient.transport
      ? function (path, opts) { return window.ACPClient.transport.request(path, opts); }
      : null);
    var context = deps.context || null;
    // Optional adapter seam: same wire payload as the HTTP read.
    var networkSource = deps.networkSource || null;
    // Optional layered-graph reader ({fetchGraph}) — the client query module is
    // picked up from window.ACPClient when no adapter is injected.
    var graphSource = deps.graphSource || null;
    var commandsApi = deps.commands || null;
    var projectFiles = deps.projectFiles || (window.ACPClient && window.ACPClient.projectFiles);
    var artifactReader = deps.artifactReader || (window.ACPClient && window.ACPClient.eventInvalidation);
    var cytoscapeFn = deps.cytoscape || (typeof window !== "undefined" ? window.cytoscape : null);
    var cytoscapeElkExtension = deps.cytoscapeElk || (typeof window !== "undefined" ? window.cytoscapeElk : null);
    // Optional read-only depiction cache. `peek({digest, version, theme})` must
    // be synchronous and side-effect free: a miss renders 二维结构暂不可用. There
    // is no prepare/QC/scan call anywhere in the hover path.
    var depictionSource = deps.depictionSource || null;

    var state = {
      generation: 0,
      mounted: false,
      disposed: false,
      suspended: false,
      host: null,
      hostEl: null,
      projectId: "",
      projectName: "",
      taskRef: null,
      studyId: "",
      network: null,
      identityKind: "",
      counts: { identified: null, unidentified: null },
      sourceKind: "",
      // "legacy" (B0/B1 structure-version network) or "graph_v1" (layered graph)
      schema: "",
      graphWire: null,
      graph: null,
      graphLayout: null,
      chemicalSpace: null,
      systemsSummary: null,
      clusterModel: null,
      clusterRenderer: null,
      colorMetric: "cluster",
      noGlowMode: false,
      selectedCluster: null,
      selectedConnection: null,
      similarityClusters: [],
      similarityAnalyzed: false,
      spaceAnalysis: null,
      spaceLayoutDigest: "",
      clusterOverview: false,
      clusterFolded: Object.create(null),
      clusterDisplay: null,
      // One reaction per transition state (pure projection of the same edges).
      reactions: [],
      expanded: Object.create(null),
      filters: freshFilters(),
      focusMode: false,
      view: "graph",
      // UI-03: "main" (default minimal graph) | "expert" (all layers restored).
      presentation: "main",
      // "focus_only" (UI-03 default) | "legacy" (pre-UI-03 click semantics).
      clickCompat: DEFAULT_CLICK_COMPAT,
      // Frozen geometry: id → {x, y, w, h}. A data update only adds entries, so
      // a patch never moves an object the user is already looking at.
      positions: Object.create(null),
      // Hover preview bookkeeping. Nothing here can reach the request path.
      hover: {
        nodeId: "", timer: null, token: 0, visible: false, generation: 0, projectId: "",
        // Pinning (clock/touch/keyboard equivalent entry): a pinned card ignores
        // mouseout and is closed only by Esc, the close control or a background
        // tap. `hideTimer` is the grace period that lets the pointer move from
        // the object into the card without the card vanishing.
        pinned: false, hideTimer: null,
      },
      // Conformer mini window: { nodeId, conformer } of the row the user opened.
      conformer: null,
      depictionCache: Object.create(null),
      depictionCacheOrder: [],
      // Restored by resume(): centre / zoom / filters / expansion / focus.
      viewSnapshot: null,
      // Depiction cache key part (host theme). The cache is keyed by structure
      // digest + depiction version + theme, so a theme switch cannot reuse a
      // plate rendered for the other background.
      theme: deps.theme || (doc && doc.documentElement && doc.documentElement.getAttribute("data-theme") === "light"
        ? "light" : "dark"),
      // Explanation shown when the focused object left the graph.
      focusLost: null,
      legendCollapsed: true,
      truncationDismissed: false,
      loadingMore: false,
      notice: "",
      widthBucket: "wide",
      listRows: [],
      listCursor: 0,
      meta: null,
      lastQuery: null,
      selectedNodeId: null,
      selectedEdgeIndex: null,
      // graph_v1 selection: { kind: "node"|"edge"|"", id }
      selected: { kind: "", id: "" },
      ui: {},
      token: 0,
      cy: null,
      layout: null,
      layoutToken: 0,
      renderer: "svg",
      resizeObserver: null,
    };
    // UI-03 click compatibility. `deps.clickCompat` switches the graph_v1 click
    // semantics; the B0/B1 + legacy renderers always keep their shipped
    // behaviour (that renderer IS the compatibility surface).
    if (deps.clickCompat && CLICK_COMPAT_MODES[deps.clickCompat]) state.clickCompat = deps.clickCompat;
    var cleanup = [];
    var localExpanded = Object.create(null);
    var navigation = deps.navigation || (window.ACPShell && window.ACPShell.researchNavigation);
    if (navigation && typeof navigation.registerDirtyProvider === "function") {
      cleanup.push(navigation.registerDirtyProvider({
        id: MODULE_ID + ":reaction-editor",
        dirty: function () { return !!state.reactionEditor; },
        decide: function () { return "cancel"; },
      }));
    }

    function on(node, type, handler) {
      if (!node || typeof node.addEventListener !== "function") return;
      node.addEventListener(type, handler);
      cleanup.push(function () {
        if (typeof node.removeEventListener === "function") node.removeEventListener(type, handler);
      });
    }

    function buildDom() {
      var root = el(doc, "div", "acp-net");
      root.setAttribute("data-acp-module-state", "empty");
      root.setAttribute("data-module", MODULE_ID);
      root.setAttribute("data-net-width", state.widthBucket);

      var head = el(doc, "header", "acp-net-head");
      var sub = el(doc, "p", "acp-net-sub", "");
      head.appendChild(sub);
      head.hidden = true;
      root.appendChild(head);

      // Identity honesty banner: driven by `identity_kind`, never by guesswork.
      var source = el(doc, "p", "acp-net-source", "");
      source.hidden = true;
      root.appendChild(source);
      var discoveryStatus = el(doc, "p", "acp-net-source acp-net-discovery", "");
      discoveryStatus.hidden = true;
      discoveryStatus.setAttribute("role", "status");
      root.appendChild(discoveryStatus);

      // Partial-result affordance (truncated payload) — dismissible, loadable.
      var partial = el(doc, "div", "acp-net-partial");
      partial.hidden = true;
      root.appendChild(partial);

      var stateNode = el(doc, "p", "acp-net-state", t("next.network.empty"));
      stateNode.setAttribute("aria-live", "polite");
      root.appendChild(stateNode);

      // Loading is a skeleton, not a spinner on a blank canvas.
      var skeleton = el(doc, "div", "acp-net-skeleton");
      skeleton.setAttribute("aria-hidden", "true");
      skeleton.hidden = true;
      for (var index = 0; index < 4; index += 1) {
        skeleton.appendChild(el(doc, "div", "acp-net-skeleton-row"));
      }
      root.appendChild(skeleton);

      // Empty state offers the next action instead of a dead canvas. Placed AFTER
      // the state node so the retry control stays the first button in the panel.
      var emptyActions = el(doc, "div", "acp-net-empty-actions");
      emptyActions.hidden = true;
      root.appendChild(emptyActions);

      var controls = el(doc, "div", "acp-net-controls");
      controls.hidden = true;
      root.appendChild(controls);

      var body = el(doc, "div", "acp-net-body");

      var viewport = el(doc, "div", "acp-net-viewport");
      viewport.hidden = true;
      viewport.setAttribute("data-acp-net-view", "graph");
      var tools = el(doc, "div", "acp-net-tools");
      tools.setAttribute("role", "toolbar");
      tools.setAttribute("aria-label", t("next.network.title"));

      function tool(action, labelKey, textValue, icon) {
        var button = el(doc, "button", "acp-net-tool" + (icon ? " acp-net-tool--icon" : ""), textValue);
        button.type = "button";
        button.setAttribute("data-net-action", action);
        button.setAttribute("aria-label", t(labelKey));
        button.setAttribute("title", t(labelKey));
        tools.appendChild(button);
        return button;
      }

      var zoomOut = tool("zoom-out", "next.network.zoom_out", "−", true);
      var zoomIn = tool("zoom-in", "next.network.zoom_in", "+", true);
      var fit = tool("fit", "next.network.fit_view", t("next.network.fit_view"), false);
      var exportNetwork = tool("export", "next.network.title", "导出网络数据", false);
      exportNetwork.setAttribute("aria-label", "导出网络数据");
      exportNetwork.setAttribute("title", "导出当前已加载网络数据");
      on(exportNetwork, "click", function () { exportSelection(null); });
      var relayout = tool("relayout", "next.network.relayout", t("next.network.relayout"), false);
      body.appendChild(tools);

      var canvas = el(doc, "div", "acp-net-canvas");
      canvas.setAttribute("role", "application");
      canvas.setAttribute("aria-label", t("next.network.aria.graph"));
      // Focusable: Esc must be able to hand focus back to the graph, and every
      // control has to be reachable by keyboard.
      canvas.setAttribute("tabindex", "0");
      viewport.appendChild(canvas);

      // Hover preview. Fixed 240 px wide, 216×136 light plate for the 2D
      // depiction; it is a read-only snapshot of already-prepared data.
      var hover = el(doc, "div", "acp-net-hover");
      hover.hidden = true;
      hover.setAttribute("data-net-hover", "empty");
      hover.setAttribute("role", "region");
      viewport.appendChild(hover);

      // Conformer mini window (opened from a key-conformer row). It is a READ-ONLY
      // detail surface: no canvas, no WebGL, no XYZ read. "在 3D VIEW 中打开"
      // navigates the one shared viewer through commands.openStructure.
      var conformer = el(doc, "section", "acp-net-conformer");
      conformer.hidden = true;
      conformer.setAttribute("role", "dialog");
      conformer.setAttribute("aria-label", t("next.network.conformer.title_short"));
      conformer.setAttribute("data-net-conformer", "empty");
      viewport.appendChild(conformer);

      // Equivalent accessible view of the same data (keyboard traversal).
      var list = el(doc, "div", "acp-net-list");
      list.hidden = true;
      list.setAttribute("aria-label", t("next.network.aria.list"));

      body.appendChild(viewport);
      body.appendChild(list);
      root.appendChild(body);

      // Inspector: docked on wide layouts, a drawer below 850px (CSS).
      var detail = el(doc, "aside", "acp-net-detail acp-net-inspector");
      detail.hidden = true;
      detail.setAttribute("aria-label", t("next.network.inspector"));
      body.appendChild(detail);

      var hint = el(doc, "p", "acp-net-hint", t("next.network.hint"));
      hint.hidden = true;
      root.appendChild(hint);

      var live = el(doc, "p", "acp-net-live", "");
      live.setAttribute("role", "status");
      live.setAttribute("aria-live", "polite");
      live.setAttribute("aria-atomic", "true");
      root.appendChild(live);

      state.host.replaceChildren(root);
      state.ui = {
        root: root, head: head, sub: sub, source: source, discovery: discoveryStatus, partial: partial,
        viewport: viewport, tools: tools, canvas: canvas, stateNode: stateNode,
        skeleton: skeleton, emptyActions: emptyActions, controls: controls,
        body: body, list: list, detail: detail, hint: hint, live: live, hover: hover,
        conformer: conformer,
        zoomOut: zoomOut, zoomIn: zoomIn, fit: fit, relayout: relayout, exportNetwork: exportNetwork,
      };
      on(canvas, "click", onCanvasClick);
      on(canvas, "keydown", onCanvasKeydown);
      // Leaving the canvas does not hide the card at once: the pointer has to be
      // able to travel into the card itself (the grace timer is cancelled by the
      // card's mouseenter).
      on(canvas, "mouseleave", function () { scheduleHoverHide(); });
      on(hover, "mouseenter", keepHover);
      on(hover, "focusin", keepHover);
      on(hover, "mouseleave", function () { cancelHover(); });
      on(conformer, "mouseenter", keepHover);
      on(zoomOut, "click", function () { zoomGraph(1 / 1.25); });
      on(zoomIn, "click", function () { zoomGraph(1.25); });
      on(fit, "click", function () { fitGraph(); });
      on(relayout, "click", function () {
        // Explicit re-layout: the ONLY path that recomputes geometry.
        if (state.schema === "graph_v1") { recomputeLayout(); return; }
        runGraphLayout();
      });
      on(list, "keydown", onListKeydown);
      // Esc closes the hover preview and returns focus (document level so the
      // pointer can be anywhere over the canvas).
      if (doc && typeof doc.addEventListener === "function") {
        var escapeHandler = function (event) {
          if (!event || state.disposed) return;
          var key = event.key;
          var activeTag = doc.activeElement && doc.activeElement.tagName ? String(doc.activeElement.tagName).toLowerCase() : "";
          var typing = activeTag === "input" || activeTag === "textarea" || activeTag === "select";
          if (!typing && state.clusterRenderer && state.view !== "list") {
            if (key === "f" || key === "F") {
              if (typeof event.preventDefault === "function") event.preventDefault();
              state.clusterRenderer.fitToProject(true);
              return;
            }
            if (key === " ") {
              var selId = state.clusterRenderer.viewport.selectedViewId;
              if (selId) {
                if (typeof event.preventDefault === "function") event.preventDefault();
                state.clusterRenderer.focusCluster(selId, true);
                return;
              }
            }
          }
          if (key !== "Escape") return;
          // One surface at a time: Esc closes the conformer window first, then
          // the (possibly pinned) hover card, and only then clears selection / restores focus.
          if (state.conformer) {
            if (typeof event.preventDefault === "function") event.preventDefault();
            closeConformerWindow({ restoreFocus: true });
            return;
          }
          if (state.hover.visible) {
            if (typeof event.preventDefault === "function") event.preventDefault();
            cancelHover({ restoreFocus: true, force: true });
            announce(t("next.network.aria.hover_closed"));
            return;
          }
          if (state.selected && state.selected.kind) {
            clearSelection();
          }
        };
        doc.addEventListener("keydown", escapeHandler);
        cleanup.push(function () { doc.removeEventListener("keydown", escapeHandler); });
        var themeHandler = function (event) {
          if (state.disposed) return;
          var nextTheme = (event && event.detail && event.detail.theme) ||
            (doc.documentElement && doc.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark");
          state.theme = nextTheme === "light" ? "light" : "dark";
          if (state.clusterRenderer) state.clusterRenderer.setTheme(state.theme);
        };
        doc.addEventListener("acp:themechange", themeHandler);
        cleanup.push(function () { doc.removeEventListener("acp:themechange", themeHandler); });
      }
      buildControls();
    }

    /** Transient-DOM listener: the node is replaced on the next render, so it is
     *  deliberately NOT registered for teardown (no unbounded cleanup growth). */
    function bindOnce(node, type, handler) {
      if (!node || typeof node.addEventListener !== "function") return;
      node.addEventListener(type, handler);
    }

    function controlButton(action, labelKey, textValue) {
      var button = el(doc, "button", "acp-net-control", textValue);
      button.type = "button";
      button.setAttribute("data-net-action", action);
      button.setAttribute("aria-label", t(labelKey));
      button.setAttribute("title", t(labelKey));
      return button;
    }

    /**
     * Summary + filters + legend. Rebuilt on a language change (cheap) so every
     * visible string goes through the shell dictionary. The legend is a
     * persistent key, not a hover tooltip: the four relations and the five claim
     * states are named in text, never encoded by colour alone.
     */
    function updateCapabilities() {
      state.capabilityControls.forEach(function (control) {
        var cap = state.discovery && state.discovery.capabilities && state.discovery.capabilities[control.key];
        var alternative = control.alternative && state.discovery && state.discovery.capabilities &&
          state.discovery.capabilities[control.alternative.key];
        var available = !!((control.hostAvailable && cap && cap.available === true) ||
          (control.alternative && control.alternative.hostAvailable && alternative && alternative.available === true));
        var hostAvailable = control.hostAvailable || (control.alternative && control.alternative.hostAvailable);
        var reason = t(!hostAvailable ? "next.network.capability.host" : cap && cap.available === false ? "next.network.capability.missing" : "next.network.capability.unknown");
        control.button.disabled = !available;
        control.button.title = available ? "" : reason;
        control.button.setAttribute("aria-disabled", String(!available));
        control.reason.hidden = available;
        control.reason.textContent = available ? "" : control.button.textContent + "：" + reason;
      });
    }

    function buildControls() {
      state.capabilityControls = [];
      var ui = state.ui;
      if (!ui.controls) return;
      ui.controls.replaceChildren();

      var summary = el(doc, "div", "acp-net-summary");
      var counts = el(doc, "p", "acp-net-counts", "");
      summary.appendChild(counts);
      var dropped = el(doc, "p", "acp-net-dropped", "");
      dropped.hidden = true;
      summary.appendChild(dropped);
      ui.controls.appendChild(summary);

      var toolbar = el(doc, "div", "acp-net-compact-toolbar");
      var disclosures = [];
      function disclosure(label, content) {
        var details = el(doc, "details", "acp-net-disclosure");
        var trigger = el(doc, "summary", "acp-net-control", label);
        details.appendChild(trigger);
        content.className += " acp-net-disclosure-panel";
        details.appendChild(content);
        disclosures.push(details);
        on(details, "toggle", function () {
          if (details.open) disclosures.forEach(function (other) {
            if (other !== details) other.open = false;
          });
        });
        on(details, "keydown", function (event) {
          if (event.key === "Escape" && details.open) {
            details.open = false;
            event.stopPropagation();
            trigger.focus();
          }
        });
        return details;
      }

      var toggles = el(doc, "div", "acp-net-toggles");
      var viewToggle = controlButton("view", "next.network.view.list", t("next.network.view.list"));
      viewToggle.setAttribute("aria-pressed", state.view === "list" ? "true" : "false");
      // Expert control: restores the full layering (presentation transform only).
      var presentationToggle = controlButton("presentation",
        state.presentation === "main" ? "next.network.presentation.more" : "next.network.presentation.fewer",
        state.presentation === "main"
          ? t("next.network.presentation.more") : t("next.network.presentation.fewer"));
      presentationToggle.setAttribute("aria-pressed", state.presentation === "expert" ? "true" : "false");
      presentationToggle.setAttribute("data-net-presentation", state.presentation);
      var focusToggle = controlButton("focus", "next.network.focus.on", t("next.network.focus.on"));
      focusToggle.setAttribute("aria-pressed", state.focusMode ? "true" : "false");
      var expandAll = controlButton("expand-all", "next.network.expand_all", t("next.network.expand_all"));
      var collapseAll = controlButton("collapse-all", "next.network.collapse_all", t("next.network.collapse_all"));
      var legendToggle = controlButton("legend", "next.network.legend.show", t("next.network.legend"));
      legendToggle.setAttribute("aria-expanded", state.legendCollapsed ? "false" : "true");
      [viewToggle, presentationToggle, focusToggle, expandAll, collapseAll, legendToggle].forEach(function (button) {
        toggles.appendChild(button);
      });

      var analysisSource = graphSourceRef();
      function gateCapability(button, key, method, alternative) {
        var reason = el(doc, "span", "acp-net-capability-reason", "");
        toggles.appendChild(reason);
        state.capabilityControls.push({ button: button, key: key, reason: reason,
          hostAvailable: typeof analysisSource[method] === "function", alternative: alternative });
        updateCapabilities();
      }
      if (analysisSource) {
        var declare = el(doc, "button", "acp-net-control", t("next.network.declare"));
        declare.type = "button";
        toggles.appendChild(declare);
        gateCapability(declare, "reaction_declaration", "declareReaction");
        on(declare, "click", function () {
          if (declare.disabled) return;
          if (!state.graph || state.reactionEditor) return;
          var project = state.projectId;
          var editor = el(doc, "section", "acp-net-reaction-editor");
          state.reactionEditor = editor;
          editor.appendChild(el(doc, "p", "", t("next.network.declare_hint")));
          var nameLabel = el(doc, "label", "", t("next.network.declare_name"));
          var name = el(doc, "input", "acp-net-search");
          name.type = "text";
          name.maxLength = 200;
          nameLabel.appendChild(name);
          editor.appendChild(nameLabel);
          var choices = [];
          state.graph.lanes.forEach(function (lane) {
            var row = el(doc, "label", "acp-net-reaction-participant", displayName(lane.node));
            var role = el(doc, "select", "acp-net-control");
            ["", "reactant", "product", "catalyst", "solvent", "spectator"].forEach(function (value) {
              var option = el(doc, "option", "", value ? t("next.network.role." + value) : "—");
              option.value = value;
              role.appendChild(option);
            });
            var amount = el(doc, "input", "acp-net-control");
            amount.type = "number"; amount.min = "1"; amount.max = "1000"; amount.value = "1";
            amount.setAttribute("aria-label", displayName(lane.node) + " stoichiometry");
            row.appendChild(role); row.appendChild(amount); editor.appendChild(row);
            choices.push({ node: lane.node, role: role, amount: amount });
          });
          var save = el(doc, "button", "acp-net-control", t("next.network.declare_save"));
          var cancel = el(doc, "button", "acp-net-control", t("next.network.declare_cancel"));
          save.type = cancel.type = "button";
          var message = el(doc, "p", "acp-net-state");
          message.setAttribute("role", "status");
          editor.appendChild(save); editor.appendChild(cancel); editor.appendChild(message);
          ui.controls.appendChild(editor);
          var key = "";
          on(cancel, "click", function () {
            if (save.disabled) return;
            editor.parentNode.removeChild(editor); state.reactionEditor = null;
          });
          on(save, "click", function () {
            if (save.disabled || state.projectId !== project) return;
            if (!String(name.value || "").trim()) { message.textContent = t("next.network.declare_error"); return; }
            var participants = choices.filter(function (c) { return !!c.role.value; }).map(function (c) {
              return { species_ref: c.node.id, role: c.role.value, stoichiometry: Number(c.amount.value),
                charge: c.node.metadata.charge == null ? { unknown_reason: "not_specified" } : c.node.metadata.charge };
            });
            save.disabled = true;
            if (!key) key = "reaction-" + String(Date.now()) + "-" + String(Math.random()).slice(2);
            Promise.resolve(analysisSource.declareReaction({ project_id: project, label: name.value,
              source: "manual", idempotency_key: key,
              reaction_ir: { schema_version: 1, participants: participants } })).then(function () {
                if (state.disposed || state.projectId !== project) return;
                state.reactionEditor = null;
                if (editor.parentNode) editor.parentNode.removeChild(editor);
                loadProject(project, {});
              }).catch(function (error) {
                if (error && error.status === 422) key = "";
                if (!state.disposed && state.projectId === project) {
                  message.textContent = t("next.network.declare_error") + (error ? " · " + describeError(error) : "");
                }
              }).then(function () { save.disabled = false; });
          });
        });
      }
      if (analysisSource) {
        var analyze = el(doc, "button", "acp-net-control", t("next.network.analyze"));
        analyze.type = "button";
        toggles.appendChild(analyze);
        gateCapability(analyze, "similarity_preview", "analyze", {
          key: "space_analysis_publish", hostAvailable: typeof analysisSource.saveSpaceAnalysis === "function",
        });
        function applySpaceLayout(result, digest, savedView) {
            if (!state.graph || result.schema !== "acp3.chemistry.space.v1") return;
            var layout = layoutLayered(state.graph, { reference: result.reference_positions || {} });
            if (savedView) {
              state.graphLayout.embedding = layout.embedding;
              Object.keys(layout.embedding).forEach(function (id) {
                var point = state.positions[id], anchor = layout.embedding[id];
                state.graphLayout.displacements[id] = {
                  x: point.x - anchor[0] * SPACE_LAYOUT_SCALE, y: point.y - anchor[1] * SPACE_LAYOUT_SCALE,
                };
              });
            } else {
              state.graphLayout = layout;
              state.positions = layout.positions;
            }
            state.similarityClusters = result.clusters;
            state.similarityAnalyzed = true;
            state.spaceAnalysis = result;
            state.spaceLayoutDigest = digest || "";
            state.clusterOverview = !!(savedView && savedView.clusterOverview);
            state.clusterFolded = savedView ? savedView.clusterFolded : Object.create(null);
            renderLayeredGraph({ full: !savedView });
            analyze.textContent = t("next.network.analysis_done", { groups: result.clusters.length, excluded: result.excluded.length });
        }
        function capability(key) {
          return !!(state.discovery && state.discovery.capabilities && state.discovery.capabilities[key] &&
            state.discovery.capabilities[key].available === true);
        }
        var status = el(doc, "p", "acp-net-inspector-note", "");
        status.setAttribute("role", "status");
        var reportPanel = el(doc, "div", "acp-net-inspector-note", "");
        var clusterPanel = el(doc, "div", "acp-net-inspector-note", "");
        var digestInput = null;
        var analysisPending = null;
        function rememberDigest(digest) {
          if (digestInput) digestInput.value = digest;
          var key = spaceStorageKey();
          try { if (key) window.localStorage.setItem(key, digest); } catch (error) { /* optional */ }
        }
        function presentReport(saved, label) {
          var analysis = saved.report.analysis;
          rememberDigest(saved.artifact_ref.digest);
          status.textContent = t(label);
          reportPanel.replaceChildren();
          detailRow(reportPanel, t("next.network.space_digest"), saved.artifact_ref.digest);
          if (saved.reasons && saved.reasons.length) {
            reportPanel.appendChild(el(doc, "p", "acp-net-inspector-note", saved.reasons.join(" · ")));
          }
          if (analysis.object_ids.length < 2) return;
          function selector(label) {
            var select = el(doc, "select", "acp-net-control");
            select.setAttribute("aria-label", t(label));
            analysis.object_ids.forEach(function (id, index) {
              var node = state.graph && state.graph.byId[id];
              var option = el(doc, "option", "", node ? displayName(node) : id);
              option.value = String(index);
              select.appendChild(option);
            });
            reportPanel.appendChild(select);
            return select;
          }
          var left = selector("next.network.space_first"), right = selector("next.network.space_second");
          left.value = "0";
          right.value = "1";
          var value = el(doc, "output", "acp-net-inspector-note", "");
          value.setAttribute("aria-live", "polite");
          reportPanel.appendChild(value);
          function distance() {
            value.textContent = t("next.network.space_distance") + " · " +
              numberText(analysis.distance_matrix[Number(left.value)][Number(right.value)], 4);
          }
          bindOnce(left, "change", distance);
          bindOnce(right, "change", distance);
          distance();
        }
        on(analyze, "click", function () {
          if (analyze.disabled || analysisPending === state.graph || !state.graph) return;
          var project = state.projectId, originalGraph = state.graph;
          var save = capability("space_analysis_publish") && typeof analysisSource.saveSpaceAnalysis === "function";
          analyze.disabled = true;
          analysisPending = originalGraph;
          status.textContent = t("next.network.space_loading");
          Promise.resolve((save ? analysisSource.saveSpaceAnalysis : analysisSource.analyze)({ projectId: project })).then(function (result) {
            if (state.disposed || state.projectId !== project || state.graph !== originalGraph || !state.graph) return;
            if (save) {
              presentReport(result, "next.network.space_saved");
              applySpaceLayout(result.report.analysis, result.artifact_ref.digest);
            } else if (result.project_id === project) {
              status.textContent = "";
              applySpaceLayout(result);
            }
          }).catch(function () {
            if (!state.disposed && state.projectId === project && state.graph === originalGraph) {
              analyze.textContent = t("next.network.analysis_error");
              status.textContent = t("next.network.analysis_error");
            }
          }).then(function () { if (analysisPending === originalGraph) analysisPending = null; updateCapabilities(); });
        });
        if (typeof analysisSource.readSpaceAnalysis === "function") {
          digestInput = el(doc, "input", "acp-net-search");
          digestInput.type = "text";
          digestInput.setAttribute("aria-label", t("next.network.space_digest"));
          digestInput.setAttribute("placeholder", t("next.network.space_digest"));
          digestInput.setAttribute("maxlength", "71");
          toggles.appendChild(digestInput);
          var restore = el(doc, "button", "acp-net-control", t("next.network.space_restore"));
          restore.type = "button";
          toggles.appendChild(restore);
          gateCapability(restore, "space_analysis_read", "readSpaceAnalysis");
          function restoreReport(automatic, savedView) {
            if (!state.graph || !capability("space_analysis_read") || analysisPending === state.graph) return;
            var project = state.projectId, originalGraph = state.graph;
            var digest = automatic ? (savedView && savedView.spaceLayoutDigest || "") : String(digestInput.value || "").trim();
            var key = spaceStorageKey();
            try { if (!digest && key) digest = window.localStorage.getItem(key) || ""; } catch (error) { /* optional */ }
            if (!digest) {
              if (!automatic) status.textContent = t("next.network.space_digest_required");
              return;
            }
            restore.disabled = true;
            analysisPending = originalGraph;
            status.textContent = t("next.network.space_loading");
            return Promise.resolve().then(function () {
              return analysisSource.readSpaceAnalysis({ projectId: project, digest: digest });
            }).then(function (saved) {
              if (state.disposed || state.projectId !== project || state.graph !== originalGraph) return;
              presentReport(saved, "next.network.space_" + saved.state);
              if (saved.state !== "current") return;
              if (!automatic) applySpaceLayout(saved.report.analysis, saved.artifact_ref.digest);
              else if (savedView && savedView.spaceLayoutDigest === saved.artifact_ref.digest) {
                applySpaceLayout(saved.report.analysis, saved.artifact_ref.digest, savedView);
              }
            }).catch(function (error) {
              if (state.disposed || state.projectId !== project || state.graph !== originalGraph) return;
              reportPanel.replaceChildren();
              var code = Number(error && error.status);
              status.textContent = t(code === 404 ? "next.network.space_missing" :
                code === 401 || code === 403 ? "next.network.space_read_denied" : "next.network.space_read_failed");
            }).then(function () { if (analysisPending === originalGraph) analysisPending = null; updateCapabilities(); });
          }
          on(restore, "click", function () { if (!restore.disabled) restoreReport(false); });
          state.ui.restoreSpaceReport = function (view) { restoreReport(true, view); };
        }
        toggles.appendChild(status);
        toggles.appendChild(reportPanel);
        toggles.appendChild(clusterPanel);
        state.ui.spaceDigest = digestInput;
        state.ui.spaceStatus = status;
        state.ui.spaceReport = reportPanel;
        state.ui.clusterPanel = clusterPanel;
        renderClusterControls();
      }

      var filters = el(doc, "div", "acp-net-filters");
      var relations = el(doc, "div", "acp-net-filters");
      var layerChips = {};
      LAYER_KEYS.forEach(function (key) {
        var chip = el(doc, "button", "acp-net-chip", t("next.network.layer." + key));
        chip.type = "button";
        chip.setAttribute("data-net-layer", key);
        chip.setAttribute("aria-pressed", state.filters.layers[key] === false ? "false" : "true");
        layerChips[key] = chip;
        filters.appendChild(chip);
      });
      var relationChips = {};
      TOGGLE_RELATION_KEYS.forEach(function (key) {
        var chip = el(doc, "button", "acp-net-chip is-relation-" + key, t("next.network.relation." + key));
        chip.type = "button";
        chip.setAttribute("data-net-relation", key);
        chip.setAttribute("aria-pressed", state.filters.relations[key] === false ? "false" : "true");
        relationChips[key] = chip;
        relations.appendChild(chip);
      });
      var search = el(doc, "input", "acp-net-search");
      search.type = "text";
      search.value = state.filters.text;
      search.setAttribute("data-net-search", "1");
      search.setAttribute("aria-label", t("next.network.filter.search"));
      search.setAttribute("placeholder", "搜索分子、体系或机理簇…");
      toolbar.appendChild(search);

      var metricSelect = el(doc, "select", "acp-net-control rcs-metric-select");
      metricSelect.setAttribute("data-rcs-metric", "1");
      metricSelect.setAttribute("aria-label", "属性着色");
      metricSelect.setAttribute("title", "按科学属性着色（不改变空间布局）");
      [
        ["cluster", "着色：化学分类"],
        ["coverage", "着色：计算覆盖率"],
        ["claim", "着色：验证状态"],
        ["conformers", "着色：构象多样性"],
        ["energy", "着色：相对能量"]
      ].forEach(function (pair) {
        var opt = el(doc, "option", "", pair[1]);
        opt.value = pair[0];
        metricSelect.appendChild(opt);
      });
      metricSelect.value = state.colorMetric || "cluster";
      on(metricSelect, "change", function () {
        state.colorMetric = String(metricSelect.value || "cluster");
        if (state.clusterRenderer) state.clusterRenderer.setColorMetric(state.colorMetric);
      });
      toolbar.appendChild(metricSelect);

      var unifiedFilterBox = el(doc, "div", "rcs-unified-filters");
      var connToggle = el(doc, "button", "acp-net-chip", "反应连线");
      connToggle.type = "button";
      connToggle.setAttribute("aria-pressed", "true");
      on(connToggle, "click", function () {
        var next = connToggle.getAttribute("aria-pressed") !== "true";
        connToggle.setAttribute("aria-pressed", String(next));
        if (state.clusterRenderer) state.clusterRenderer.setFilter("showConnections", next);
      });
      var glowToggle = el(doc, "button", "acp-net-chip", "科研无辉光模式");
      glowToggle.type = "button";
      glowToggle.setAttribute("data-rcs-noglow", "1");
      glowToggle.setAttribute("aria-pressed", state.noGlowMode ? "true" : "false");
      on(glowToggle, "click", function () {
        state.noGlowMode = !state.noGlowMode;
        glowToggle.setAttribute("aria-pressed", String(state.noGlowMode));
        if (state.clusterRenderer) state.clusterRenderer.setNoGlowMode(state.noGlowMode);
      });
      unifiedFilterBox.appendChild(connToggle);
      unifiedFilterBox.appendChild(glowToggle);
      unifiedFilterBox.appendChild(filters);
      unifiedFilterBox.appendChild(relations);
      toolbar.appendChild(disclosure("筛选", unifiedFilterBox));
      toolbar.appendChild(ui.fit);
      var helpBox = el(doc, "div", "rcs-help-popover");
      helpBox.appendChild(el(doc, "p", "acp-net-inspector-note", "滚轮：鼠标锚点连续缩放 · 拖动：平移空间"));
      helpBox.appendChild(el(doc, "p", "acp-net-inspector-note", "双击 Cluster：平滑聚焦内部 · 单击：按需查看详情"));
      helpBox.appendChild(el(doc, "p", "acp-net-inspector-note", "快捷键：F 适应全图 · Space 聚焦选中 · Esc 取消"));
      toolbar.appendChild(disclosure("?", helpBox));
      [ui.zoomOut, ui.zoomIn, ui.exportNetwork, ui.relayout].forEach(function (button) {
        toggles.appendChild(button);
      });
      toolbar.appendChild(disclosure("更多", toggles));
      ui.controls.appendChild(toolbar);
      ui.compactToolbar = toolbar;
      ui.moreControls = toggles;

      var legend = el(doc, "div", "acp-net-legend");
      legend.setAttribute("data-net-legend", state.legendCollapsed ? "collapsed" : "open");
      var relationGroup = el(doc, "div", "acp-net-legend-group");
      relationGroup.appendChild(el(doc, "p", "acp-net-legend-title", t("next.network.legend.edges")));
      TOGGLE_RELATION_KEYS.forEach(function (key) {
        var item = el(doc, "div", "acp-net-legend-item");
        var swatch = el(doc, "span", "acp-net-swatch is-relation-" + key);
        swatch.setAttribute("aria-hidden", "true");
        item.appendChild(swatch);
        var copy = el(doc, "span", "acp-net-legend-copy");
        copy.appendChild(el(doc, "span", "acp-net-legend-name", t("next.network.relation." + key)));
        copy.appendChild(el(doc, "span", "acp-net-legend-note", t("next.network.relation." + key + ".note")));
        item.appendChild(copy);
        relationGroup.appendChild(item);
      });
      legend.appendChild(relationGroup);

      var claimGroup = el(doc, "div", "acp-net-legend-group");
      claimGroup.appendChild(el(doc, "p", "acp-net-legend-title", t("next.network.legend.claims")));
      ["supported", "refuted", "inconclusive", "not_evaluated", "none"].forEach(function (key) {
        var item = el(doc, "div", "acp-net-legend-item");
        var swatch = el(doc, "span", "acp-net-swatch is-claim-" + key);
        swatch.setAttribute("aria-hidden", "true");
        item.appendChild(swatch);
        var copy = el(doc, "span", "acp-net-legend-copy");
        copy.appendChild(el(doc, "span", "acp-net-legend-name", t("next.network.claim." + key)));
        item.appendChild(copy);
        claimGroup.appendChild(item);
      });
      legend.appendChild(claimGroup);
      ui.controls.appendChild(legend);

      ui.counts = counts;
      ui.summary = summary;
      ui.dropped = dropped;
      ui.viewToggle = viewToggle;
      ui.presentationToggle = presentationToggle;
      ui.focusToggle = focusToggle;
      ui.expandAll = expandAll;
      ui.collapseAll = collapseAll;
      ui.legendToggle = legendToggle;
      ui.legend = legend;
      ui.search = search;
      ui.layerChips = layerChips;
      ui.relationChips = relationChips;

      on(viewToggle, "click", toggleView);
      on(presentationToggle, "click", togglePresentation);
      on(focusToggle, "click", toggleFocusMode);
      on(expandAll, "click", function () { setAllExpanded(true); });
      on(collapseAll, "click", function () { setAllExpanded(false); });
      on(legendToggle, "click", toggleLegend);
      LAYER_KEYS.forEach(function (key) {
        on(layerChips[key], "click", function () { toggleFilter("layers", key); });
      });
      TOGGLE_RELATION_KEYS.forEach(function (key) {
        on(relationChips[key], "click", function () { toggleFilter("relations", key); });
      });
      on(search, "input", function () {
        state.filters.text = String(search.value || "");
        refreshVisibility();
        buildList();
      });
      on(search, "keydown", function (ev) {
        if (ev && ev.key === "Enter" && state.clusterRenderer && state.clusterModel && globalThis.ACPClusterModel) {
          var matches = globalThis.ACPClusterModel.searchClusters(state.clusterModel, search.value);
          if (matches && matches.length) {
            state.clusterRenderer.focusCluster(matches[0].id, true);
            if (matches[0].level === 1) selectGraphNode(matches[0].entityRef, { silent: true });
          }
        }
      });
      ui.viewToggle.textContent = state.view === "list" ? t("next.network.view.graph") : t("next.network.view.list");
      ui.viewToggle.setAttribute("aria-label", ui.viewToggle.textContent);
      ui.focusToggle.textContent = state.focusMode ? t("next.network.focus.off") : t("next.network.focus.on");
      ui.focusToggle.setAttribute("aria-label", ui.focusToggle.textContent);
      syncLegendToggle();
      updateCountsLine();
    }

    /** Legend toggle copy. Below 1024 px the legend is a MENU (the panel width is
     *  the container's, not the window's), so the control announces a menu. */
    function syncLegendToggle() {
      var toggle = state.ui.legendToggle;
      if (!toggle) return;
      var menu = state.widthBucket === "narrow" || state.widthBucket === "compact";
      toggle.setAttribute("data-net-legend-menu", menu ? "menu" : "inline");
      toggle.setAttribute("aria-expanded", state.legendCollapsed ? "false" : "true");
      toggle.setAttribute("aria-label", menu
        ? (state.legendCollapsed ? t("next.network.legend.menu_open") : t("next.network.legend.menu_close"))
        : (state.legendCollapsed ? t("next.network.legend.show") : t("next.network.legend.hide")));
      toggle.setAttribute("title", t("next.network.legend." + (state.legendCollapsed ? "show" : "hide")));
    }

    /** Push the legend state to the DOM (collapsed = a menu below 1024 px). */
    function applyLegendState() {
      if (state.ui.legend) {
        state.ui.legend.setAttribute("data-net-legend", state.legendCollapsed ? "collapsed" : "open");
      }
      syncLegendToggle();
    }

    function toggleLegend() {
      state.legendCollapsed = !state.legendCollapsed;
      applyLegendState();
    }

    function collapseLegend() {
      if (state.legendCollapsed) return;
      state.legendCollapsed = true;
      applyLegendState();
    }

    function graphStyle() {
      return [
        { selector: "node", style: {
          width: 18, height: 18, shape: "ellipse",
          "background-color": "#8295a9", "border-width": 1.2, "border-color": "#c0ccda",
          label: "data(label)", color: "#e5edf5", "font-size": 11,
          "font-family": "SFMono-Regular, Consolas, monospace",
          "text-valign": "bottom", "text-halign": "center", "text-margin-y": 9,
          "text-wrap": "ellipsis", "text-max-width": 150,
          "text-background-color": "#0d1219", "text-background-opacity": 0.88,
          "text-background-padding": 3,
          "overlay-opacity": 0, "overlay-padding": 7,
        } },
        { selector: "node.is-reactant", style: { "background-color": "#559ff2", "border-color": "#8bc2ff" } },
        { selector: "node.is-product", style: { "background-color": "#4caf8b", "border-color": "#83d5b8" } },
        { selector: "node.is-ts", style: { shape: "diamond", width: 21, height: 21, "background-color": "#c79643", "border-color": "#e5bd72" } },
        { selector: "node.is-intermediate", style: { "background-color": "#9680c7", "border-color": "#c0afe8" } },
        { selector: "node:selected", style: {
          "background-color": "#4ea1ff", "border-color": "#e5f2ff", "border-width": 2.4,
          color: "#ffffff", "text-background-color": "#162b40", "text-background-opacity": 1,
        } },
        { selector: "edge", style: {
          width: 1.35, "line-color": "#5d7185", "target-arrow-color": "#7890a6",
          "target-arrow-shape": "triangle", "arrow-scale": 0.85,
          "curve-style": "bezier", "control-point-step-size": 48,
          label: "data(label)", color: "#a9b8c8", "font-size": 9,
          "font-family": "SFMono-Regular, Consolas, monospace",
          "text-background-color": "#0d1219", "text-background-opacity": 0.92,
          "text-background-padding": 3, "overlay-opacity": 0, "overlay-padding": 6,
        } },
        { selector: "edge:selected", style: {
          width: 2.2, "line-color": "#4ea1ff", "target-arrow-color": "#4ea1ff", color: "#d8ebff",
        } },
      ];
    }

    function destroyGraph() {
      state.layoutToken += 1;
      if (state.layout && typeof state.layout.stop === "function") {
        try { state.layout.stop(); } catch (e) { /* layout already finished */ }
      }
      state.layout = null;
      if (state.clusterRenderer && typeof state.clusterRenderer.destroy === "function") {
        try { state.clusterRenderer.destroy(); } catch (e) { /* renderer already gone */ }
      }
      state.clusterRenderer = null;
      if (state.cy && typeof state.cy.destroy === "function") {
        try { state.cy.destroy(); } catch (e) { /* renderer already gone */ }
      }
      state.cy = null;
      if (state.ui.canvas && typeof state.ui.canvas.replaceChildren === "function") {
        state.ui.canvas.replaceChildren();
      }
    }

    function ensureElkRegistered() {
      if (!cytoscapeFn || !cytoscapeElkExtension || typeof cytoscapeFn.use !== "function") return false;
      if (elkRegistration.cytoscape !== cytoscapeFn || elkRegistration.extension !== cytoscapeElkExtension) {
        cytoscapeFn.use(cytoscapeElkExtension);
        elkRegistration = { cytoscape: cytoscapeFn, extension: cytoscapeElkExtension };
      }
      return true;
    }

    function fitGraph() {
      if (state.clusterRenderer) {
        state.clusterRenderer.fitToProject(true);
        return;
      }
      if (!state.cy) return;
      try {
        state.cy.resize();
        var cards = state.graph && state.graph.schema === UNIFIED_GRAPH_SCHEMA;
        state.cy.fit(cards ? state.cy.elements(":visible") : state.cy.elements(), FIT_PAD);
        if (cards && state.cy.zoom() > CARD_FIT_MAX) {
          state.cy.zoom({
            level: CARD_FIT_MAX,
            renderedPosition: { x: state.cy.width() / 2, y: state.cy.height() / 2 },
          });
        }
      } catch (e) { /* viewport may have been detached */ }
    }

    function zoomGraph(factor) {
      if (state.clusterRenderer) {
        state.clusterRenderer.zoomBy(factor);
        return;
      }
      if (!state.cy) return;
      try {
        state.cy.zoom({
          level: state.cy.zoom() * factor,
          renderedPosition: { x: state.cy.width() / 2, y: state.cy.height() / 2 },
        });
      } catch (e) { /* viewport may have been detached */ }
    }

    function placeIsolatedGrid(cy) {
      if (!state.network || !cy) return;
      var isolatedIds = layout(state.network).isolated;
      if (!isolatedIds.length) return;
      var connected = cy.nodes().filter(function (node) { return isolatedIds.indexOf(node.id()) === -1; });
      var origin = { x: 0, y: 0 };
      if (connected.length) {
        var box = connected.boundingBox();
        origin = { x: box.x1, y: box.y2 + GRID_GAP };
      }
      var grid = isolatedGrid(isolatedIds, origin);
      isolatedIds.forEach(function (id) {
        var node = cy.getElementById(id);
        var p = grid.positions[id];
        if (node && p) node.position({ x: p.x, y: p.y });
      });
    }

    function runGraphLayout() {
      var cy = state.cy;
      if (!cy || !state.network) return;
      var graph = layout(state.network);
      var isolatedIds = graph.isolated;
      var connected = cy.nodes().filter(function (node) { return isolatedIds.indexOf(node.id()) === -1; });
      if (!connected.length) {
        if (state.ui.root) state.ui.root.setAttribute("data-net-layout", "grid");
        placeIsolatedGrid(cy);
        fitGraph();
        return;
      }
      var hasElk = false;
      try { hasElk = ensureElkRegistered(); } catch (e) { hasElk = false; }
      if (!hasElk) {
        if (state.ui.root) state.ui.root.setAttribute("data-net-layout", "preset");
        placeIsolatedGrid(cy);
        fitGraph();
        return;
      }
      var token = state.layoutToken + 1;
      state.layoutToken = token;
      if (state.ui.root) state.ui.root.setAttribute("data-net-layout", "elk");
      var layoutElements = connected.add(cy.edges());
      try {
        state.layout = layoutElements.layout({
          name: "elk",
          fit: false,
          animate: false,
          nodeDimensionsIncludeLabels: true,
          elk: elkOptions(),
          stop: function () {
            if (state.disposed || state.cy !== cy || state.layoutToken !== token) return;
            state.layout = null;
            placeIsolatedGrid(cy);
            fitGraph();
          },
        });
        state.layout.run();
      } catch (e) {
        state.layout = null;
        if (state.ui.root) state.ui.root.setAttribute("data-net-layout", "preset");
        placeIsolatedGrid(cy);
        fitGraph();
      }
    }

    function syncGraphSelection() {
      if (state.cy) {
        try {
          state.cy.elements().unselect();
          var id = state.selectedNodeId != null ? String(state.selectedNodeId)
            : (state.selectedEdgeIndex != null ? "edge_" + String(state.selectedEdgeIndex) : "");
          if (id) {
            var selected = state.cy.getElementById(id);
            if (selected && typeof selected.select === "function") selected.select();
          }
        } catch (e) { /* selection is visual only */ }
        return;
      }
      if (!state.network || !state.ui.canvas) return;
      var built = buildSvg(state.network, {
        selectedNodeId: state.selectedNodeId,
        selectedEdgeIndex: state.selectedEdgeIndex,
      });
      state.ui.canvas.innerHTML = built.svg;
    }

    function renderCytoscape() {
      [state.ui.zoomOut, state.ui.zoomIn, state.ui.fit, state.ui.exportNetwork, state.ui.relayout]
        .forEach(function (button) { state.ui.tools.appendChild(button); });
      var cy = cytoscapeFn({
        container: state.ui.canvas,
        elements: cytoscapeElements(state.network),
        style: graphStyle(),
        minZoom: 0.15,
        maxZoom: 3,
        wheelSensitivity: 0.2,
        zoomingEnabled: true,
        userZoomingEnabled: true,
        panningEnabled: true,
        userPanningEnabled: true,
        boxSelectionEnabled: false,
        autounselectify: true,
      });
      state.cy = cy;
      state.renderer = "cytoscape";
      state.ui.tools.hidden = false;
      if (state.ui.root) state.ui.root.setAttribute("data-net-renderer", "cytoscape");
      cy.on("tap", "node", function (event) {
        if (state.disposed || !event || !event.target) return;
        selectNode(event.target.data("nodeId"));
      });
      cy.on("tap", "edge", function (event) {
        if (state.disposed || !event || !event.target) return;
        selectEdge(Number(event.target.data("edgeIndex")));
      });
      syncGraphSelection();
      runGraphLayout();
    }

    /* ── layered graph renderer (acp3.chemistry.graph.v1) ─────────────── */

    /**
     * Style contract (never colour alone — every state below is also a text
     * token in the node/edge label or in the persistent legend):
     *   lineage            thin solid grey, "tee" terminator, label 谱系/Lineage
     *   shared_structure   dotted teal, no arrow, label 同结构/Shared structure
     *   verified_relation  solid 2px accent + triangle, label 已验证/Verified
     *   hypothesis         6/4 dashed amber + vee, label 假设/Hypothesis
     *   layer              shape: species=header chip, structure=rounded box,
     *                      conformer=cut corner, TS=hexagon, task=round tag
     *   claim              border colour/width: supported green, refuted red,
     *                      inconclusive amber, not evaluated neutral hairline,
     *                      none = no ring — always with the claim text in the label
     *
     * The literals below ARE the ACP palette values (bg-canvas #0e1419,
     * border #24303b, text #e5edf5, accent #4ea1ff, green #38c172, red #e55353,
     * amber #f2b84b, text-tertiary #6b7b8a, viewer-overlay #7fd4e6): a canvas
     * cannot resolve CSS custom properties, so the values are inlined here and
     * nowhere else outside css/workbench/base.css.
     */
    function layeredStyle() {
      return [
        { selector: "node", style: {
          width: "data(w)", height: "data(h)", shape: "round-rectangle",
          "background-color": "#141c26", "background-opacity": 1,
          "border-width": 1, "border-color": "#24303b",
          label: "data(label)", color: "#e5edf5", "font-size": 10,
          "font-family": "SFMono-Regular, Consolas, monospace",
          "text-valign": "center", "text-halign": "center",
          "text-wrap": "wrap", "text-max-width": "data(w)",
          "text-justification": "center", "line-height": 1.25,
          "overlay-opacity": 0, "overlay-padding": 6,
        } },
        { selector: "node.is-lane", style: {
          "background-color": "#0e1419", "background-opacity": 0.55,
          "border-width": 1, "border-color": "#24303b", "border-style": "dashed",
          label: "", events: "no",
        } },
        { selector: "node.is-band-box", style: {
          "background-color": "#0e1419", "background-opacity": 0.35,
          "border-width": 1, "border-color": "#1e2832", "border-style": "dashed",
          label: "", events: "no",
        } },
        { selector: "node.is-band-title", style: {
          "background-opacity": 0, "border-width": 0,
          "text-valign": "center", "text-halign": "left",
          "font-size": 11, color: "#b0bec8", events: "no",
        } },
        { selector: "node.is-species", style: {
          "background-color": "#16222f", "font-size": 11, "font-weight": "bold",
          "border-color": "#2c3d4d",
        } },
        { selector: "node.is-conformer", style: { shape: "cut-rectangle", "background-color": "#131b24" } },
        { selector: "node.is-transition_state", style: {
          shape: "hexagon", "background-color": "#221c10", "border-color": "#3a3020",
        } },
        { selector: "node.is-task_attempt", style: {
          shape: "round-tag", "background-color": "#101720", "font-size": 9.5,
        } },
        { selector: "node.is-task_record", style: { shape: "round-tag", "border-style": "dotted" } },
        { selector: "node.is-task-card.is-more", style: { "border-style": "dashed", "background-color": "#1c2a38" } },
        { selector: "node.is-task-attachment, node.is-task-card", style: {
          shape: "round-rectangle", "font-size": 10, "background-color": "#25374a",
          "border-color": "#66839d", color: "#f0f4f8", label: "data(label)",
        } },
        { selector: "node.is-similarity-region", style: {
          shape: "round-rectangle", "background-color": "#6d9bc3", "background-opacity": 0.13,
          "border-width": 1, "border-color": "#7091aa", "border-style": "dashed",
          "text-valign": "top", "font-size": 11, color: "#d3e4f4", events: "no",
          "z-compound-depth": "bottom", label: "data(label)",
        } },
        { selector: "node.is-reaction_step", style: { shape: "diamond", "background-color": "#332b1c", label: "data(mainLabel)" } },
        { selector: "node.is-reference", style: { shape: "round-rectangle", "border-style": "dashed", opacity: 0.65 } },
        { selector: "edge.is-relation-reaction_participant", style: {
          "line-style": "dashed", "line-dash-pattern": [10, 3, 2, 3], "target-arrow-shape": "none", label: "data(label)",
        } },
        { selector: "edge.is-relation-reaction_participant[sourcePort][targetPort]", style: {
          "source-endpoint": "data(sourcePort)", "target-endpoint": "data(targetPort)",
        } },
        { selector: "node.is-claim-supported", style: { "border-color": "#38c172", "border-width": 2.4 } },
        { selector: "node.is-claim-refuted", style: { "border-color": "#e55353", "border-width": 2.4 } },
        { selector: "node.is-claim-inconclusive", style: { "border-color": "#f2b84b", "border-width": 2.4 } },
        { selector: "node.is-claim-not_evaluated", style: { "border-color": "#6b7b8a", "border-width": 1.6, "border-style": "dashed" } },
        { selector: "node.is-claim-unknown", style: { "border-color": "#6b7b8a", "border-width": 1.6, "border-style": "dotted" } },
        { selector: "node.is-collapsed", style: { label: "data(collapsedLabel)" } },
        // ── presentation transform (§13.16.6) ───────────────────────────
        // Expert-only layers (structures/conformers/tasks, lane + band chrome,
        // lineage/shared-structure edges) are hidden in the MAIN graph only.
        // The elements stay in the canvas, so restoring them is a class patch —
        // no request, no re-layout, no moved node.
        { selector: "node.is-main.is-expert-only", style: { display: "none" } },
        { selector: "edge.is-main.is-expert-only", style: { display: "none" } },
        { selector: "node.is-main.is-local-expanded", style: { display: "element" } },
        { selector: "node.is-expert.is-main-only", style: { display: "none" } },
        // ── ACP-NEXT main graph: one fixed circle per molecule (§四) ───────
        // The ball diameter NEVER encodes energy, rank or any other quantity:
        // it is a constant. The name sits OUTSIDE the ball (text-valign bottom,
        // offset below the circle), so a long name never inflates the object.
        { selector: "node.is-species.is-main", style: {
          shape: "ellipse",
          width: SPECIES_BALL_D,
          height: SPECIES_BALL_D,
          "background-color": "#1b3046",
          "background-opacity": 1,
          "border-width": 1.6,
          "border-color": "#4a6b88",
          label: "data(mainLabel)",
          "text-valign": "bottom",
          "text-halign": "center",
          "text-margin-y": 6,
          "text-max-width": 140,
          "text-wrap": "wrap",
          "font-size": 11,
          "font-weight": "bold",
          color: "#e5edf5",
        } },
        // An unidentified identity version is marked, never merged into a
        // molecule: dashed circle + muted fill, no invented name.
        { selector: "node.is-species.is-main.is-unidentified", style: {
          "border-style": "dashed",
          "border-color": "#8b98a6",
          "background-opacity": 0.5,
        } },
        { selector: "node.is-species.is-expert.is-unidentified", style: {
          "border-style": "dashed",
          "border-color": "#8b98a6",
        } },
        // The expert view keeps the shipped structure card (name + 2D + counts).
        { selector: "node.is-molecule-card.is-expert", style: {
          label: "", "background-image": "data(cardImage)", "background-fit": "contain",
          "background-image-opacity": 1,
        } },
        { selector: "node.is-molecule-card.is-main", style: {
          "background-image": "none", label: "data(mainLabel)",
        } },
        // A reaction step is a small glyph (diamond), never a molecule ball.
        { selector: "node.is-reaction_step.is-main", style: {
          shape: "diamond",
          width: STEP_GLYPH_D,
          height: STEP_GLYPH_D,
          "background-color": "#332b1c",
          "border-color": "#5a4a2c",
          label: "data(mainLabel)",
          "text-valign": "bottom",
          "text-halign": "center",
          "text-margin-y": 4,
          "text-max-width": 120,
          "text-wrap": "wrap",
          "font-size": 9,
        } },
        // Expert view: the shipped reaction-step diamond keeps its full card size.
        { selector: "node.is-reaction_step.is-expert", style: { width: "data(w)", height: "data(h)" } },
        // A transition state is an independent object and only appears in the
        // main graph when the wire attests a real TS asset (geometry/asset ref).
        // Without one it stays an expert-layer object — never a fake TS capsule.
        { selector: "node.is-main.is-ts-unverified", style: { display: "none" } },
        { selector: "node.is-transition_state.is-expert.is-ts-unverified", style: {
          "border-style": "dashed", "border-color": "#6b7b8a",
        } },

        // TS keeps its own object; in the main graph it is a capsule that names
        // the evidence state (ΔE/ΔH/ΔG or the explicit missing copy).
        { selector: "node.is-transition_state.is-main", style: {
          shape: "round-rectangle", label: "data(capsuleLabel)",
          "background-color": "#221c10", "border-color": "#4a3c22",
        } },
        { selector: "node.is-mark", style: {
          "background-opacity": 0, "border-width": 0, events: "no",
          "font-size": 9, color: "#b0bec8", "text-valign": "center", "text-halign": "center",
        } },
        { selector: "node.is-mark-corner", style: { color: "#8fd0ff" } },
        { selector: "node.is-mark-status", style: { "font-size": 10 } },
        { selector: "node.is-junction-mark", style: {
          shape: "round-tag", "background-color": "#1b2430", "border-width": 1,
          "border-color": "#3a4a5c", "border-style": "dashed",
          "font-size": 9, color: "#c6d4e0", "text-valign": "center", "text-halign": "center",
        } },
        { selector: "node:selected", style: {
          "outline-width": 2, "outline-color": "#e5edf5", "outline-offset": 2,
          "text-background-color": "#16222f", "text-background-opacity": 1,
          "text-background-padding": 2, color: "#ffffff",
        } },
        { selector: "node.is-dimmed", style: { opacity: 0.16 } },
        { selector: "node.is-hidden", style: { display: "none" } },
        { selector: "edge", style: {
          width: 1.2, "line-color": "#5d7185", "target-arrow-color": "#7890a6",
          "curve-style": "bezier", "control-point-step-size": 40,
          label: "data(label)", color: "#a9b8c8", "font-size": 9,
          "font-family": "SFMono-Regular, Consolas, monospace",
          "text-rotation": "autorotate", "text-margin-y": -6,
          "text-background-color": "#0e1419", "text-background-opacity": 0.92,
          "text-background-padding": 2,
          "overlay-opacity": 0, "overlay-padding": 6,
        } },
        { selector: "edge.is-relation-lineage", style: {
          width: 1.2, "line-style": "solid", "line-color": "#6b7b8a",
          "target-arrow-shape": "tee", "target-arrow-color": "#6b7b8a", color: "#9aa9b6",
        } },
        { selector: "edge.is-relation-shared_structure", style: {
          width: 1.2, "line-style": "dotted", "line-color": "#7fd4e6",
          "target-arrow-shape": "none", color: "#a9c9d4",
        } },
        { selector: "edge.is-relation-verified_relation", style: {
          width: 2, "line-color": "#4ea1ff", "target-arrow-shape": "triangle",
          "target-arrow-color": "#4ea1ff", color: "#bcd8f7",
        } },
        { selector: "edge.is-relation-hypothesis", style: {
          width: 1.6, "line-style": "dashed", "line-dash-pattern": [6, 4],
          "line-color": "#f2b84b", "target-arrow-shape": "vee",
          "target-arrow-color": "#f2b84b", color: "#f2d79a",
        } },
        // Display-only relations: thinner, muted and arrow-less, so they can
        // never be read as a bond, a step or a kinetic path.
        { selector: "edge.is-relation-similarity", style: {
          width: 1, "line-style": "dotted", "line-color": "#d7b8ff", opacity: 0.75,
          "target-arrow-shape": "none", color: "#e2ccff", "font-size": 9,
          "text-background-color": "#11161c", "text-background-opacity": 0.72,
          "text-background-padding": 1,
        } },
        { selector: "edge.is-relation-scan_order", style: {
          width: 1.2, "line-style": "dashed", "line-dash-pattern": [2, 3],
          "line-color": "#7fd4e6", opacity: 0.8, "target-arrow-shape": "none",
          color: "#bfeaf5", "font-size": 9,
          "text-background-color": "#11161c", "text-background-opacity": 0.72,
          "text-background-padding": 1,
        } },
        // Parallel edges between one pair fan out instead of stacking.
        { selector: "edge[controlPointDistance]", style: {
          "curve-style": "bezier",
          "control-point-distance": "data(controlPointDistance)",
        } },
        // A label whose midpoint lands inside a third card moves off that card.
        { selector: "edge[labelOffset]", style: { "text-margin-y": "data(labelOffset)" } },
        // A multi-participant reaction is drawn through its junction, never as a
        // binary arrow: the arrowhead is removed so the edge cannot assert a
        // stoichiometry the record does not have.
        { selector: "edge.is-junction", style: { "target-arrow-shape": "none", "line-style": "solid" } },
        { selector: 'edge.is-relation-reaction_participant[direction = "forward"], edge.is-relation-reaction_participant[direction = "reverse"]',
          style: { "target-arrow-shape": "triangle" } },
        { selector: 'edge.is-relation-reaction_participant[direction = "reversible"]',
          style: { "source-arrow-shape": "triangle", "source-arrow-color": "#7890a6", "target-arrow-shape": "triangle" } },
        { selector: "edge:selected", style: {
          width: 2.6, "outline-width": 2, "outline-color": "#e5edf5", "outline-offset": 1,
          color: "#ffffff", "text-background-opacity": 1,
        } },
        { selector: "edge.is-dimmed", style: { opacity: 0.16 } },
        { selector: "edge.is-hidden", style: { display: "none" } },
      ];
    }

    function setClass(id, className, enabled) {
      var cy = state.cy;
      if (!cy || !id) return;
      var element = null;
      try { element = cy.getElementById(id); } catch (error) { element = null; }
      if (!element) return;
      if (typeof element.empty === "function" && element.empty()) return;
      if (enabled) {
        if (typeof element.addClass === "function") element.addClass(className);
      } else if (typeof element.removeClass === "function") {
        element.removeClass(className);
      }
    }

    function edgeById(id) {
      var edges = (state.graph && state.graph.edges) || [];
      for (var index = 0; index < edges.length; index += 1) {
        if (edges[index].id === String(id)) return edges[index];
      }
      return null;
    }

    function bandItems(key) {
      if (!state.graph) return [];
      if (key === "tasks") return state.graph.tasks;
      if (key === "ts") return state.graph.orphans.transition_state;
      if (key === "conformers") return state.graph.orphans.conformer;
      return state.graph.orphans.structure;
    }

    var BAND_LAYER = {
      structures: "structure",
      conformers: "conformer",
      ts: "transition_state",
      tasks: "task_attempt",
    };

    function isExpanded(laneId) {
      var value = state.expanded[laneId];
      if (value === undefined) {
        var lane = state.graph && state.graph.laneById[laneId];
        return lane ? lane.children.length <= COLLAPSE_THRESHOLD : true;
      }
      return value !== false;
    }

    function resolvedExpanded() {
      var map = Object.create(null);
      if (!state.graph) return map;
      state.graph.lanes.forEach(function (lane) { map[lane.id] = isExpanded(lane.id); });
      return map;
    }

    /** One interaction state → what is hidden / dimmed. Never a re-layout. */
    function currentVisibility() {
      return visibleState(state.graph || { nodes: [], edges: [], lanes: [], orphan: {}, tasks: [], byId: {}, laneById: {} }, {
        layers: state.filters.layers,
        relations: state.filters.relations,
        text: state.filters.text,
        expanded: resolvedExpanded(),
        focus: state.focusMode,
        focusId: state.selected.kind === "node" ? state.selected.id : "",
        overlayEdges: relationOverlay(state.graph, state.graphLayout, {
          similarity: state.spaceAnalysis,
        }),
      });
    }

    function bandHidden(key, visibility) {
      if (state.filters.layers[BAND_LAYER[key]] === false) return true;
      var items = bandItems(key) || [];
      for (var index = 0; index < items.length; index += 1) {
        if (!visibility.hiddenNodes[items[index].id]) return false;
      }
      return true;
    }

    function applyVisibilityToCy(visibility) {
      if (!state.graph) return;
      var clusters = state.clusterDisplay;
      var regionVisible = Object.create(null);
      if (clusters) clusters.regions.forEach(function (region) {
        regionVisible[region.id] = region.members.some(function (id) { return !visibility.hiddenNodes[id]; });
        setClass(region.id, "is-hidden", !regionVisible[region.id]);
      });
      state.graph.nodes.forEach(function (node) {
        var region = clusters && clusters.byMember[node.parent || node.id];
        var hidden = region && region.collapsed
          ? node.id !== region.representative.id || !regionVisible[region.id] : !!visibility.hiddenNodes[node.id];
        setClass(node.id, "is-hidden", hidden);
        setClass(node.id, "is-dimmed", !!visibility.dimNodes[node.id]);
        if (node.layer === "species") {
          setClass("mark:corner:" + node.id, "is-hidden", hidden);
          setClass("mark:status:" + node.id, "is-hidden", hidden);
        }
        taskCardIds(node).forEach(function (cardId) {
          setClass(cardId, "is-hidden", !localExpanded[node.parent] ||
            hidden || state.filters.layers.task_attempt === false);
          setClass(cardId, "is-dimmed", !!visibility.dimNodes[node.id]);
        });
      });
      state.graph.edges.forEach(function (edge) {
        var route = clusters && clusters.routes[edge.id];
        setClass(edge.id, "is-hidden", !!route || !!visibility.hiddenEdges[edge.id]);
        if (route && !route.internal) {
          setClass(route.visualId, "is-hidden", !!visibility.hiddenEdges[edge.id]);
          setClass(route.visualId, "is-dimmed", !!visibility.dimEdges[edge.id]);
        }
        setClass(edge.id, "is-dimmed", !!visibility.dimEdges[edge.id]);
      });
      (visibility.overlayEdges || []).forEach(function (edge) {
        setClass(edge.id, "is-hidden", !!visibility.hiddenEdges[edge.id]);
        setClass(edge.id, "is-dimmed", !!visibility.dimEdges[edge.id]);
      });
      ((state.graphLayout && state.graphLayout.lanes) || []).forEach(function (box) {
        var region = clusters && clusters.byMember[box.id];
        var hidden = !!(region && region.collapsed) || !!visibility.hiddenNodes[box.id] || state.filters.layers.species === false;
        setClass("lane:" + box.id, "is-hidden", hidden);
      });
      ((state.graphLayout && state.graphLayout.bands) || []).forEach(function (band) {
        var hidden = bandHidden(band.key, visibility);
        setClass("bandbox:" + band.key, "is-hidden", hidden);
        setClass("band:" + band.key, "is-hidden", hidden);
      });
    }

    function syncCollapsedClasses() {
      if (!state.graph) return;
      state.graph.lanes.forEach(function (lane) {
        setClass(lane.id, "is-collapsed", !isExpanded(lane.id));
          var explicit = localExpanded[lane.id] === true && lane.children.length > 0;
          setClass("lane:" + lane.id, "is-local-expanded", explicit);
          lane.children.forEach(function (child) {
            setClass(child.id, "is-local-expanded", explicit);
          });
      });
    }

    function refreshVisibility() {
      if (state.schema !== "graph_v1" || !state.graph) return;
      if (state.clusterRenderer) {
        state.clusterRenderer.setFilter("text", state.filters.text || "");
        if (state.view !== "list") updateCountsLine();
        return;
      }
      applyVisibilityToCy(currentVisibility());
      if (state.view !== "list") updateCountsLine();
    }

    function announce(message) {
      if (!state.ui.live) return;
      state.ui.live.textContent = message == null ? "" : String(message);
    }

    function bindCyHandlers(cy) {
      if (!cy || typeof cy.on !== "function") return;
      cy.on("position", "node", function (event) {
        var node = event && event.target;
        if (!node || typeof node.data !== "function" || typeof node.position !== "function") return;
        var id = node.data("nodeId");
        if (!id || !state.graph || !state.graph.byId[id]) return;
        var cards = taskCardIds(state.graph.byId[id]);
        if (!cards.length) return;
        var point = node.position();
        var offset = node.data("h") / 2 + TASK_ATTACHMENT_GAP + TASK_ATTACHMENT_H / 2;
        cards.forEach(function (cardId, index) {
          var card = cy.getElementById(cardId);
          if (!card || (typeof card.empty === "function" && card.empty())) return;
          card.position({
            x: point.x,
            y: point.y + offset + index * (TASK_ATTACHMENT_H + TASK_ATTACHMENT_GAP),
          });
        });
      });
      cy.on("tap", "node", function (event) {
        if (state.disposed || !event || !event.target) return;
        var data = typeof event.target.data === "function" ? event.target : null;
        if (!data) return;
        // A mark (corner/status) is decoration; the junction is a proxy to its
        // transition state, so clicking either lands on the real object.
        var proxy = event.target.data("proxyNodeId");
        if (proxy && state.graph && state.graph.byId[proxy]) {
          selectGraphNode(String(proxy));
          // Click / touch pins the SAME hover card the pointer would show.
          pinSpeciesHover(String(proxy));
          return;
        }
        var id = event.target.data("nodeId");
        if (id && state.graph && state.graph.byId[id]) {
          selectGraphNode(String(id));
          pinSpeciesHover(String(id));
        }
      });
      cy.on("tap", "edge", function (event) {
        if (state.disposed || !event || !event.target) return;
        var id = event.target.data("edgeId");
        if (id && edgeById(id)) selectGraphEdge(String(id));
      });
      cy.on("dbltap", "node", function (event) {
        if (state.disposed || !event || !event.target) return;
        var id = event.target.data("proxyNodeId") || event.target.data("nodeId");
        var node = state.graph && state.graph.byId[id];
        if (!node) return;
        if (node.layer === "species") toggleLane(node.id);
        else openStructureForV1(node, false);
      });
      cy.on("tap", function (event) {
        if (state.disposed || !event) return;
        if (event.target !== cy) return;
        clearSelection();
        // A blank tap is the pointer equivalent of Esc: it closes the pinned card
        // (and the conformer window that hangs off it).
        if (state.hover.visible || state.conformer) cancelHover({ force: true });
      });
      // Hover is purely local: a timer over already-loaded data. Nothing here
      // can issue a request, publish WorkspaceContext, touch the viewer, run a
      // layout or move a node.
      cy.on("mouseover", "node", function (event) {
        if (state.disposed || !event || !event.target) return;
        if (event.target.data("kind") === "mark") return;
        var id = event.target.data("proxyNodeId") || event.target.data("nodeId");
        if (id && state.graph && state.graph.byId[id]) scheduleHover(String(id));
      });
      cy.on("mouseout", "node", function () {
        if (state.disposed) return;
        cancelHover();
      });
      cy.on("dragpan", function () {
        if (state.disposed) return;
        cancelHover();
      });
      // The card tracks the object's rendered position while the camera moves
      // (pan/zoom), so collision detection stays true after a camera change.
      cy.on("viewport", function () {
        if (state.disposed || !state.hover.visible) return;
        placeHoverCard(state.hover.nodeId);
      });
      cy.on("dragfree", "node", function (event) {
        if (state.disposed || !state.graph || !event || !event.target) return;
        var id = event.target.data("nodeId");
        var node = state.graph.byId[id], prior = state.positions[id];
        if (!node || !prior) return;
        var position = event.target.position();
        var dx = position.x - prior.x, dy = position.y - prior.y;
        if (!dx && !dy) return;
        state.positions[id] = Object.assign({}, prior, position);
        var lane = state.graph.laneById[id];
        if (lane) {
          ["lane:" + id].concat(lane.children.map(function (child) { return child.id; })).forEach(function (member) {
            var point = state.positions[member];
            if (!point) return;
            var moved = Object.assign({}, point, { x: point.x + dx, y: point.y + dy });
            state.positions[member] = moved;
            var element = cy.getElementById(member);
            if (element && typeof element.position === "function") element.position({ x: moved.x, y: moved.y });
          });
          ["mark:corner:", "mark:status:"].forEach(function (prefix) {
            var mark = cy.getElementById(prefix + id);
            if (!mark || (typeof mark.empty === "function" && mark.empty())) return;
            var point = mark.position();
            mark.position({ x: point.x + dx, y: point.y + dy });
          });
          var anchor = state.graphLayout.embedding[id];
          if (anchor) state.graphLayout.displacements[id] = {
            x: position.x - anchor[0] * SPACE_LAYOUT_SCALE, y: position.y - anchor[1] * SPACE_LAYOUT_SCALE,
          };
        }
        patchCanvas();
        syncCollapsedClasses();
        refreshVisibility();
        syncSelectionV1();
      });
      cy.on("zoom", function () {
        if (state.disposed || !state.similarityAnalyzed || typeof cy.zoom !== "function") return;
        var zoom = cy.zoom();
        var overview = state.clusterOverview ? zoom < 0.65 : zoom < 0.5;
        if (overview === state.clusterOverview) return;
        state.clusterOverview = overview;
        updateClusterCanvas();
      });
    }

    /** Geometry frozen for the current payload: existing ids keep their point so
     *  a patched update can never move an object the user is watching. */
    function freezePositions(fresh, keep) {
      var merged = Object.create(null);
      Object.keys(fresh || {}).forEach(function (id) {
        var prior = keep && state.positions[id];
        merged[id] = prior ? Object.assign({}, fresh[id], { x: prior.x, y: prior.y }) : fresh[id];
      });
      return merged;
    }

    /** Rebuild the canvas from scratch (first mount, renderer change, explicit
     *  re-layout). The ONLY path that also fits the camera. */
    function buildCanvas() {
      destroyGraph();
      if (typeof cytoscapeFn !== "function") return false;
      try {
        state.cy = cytoscapeFn({
          container: state.ui.canvas,
          elements: layeredElements(state.graph, state.graphLayout, {
            presentation: state.presentation,
            reactions: state.reactions,
            theme: state.theme,
            clusterDisplay: state.clusterDisplay,
            overlay: relationOverlay(state.graph, state.graphLayout, {
              similarity: state.spaceAnalysis,
            }),
          }),
          style: layeredStyle(),
          // Keep the scientific presentation coordinates. Cytoscape's default
          // layout would replace them (hidden expert nodes can all land at 0,0).
          layout: { name: "preset", fit: false },
          minZoom: 0.1,
          maxZoom: 3,
          wheelSensitivity: 0.2,
          boxSelectionEnabled: false,
          autounselectify: true,
        });
        state.renderer = "cytoscape";
        if (state.ui.root) state.ui.root.setAttribute("data-net-renderer", "cytoscape");
        bindCyHandlers(state.cy);
        return true;
      } catch (error) {
        state.cy = null;
        return false;
      }
    }

    /**
     * Patch the existing canvas: data, styles and only the elements that are
     * genuinely new. Existing nodes keep their frozen position and the camera is
     * untouched — a graph update is never a re-layout and never a fit.
     * @returns {boolean} false when there is no canvas to patch.
     */
    function patchCanvas() {
      var cy = state.cy;
      if (!cy || typeof cy.getElementById !== "function") return false;
      var elements = layeredElements(state.graph, state.graphLayout, {
        presentation: state.presentation,
        reactions: state.reactions,
        theme: state.theme,
        clusterDisplay: state.clusterDisplay,
        overlay: relationOverlay(state.graph, state.graphLayout, {
          similarity: state.spaceAnalysis,
        }),
      });
      var seen = Object.create(null);
      elements.forEach(function (raw) {
        var id = raw.data && raw.data.id;
        if (!id) return;
        seen[id] = true;
        var element = cy.getElementById(id);
        var empty = element && typeof element.empty === "function" ? element.empty() : !element;
        if (empty) {
          if (typeof cy.add === "function") cy.add([raw]);
          return;
        }
        if (typeof element.data === "function") element.data(raw.data);
        if (raw.data.kind === "similarity_region" && typeof element.position === "function") element.position(raw.position);
        if (typeof element.classes === "function") {
          element.classes(String(raw.classes || "").split(/\s+/).filter(Boolean));
        }
        // An existing object is NEVER repositioned by a patch; a brand-new one
        // was added above with its frozen position already attached.
      });
      // Elements that left the payload are removed individually (no destroy).
      if (typeof cy.elements === "function" && typeof cy.remove === "function") {
        var stale = [];
        cy.elements().forEach(function (element) {
          var id = typeof element.id === "function" ? element.id() : "";
          if (id && !seen[id]) stale.push(element);
        });
        if (stale.length) cy.remove(stale);
      }
      return true;
    }

    /** Presentation is a class patch on the live canvas: no request, no layout. */
    function applyPresentationToCy() {
      var cy = state.cy;
      if (!cy || typeof cy.elements !== "function") return;
      var wantMain = state.presentation !== "expert";
      var add = wantMain ? "is-main" : "is-expert";
      var drop = wantMain ? "is-expert" : "is-main";
      cy.elements().forEach(function (element) {
        if (!element) return;
        if (typeof element.removeClass === "function") element.removeClass(drop);
        if (typeof element.addClass === "function") element.addClass(add);
      });
    }

    function updateClusterCanvas() {
      state.clusterDisplay = clusterDisplay(state.graph, state.graphLayout,
        state.similarityClusters, state.clusterFolded, state.clusterOverview);
      state.clusterDisplay.regions.forEach(function (region) {
        var button = state.ui.clusterButtons[region.id];
        if (button) button.setAttribute("aria-expanded", String(!region.collapsed));
      });
      patchCanvas();
      syncCollapsedClasses();
      refreshVisibility();
      syncSelectionV1();
    }

    function renderClusterControls() {
      state.ui.clusterButtons = Object.create(null);
      var panel = state.ui.clusterPanel;
      if (!panel) return;
      panel.replaceChildren();
      var view = state.clusterDisplay;
      if (!view || !state.similarityAnalyzed || !state.graph) return;
      panel.appendChild(el(doc, "p", "acp-net-inspector-note", t("next.network.cluster_heading")));
      panel.appendChild(el(doc, "p", "acp-net-inspector-note", t("next.network.space_layout_note")));
      view.regions.forEach(function (region) {
        var button = el(doc, "button", "acp-net-control", t("next.network.cluster_label", {
          name: displayName(region.representative), count: region.members.length,
        }) + " · " + t("next.network.cluster_internal", { count: region.internal }));
        button.type = "button";
        button.setAttribute("data-net-cluster", region.id);
        button.setAttribute("aria-expanded", String(!region.collapsed));
        bindOnce(button, "click", function () {
          state.clusterFolded[region.id] = button.getAttribute("aria-expanded") === "true";
          updateClusterCanvas();
        });
        state.ui.clusterButtons[region.id] = button;
        panel.appendChild(button);
      });
      var unassigned = state.graph.lanes.filter(function (lane) { return !view.byMember[lane.id]; });
      if (unassigned.length) {
        var list = el(doc, "details", "acp-net-inspector-note");
        list.appendChild(el(doc, "summary", "", t("next.network.cluster_unassigned", { count: unassigned.length })));
        unassigned.forEach(function (lane) {
          detailLinkRow(list, "", displayName(lane.node), function () { selectGraphNode(lane.id, { silent: true }); });
        });
        panel.appendChild(list);
      }
    }

    function buildRecursiveSpaceCanvas() {
      var CM = globalThis.ACPClusterModel;
      var CL = globalThis.ACPClusterLayout;
      var CR = globalThis.ACPClusterRenderer;
      if (!CM || !CL || !CR || !state.ui || !state.ui.canvas || !doc || typeof doc.createElement !== "function") {
        return false;
      }
      var testCanvas = doc.createElement("canvas");
      if (!testCanvas || typeof testCanvas.getContext !== "function") return false;
      var ctx2d = null;
      try { ctx2d = testCanvas.getContext("2d"); } catch (e) { ctx2d = null; }
      if (!ctx2d) return false;

      destroyGraph();
      var snap = (state.chemicalSpace && Array.isArray(state.chemicalSpace.clusters) && state.chemicalSpace.clusters.length)
        ? state.chemicalSpace
        : CM.buildSnapshotFromGraph(state.graphWire, state.projectId, state.systemsSummary);
      state.clusterModel = CL.freezeLayout(CM.createClusterModel(snap, state.graph));

      var host = el(doc, "div", "rcs-canvas-host");
      testCanvas.className = "rcs-canvas";
      host.appendChild(testCanvas);
      state.ui.canvas.replaceChildren(host);

      state.clusterRenderer = CR.createRenderer(testCanvas, state.clusterModel, {
        onSelect: function (cluster, conn) {
          if (state.disposed) return;
          if (conn) {
            state.selectedCluster = null;
            state.selectedConnection = conn;
            var rxnId = conn.reactionRefs && conn.reactionRefs[0];
            if (rxnId && state.graph && state.graph.byId[rxnId]) {
              selectGraphNode(rxnId, { silent: true });
            } else {
              state.selected = { kind: "connection", id: String(conn.id) };
              renderGraphInspector();
            }
            return;
          }
          if (!cluster) {
            state.selectedCluster = null;
            state.selectedConnection = null;
            clearSelection();
            return;
          }
          state.selectedConnection = null;
          if (cluster.level === 1 && cluster.entityRef && state.graph && state.graph.byId[cluster.entityRef]) {
            state.selectedCluster = null;
            selectGraphNode(cluster.entityRef);
            return;
          }
          state.selectedCluster = cluster;
          state.selected = { kind: "cluster", id: String(cluster.id) };
          renderGraphInspector();
        },
        onHover: function () {
          if (state.disposed) return;
          cancelHover({ force: true });
        }
      });
      state.clusterRenderer.setTheme(state.theme);
      state.clusterRenderer.setNoGlowMode(!!state.noGlowMode);
      state.clusterRenderer.setColorMetric(state.colorMetric || "cluster");
      state.renderer = "recursive-space";
      if (state.ui.root) state.ui.root.setAttribute("data-net-renderer", "recursive-space");
      return true;
    }

    function renderLayeredGraph(options) {
      options = options || {};
      if (!state.graph) return;
      state.clusterDisplay = clusterDisplay(state.graph, state.graphLayout,
        state.similarityClusters, state.clusterFolded, state.clusterOverview);
      renderClusterControls();
      // A graph patch/full render invalidates the card: close it (and any
      // conformer window) with force, because the object may have changed.
      cancelHover({ force: true });
      state.ui.stateNode.hidden = true;
      state.ui.controls.hidden = false;
      state.ui.tools.hidden = true;
      if (state.ui.fit.parentNode !== state.ui.compactToolbar) {
        state.ui.compactToolbar.insertBefore(state.ui.fit, state.ui.compactToolbar.lastChild);
        [state.ui.zoomOut, state.ui.zoomIn, state.ui.exportNetwork, state.ui.relayout]
          .forEach(function (button) { state.ui.moreControls.appendChild(button); });
      }
      state.ui.partial.hidden = true;
      state.ui.skeleton.hidden = true;
      if (state.ui.viewToggle) {
        state.ui.viewToggle.textContent = state.view === "list"
          ? t("next.network.view.graph") : t("next.network.view.list");
      }

      var usingRcs = state.view !== "list" && buildRecursiveSpaceCanvas();
      var patched = false;
      if (!usingRcs) {
        patched = options.full ? false : patchCanvas();
        if (!patched) {
          buildCanvas();
          if (state.ui.presentationToggle) {
            state.ui.presentationToggle.setAttribute("data-net-presentation", state.presentation);
          }
        }
      }
      if (!usingRcs && !state.cy) {
        // The canvas dependency is absent: the accessible list carries the same
        // data instead of a blank canvas (it is the keyboard view either way).
        state.renderer = "list";
        state.view = "list";
        state.notice = t("next.network.renderer.list_only");
        if (state.ui.root) state.ui.root.setAttribute("data-net-renderer", "list");
      } else {
        state.notice = "";
      }
      state.ui.viewport.hidden = state.view === "list";
      state.ui.list.hidden = state.view !== "list";
      // §13.16.6: 重新布局 / 适应视图 are the ONLY controls that recompute or fit.
      if (state.ui.fit) {
        state.ui.fit.textContent = t("next.network.fit_view");
        state.ui.fit.setAttribute("aria-label", t("next.network.fit_view"));
        state.ui.fit.setAttribute("title", t("next.network.fit_view"));
      }
      if (state.ui.relayout) {
        state.ui.relayout.hidden = false;
        state.ui.relayout.textContent = t("next.network.relayout");
        state.ui.relayout.setAttribute("aria-label", t("next.network.relayout"));
        state.ui.relayout.setAttribute("title", t("next.network.relayout"));
      }
      if (!usingRcs) {
        syncCollapsedClasses();
        refreshVisibility();
      }
      buildList();
      syncSelectionV1();
      renderGraphInspector();
      updateCountsLine();
      renderPartial();
      // Fit runs on the FIRST render and on the explicit 适应视图 control only —
      // never as a side effect of a data update.
      if (!usingRcs && state.cy && !patched && !options.restoreCamera) fitGraph();
      if (usingRcs) {
        state.ui.hint.hidden = true;
        if (state.ui.source) state.ui.source.hidden = true;
        if (state.ui.discovery) state.ui.discovery.hidden = true;
      } else {
        state.ui.hint.textContent = state.view === "list"
          ? (state.notice || t("next.network.hint.graph")) : t("next.network.hint.graph");
        state.ui.hint.hidden = false;
      }
    }

    /** The explicit 重新布局 control: the only geometry recomputation. */
    function recomputeLayout() {
      if (!state.graph) return;
      state.positions = Object.create(null);
      state.graphLayout = layoutLayered(state.graph, {
        reference: state.similarityAnalyzed ? state.graphLayout.embedding : null,
      });
      state.positions = freezePositions(state.graphLayout.positions, false);
      renderLayeredGraph({ full: true });
    }

    function selectGraphNode(id, options) {
      options = options || {};
      var node = state.graph && state.graph.byId[id];
      if (!node) return;
      state.selected = { kind: "node", id: String(id) };
      state.selectedNodeId = String(id);
      state.selectedEdgeIndex = null;
      state.focusLost = null;
      var region = state.clusterDisplay && state.clusterDisplay.byMember[node.parent || node.id];
      if (region && region.collapsed && node.id !== region.representative.id) {
        state.clusterFolded[region.id] = false;
        updateClusterCanvas();
      }
      syncSelectionV1();
      renderGraphInspector();
      announce(t("next.network.aria.selected_node_id", {
        layer: t("next.network.layer." + node.layer),
        label: displayName(node),
        identity: abbreviated(node.id),
      }));
      if (context && typeof context.setFocus === "function") {
        // The shell bottom bar reads `taskRef`: publish the task this node really
        // carries so "当前任务" follows the selection. A node without a task never
        // clears an existing task reference (that would be a silent loss).
        var patch = { networkNodeId: String(id) };
        if (node.task && node.task.jobId) {
          patch.taskRef = {
            jobId: String(node.task.jobId),
            attempt: node.task.attempt == null ? null : Number(node.task.attempt),
          };
          if (node.task.taskId) patch.taskRef.taskId = String(node.task.taskId);
        }
        try { context.setFocus(patch, MODULE_ID); } catch (error) { /* read-only host */ }
      }
      // UI-03: selecting only sets the object focus — the inspector is fixed in
      // place and NOTHING navigates. The explicit 查看 3D / 查看任务 controls do.
      // The pre-UI-03 behaviour (publish a preview so a mounted viewer follows
      // focus) stays available behind the compatibility switch.
      if (!options.silent && state.clickCompat === "legacy") {
        openStructureForV1(node, true);
      }
    }

    function selectGraphEdge(id, options) {
      options = options || {};
      var edge = edgeById(id);
      if (!edge) return;
      state.selected = { kind: "edge", id: String(id) };
      state.selectedNodeId = null;
      state.selectedEdgeIndex = null;
      state.focusLost = null;
      syncSelectionV1();
      renderGraphInspector();
      var from = state.graph.byId[edge.from];
      var to = state.graph.byId[edge.to];
      announce(t("next.network.aria.selected_edge", {
        relation: t("next.network.relation." + edge.relation),
        from: from ? displayName(from) : edge.from,
        to: to ? displayName(to) : edge.to,
      }));
      // Same rule as a node: the inspector is the selection; opening the task is
      // an explicit action (or the compatibility behaviour).
      if (!options.silent && state.clickCompat === "legacy") openTaskForV1(edge);
    }

    function clearSelection() {
      var hadSelection = !!state.selected.kind;
      state.selected = { kind: "", id: "" };
      state.selectedNodeId = null;
      state.selectedEdgeIndex = null;
      state.selectedCluster = null;
      state.selectedConnection = null;
      state.focusLost = null;
      if (state.clusterRenderer) {
        state.clusterRenderer.viewport.selectedViewId = null;
        state.clusterRenderer.viewport.selectedConnectionId = null;
        state.clusterRenderer.viewport.selectedEntityId = null;
        state.clusterRenderer.scheduleDraw();
      }
      syncSelectionV1();
      renderGraphInspector();
      if (state.schema === "graph_v1") refreshVisibility();
      if (hadSelection) announce(t("next.network.aria.cleared"));
    }

    function syncSelectionV1() {
      if (state.cy) {
        try {
          state.cy.elements().unselect();
          var id = state.selected.kind ? state.selected.id : "";
          var route = state.selected.kind === "edge" && state.clusterDisplay && state.clusterDisplay.routes[id];
          if (route && !route.internal) id = route.visualId;
          if (id) {
            var element = state.cy.getElementById(id);
            if (element && typeof element.select === "function") element.select();
          }
        } catch (error) { /* selection is visual only */ }
      }
      markListSelection();
    }

    function markListSelection() {
      (state.listRows || []).forEach(function (row) {
        var nodeId = row.getAttribute ? row.getAttribute("data-node-id") : null;
        var isSelected = !!nodeId && state.selected.kind === "node" && state.selected.id === String(nodeId);
        if (row.setAttribute && row.getAttribute) {
          row.setAttribute("aria-selected", isSelected ? "true" : "false");
        }
        if (row.className && row.getAttribute) {
          var base = String(row.className).replace(/\s*is-selected/g, "");
          row.className = isSelected ? base + " is-selected" : base;
        }
      });
    }

    function toggleLane(laneId) {
      var main = state.graph && state.graph.schema === UNIFIED_GRAPH_SCHEMA && state.presentation === "main";
      setLaneExpanded(laneId, main ? !localExpanded[laneId] : !isExpanded(laneId));
    }

    function setLaneExpanded(laneId, expanded) {
      if (!state.graph || !state.graph.laneById[laneId]) return;
      localExpanded[laneId] = !!expanded;
      state.expanded[laneId] = !!expanded;
      syncCollapsedClasses();
      refreshVisibility();
      buildList();
      renderGraphInspector();
    }

    function setAllExpanded(expanded) {
      if (!state.graph) return;
      state.graph.lanes.forEach(function (lane) { state.expanded[lane.id] = !!expanded; localExpanded[lane.id] = !!expanded; });
      syncCollapsedClasses();
      refreshVisibility();
      buildList();
      renderGraphInspector();
    }

    function toggleView() {
      setView(state.view === "list" ? "graph" : "list");
    }

    function setView(view) {
      var wantList = view === "list";
      if (!state.cy) wantList = true;
      state.view = wantList ? "list" : "graph";
      if (state.ui.viewToggle) {
        state.ui.viewToggle.textContent = state.view === "list"
          ? t("next.network.view.graph") : t("next.network.view.list");
        state.ui.viewToggle.setAttribute("aria-label", state.ui.viewToggle.textContent);
        state.ui.viewToggle.setAttribute("aria-pressed", state.view === "list" ? "true" : "false");
      }
      state.ui.viewport.hidden = state.view === "list";
      state.ui.list.hidden = state.view !== "list";
      if (state.view === "list") buildList();
      else if (state.cy) { try { state.cy.resize(); } catch (error) { /* detached */ } }
      updateCountsLine();
      state.ui.hint.textContent = state.view === "list"
        ? (state.notice || t("next.network.hint.graph")) : t("next.network.hint.graph");
    }

    function toggleFocusMode() {
      state.focusMode = !state.focusMode;
      if (state.ui.focusToggle) {
        state.ui.focusToggle.textContent = state.focusMode
          ? t("next.network.focus.off") : t("next.network.focus.on");
        state.ui.focusToggle.setAttribute("aria-label", state.ui.focusToggle.textContent);
        state.ui.focusToggle.setAttribute("aria-pressed", state.focusMode ? "true" : "false");
      }
      refreshVisibility();
      buildList();
    }

    function toggleFilter(group, key) {
      var bucket = state.filters[group];
      if (!bucket || !(key in bucket)) return;
      bucket[key] = !bucket[key];
      var chip = group === "layers"
        ? (state.ui.layerChips && state.ui.layerChips[key])
        : (state.ui.relationChips && state.ui.relationChips[key]);
      if (chip) chip.setAttribute("aria-pressed", bucket[key] ? "true" : "false");
      refreshVisibility();
      buildList();
    }

    /**
     * 更多层级 / 收起到主图 — the expert control of §13.16.6. This is a
     * PRESENTATION transform: it patches classes on the live canvas and re-labels
     * the inspector/list. It never issues a project-network request and never
     * runs a layout, so the camera and every node position survive the toggle.
     */
    function togglePresentation() {
      state.presentation = state.presentation === "expert" ? "main" : "expert";
      syncPresentationToggle();
      if (state.cy) applyPresentationToCy();
      buildList();
      updateCountsLine();
      renderGraphInspector();
      announce(t("next.network.aria.presentation", {
        layer: state.presentation === "main"
          ? t("next.network.presentation.main") : t("next.network.presentation.expert"),
      }));
    }

    function syncPresentationToggle() {
      var toggle = state.ui.presentationToggle;
      if (toggle) {
        var label = state.presentation === "main"
          ? t("next.network.presentation.more") : t("next.network.presentation.fewer");
        toggle.textContent = label;
        toggle.setAttribute("aria-label", label);
        toggle.setAttribute("title", state.presentation === "main"
          ? t("next.network.presentation.main_note") : t("next.network.presentation.expert_note"));
        toggle.setAttribute("aria-pressed", state.presentation === "expert" ? "true" : "false");
        toggle.setAttribute("data-net-presentation", state.presentation);
      }
      if (state.ui.root) state.ui.root.setAttribute("data-net-presentation", state.presentation);
    }

    /* ── hover preview (read-only, cache-only) ─────────────────────────── */

    /**
     * Look for an ALREADY PREPARED 2D depiction. Sources, in order:
     *   1. an injected `deps.depictionSource` with a synchronous, cache-only
     *      `peek({digest, version, theme})` — a miss is a miss, never a prepare;
     *   2. `metadata.depiction` the graph read already carried.
     * There is no third source: §13.16.10 confirms no depiction endpoint exists,
     * so the panel shows the explicit unavailable state instead of a fake image.
     */
    function depictionFor(node) {
      if (!node) return null;
      var theme = state.theme || "dark";
      var key = depictionKey(node, theme);
      if (!key) return null;
      if (Object.prototype.hasOwnProperty.call(state.depictionCache, key)) {
        return state.depictionCache[key];
      }
      var found = null;
      if (depictionSource && typeof depictionSource.peek === "function") {
        try {
          found = depictionSource.peek({
            digest: text(node.structure_checksum) || text(node.molecule_key) || text(node.id),
            version: node.metadata && node.metadata.depiction ? text(node.metadata.depiction.version) : "0",
            theme: theme,
          }) || null;
        } catch (error) {
          found = null;
        }
      }
      if (!found) {
        var raw = node.metadata && node.metadata.depiction ? node.metadata.depiction : null;
        if (raw && typeof raw === "object") {
          var svg = safeDepictionSvg(raw.svg);
          if (svg) found = { svg: svg, version: text(raw.version), theme: theme };
        }
      }
      state.depictionCache[key] = found;
      state.depictionCacheOrder.push(key);
      while (state.depictionCacheOrder.length > HOVER_CACHE_MAX) {
        var oldest = state.depictionCacheOrder.shift();
        delete state.depictionCache[oldest];
      }
      return found;
    }

    function hoverCounts(node) {
      if (!node || !state.graph) return { structures: 0, tasks: 0 };
      var lane = node.layer === "species" ? state.graph.laneById[node.id] : null;
      var structures = lane ? lane.children.length : (node.layer === "structure" ? 1 : 0);
      var jobs = taskJobIds(node, lane ? lane.children : []);
      return { structures: structures, tasks: jobs.length };
    }

    /** Viewport size in CSS px, used only for the hover-card collision clamp. */
    function viewportMetrics() {
      var view = state.ui.viewport || {};
      var width = Number(view.clientWidth) || Number(view.offsetWidth) || 0;
      var height = Number(view.clientHeight) || Number(view.offsetHeight) || 0;
      if (!width && state.cy && typeof state.cy.width === "function") width = Number(state.cy.width()) || 0;
      if (!height && state.cy && typeof state.cy.height === "function") height = Number(state.cy.height()) || 0;
      return { width: width, height: height };
    }

    /**
     * Anchor of the hover card in viewport coordinates: the rendered box centre
     * and a radius that clears the object (60 px ball in the main graph, the card
     * half-height in the expert view). Renderer-agnostic: no layout, no camera
     * change — this only READS the current position.
     */
    function hoverAnchor(nodeId) {
      var cy = state.cy;
      if (!cy || typeof cy.getElementById !== "function") return null;
      var element = cy.getElementById(nodeId);
      if (!element || (typeof element.empty === "function" && element.empty())) return null;
      var point = null;
      if (typeof element.renderedPosition === "function") {
        try { point = element.renderedPosition(); } catch (error) { point = null; }
      }
      if (!point && typeof element.position === "function") {
        var local = element.position();
        var zoom = typeof cy.zoom === "function" ? Number(cy.zoom()) : 1;
        if (!isFinite(zoom) || zoom <= 0) zoom = 1;
        var pan = typeof cy.pan === "function" ? cy.pan() : null;
        point = {
          x: (Number(local.x) || 0) * zoom + ((pan && Number(pan.x)) || 0),
          y: (Number(local.y) || 0) * zoom + ((pan && Number(pan.y)) || 0),
        };
      }
      if (!point) return null;
      var height = typeof element.data === "function" ? Number(element.data("h")) : 0;
      var radius = state.presentation === "expert" && height > SPECIES_BALL_D
        ? Math.min(height, 140) / 2 : SPECIES_BALL_D / 2;
      return { x: Number(point.x) || 0, y: Number(point.y) || 0, radius: radius };
    }

    /** Place the card off the object and inside the viewport (collision clamp). */
    function placeHoverCard(nodeId) {
      var box = state.ui.hover;
      if (!box) return;
      var anchor = hoverAnchor(nodeId);
      if (!anchor) {
        box.removeAttribute("data-net-hover-side");
        box.removeAttribute("data-net-hover-left");
        box.removeAttribute("data-net-hover-top");
        return;
      }
      var card = {
        width: Number(box.offsetWidth) || HOVER_W,
        height: Number(box.offsetHeight) || HOVER_EST_H,
      };
      var placed = hoverPlacement(anchor, viewportMetrics(), card);
      box.setAttribute("data-net-hover-side", placed.side);
      box.setAttribute("data-net-hover-left", String(Math.round(placed.left)));
      box.setAttribute("data-net-hover-top", String(Math.round(placed.top)));
      if (box.style) {
        box.style.left = Math.round(placed.left) + "px";
        box.style.top = Math.round(placed.top) + "px";
      }
    }

    /** 180 ms of stable hovering, then render — all from data already in hand. */
    function scheduleHover(nodeId) {
      var hover = state.hover;
      // A pinned card is the user's explicit choice: hovering another object must
      // not yank it away. It closes through Esc, the × control or a blank tap.
      if (hover.pinned) return;
      if (hover.nodeId === nodeId && hover.visible) return;
      if (hover.hideTimer != null && typeof clearTimeout === "function") clearTimeout(hover.hideTimer);
      hover.hideTimer = null;
      cancelHover();
      hover.nodeId = String(nodeId);
      hover.token += 1;
      var token = hover.token;
      hover.generation = state.generation;
      hover.projectId = state.projectId;
      if (typeof setTimeout !== "function") { showHover(String(nodeId), token); return; }
      hover.timer = setTimeout(function () {
        hover.timer = null;
        if (state.disposed || !state.mounted) return;
        if (hover.pinned) return;
        if (hover.token !== token || hover.nodeId !== nodeId) return;
        if (hover.generation !== state.generation || hover.projectId !== state.projectId) return;
        showHover(String(nodeId), token);
      }, HOVER_DELAY_MS);
    }

    /** Grace period so the pointer can travel from the object into the card. */
    function scheduleHoverHide() {
      var hover = state.hover;
      if (!hover.visible || hover.pinned) return;
      if (hover.hideTimer != null) return;
      if (typeof setTimeout !== "function") { cancelHover(); return; }
      hover.hideTimer = setTimeout(function () {
        hover.hideTimer = null;
        if (state.disposed || state.hover.pinned) return;
        cancelHover();
      }, HOVER_HIDE_GRACE_MS);
    }

    function cancelHover(options) {
      options = options || {};
      var hover = state.hover;
      // A pinned card ignores hover-out; only Esc / × / background tap (force)
      // close it.
      if (hover.pinned && options.force !== true) return;
      hover.pinned = false;
      hover.token += 1;
      if (hover.timer != null && typeof clearTimeout === "function") {
        clearTimeout(hover.timer);
      }
      hover.timer = null;
      if (hover.hideTimer != null && typeof clearTimeout === "function") {
        clearTimeout(hover.hideTimer);
      }
      hover.hideTimer = null;
      hover.nodeId = "";
      var wasVisible = hover.visible;
      hover.visible = false;
      if (state.ui.hover) {
        state.ui.hover.hidden = true;
        state.ui.hover.setAttribute("data-net-hover", "empty");
        state.ui.hover.setAttribute("data-net-hover-pinned", "false");
        state.ui.hover.removeAttribute("data-net-hover-side");
        state.ui.hover.removeAttribute("data-net-hover-left");
        state.ui.hover.removeAttribute("data-net-hover-top");
        if (state.ui.hover.style) {
          state.ui.hover.style.left = "";
          state.ui.hover.style.top = "";
        }
        state.ui.hover.replaceChildren();
      }
      // The conformer window hangs off a hover row: a closed card closes it too.
      if (!options.keepConformer) closeConformerWindow();
      if (options.restoreFocus && wasVisible && state.ui.canvas && typeof state.ui.canvas.focus === "function") {
        try { state.ui.canvas.focus(); } catch (error) { /* focus unsupported */ }
      }
    }

    function keepHover() {
      var hover = state.hover;
      if (hover.hideTimer != null && typeof clearTimeout === "function") clearTimeout(hover.hideTimer);
      hover.hideTimer = null;
    }

    /**
     * Pin the card for the current object (click / Enter / touch). The keyboard
     * and touch entries are equivalent to the pointer one: they open the SAME
     * card over already-loaded data.
     */
    function pinHover(nodeId) {
      var node = state.graph && state.graph.byId[nodeId];
      if (!node) return;
      var hover = state.hover;
      if (hover.hideTimer != null && typeof clearTimeout === "function") clearTimeout(hover.hideTimer);
      hover.hideTimer = null;
      if (hover.timer != null && typeof clearTimeout === "function") clearTimeout(hover.timer);
      hover.timer = null;
      hover.pinned = true;
      hover.token += 1;
      hover.generation = state.generation;
      hover.projectId = state.projectId;
      showHover(String(nodeId), hover.token);
      // No live-region announcement: selection already announced itself, and the
      // pinned card is a visible region (`data-net-hover-pinned`), not a state
      // that replaces the selection message.
    }

    /** Click / Enter / touch entry: a molecule (species) pins its card. */
    function pinSpeciesHover(nodeId) {
      var node = state.graph && state.graph.byId[nodeId];
      if (!node || node.layer !== "species") return;
      pinHover(nodeId);
    }

    function conformerRowText(conf) {
      var label = conf.label || conf.conformer_id || t("next.network.hover.unregistered");
      var line;
      if (conf.rank != null && conf.relative_energy_kj != null) {
        line = t("next.network.hover.conformer", {
          label: label, rank: String(conf.rank), energy: numberText(conf.relative_energy_kj, 2),
        });
      } else if (conf.rank != null) {
        line = t("next.network.hover.conformer_no_energy", { label: label, rank: String(conf.rank) });
      } else if (conf.relative_energy_kj != null) {
        line = label + " · ΔE " + numberText(conf.relative_energy_kj, 2) + " kJ/mol";
      } else {
        line = t("next.network.hover.conformer_no_energy_no_rank", { label: label });
      }
      var source = conf.source_label || conf.source_task_id;
      if (source) line += " · " + source;
      if (conf.selection_reason) line += " · " + conf.selection_reason;
      return line;
    }

    function conformerStatusText(status) {
      var known = {
        available: t("next.network.conformer.status.available"),
        pending: t("next.network.conformer.status.pending"),
        unreadable: t("next.network.conformer.status.unreadable"),
      };
      if (known[status]) return known[status];
      return status || t("next.network.hover.unregistered");
    }

    function conformerField(container, label, value, dataName) {
      var row = el(doc, "div", "acp-net-conformer-row");
      row.appendChild(el(doc, "span", "acp-net-conformer-label", label));
      var cell = el(doc, "span", "acp-net-conformer-value", value == null || value === "" ? "—" : String(value));
      if (dataName) cell.setAttribute("data-net-" + dataName, String(value == null ? "" : value));
      row.appendChild(cell);
      container.appendChild(row);
      return row;
    }

    /**
     * Open the conformer mini window from a key-conformer row. It shows only
     * contract-A fields: source, rank, state, geometry reference/digest and the
     * DFT state. There is NO 3D here — no canvas, no WebGL, no XYZ read.
     */
    function openConformerWindow(node, conf) {
      if (!node || !conf) return;
      var box = state.ui.conformer;
      if (!box) return;
      state.conformer = { nodeId: node.id, conformer: conf };
      box.replaceChildren();
      box.hidden = false;
      box.setAttribute("data-net-conformer", "ready");
      box.setAttribute("data-net-conformer-node", node.id);
      box.setAttribute("data-net-conformer-id", conf.conformer_id || conf.label || "");
      var label = conf.label || conf.conformer_id || t("next.network.hover.unregistered");
      box.setAttribute("aria-label", t("next.network.conformer.title", { name: displayName(node), label: label }));

      var head = el(doc, "div", "acp-net-conformer-head");
      head.appendChild(el(doc, "h4", "acp-net-conformer-title",
        t("next.network.conformer.title", { name: displayName(node), label: label })));
      var close = el(doc, "button", "acp-net-conformer-close", "×");
      close.type = "button";
      close.setAttribute("data-net-action", "conformer-close");
      close.setAttribute("aria-label", t("next.network.conformer.close"));
      bindOnce(close, "click", function (event) {
        if (event && typeof event.stopPropagation === "function") event.stopPropagation();
        closeConformerWindow({ restoreFocus: true });
      });
      head.appendChild(close);
      box.appendChild(head);

      var facts = el(doc, "dl", "acp-net-conformer-facts");
      conformerField(facts, t("next.network.conformer.source"),
        conf.source_label || conf.source_task_id || t("next.network.hover.unregistered"), "conformer-source");
      conformerField(facts, t("next.network.conformer.rank"),
        conf.rank == null ? t("next.network.hover.unregistered") : String(conf.rank), "conformer-rank");
      conformerField(facts, t("next.network.conformer.status"),
        conformerStatusText(conf.status), "conformer-status");
      var grefLabel = (conf.geometry_ref && typeof conf.geometry_ref === "object")
        ? text(conf.geometry_ref.path || conf.geometry_ref.entryId || conf.geometry_ref.kind)
        : text(conf.geometry_ref);
      conformerField(facts, t("next.network.conformer.geometry"),
        grefLabel || t("next.network.hover.unregistered"), "conformer-geometry");
      conformerField(facts, t("next.network.conformer.digest"),
        conf.geometry_sha256 || t("next.network.hover.unregistered"), "conformer-digest");
      if (conf.method_label) conformerField(facts, t("next.network.conformer.method"), conf.method_label);
      // DFT: only the honest state label. No 0 values, no fake numbers, no fake
      // energies — the adapter is not connected yet.
      var dft = dftInfo(node);
      var dftRow = conformerField(facts, t("next.network.conformer.dft"), dft.label, "dft");
      dftRow.setAttribute("data-net-dft-status", dft.status);
      box.appendChild(facts);

      box.appendChild(el(doc, "p", "acp-net-conformer-note", t("next.network.conformer.note")));
      var commands = commandsRef();
      // An external RPH-P snapshot has no ACP structureRef/jobId: navigating to
      // the shared viewer would land on "unknown structureRef.kind" (the honest
      // but useless failure state). Say WHY it cannot open instead.
      var external = !!(window.ACPRphPSnapshotSource &&
        typeof window.ACPRphPSnapshotSource.isExternalProjectId === "function" &&
        window.ACPRphPSnapshotSource.isExternalProjectId(state.projectId));
      var canOpen = !!(conf.geometry_ref && commands && typeof commands.openStructure === "function" && !external);
      var open = el(doc, "button", "acp-net-conformer-open", t("next.network.conformer.open_3d"));
      open.type = "button";
      open.setAttribute("data-net-action", "conformer-open-3d");
      var unavailableKey = external ? "next.network.conformer.external_unavailable" : "next.network.conformer.no_geometry";
      if (canOpen) {
        bindOnce(open, "click", function (event) {
          if (event && typeof event.stopPropagation === "function") event.stopPropagation();
          openConformerIn3D(node, conf);
        });
      } else {
        // No geometry reference, no dispatcher, or an external snapshot without
        // an ACP structure reference: say so instead of a fake action.
        open.disabled = true;
        open.setAttribute("aria-disabled", "true");
        open.title = t(unavailableKey);
      }
      var actions = el(doc, "div", "acp-net-conformer-actions");
      actions.appendChild(open);
      if (!canOpen) {
        actions.appendChild(el(doc, "p", "acp-net-conformer-warning", t(unavailableKey)));
      }
      box.appendChild(actions);
    }

    function closeConformerWindow(options) {
      options = options || {};
      var box = state.ui.conformer;
      var wasOpen = !!state.conformer;
      state.conformer = null;
      if (box) {
        box.hidden = true;
        box.setAttribute("data-net-conformer", "empty");
        box.removeAttribute("data-net-conformer-node");
        box.removeAttribute("data-net-conformer-id");
        box.replaceChildren();
      }
      if (options.restoreFocus && wasOpen && state.ui.canvas && typeof state.ui.canvas.focus === "function") {
        try { state.ui.canvas.focus(); } catch (error) { /* focus unsupported */ }
      }
    }

    /**
     * Navigate the ONE shared viewer to this conformer's geometry. The command
     * carries the geometry reference plus the network identity; the module never
     * loads XYZ itself and never creates a Viewer/WebGL context.
     */
    function openConformerIn3D(node, conf) {
      if (!node || !conf) return;
      var commands = commandsRef();
      if (!commands || typeof commands.openStructure !== "function") return;
      var ref = { nodeId: String(node.id), source: MODULE_ID };
      if (state.projectId) ref.projectId = state.projectId;
      if (node.layer !== "species" && node.structure_checksum) ref.contentChecksum = node.structure_checksum;
      else if (node.molecule_key) ref.moleculeIdentityKey = node.molecule_key;
      else if (node.structure_checksum) ref.contentChecksum = node.structure_checksum;
      if (node.task && node.task.jobId) ref.jobId = node.task.jobId;
      if (conf.conformer_id) ref.conformerId = conf.conformer_id;
      if (conf.source_task_id) ref.conformerSourceTaskId = conf.source_task_id;
      if (conf.geometry_ref) {
        ref.geometryRef = conf.geometry_ref;
        if (typeof conf.geometry_ref === "object" && conf.geometry_ref.kind) {
          ref.kind = String(conf.geometry_ref.kind);
          if (conf.geometry_ref.projectId) ref.projectId = String(conf.geometry_ref.projectId);
          if (conf.geometry_ref.path) ref.path = String(conf.geometry_ref.path);
          if (conf.geometry_ref.frameIndex != null) ref.frameIndex = conf.geometry_ref.frameIndex;
        }
      }
      if (conf.geometry_sha256) ref.geometryDigest = conf.geometry_sha256;
      try { commands.openStructure(ref); } catch (error) { /* navigation is best-effort */ }
    }

    /**
     * Render the hover preview. Every value here already exists in the loaded
     * graph — the preview never prepares a depiction, runs QC, scans the graph,
     * publishes WorkspaceContext, touches the viewer, runs ELK or moves a node.
     */
    function showHover(nodeId, token) {
      var node = state.graph && state.graph.byId[nodeId];
      var box = state.ui.hover;
      if (!node || !box) return;
      if (token != null && token !== state.hover.token) return;
      var reaction = node.layer === "transition_state"
        ? reactionById(state.reactions || [], node.id) : null;
      var counts = hoverCounts(node);
      var missing = missingEvidence(node, {
        reaction: reaction,
        conformers: state.graph.orphans && state.graph.orphans.conformer
          ? state.graph.orphans.conformer.length : 0,
      });
      var depiction = depictionFor(node);
      var facts = speciesFacts(node);
      var conformers = conformerList(node);

      box.replaceChildren();
      box.hidden = false;
      box.setAttribute("data-net-hover", depiction ? "ready" : "unavailable");
      box.setAttribute("data-net-hover-node", node.id);
      box.setAttribute("data-net-hover-pinned", state.hover.pinned ? "true" : "false");
      box.setAttribute("aria-label", t("next.network.hover.region", { label: displayName(node) }));

      var head = el(doc, "div", "acp-net-hover-head");
      head.appendChild(el(doc, "span", "acp-net-hover-name", displayName(node)));
      head.appendChild(el(doc, "span", "acp-net-hover-type", t("next.network.layer." + node.layer)));
      var close = el(doc, "button", "acp-net-hover-close", "×");
      close.type = "button";
      close.setAttribute("data-net-action", "hover-close");
      close.setAttribute("aria-label", t("next.network.hover.close"));
      bindOnce(close, "click", function (event) {
        if (event && typeof event.stopPropagation === "function") event.stopPropagation();
        cancelHover({ force: true, restoreFocus: true });
        announce(t("next.network.aria.hover_closed"));
      });
      head.appendChild(close);
      box.appendChild(head);

      var plate = el(doc, "div", "acp-net-hover-2d");
      if (depiction) {
        plate.setAttribute("data-net-depiction", "ready");
        plate.innerHTML = depiction.svg;
      } else {
        // Explicit缺省 state. The 3D view is never substituted.
        plate.setAttribute("data-net-depiction", "unavailable");
        plate.appendChild(el(doc, "p", "acp-net-hover-unavailable", t("next.network.hover.unavailable")));
        plate.appendChild(el(doc, "p", "acp-net-hover-note", t("next.network.hover.unavailable_note")));
      }
      box.appendChild(plate);

      // Contract A identity line: formula · charge · multiplicity, missing values
      // named as 未登记 (never 0 or 1).
      var identityLine = el(doc, "p", "acp-net-hover-identity",
        t("next.network.hover.identity", {
          formula: factText(facts.formula),
          charge: factText(facts.charge),
          multiplicity: factText(facts.multiplicity),
        }));
      box.appendChild(identityLine);

      // Key conformers: at most three, copied from metadata; empty = 未登记构象.
      if (node.layer === "species" || conformers.length) {
        var conformerBox = el(doc, "div", "acp-net-hover-conformers");
        conformerBox.setAttribute("data-net-conformers", conformers.length ? "ready" : "empty");
        conformerBox.appendChild(el(doc, "p", "acp-net-hover-conformers-title",
          t("next.network.hover.conformers")));
        if (!conformers.length) {
          conformerBox.appendChild(el(doc, "p", "acp-net-hover-no-conformers",
            t("next.network.hover.no_conformers")));
        } else {
          conformers.forEach(function (conf) {
            var button = el(doc, "button", "acp-net-hover-conformer", conformerRowText(conf));
            button.type = "button";
            button.setAttribute("data-net-conformer-id", conf.conformer_id || conf.label || "");
            button.setAttribute("aria-label", t("next.network.hover.conformer_open", {
              label: conf.label || conf.conformer_id || t("next.network.hover.unregistered"),
            }));
            bindOnce(button, "click", function (event) {
              if (event && typeof event.stopPropagation === "function") event.stopPropagation();
              openConformerWindow(node, conf);
            });
            conformerBox.appendChild(button);
          });
        }
        box.appendChild(conformerBox);
      }

      var factList = el(doc, "ul", "acp-net-hover-facts");
      var claim = claimText(node.claim);
      if (claim) {
        factList.appendChild(el(doc, "li", "acp-net-hover-fact acp-net-hover-claim is-claim-" + node.claim.key,
          t("next.network.hover.claim", { claim: claim })));
      }
      factList.appendChild(el(doc, "li", "acp-net-hover-fact",
        t("next.network.hover.structures", { count: counts.structures })));
      factList.appendChild(el(doc, "li", "acp-net-hover-fact",
        t("next.network.hover.tasks", { count: counts.tasks })));
      if (missing.length) {
        factList.appendChild(el(doc, "li", "acp-net-hover-fact is-missing",
          t("next.network.hover.missing", { items: missing.join(" · ") })));
      }
      box.appendChild(factList);
      var foot = t("next.network.hover.escape");
      if (state.hover.pinned) foot += " · " + t("next.network.hover.pinned");
      box.appendChild(el(doc, "p", "acp-net-hover-foot", foot));
      state.hover.visible = true;
      state.hover.nodeId = node.id;
      placeHoverCard(node.id);
    }

    /* ── inspector ─────────────────────────────────────────────────────── */

    function claimLabel(claim) {
      if (!claim || claim.key === "none") return t("next.network.claim.none");
      if (claim.key === "unknown") return t("next.network.claim.unknown", { value: claim.raw });
      return t("next.network.claim." + claim.key);
    }

    /** Never upgrades a claim: unknown/absent levels are shown as they are. */
    function identityLabel(kind) {
      if (!kind) return "—";
      if (kind === "molecule_v1" || kind === "structure_content_v1" || kind === "unidentified") {
        return t("next.network.identity." + kind);
      }
      return kind;
    }

    function detailLinkRow(container, label, valueText, onClick) {
      var row = el(doc, "div", "acp-net-detail-row");
      row.appendChild(el(doc, "span", "acp-net-detail-label", label));
      var button = el(doc, "button", "acp-net-detail-link", valueText);
      button.type = "button";
      bindOnce(button, "click", onClick);
      row.appendChild(button);
      container.appendChild(row);
      return row;
    }

    function inspectorAction(container, labelKey, onClick) {
      var button = el(doc, "button", "acp-btn acp-btn--ghost acp-net-inspector-action", t(labelKey));
      button.type = "button";
      button.setAttribute("data-net-inspector-action", labelKey);
      bindOnce(button, "click", onClick);
      container.appendChild(button);
      return button;
    }

    function canOpenStructure(node) {
      if (node && ["reaction_step", "task_record", "reference"].indexOf(node.layer) !== -1) return false;
      return !!(node && (node.molecule_key || node.structure_checksum || node.id));
    }

    function inspectorSection(container, titleKey) {
      var section = el(doc, "section", "acp-net-inspector-section");
      section.setAttribute("data-net-section", titleKey);
      section.appendChild(el(doc, "h5", "acp-net-inspector-section-title", t(titleKey)));
      container.appendChild(section);
      return section;
    }

    /**
     * Long ids live in a COLLAPSIBLE, COPYABLE area: the value stays selectable
     * (no `select-none` anywhere) and the copy button uses the clipboard when the
     * host exposes one — a missing clipboard is reported, never faked.
     */
    function idBlock(container, entries) {
      if (!entries.length) return;
      var block = el(doc, "div", "acp-net-idblock");
      var toggle = el(doc, "button", "acp-net-idblock-toggle", t("next.network.inspector.ids_show"));
      toggle.type = "button";
      toggle.setAttribute("aria-expanded", "false");
      toggle.setAttribute("data-net-action", "ids-toggle");
      var body = el(doc, "dl", "acp-net-idblock-body");
      body.hidden = true;
      bindOnce(toggle, "click", function () {
        var open = toggle.getAttribute("aria-expanded") === "true";
        toggle.setAttribute("aria-expanded", open ? "false" : "true");
        toggle.textContent = open
          ? t("next.network.inspector.ids_show") : t("next.network.inspector.ids_hide");
        body.hidden = open;
      });
      entries.forEach(function (entry) {
        var row = el(doc, "div", "acp-net-idblock-row");
        row.appendChild(el(doc, "dt", "acp-net-detail-label", entry.label));
        var value = el(doc, "dd", "acp-net-idblock-value", entry.value);
        value.setAttribute("data-net-id", entry.key);
        row.appendChild(value);
        var copy = el(doc, "button", "acp-net-idblock-copy", t("next.network.inspector.copy"));
        copy.type = "button";
        copy.setAttribute("data-net-copy", entry.value);
        copy.setAttribute("aria-label", t("next.network.inspector.copy") + " " + entry.label);
        bindOnce(copy, "click", function () { copyValue(entry.value, copy); });
        row.appendChild(copy);
        body.appendChild(row);
      });
      block.appendChild(toggle);
      block.appendChild(body);
      container.appendChild(block);
    }

    function copyValue(value, button) {
      var clipboard = typeof navigator !== "undefined" && navigator ? navigator.clipboard : null;
      if (!clipboard || typeof clipboard.writeText !== "function") {
        if (button) button.textContent = t("next.network.inspector.copy_failed");
        return;
      }
      try {
        Promise.resolve(clipboard.writeText(String(value))).then(function () {
          if (button) button.textContent = t("next.network.inspector.copied");
        }).catch(function () {
          if (button) button.textContent = t("next.network.inspector.copy_failed");
        });
      } catch (error) {
        if (button) button.textContent = t("next.network.inspector.copy_failed");
      }
    }

    /** 2D structure block of the fixed inspector — same cache-only rule as hover. */
    function depictionBlock(container, node) {
      var depiction = depictionFor(node);
      var plate = el(doc, "div", "acp-net-inspector-2d");
      if (depiction) {
        plate.setAttribute("data-net-depiction", "ready");
        plate.innerHTML = depiction.svg;
      } else {
        plate.setAttribute("data-net-depiction", "unavailable");
        plate.appendChild(el(doc, "p", "acp-net-hover-unavailable", t("next.network.hover.unavailable")));
        plate.appendChild(el(doc, "p", "acp-net-hover-note", t("next.network.hover.unavailable_note")));
      }
      container.appendChild(plate);
      return plate;
    }

    function taskPills(container, node, lane) {
      var group = inspectorSection(container, "next.network.inspector.section_tasks");
      var bindings = structureTaskBindings(node);
      if (bindings.length) {
        bindings.forEach(function (binding) {
          var role = t("next.network.task_attachment." + binding.structure_role);
          var label = text(binding.workflow || binding.label || binding.task_id);
          var attempt = binding.binding_attempt;
          var ref = binding.current_task_ref;
          detailRow(group, role + " · " + label, Number.isInteger(attempt) && attempt > 0
            ? "attempt " + attempt : t("next.network.task_attachment.unknown"));
          if (ref && typeof ref.job_id === "string" && Number.isInteger(ref.attempt) && ref.attempt > 0) {
            detailLinkRow(group, binding.task_id, t("next.network.task_attachment.current", { attempt: ref.attempt }),
              function () { openTaskRef({ jobId: ref.job_id, attempt: ref.attempt }); });
          }
        });
        return;
      }
      var pills = el(doc, "div", "acp-net-pills");
      var jobs = taskJobIds(node, lane ? lane.children : []);
      var attemptOf = Object.create(null);
      function note(n) {
        if (n && n.task && n.task.jobId && n.task.attempt != null) attemptOf[n.task.jobId] = n.task.attempt;
      }
      note(node);
      if (lane) lane.children.forEach(note);
      jobs.forEach(function (jobId) {
        var pill = el(doc, "button", "acp-net-pill", jobId + (attemptOf[jobId] != null ? " · a" + attemptOf[jobId] : ""));
        pill.type = "button";
        pill.setAttribute("data-net-pill", jobId);
        pill.setAttribute("title", t("next.network.inspector.view_task"));
        bindOnce(pill, "click", function () {
          openTaskRef({ jobId: jobId, attempt: attemptOf[jobId] == null ? null : attemptOf[jobId] });
        });
        pills.appendChild(pill);
      });
      if (!jobs.length) group.hidden = true;
      else group.appendChild(pills);
    }

    function structuresGroup(container, node, lane) {
      var group = inspectorSection(container, "next.network.inspector.section_structures");
      var children = lane ? lane.children : (node.layer === "structure" ? [node] : []);
      var conformers = state.graph.orphans && state.graph.orphans.conformer
        ? state.graph.orphans.conformer.length : 0;
      if (children.length) {
        var list = el(doc, "ul", "acp-net-structures");
        children.forEach(function (child, index) {
          var item = el(doc, "li", "acp-net-structures-item");
          var link = el(doc, "button", "acp-net-detail-link", child.label);
          link.type = "button";
          link.setAttribute("data-net-structure", child.id);
          bindOnce(link, "click", function () { selectGraphNode(child.id, { silent: true }); });
          item.appendChild(link);
          item.appendChild(el(doc, "span", "acp-net-detail-label",
            t("next.network.inspector.structure_of", { index: index + 1, total: children.length })));
          list.appendChild(item);
        });
        group.appendChild(list);
      }
      if (!children.length) group.hidden = true;
      // No conformer nodes yet → say so. Each structure keeps its own name; it is
      // never renamed into a conformer it was not clustered into.

    }

    function renderGraphInspector() {
      var container = state.ui.detail;
      if (!container) return;
      container.replaceChildren();
      var selected = state.selected;
      if (!selected.kind) {
        container.hidden = true;
        container.setAttribute("data-net-inspector", "empty");
        renderFocusLost();
        return;
      }
      container.hidden = false;
      container.setAttribute("data-net-inspector", selected.kind);
      var close = el(doc, "button", "acp-net-inspector-close", "✕");
      close.type = "button";
      close.setAttribute("aria-label", t("next.network.inspector.clear"));
      bindOnce(close, "click", clearSelection);
      var header = el(doc, "div", "acp-net-inspector-head");
      header.appendChild(el(doc, "h4", "acp-net-inspector-title", ""));
      header.appendChild(close);
      container.appendChild(header);
      var title = header.children[0];
      // A fixed inspector: selecting changes WHAT is shown, never WHERE the panel
      // is and never the workspace.
      container.setAttribute("data-net-inspector-fixed", "true");

      if (selected.kind === "cluster" && state.selectedCluster) {
        renderClusterInspector(container, title, state.selectedCluster);
      } else if (selected.kind === "connection" && state.selectedConnection) {
        renderConnectionInspector(container, title, state.selectedConnection);
      } else if (selected.kind === "node") renderNodeInspector(container, title, state.graph.byId[selected.id]);
      else renderEdgeInspector(container, title, edgeById(selected.id));
      renderFocusLost();
    }

    function renderClusterInspector(container, title, cluster) {
      if (!cluster) { container.hidden = true; return; }
      title.textContent = cluster.label || cluster.id;
      var levelName = cluster.level === 3 ? "L3 机理簇" : cluster.level === 2 ? "L2 反应体系" : cluster.level === 1 ? "L1 分子物种" : "L0 几何构象";
      var badges = el(doc, "p", "acp-net-inspector-badges");
      badges.appendChild(el(doc, "span", "acp-net-badge", levelName));
      if (cluster.metrics && cluster.metrics.family) {
        badges.appendChild(el(doc, "span", "acp-net-badge", String(cluster.metrics.family)));
      }
      if (cluster.metrics && cluster.metrics.claimStatus) {
        badges.appendChild(el(doc, "span", "acp-net-badge", String(cluster.metrics.claimStatus)));
      }
      container.appendChild(badges);
      detailRow(container, "Cluster ID", cluster.id);
      if (cluster.entityRef) detailRow(container, "科学对象引用", cluster.entityRef);
      if (cluster.metrics && cluster.metrics.coverage != null) {
        detailRow(container, "计算覆盖率", Math.round(Number(cluster.metrics.coverage) * 100) + "%");
      }
      if (state.clusterModel && globalThis.ACPClusterModel) {
        var stat = globalThis.ACPClusterModel.computeClusterStatistic(state.clusterModel, cluster.id, "coverage");
        if (stat) {
          detailRow(container, "唯一物种样本数", String(stat.totalCount));
        }
        var children = state.clusterModel.getChildren(cluster.id);
        if (children.length) {
          var group = inspectorSection(container, "next.network.inspector.children");
          children.slice(0, 18).forEach(function (child) {
            detailLinkRow(group, "L" + child.level, child.label || child.id, function () {
              if (state.clusterRenderer) state.clusterRenderer.focusCluster(child.id, true);
              if (child.level === 1 && child.entityRef && state.graph && state.graph.byId[child.entityRef]) {
                selectGraphNode(child.entityRef, { silent: true });
              } else {
                state.selectedCluster = child;
                state.selected = { kind: "cluster", id: child.id };
                renderGraphInspector();
              }
            });
          });
        }
      }
      var actions = el(doc, "div", "acp-net-inspector-actions");
      container.appendChild(actions);
      var focusBtn = el(doc, "button", "acp-net-pill", "聚焦该区域");
      focusBtn.type = "button";
      on(focusBtn, "click", function () {
        if (state.clusterRenderer) state.clusterRenderer.focusCluster(cluster.id, true);
      });
      actions.appendChild(focusBtn);
      inspectorAction(actions, "next.network.inspector.clear", clearSelection);
    }

    function renderConnectionInspector(container, title, conn) {
      if (!conn) { container.hidden = true; return; }
      title.textContent = conn.label || conn.id;
      var badges = el(doc, "p", "acp-net-inspector-badges");
      badges.appendChild(el(doc, "span", "acp-net-badge", conn.kind === "shared_species" ? "跨簇共享物种" : "反应步骤"));
      badges.appendChild(el(doc, "span", "acp-net-badge", conn.status || "observed"));
      container.appendChild(badges);
      detailRow(container, "连接 ID", conn.id);
      if (conn.reactionRefs && conn.reactionRefs.length) {
        detailRow(container, "反应步骤引用", conn.reactionRefs.join(", "));
      }
      var parts = conn.participants || [];
      parts.forEach(function (p) {
        var node = state.graph && state.graph.byId[p.entityId];
        detailLinkRow(container, p.role || "participant", node ? displayName(node) : p.entityId, function () {
          if (node) selectGraphNode(node.id, { silent: true });
        });
      });
      var actions = el(doc, "div", "acp-net-inspector-actions");
      container.appendChild(actions);
      inspectorAction(actions, "next.network.inspector.clear", clearSelection);
    }

    /** Deleted/merged focus: an explanation plus the available alternatives —
     *  never a jump to a different object that merely shares the name. */
    function renderFocusLost() {
      var previous = state.ui.focusLostBox;
      if (previous && previous.parentNode && typeof previous.parentNode.removeChild === "function") {
        try { previous.parentNode.removeChild(previous); } catch (error) { /* already gone */ }
      }
      state.ui.focusLostBox = null;
      var lost = state.focusLost;
      if (!lost || !state.ui.detail || !state.ui.controls) return;
      var box = el(doc, "div", "acp-net-focus-lost");
      box.setAttribute("data-net-focus-lost", lost.id || "unknown");
      box.appendChild(el(doc, "p", "acp-net-focus-lost-title", t("next.network.focus.missing_title")));
      if (lost.label) box.appendChild(el(doc, "p", "acp-net-focus-lost-value", lost.label));
      box.appendChild(el(doc, "p", "acp-net-focus-lost-note", t("next.network.focus.missing_note")));
      var alternatives = lost.alternatives || [];
      if (alternatives.length) {
        box.appendChild(el(doc, "p", "acp-net-focus-lost-title", t("next.network.focus.alternatives")));
        var row = el(doc, "div", "acp-net-pills");
        alternatives.forEach(function (candidate) {
          var button = el(doc, "button", "acp-net-pill", displayName(candidate));
          button.type = "button";
          button.setAttribute("data-net-alternative", candidate.id);
          bindOnce(button, "click", function () { selectGraphNode(candidate.id, { silent: true }); });
          row.appendChild(button);
        });
        box.appendChild(row);
      } else {
        box.appendChild(el(doc, "p", "acp-net-inspector-note", t("next.network.focus.no_alternatives")));
      }
      state.ui.controls.appendChild(box);
      state.ui.focusLostBox = box;
    }

    function exportSelection(object) {
      if (!state.ui.root || state.ui.root.getAttribute("data-acp-module-state") !== "ready") return;
      var payload = object || state.graphWire || state.network;
      if (!payload || !window.ACPResultTools) return;
      var scope = object ? "当前选中对象及其已有来源字段" : "当前已加载网络（不含未加载分页）";
      if (!window.confirm("范围：" + scope + "。文件：network-source.json。缺失项：未读取的几何和计算文件不包含在本文件中。")) return;
      var exported = { project_id: state.projectId, scope: scope, source: payload };
      if (!object && state.graphLayout && state.similarityAnalyzed) {
        exported.layout = {
          version: VIEW_LAYOUT_VERSION,
          embedding: state.graphLayout.embedding,
          display_model_units: state.positions,
          displacement_model_units: state.graphLayout.displacements,
        };
      }
      window.ACPResultTools.download("network-source.json", JSON.stringify(exported, null, 2));
    }

    function traceNode(container, label, id) {
      var node = state.graph.byId[id];
      if (!node) { detailRow(container, label, id); return; }
      detailLinkRow(container, label, displayName(node), function () { selectGraphNode(id, { silent: true }); });
    }

    function traceRead(container, label, reference, read) {
      if (!read || !state.projectId || state.graph.project_id !== state.projectId) {
        detailRow(container, label, reference);
        return;
      }
      var project = state.projectId, graph = state.graph, selection = state.selected;
      var row = detailLinkRow(container, label, reference, function () {
        var button = row.children[1];
        if (button.disabled || state.disposed || state.projectId !== project || state.graph !== graph ||
            state.selected !== selection) return;
        button.disabled = true;
        status.textContent = t("next.network.trace.reading");
        content.textContent = "";
        content.hidden = true;
        Promise.resolve().then(function () { return read(project); }).then(function (body) {
          if (state.disposed || state.projectId !== project || state.graph !== graph || state.selected !== selection) return;
          content.textContent = body;
          content.hidden = false;
          status.textContent = "";
        }).catch(function () {
          status.textContent = t("next.network.trace.read_failed");
        }).then(function () { button.disabled = false; });
      });
      var status = el(doc, "span", "acp-net-inspector-note");
      status.setAttribute("role", "status");
      row.appendChild(status);
      var content = el(doc, "pre", "acp-net-trace-content");
      content.hidden = true;
      container.appendChild(content);
    }

    function renderTaskMaterials(container, taskId, browse) {
      if (!browse || !Array.isArray(browse.materials)) return;
      var section = el(doc, "details", "acp-net-trace");
      section.appendChild(el(doc, "summary", "", t("next.network.trace.materials")));
      container.appendChild(section);
      detailRow(section, t("next.network.status"), browse.disposition);
      var scans = browse.materials.filter(function (row) { return row.role === "scan_frame"; });
      scans.sort(function (a, b) { return a.frame_index - b.frame_index; });
      if (scans.length) detailRow(section, t("next.network.trace.scan_order"), scans.length +
        (Number.isSafeInteger(browse.requested_points) ? " / " + browse.requested_points : ""));
      var source = graphSourceRef();
      var capability = state.discovery && state.discovery.capabilities && state.discovery.capabilities.collection_frame;
      function material(row, label) {
        var ref = row.path + " · " + row.availability + (row.sha256 ? " · sha256:" + row.sha256 : "");
        var read = row.role !== "collection_member" && row.availability === "present" &&
          /^[0-9a-f]{64}$/.test(row.sha256 || "") &&
          projectFiles && typeof projectFiles.read === "function" && function (project) {
            return projectFiles.read(project, row.path).then(function (result) {
              if (result.project_id !== project || result.path !== row.path || result.truncated !== false ||
                  result.sha256 !== row.sha256 || typeof result.content !== "string") {
                throw new Error("indexed material changed");
              }
              return result.content;
            });
          };
        if (row.role === "collection_member" && row.availability === "present" &&
            Number.isSafeInteger(row.frame_index) && Number.isSafeInteger(row.line_start) &&
            capability && capability.available === true && source && typeof source.readCollectionFrame === "function") {
          read = function (project) {
            return source.readCollectionFrame({ projectId: project, taskId: taskId, material: row });
          };
        }
        traceRead(section, label, ref, read);
      }
      scans.forEach(function (row) { material(row, t("next.network.trace.frame", { index: row.frame_index })); });
      browse.materials.forEach(function (row) {
        if (row.role === "scan_frame") return;
        var label = row.label || row.role;
        if (row.role === "collection_member" && Number.isSafeInteger(row.frame_index)) {
          label += " · " + t("next.network.trace.frame", { index: row.frame_index });
        }
        material(row, label);
        if (row.role !== "candidate" || !Number.isSafeInteger(row.frame_index)) return;
        var matches = scans.filter(function (frame) { return frame.frame_index === row.frame_index; });
        var frameLabel = t("next.network.trace.frame", { index: row.frame_index });
        if (matches.length === 1) material(matches[0], frameLabel);
        else detailRow(section, frameLabel, t("next.network.inspector.no_evidence"));
      });
    }

    function renderClaimEvidence(container, ref) {
      var claim = state.graph.claimRecords[ref];
      if (!claim) { detailRow(container, t("next.network.trace.claim"), ref); return; }
      detailRow(container, t("next.network.trace.claim"), [
        claim.statement, claim.claim_id, "r" + claim.revision, claimLabel(claimInfo(claim.conclusion)),
        t("next.network.trace.state." + claim.applicability),
      ].join(" · "));
      (claim.structure_refs || []).forEach(function (id) { traceNode(container, t("next.network.layer.structure"), id); });
      (claim.task_refs || []).forEach(function (task) {
        var taskNode = state.graph.byId[task.task_id];
        var label = t("next.network.trace.task"), value = task.job_id + " · " + task.attempt;
        if (taskNode && taskNode.task && taskNode.task.jobId === task.job_id && taskNode.task.attempt === task.attempt) {
          detailLinkRow(container, label, value, function () { selectGraphNode(task.task_id, { silent: true }); });
        } else detailRow(container, label, value);
      });
      (claim.evidence_refs || []).forEach(function (evidence) {
        detailRow(container, t("next.network.trace.artifact"), [
          evidence.kind, evidence.evidence_id, evidence.relative_path, evidence.sha256,
        ].filter(Boolean).join(" · "));
      });
    }

    function renderSimilarityEvidence(container, node) {
      var analysis = state.spaceAnalysis;
      if (!analysis || node.layer !== "species" || analysis.method !== "morgan_tanimoto_butina" ||
          !Array.isArray(analysis.object_ids) || !Array.isArray(analysis.distance_matrix)) return;
      var index = analysis.object_ids.indexOf(node.id);
      var distances = analysis.distance_matrix[index];
      var threshold = analysis.config && analysis.config.distance_threshold;
      if (!Array.isArray(distances) || !Number.isFinite(threshold)) return;
      var neighbors = analysis.object_ids.map(function (id, other) {
        return { id: id, distance: distances[other] };
      }).filter(function (neighbor) {
        return neighbor.id !== node.id && Number.isFinite(neighbor.distance) &&
          neighbor.distance <= threshold && state.graph.byId[neighbor.id];
      }).sort(function (a, b) { return a.distance - b.distance; });
      if (!neighbors.length) return;
      var section = el(doc, "details", "acp-net-trace");
      section.appendChild(el(doc, "summary", "", t("next.network.trace.similarity") + " · " + neighbors.length));
      bindOnce(section, "toggle", function () {
        if (!section.open || section.children.length > 1) return;
        neighbors.forEach(function (neighbor) { traceNode(section, numberText(neighbor.distance, 4), neighbor.id); });
      });
      container.appendChild(section);
    }

    function renderStepEvidence(container, step) {
      var meta = step.metadata;
      detailRow(container, t("next.network.trace.direction"), t("next.network.trace.direction." + (meta.direction || "unspecified")));
      if (meta.conditions) detailRow(container, t("next.network.trace.conditions"), JSON.stringify(meta.conditions));
      (meta.participants || []).forEach(function (p) {
        traceNode(container, t("next.network.trace.participant", {
          role: t("next.network.role." + p.role), count: p.stoichiometry,
        }), p.species_ref);
      });
      (meta.transition_state_refs || []).forEach(function (id) { traceNode(container, t("next.network.layer.transition_state"), id); });
      (meta.competing_step_refs || []).forEach(function (id) { traceNode(container, t("next.network.trace.competing"), id); });
      (meta.irc_observations || []).forEach(function (observation) {
        detailRow(container, t("next.network.trace.irc"), [observation.observation_id, observation.job_id,
          observation.attempt, t("next.network.trace.state." + observation.applicability)].join(" · "));
        Object.keys(observation.endpoints || {}).forEach(function (direction) {
          var endpoint = observation.endpoints[direction];
          var label = t("next.network.trace.direction." + direction);
          if (endpoint.state !== "observed") { detailRow(container, label, t("next.network.inspector.no_evidence")); return; }
          var read = observation.applicability === "current" && artifactReader &&
            typeof artifactReader.readArtifact === "function" && function (project) {
              return artifactReader.readArtifact({ scope: { projectId: project }, taskRef: observation,
                artifact: { artifact_id: endpoint.artifact_id, generation: endpoint.generation,
                  sha256: endpoint.digest, availability: "readable" } }).then(function (result) {
                var ref = result.artifact_ref;
                if (!ref || ref.job_id !== observation.job_id || ref.attempt !== observation.attempt ||
                    ref.resource_id !== endpoint.artifact_id ||
                    (ref.authorization && ref.authorization.project_id && ref.authorization.project_id !== project) ||
                    result.generation !== endpoint.generation || result.digest !== endpoint.digest ||
                    result.truncated !== false || result.encoding !== "identity" || typeof result.body !== "string") {
                  throw new Error("IRC endpoint version mismatch");
                }
                return result.body;
              });
            };
          traceRead(container, label, [endpoint.artifact_id, endpoint.generation, endpoint.digest].join(" · "), read);
        });
      });
    }

    function renderConformerReport(container, node) {
      var source = graphSourceRef();
      var capability = state.discovery && state.discovery.capabilities && state.discovery.capabilities.conformer_analysis_read;
      if (node.layer !== "task_attempt" || !node.task || !node.task.jobId || !capability ||
          capability.available !== true || !source || typeof source.readConformerAnalysis !== "function") return;
      var section = el(doc, "details", "acp-net-trace");
      var heading = t("next.network.conformer_report.title");
      section.appendChild(el(doc, "summary", "", heading));
      section.setAttribute("data-net-conformer-report", node.task.jobId);
      container.appendChild(section);
      // A dedicated inspector form, NOT the canvas filter row: fields stack in
      // one column and every control is width-capped by the panel.
      var form = el(doc, "form", "acp-net-report-form");
      form.setAttribute("data-net-report-form", "");
      section.appendChild(form);
      function field(key, type, initial) {
        var label = el(doc, "label", "", t(key));
        var input = el(doc, "input", "acp-net-control");
        input.type = type;
        input.value = initial;
        input.required = true;
        if (type === "number") input.min = "1";
        label.appendChild(input);
        form.appendChild(label);
        return input;
      }
      var attempt = field("next.network.inspector.attempt", "number", node.task.attempt || "");
      var generation = field("next.network.conformer_report.generation", "number", "1");
      var resource = field("next.network.conformer_report.resource", "text", "");
      var digest = field("next.network.conformer_report.digest", "text", "");
      var button = el(doc, "button", "acp-net-control", heading);
      button.type = "submit";
      var status = el(doc, "p", "acp-net-inspector-note");
      status.setAttribute("role", "status");
      var output = el(doc, "div", "");
      var project = state.projectId, graph = state.graph, selection = state.selected;
      function current() {
        return !state.disposed && state.projectId === project && state.graph === graph && state.selected === selection;
      }
      var listing = state.discovery.capabilities.conformer_analysis_list;
      if (listing && listing.available === true && typeof source.listConformerAnalysis === "function") {
        var versions = el(doc, "select", "acp-net-control");
        versions.setAttribute("aria-label", t("next.network.conformer_report.versions"));
        versions.hidden = true;
        form.appendChild(versions);
        var listStatus = el(doc, "p", "acp-net-inspector-note");
        listStatus.setAttribute("role", "status");
        section.appendChild(listStatus);
        var items = [], listRequest = 0;
        function loadVersions() {
          if (!section.open || !current()) return;
          var requestedAttempt = Number(attempt.value);
          var token = ++listRequest;
          versions.hidden = true;
          items = [];
          if (!Number.isSafeInteger(requestedAttempt) || requestedAttempt < 1) {
            listStatus.textContent = "";
            return;
          }
          listStatus.textContent = t("next.network.trace.reading");
          Promise.resolve().then(function () {
            return source.listConformerAnalysis({ projectId: project, jobId: node.task.jobId, attempt: requestedAttempt });
          }).then(function (result) {
            if (!current() || token !== listRequest || requestedAttempt !== Number(attempt.value)) return;
            items = result;
            var prompt = el(doc, "option", "", t("next.network.conformer_report.versions"));
            prompt.value = "";
            versions.replaceChildren(prompt);
            items.forEach(function (item, index) {
              // One column of a 300–360 px inspector: the option carries the
              // resource id plus a digest prefix; the full digest stays in the
              // title and in the digest input, which is filled on selection.
              var option = el(doc, "option", "", item.resource_id + " · " +
                (item.digest.length > 22 ? item.digest.slice(0, 22) + "…" : item.digest));
              option.value = String(index);
              option.title = item.digest;
              versions.appendChild(option);
            });
            versions.hidden = !items.length;
            listStatus.textContent = items.length ? "" : t("next.network.conformer_report.empty");
          }).catch(function () {
            if (current() && token === listRequest) listStatus.textContent = t("next.network.trace.read_failed");
          });
        }
        bindOnce(section, "toggle", loadVersions);
        bindOnce(attempt, "change", loadVersions);
        bindOnce(versions, "change", function () {
          var item = versions.value === "" ? null : items[Number(versions.value)];
          if (!item) return;
          generation.value = String(item.generation);
          resource.value = item.resource_id;
          digest.value = item.digest;
        });
      }
      form.appendChild(button);
      section.appendChild(status);
      section.appendChild(output);
      bindOnce(form, "submit", function (event) {
        event.preventDefault();
        if (!current() || button.disabled) return;
        var request = { projectId: project, jobId: node.task.jobId, attempt: Number(attempt.value),
          generation: Number(generation.value), artifactId: resource.value.trim(), digest: digest.value.trim() };
        button.disabled = true;
        output.replaceChildren();
        status.textContent = t("next.network.trace.reading");
        Promise.resolve().then(function () { return source.readConformerAnalysis(request); }).then(function (result) {
          if (!current()) return;
          var report = result.report;
          status.textContent = t("next.network.conformer_report." + report.state);
          detailRow(output, t("next.network.conformer_report.digest"), result.artifact_ref.digest);
          report.analysis.clusters.forEach(function (cluster) {
            detailRow(output, cluster.representative, cluster.members.join(" · "));
          });
          report.excluded.forEach(function (excluded) { detailRow(output, excluded.id, excluded.reason); });
          var detail = el(doc, "details", "acp-net-trace");
          detail.appendChild(el(doc, "summary", "", t("next.network.conformer_report.details")));
          detail.appendChild(el(doc, "pre", "acp-net-trace-content",
            JSON.stringify({ report: report, sources: result.sources }, null, 2)));
          output.appendChild(detail);
        }).catch(function () {
          if (current()) status.textContent = t("next.network.trace.read_failed");
        }).then(function () { button.disabled = false; });
      });
    }

    /**
     * Frequency evidence for one attempt: what the task already published, not a
     * TS/minimum verdict. Reads only on expand, so selecting a task stays cheap.
     */
    function renderFrequencyEvidence(container, node) {
      var source = graphSourceRef();
      var capability = state.discovery && state.discovery.capabilities &&
        state.discovery.capabilities.frequency_evidence_read;
      if (node.layer !== "task_attempt" || !node.task || !node.task.jobId || !capability ||
          capability.available !== true || !source || typeof source.readFrequencyEvidence !== "function" ||
          node.task.attempt == null) return;
      var section = el(doc, "details", "acp-net-trace");
      section.setAttribute("data-net-frequency-evidence", node.task.jobId);
      section.appendChild(el(doc, "summary", "", t("next.network.frequency.title")));
      container.appendChild(section);
      var body = el(doc, "div", "");
      section.appendChild(body);
      var project = state.projectId, graph = state.graph, selection = state.selected;
      function current() {
        return !state.disposed && state.projectId === project && state.graph === graph && state.selected === selection;
      }
      var loaded = false;
      bindOnce(section, "toggle", function () {
        if (!section.open || loaded) return;
        loaded = true;
        body.replaceChildren(el(doc, "p", "acp-net-inspector-note", t("next.network.trace.reading")));
        Promise.resolve().then(function () {
          return source.readFrequencyEvidence({
            projectId: project,
            jobId: node.task.jobId,
            attempt: Number(node.task.attempt),
          });
        }).then(function (result) {
          if (!current()) return;
          body.replaceChildren();
          var stateKey = result.state === "read" ? "read" : result.state === "absent" ? "absent" : "unavailable";
          if (stateKey === "unavailable" && result.reasons.indexOf("task_directory_missing") >= 0) {
            stateKey = "no_directory";
          }
          body.appendChild(el(doc, "p", "acp-net-inspector-note", t("next.network.frequency." + stateKey)));
          result.sources.forEach(function (item) {
            detailRow(body, t("next.network.frequency.source"),
              (item.label || item.product_id || "—") + " · " + item.path);
            detailRow(body, t("next.network.frequency.modes", { count: item.mode_count }),
              t("next.network.frequency.imaginary", { count: item.imaginary_count }));
            if (item.imaginary.length) {
              detailRow(body, t("next.network.frequency.imaginary_values"),
                item.imaginary.map(function (value) { return numberText(value, 2); }).join(" · "));
            } else if (item.lowest_mode_cm1 != null) {
              detailRow(body, t("next.network.frequency.lowest"), numberText(item.lowest_mode_cm1, 2));
            }
          });
          if (result.reasons.length) {
            detailRow(body, t("next.network.frequency.reasons"), result.reasons.join(" · "));
          }
          body.appendChild(el(doc, "p", "acp-net-inspector-note", t("next.network.frequency.note")));
        }).catch(function () {
          if (current()) {
            body.replaceChildren();
            body.appendChild(el(doc, "p", "acp-net-inspector-note", t("next.network.trace.read_failed")));
          }
        });
      });
    }

    /**
     * Prepared energies for one attempt. Values + the producer's declared
     * conditions only: the panel never subtracts two energies, and says so.
     */
    function renderEnergyEvidence(container, node) {
      var source = graphSourceRef();
      var capability = state.discovery && state.discovery.capabilities &&
        state.discovery.capabilities.energy_evidence_read;
      if (node.layer !== "task_attempt" || !node.task || !node.task.jobId || !capability ||
          capability.available !== true || !source || typeof source.readEnergyEvidence !== "function" ||
          node.task.attempt == null) return;
      var section = el(doc, "details", "acp-net-trace");
      section.setAttribute("data-net-energy-evidence", node.task.jobId);
      section.appendChild(el(doc, "summary", "", t("next.network.energy.title")));
      container.appendChild(section);
      var body = el(doc, "div", "");
      section.appendChild(body);
      var project = state.projectId, graph = state.graph, selection = state.selected;
      function current() {
        return !state.disposed && state.projectId === project && state.graph === graph && state.selected === selection;
      }
      var loaded = false;
      bindOnce(section, "toggle", function () {
        if (!section.open || loaded) return;
        loaded = true;
        body.replaceChildren(el(doc, "p", "acp-net-inspector-note", t("next.network.trace.reading")));
        Promise.resolve().then(function () {
          return source.readEnergyEvidence({
            projectId: project,
            jobId: node.task.jobId,
            attempt: Number(node.task.attempt),
          });
        }).then(function (result) {
          if (!current()) return;
          body.replaceChildren();
          var stateKey = result.state === "read" ? "read" : result.state === "absent" ? "absent" : "unavailable";
          if (stateKey === "unavailable" && result.reasons.indexOf("task_directory_missing") >= 0) {
            stateKey = "no_directory";
          }
          body.appendChild(el(doc, "p", "acp-net-inspector-note", t("next.network.energy." + stateKey)));
          result.sources.forEach(function (item) {
            detailRow(body, (item.step_id || item.product_id || "—") + " · " + item.step_kind,
              numberText(item.energy_hartree, 8) + " " + item.unit);
            if (item.method) detailRow(body, t("next.network.energy.method"), item.method);
            var declared = Object.keys(item.conditions || {}).filter(function (key) {
              return item.conditions[key] != null && item.conditions[key] !== "";
            }).map(function (key) { return key + "=" + String(item.conditions[key]); });
            if (declared.length) {
              detailRow(body, t("next.network.energy.conditions"), declared.join(" · "));
            }
            detailRow(body, t("next.network.energy.digest"), abbreviated(item.condition_digest));
          });
          if (result.reasons.length) {
            detailRow(body, t("next.network.frequency.reasons"), result.reasons.join(" · "));
          }
          body.appendChild(el(doc, "p", "acp-net-inspector-note", t("next.network.energy.note")));
        }).catch(function () {
          if (current()) {
            body.replaceChildren();
            body.appendChild(el(doc, "p", "acp-net-inspector-note", t("next.network.trace.read_failed")));
          }
        });
      });
    }

    function renderNodeInspector(container, title, node) {
      if (!node) { container.hidden = true; return; }
      title.textContent = displayName(node);
      title.setAttribute("title", t("next.network.identity_hint", { id: node.id }));
      var badges = el(doc, "p", "acp-net-inspector-badges");
      badges.appendChild(el(doc, "span", "acp-net-badge is-" + node.layer, t("next.network.layer." + node.layer)));
      badges.appendChild(el(doc, "span", "acp-net-badge is-claim-" + node.claim.key, claimLabel(node.claim)));
      container.appendChild(badges);

      if (node.layer === "reaction_step") renderStepEvidence(container, node);
      if (node.layer === "task_record") {
        detailRow(container, "历史记录状态", text(node.metadata.recorded_status) || "未知");
        detailRow(container, "执行尝试", "未确认 · 不推断 attempt");
      }
      renderTaskMaterials(container, node.id, node.metadata.research_materials);
      renderConformerReport(container, node);
      renderFrequencyEvidence(container, node);
      renderEnergyEvidence(container, node);
      renderSimilarityEvidence(container, node);
      var claims = node.metadata.claim_summary;
      if (claims) {
        if (claims.state === "mixed") detailRow(container, t("next.network.trace.claim"), t("next.network.trace.conflict"));
        [].concat(claims.current_refs || [], claims.historical_refs || [], claims.unverified_refs || [])
          .forEach(function (ref) { renderClaimEvidence(container, ref); });
      }

      depictionBlock(container, node);

      detailRow(container, t("next.network.inspector.node_id"), node.id);
      detailRow(container, t("next.network.inspector.identity"), identityLabel(node.identity_kind));
      if (node.molecule_key) detailRow(container, t("next.network.inspector.molecule_key"), node.molecule_key);
      if (node.structure_checksum) detailRow(container, t("next.network.inspector.checksum"), node.structure_checksum);
      detailRow(container, t("next.network.inspector.revision"), node.revision == null ? "—" : String(node.revision));
      detailRow(container, t("next.network.inspector.claim"), claimLabel(node.claim));
      if (node.task && node.task.jobId) {
        detailRow(container, t("next.network.inspector.task"),
          node.task.jobId + (node.task.attempt != null
            ? " · " + t("next.network.inspector.attempt") + " " + node.task.attempt : ""));
        if (node.task.taskId) detailRow(container, t("next.network.inspector.task_id"), node.task.taskId);
      }
      var evidence = node.metadata && node.metadata.evidence_ref ? String(node.metadata.evidence_ref) : "";
      if (evidence) detailRow(container, t("next.network.inspector.evidence"), evidence);

      var lane = node.layer === "species" ? state.graph.laneById[node.id] : null;
      if (lane) {
        detailRow(container, t("next.network.layer.species"),
          t("next.network.inspector.children", { count: lane.children.length }));
      } else if (node.parent) {
        var parentLane = state.graph.laneById[node.parent];
        detailLinkRow(container, t("next.network.layer.species"), parentLane ? displayName(parentLane.node) : node.parent,
          function () { selectGraphNode(node.parent, { silent: true }); });
      }

      var reaction = node.layer === "transition_state"
        ? reactionById(state.reactions || [], node.id) : null;
      if (reaction) {
        var reactionGroup = inspectorSection(container, "next.network.ts.capsule");
        reactionGroup.appendChild(el(doc, "p", "acp-net-inspector-note",
          reaction.junction ? t("next.network.ts.junction_note") : t("next.network.ts.multiple_note")));
        if (reaction.barrier) {
          detailRow(reactionGroup, t("next.network.barrier.kind", { kind: reaction.barrier.kind }),
            numberText(reaction.barrier.value, 1) + " " + reaction.barrier.unit);
          reactionGroup.appendChild(el(doc, "p", "acp-net-inspector-note",
            t("next.network.barrier.reference", { reference: reaction.barrier.reference_state })));
          reactionGroup.appendChild(el(doc, "p", "acp-net-inspector-note",
            t("next.network.barrier.method", { method: reaction.barrier.method_ref })));
        }
      }

      structuresGroup(container, node, lane);
      taskPills(container, node, lane);

      idBlock(container, [
        { key: "node_id", label: t("next.network.inspector.node_id"), value: node.id },
      ].concat(node.molecule_key
        ? [{ key: "molecule_key", label: t("next.network.inspector.molecule_key"), value: node.molecule_key }]
        : []).concat(node.structure_checksum
        ? [{ key: "checksum", label: t("next.network.inspector.checksum"), value: node.structure_checksum }]
        : []));

      var actions = el(doc, "div", "acp-net-inspector-actions");
      container.appendChild(actions);
      if (lane) {
        inspectorAction(actions, isExpanded(lane.id) ? "next.network.collapse" : "next.network.expand",
          function () { toggleLane(lane.id); });
      }
      // Explicit navigation only: these are the controls that leave the network.
      if (canOpenStructure(node)) {
        inspectorAction(actions, "next.network.inspector.view_3d",
          function () { openStructureForV1(node, false); });
      }
      if (node.task && node.task.jobId) {
        inspectorAction(actions, "next.network.inspector.view_task", function () {
          openTaskRef({ jobId: node.task.jobId, attempt: node.task.attempt });
        });
      }
      var exportButton = el(doc, "button", "acp-net-pill", "导出所选对象数据");
      exportButton.type = "button";
      on(exportButton, "click", function () { exportSelection(typeof node !== "undefined" ? node : edge); });
      actions.appendChild(exportButton);
      inspectorAction(actions, "next.network.inspector.clear", clearSelection);
    }

    function renderEdgeInspector(container, title, edge) {
      if (!edge) { container.hidden = true; return; }
      title.textContent = t("next.network.relation." + edge.relation);
      var badges = el(doc, "p", "acp-net-inspector-badges");
      badges.appendChild(el(doc, "span", "acp-net-badge is-relation-" + edge.relation,
        t("next.network.relation." + edge.relation)));
      container.appendChild(badges);
      detailRow(container, t("next.network.inspector.relation"),
        t("next.network.relation." + edge.relation) + " · " + t("next.network.relation." + edge.relation + ".note"));
      // A junction reaction is named as such: the edge does NOT assert a binary
      // stoichiometry, the junction does.
      var junction = (state.reactions || []).some(function (reaction) {
        return reaction.junction && (reaction.id === edge.from || reaction.id === edge.to);
      });
      if (junction) {
        detailRow(container, t("next.network.ts.junction"), t("next.network.ts.junction_note"));
      }
      var from = state.graph.byId[edge.from];
      var to = state.graph.byId[edge.to];
      traceNode(container, t("next.network.inspector.from"), edge.from);
      traceNode(container, t("next.network.inspector.to"), edge.to);
      if (edge.label) detailRow(container, t("next.network.step"), edge.label);
      if (edge.relation === "reaction_participant") {
        var step = from && from.layer === "reaction_step" ? from : to && to.layer === "reaction_step" ? to : null;
        if (step) renderStepEvidence(container, step);
      }
      if (edge.claimRef) renderClaimEvidence(container, edge.claimRef);
      var evidence = edge.evidence_ref;
      if (evidence) {
        // A reference is rendered as a link only when it IS a URL; an opaque ref
        // stays text (no invented href).
        var row = el(doc, "div", "acp-net-detail-row");
        row.appendChild(el(doc, "span", "acp-net-detail-label", t("next.network.inspector.evidence")));
        if (/^https?:\/\//i.test(evidence)) {
          var link = el(doc, "a", "acp-net-detail-link", evidence);
          link.setAttribute("href", evidence);
          link.setAttribute("rel", "noreferrer noopener");
          link.setAttribute("target", "_blank");
          row.appendChild(link);
        } else {
          row.appendChild(el(doc, "strong", "acp-net-detail-value", evidence));
        }
        container.appendChild(row);
      } else if (!edge.claimRef && edge.relation !== "reaction_participant") {
        detailRow(container, t("next.network.inspector.evidence"), t("next.network.inspector.no_evidence"));
      }
      var actions = el(doc, "div", "acp-net-inspector-actions");
      container.appendChild(actions);
      // Only `lineage` carries a task: a hypothesis / verified / shared-structure
      // relation has no task to open and must not pretend to have one.
      if (edge.relation === "lineage" && [to, from].some(function (node) { return node && node.task && node.task.jobId; })) {
        inspectorAction(actions, "next.network.inspector.view_task", function () { openTaskForV1(edge); });
      }
      var exportButton = el(doc, "button", "acp-net-pill", "导出所选对象数据");
      exportButton.type = "button";
      on(exportButton, "click", function () { exportSelection(edge); });
      actions.appendChild(exportButton);
      inspectorAction(actions, "next.network.inspector.clear", clearSelection);
    }

    /* ── accessible list / tree view ───────────────────────────────────── */

    function bandKeyOf(layer) {
      if (layer === "transition_state") return "ts";
      if (layer === "conformer") return "conformers";
      if (layer === "reaction_step") return "reactions";
      if (layer === "reference") return "references";
      return "structures";
    }

    function listRow(node, level, lane) {
      var isSelected = state.selected.kind === "node" && state.selected.id === node.id;
      var row = el(doc, "div", "acp-net-row is-" + node.layer + " is-claim-" + node.claim.key +
        (isSelected ? " is-selected" : ""));
      row.setAttribute("role", "treeitem");
      row.setAttribute("data-node-id", node.id);
      row.setAttribute("data-net-layer", node.layer);
      row.setAttribute("aria-level", String(level));
      row.setAttribute("aria-selected", isSelected ? "true" : "false");
      // The accessible name carries the READ-ONLY identity, so two objects with
      // the same user name stay distinguishable. A name is never an identity.
      row.setAttribute("aria-label", accessibleName(node));
      if (node.layer === "species") row.setAttribute("aria-expanded", isExpanded(node.id) ? "true" : "false");
      row.setAttribute("tabindex", "-1");
      row.appendChild(el(doc, "span", "acp-net-row-layer", t("next.network.layer." + node.layer)));
      var main = el(doc, "span", "acp-net-row-main");
      main.appendChild(el(doc, "span", "acp-net-row-label", displayName(node)));
      var meta = [];
      if (node.claim.key !== "none") meta.push(claimLabel(node.claim));
      if (lane) meta.push(t("next.network.inspector.children", { count: lane.children.length }));
      if (node.task && node.task.jobId) meta.push(node.task.jobId);
      if (meta.length) main.appendChild(el(doc, "span", "acp-net-row-meta", meta.join(" · ")));
      row.appendChild(main);
      bindOnce(row, "click", function () { selectGraphNode(node.id); });
      return row;
    }

    function bandRow(label, level) {
      var row = el(doc, "p", "acp-net-row-band", label);
      row.setAttribute("role", "presentation");
      row.setAttribute("aria-level", String(level));
      return row;
    }

    function buildList() {
      var list = state.ui.list;
      if (!list || state.schema !== "graph_v1" || !state.graph) return;
      var visibility = currentVisibility();
      list.replaceChildren();
      var tree = el(doc, "div", "acp-net-tree");
      tree.setAttribute("role", "tree");
      tree.setAttribute("aria-label", t("next.network.aria.list"));
      var rows = [];

      state.graph.lanes.forEach(function (lane) {
        if (visibility.hiddenNodes[lane.id]) return;
        rows.push(listRow(lane.node, 1, lane));
        if (!isExpanded(lane.id)) return;
        lane.children.forEach(function (child) {
          if (visibility.hiddenNodes[child.id]) return;
          rows.push(listRow(child, 2, null));
        });
      });

      ["structure", "conformer", "transition_state", "reaction_step", "reference"].forEach(function (layer) {
        var items = (state.graph.orphans[layer] || []).filter(function (node) {
          return !visibility.hiddenNodes[node.id];
        });
        if (!items.length) return;
        rows.push(bandRow(t("next.network.band." + bandKeyOf(layer)), 1));
        items.forEach(function (node) { rows.push(listRow(node, 2, null)); });
      });

      var tasks = state.graph.tasks.filter(function (node) { return !visibility.hiddenNodes[node.id]; });
      if (tasks.length) {
        rows.push(bandRow(t("next.network.band.tasks"), 1));
        tasks.forEach(function (node) { rows.push(listRow(node, 2, null)); });
      }

      rows.forEach(function (row) { tree.appendChild(row); });
      // The tree is the equivalent accessible view and keeps EVERY layer even
      // while the canvas shows the minimal main graph (§13.16.6: "原数据与可访问
      // 树仍在"). It is the place where a keyboard user reaches hidden layers.
      var conformers = state.graph.orphans && state.graph.orphans.conformer
        ? state.graph.orphans.conformer.length : 0;
      if (!conformers) {
        var note = el(doc, "p", "acp-net-row-note", t("next.network.conformer.none"));
        note.setAttribute("role", "presentation");
        note.setAttribute("data-net-conformer-note", "1");
        tree.appendChild(note);
      }
      list.appendChild(tree);
      var relations = state.graph.edges.filter(function (edge) { return !visibility.hiddenEdges[edge.id]; });
      if (relations.length) {
        var relationList = el(doc, "details", "acp-net-trace");
        relationList.setAttribute("data-net-relation-list", "1");
        relationList.appendChild(el(doc, "summary", "", t("next.network.legend.edges") + " · " + relations.length));
        bindOnce(relationList, "toggle", function () {
          if (!relationList.open || relationList.children.length > 1) return;
          relations.forEach(function (edge) {
            var from = state.graph.byId[edge.from], to = state.graph.byId[edge.to];
            detailLinkRow(relationList, t("next.network.relation." + edge.relation),
              displayName(from) + " → " + displayName(to) + (edge.label ? " · " + edge.label : ""),
              function () { selectGraphEdge(edge.id, { silent: true }); });
          });
        });
        list.appendChild(relationList);
      }
      state.listRows = rows.filter(function (row) { return row.getAttribute("role") === "treeitem"; });
      if (!state.listRows.length) {
        list.appendChild(el(doc, "p", "acp-net-list-empty", t("next.network.filter.empty")));
        state.listCursor = 0;
      } else if (state.listCursor >= state.listRows.length) {
        state.listCursor = state.listRows.length - 1;
      }
      applyRowTabIndex();
      if (state.view === "list") updateCountsLine();
    }

    function applyRowTabIndex() {
      if (!state.listRows.length) return;
      var cursor = Math.min(Math.max(state.listCursor, 0), state.listRows.length - 1);
      state.listCursor = cursor;
      state.listRows.forEach(function (row, index) {
        if (row.setAttribute) row.setAttribute("tabindex", index === cursor ? "0" : "-1");
      });
    }

    function focusRow(index) {
      state.listCursor = index;
      applyRowTabIndex();
      var row = state.listRows[index];
      if (row && typeof row.focus === "function") {
        try { row.focus(); } catch (error) { /* focus unsupported */ }
      }
    }

    /** Arrow traversal of the same data the canvas shows (tree semantics). */
    function onListKeydown(event) {
      if (!event || !state.listRows.length) return;
      var key = event.key;
      var index = state.listCursor;
      var handled = true;
      if (key === "ArrowDown") focusRow(Math.min(state.listRows.length - 1, index + 1));
      else if (key === "ArrowUp") focusRow(Math.max(0, index - 1));
      else if (key === "Home") focusRow(0);
      else if (key === "End") focusRow(state.listRows.length - 1);
      else if (key === "ArrowRight" || key === "ArrowLeft") {
        var row = state.listRows[index];
        var nodeId = row && row.getAttribute ? row.getAttribute("data-node-id") : "";
        var lane = nodeId && state.graph ? state.graph.laneById[nodeId] : null;
        if (lane) {
          var expand = key === "ArrowRight";
          if (expand !== isExpanded(nodeId)) setLaneExpanded(nodeId, expand);
        }
      } else if (key === "Enter" || key === " " || key === "Spacebar") {
        var current = state.listRows[index];
        var id = current && current.getAttribute ? current.getAttribute("data-node-id") : "";
        if (id) selectGraphNode(id);
      } else if (key === "Escape") {
        clearSelection();
      } else {
        handled = false;
      }
      if (handled && typeof event.preventDefault === "function") event.preventDefault();
    }

    /* ── counts / partial results / load more ─────────────────────────── */

    function clearStatusbarCounts() {
      var sbCounts = doc && typeof doc.getElementById === "function" ? doc.getElementById("acp-next-space-counts") : null;
      if (sbCounts) {
        sbCounts.textContent = "";
        sbCounts.hidden = true;
      }
    }

    function updateCountsLine() {
      var ui = state.ui;
      if (!ui.counts) return;
      var parts = [];
      var snapshot = state.graphWire && state.graphWire.snapshot;
      if (state.renderer === "recursive-space" && state.schema === "graph_v1" && state.graph &&
          state.graph.nodes && state.graph.nodes.length) {
        var spCount = state.graph.counts && state.graph.counts.species != null
          ? state.graph.counts.species
          : state.graph.nodes.filter(function (n) { return n.layer === "species"; }).length;
        var rxnCount = state.graph.counts && state.graph.counts.reaction_steps != null
          ? state.graph.counts.reaction_steps
          : state.graph.nodes.filter(function (n) { return n.layer === "reaction_step"; }).length;
        if (spCount > 0 || rxnCount > 0) {
          var summaryStr = spCount + " 物种 · " + rxnCount + " 反应步骤";
          // Hide duplicate count strip in main canvas; publish clean count to statusbar
          ui.counts.textContent = summaryStr;
          ui.counts.hidden = true;
          if (ui.summary) ui.summary.hidden = true;
          var sbCounts = doc && typeof doc.getElementById === "function" ? doc.getElementById("acp-next-space-counts") : null;
          if (sbCounts) {
            sbCounts.textContent = summaryStr;
            sbCounts.hidden = false;
          }
          if (ui.head) ui.head.hidden = true;
          return;
        }
      }
      clearStatusbarCounts();
      if (snapshot && state.schema === "graph_v1" && state.graph) {
        var visibility = currentVisibility();
        function displayed(id, hidden) {
          if (state.view === "list") return !hidden;
          var item = state.cy && state.cy.getElementById(id);
          if (item && typeof item.visible === "function") return item.visible();
          if (!item || hidden || item.hasClass("is-hidden")) return false;
          return !item.hasClass("is-main") || !item.hasClass("is-expert-only") || item.hasClass("is-local-expanded");
        }
        var shownNodes = state.view === "list" ? state.listRows.length : state.graph.nodes.filter(function (node) {
          return displayed(node.id, visibility.hiddenNodes[node.id]);
        }).length;
        var shownEdges = state.graph.edges.filter(function (edge) {
          var route = state.clusterDisplay && state.clusterDisplay.routes[edge.id];
          if (state.view !== "list" && route && route.internal) return false;
          return displayed(route ? route.visualId : edge.id, visibility.hiddenEdges[edge.id]);
        }).length;
        parts.push(snapshot.project_node_count == null || snapshot.project_edge_count == null
          ? t("next.network.snapshot.project_unknown")
          : t("next.network.snapshot.project", { nodes: snapshot.project_node_count, edges: snapshot.project_edge_count }));
        parts.push(t("next.network.snapshot.loaded", {
          nodes: snapshot.loaded_node_count == null ? state.graphWire.nodes.length : snapshot.loaded_node_count,
          edges: snapshot.loaded_edge_count == null ? state.graphWire.edges.length : snapshot.loaded_edge_count,
        }));
        parts.push(t("next.network.snapshot.visible", { nodes: shownNodes, edges: shownEdges }));
        if (snapshot.excluded_node_count) parts.push(t("next.network.snapshot.excluded", { count: snapshot.excluded_node_count }));
      } else if (state.schema === "graph_v1" && state.graph) {
        var counts = countsText(state.graph.counts);
        if (counts) parts.push(counts);
      } else {
        var meta = metaText();
        if (meta) parts.push(meta);
      }
      ui.counts.textContent = parts.join(" · ");
      ui.counts.hidden = !parts.length;
      var dropped = state.schema === "graph_v1" && state.graph && state.graph.dropped
        ? state.graph.dropped : null;
      var droppedText = dropped && (dropped.nodes || dropped.edges)
        ? t("next.network.dropped", { nodes: dropped.nodes, edges: dropped.edges }) : "";
      if (ui.dropped) {
        ui.dropped.textContent = droppedText;
        ui.dropped.hidden = !droppedText;
      }
      var sub = metaText();
      if (state.schema === "graph_v1") sub = droppedText || "";
      state.ui.sub.textContent = sub;
      state.ui.head.hidden = !sub;
    }

    function renderPartial() {
      var box = state.ui.partial;
      if (!box) return;
      box.replaceChildren();
      var wire = state.graphWire, snapshot = wire && wire.snapshot;
      if (snapshot && wire.project_id === state.projectId) {
        var hasNodes = !!(state.graph && state.graph.nodes && state.graph.nodes.length);
        var reasons = snapshot.incomplete_reasons || [], refs = snapshot.unresolved_references || [];
        var diagnostics = wire.diagnostics || [];
        var exclusions = snapshot.exclusions || {};
        box.hidden = state.truncationDismissed || (!hasNodes && snapshot.complete !== false) ||
          (snapshot.complete && !diagnostics.length && !snapshot.recovery && !Object.keys(exclusions).length);
        if (box.hidden) return;
        if (!snapshot.complete) box.appendChild(el(doc, "p", "acp-net-partial-title", t("next.network.snapshot.partial")));
        if (snapshot.recovery) box.appendChild(el(doc, "p", "acp-net-partial-msg", snapshot.recovery === "continued"
          ? t("next.network.snapshot.continued") : t("next.network.snapshot.restarted", {
            reason: t("next.network.snapshot." + snapshot.recovery),
          })));
        var detail = el(doc, "details", "acp-net-trace");
        detail.appendChild(el(doc, "summary", "", t("next.network.snapshot.details")));
        var labels = new Set(reasons);
        diagnostics.forEach(function (item) {
          if (item && item.code) labels.add([item.code, item.ref, item.step_ref, item.count].filter(Boolean).join(" · "));
        });
        labels.forEach(function (label) { detail.appendChild(el(doc, "p", "", label)); });
        Object.keys(exclusions).forEach(function (id) { detailRow(detail, id, exclusions[id]); });
        var missing = new Set(refs.map(function (ref) { return ref.ref_id; }));
        refs.forEach(function (ref) { detailRow(detail, ref.ref_id, ref.reason); });
        (wire.edges || []).forEach(function (edge) {
          if (missing.has(edge.from) || missing.has(edge.to)) {
            detailRow(detail, edge.edge_id, edge.from + " → " + edge.to);
          }
        });
        if (detail.children.length > 1) box.appendChild(detail);
        return;
      }
      if (state.schema !== "graph_v1" || !state.graph) { box.hidden = true; return; }
      var hasMore = !!state.graph.next_cursor;
      if ((!hasMore && !state.graph.truncated) || state.truncationDismissed) {
        box.hidden = true;
        return;
      }
      box.hidden = false;
      box.appendChild(el(doc, "p", "acp-net-partial-title", t("next.network.partial.title")));
      box.appendChild(el(doc, "span", "acp-net-partial-msg",
        t("next.network.partial.message", { shown: state.graph.nodes.length })));
      if (hasMore) {
        var more = el(doc, "button", "acp-btn acp-btn--ghost", state.loadingMore
          ? t("next.network.partial.loading") : t("next.network.partial.load_more"));
        more.type = "button";
        more.setAttribute("data-net-action", "load-more");
        more.disabled = !!state.loadingMore;
        bindOnce(more, "click", loadMore);
        box.appendChild(more);
      } else {
        box.appendChild(el(doc, "span", "acp-net-partial-msg", t("next.network.partial.exhausted")));
      }
      var dismiss = el(doc, "button", "acp-net-partial-dismiss", "✕");
      dismiss.type = "button";
      dismiss.setAttribute("aria-label", t("next.network.partial.dismiss"));
      bindOnce(dismiss, "click", function () {
        state.truncationDismissed = true;
        renderPartial();
      });
      box.appendChild(dismiss);
    }

    function mergeGraphPage(payload) {
      var wire = state.graphWire;
      if (!wire || !payload) return;
      wire.nodes = Array.isArray(wire.nodes) ? wire.nodes : [];
      wire.edges = Array.isArray(wire.edges) ? wire.edges : [];
      var seenNodes = Object.create(null);
      wire.nodes.forEach(function (node) { seenNodes[text(node && node.node_id)] = true; });
      (Array.isArray(payload.nodes) ? payload.nodes : []).forEach(function (node) {
        var id = text(node && node.node_id);
        if (!id || seenNodes[id]) return;
        seenNodes[id] = true;
        wire.nodes.push(node);
      });
      var seenEdges = Object.create(null);
      var edgeKey = function (edge) {
        return text(edge && edge.edge_id) || (text(edge && edge.relation) + "|" +
          text(edge && edge.from) + "|" + text(edge && edge.to));
      };
      wire.edges.forEach(function (edge) { seenEdges[edgeKey(edge)] = true; });
      (Array.isArray(payload.edges) ? payload.edges : []).forEach(function (edge) {
        var key = edgeKey(edge);
        if (!key || seenEdges[key]) return;
        seenEdges[key] = true;
        wire.edges.push(edge);
      });
      wire.truncated = payload.truncated === true;
      wire.next_cursor = payload.next_cursor == null ? null : payload.next_cursor;
      // PATCH, not rebuild: the same canvas instance gains the new nodes, keeps
      // its camera and never runs a layout or a fit.
      applyGraphV1(wire, { keepSelection: true, keepExpansion: true, keepPositions: true, patch: true });
    }

    function loadMore() {
      if (state.loadingMore || state.schema !== "graph_v1" || !state.graph) return;
      var cursor = state.graph.next_cursor;
      if (!cursor || !state.projectId) return;
      state.loadingMore = true;
      renderPartial();
      var token = state.token + 1;
      state.token = token;
      var gen = state.generation;
      readProjectGraph({ projectId: state.projectId, cursor: cursor })
        .then(function (result) {
          if (!current(gen, token)) return null;
          state.loadingMore = false;
          if (!result || result.schema !== GRAPH_SCHEMA) { renderPartial(); return null; }
          mergeGraphPage(result.payload);
          return null;
        })
        .catch(function (error) {
          if (!current(gen, token)) return;
          state.loadingMore = false;
          renderPartial();
          announce(t("next.network.load_more_error", { message: describeError(error) }));
        });
    }

    /* ── responsive width (ResizeObserver, never window.innerWidth) ───── */

    function measureWidth() {
      var host = state.hostEl;
      if (!host) return 1440;
      var width = 0;
      if (typeof host.getBoundingClientRect === "function") {
        try { width = Number(host.getBoundingClientRect().width) || 0; } catch (error) { width = 0; }
      }
      if (!width && typeof host.clientWidth === "number") width = host.clientWidth;
      if (!width && host.parentNode && typeof host.parentNode.clientWidth === "number") {
        width = host.parentNode.clientWidth;
      }
      return width || 1440;
    }

    function widthBucketFor(width) {
      for (var index = 0; index < WIDTH_BUCKETS.length; index += 1) {
        if (width >= WIDTH_BUCKETS[index].min) return WIDTH_BUCKETS[index].name;
      }
      return "compact";
    }

    function applyWidth() {
      var bucket = widthBucketFor(measureWidth());
      if (bucket === state.widthBucket) { syncLegendToggle(); return; }
      state.widthBucket = bucket;
      if (state.ui.root) state.ui.root.setAttribute("data-net-width", bucket);
      // Below 1024 px the legend becomes a menu instead of a second column of
      // copy: the panel width is the CONTAINER's width, never the window's.
      if (bucket === "narrow" || bucket === "compact") collapseLegend();
      syncLegendToggle();
      // A container resize keeps the model geometry and re-fits the CAMERA: a
      // narrower panel must not leave the graph clipped off-screen until the
      // user finds 适应视图. Positions are untouched (no re-layout).
      if (state.cy) fitGraph();
    }

    function observeWidth() {
      applyWidth();
      if (typeof ResizeObserver === "function" && state.hostEl) {
        try {
          state.resizeObserver = new ResizeObserver(function () { applyWidth(); });
          state.resizeObserver.observe(state.hostEl);
        } catch (error) {
          state.resizeObserver = null;
        }
        return;
      }
      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        var handler = function () { applyWidth(); };
        window.addEventListener("resize", handler);
        cleanup.push(function () {
          if (typeof window.removeEventListener === "function") window.removeEventListener("resize", handler);
        });
      }
    }

    function setModuleState(name) {
      if (state.ui.root) state.ui.root.setAttribute("data-acp-module-state", name);
    }

    /** Fine-grained state, so 未连接 is never conflated with 错误 (or 空态). */
    function setNetState(name) {
      if (state.ui.root) state.ui.root.setAttribute("data-acp-net-state", name);
    }

    /** Banner copy: known identity kinds are translated, an unknown one is
     *  shown raw — the module never upgrades the claim. */
    function sourceLabel() {
      var kind = state.identityKind;
      if (!kind) return "";
      if (IDENTITY_KINDS[kind]) return t("next.network.source." + kind);
      return kind;
    }

    /**
     * `mixed` must NEVER be rendered as a plain molecule network: the banner
     * appends the two response counts (identified / unidentified), so the
     * unmerged remainder stays visible.
     */
    function identityCountsText() {
      var counts = state.counts || {};
      var parts = [];
      if (counts.identified != null) parts.push(t("next.network.identified", { count: counts.identified }));
      if (counts.unidentified != null) parts.push(t("next.network.unidentified", { count: counts.unidentified }));
      return parts.join(" · ");
    }

    function renderSourceBanner() {
      var source = state.ui.source;
      if (!source) return;
      if (state.renderer === "recursive-space") {
        source.hidden = true;
        if (state.ui.discovery) state.ui.discovery.hidden = true;
        return;
      }
      var label = sourceLabel();
      if (state.ui.discovery) {
        var discovery = state.discovery;
        var versionLabel = discovery && discovery.backend_version
          ? t("next.network.backend", { version: discovery.backend_version, schema: state.wireSchema || "unknown" })
          : t("next.network.discovery.unknown");
        var revision = discovery && discovery.health && discovery.health.candidate_revision;
        if (revision) versionLabel += " · " + t("next.network.contract.candidate", { revision: String(revision) });
        state.ui.discovery.textContent = versionLabel;
        state.ui.discovery.hidden = state.sourceKind !== "project";
      }
      var structural = state.identityKind === "structure_content_v1";
      var mixed = state.identityKind === "mixed";
      if (mixed) {
        var countsText = identityCountsText();
        if (countsText) label = label + " · " + countsText;
      }
      source.hidden = !label;
      source.textContent = label;
      source.className = "acp-net-source" + (structural ? " is-structure-version" : "") + (mixed ? " is-mixed" : "");
      // Amber is a scientific warning, not chrome: inline so it survives any
      // host stylesheet that does not know this panel.
      source.setAttribute("style", structural ? "color:var(--amber);" : "");
      if (state.identityKind) source.setAttribute("data-identity-kind", state.identityKind);
      else source.removeAttribute("data-identity-kind");
      if (mixed) {
        if (state.counts && state.counts.identified != null) source.setAttribute("data-identified-nodes", String(state.counts.identified));
        else source.removeAttribute("data-identified-nodes");
        if (state.counts && state.counts.unidentified != null) source.setAttribute("data-unidentified-nodes", String(state.counts.unidentified));
        else source.removeAttribute("data-unidentified-nodes");
      } else {
        source.removeAttribute("data-identified-nodes");
        source.removeAttribute("data-unidentified-nodes");
      }
    }

    /** Task/truncation bookkeeping, rendered in the header sub line. */
    function metaText() {
      var parts = [];
      if (state.studyId) parts.push("study " + state.studyId);
      if (state.meta && state.meta.truncated) parts.push(t("next.network.truncated"));
      if (state.meta && state.meta.skipped) parts.push(t("next.network.skipped", { count: state.meta.skipped }));
      return parts.join(" · ");
    }

    /** Every non-rendering state hides all the rendering surfaces in one place. */
    function hideAllViews() {
      var ui = state.ui;
      cancelHover({ force: true, keepConformer: false });
      clearStatusbarCounts();
      if (ui.discovery) ui.discovery.hidden = true;
      if (ui.viewport) ui.viewport.hidden = true;
      if (ui.list) { ui.list.hidden = true; ui.list.replaceChildren(); }
      if (ui.detail) { ui.detail.hidden = true; ui.detail.replaceChildren(); }
      if (ui.controls) ui.controls.hidden = true;
      if (ui.partial) { ui.partial.hidden = true; ui.partial.replaceChildren(); }
      if (ui.skeleton) ui.skeleton.hidden = true;
      if (ui.emptyActions) { ui.emptyActions.hidden = true; ui.emptyActions.replaceChildren(); }
      if (ui.hint) ui.hint.hidden = true;
      state.listRows = [];
    }

    /**
     * Empty state = a next action, not a dead canvas. Every action maps to a
     * command that actually exists (re-read the project, open the current task);
     * the hint states the real pre-condition instead of pretending to route.
     */
    function emptyActionCard(actionId, titleText, hintText, isPrimary) {
      var btn = el(doc, "button", "acp-net-empty-card" + (isPrimary ? " is-primary" : ""));
      btn.type = "button";
      btn.setAttribute("data-net-action", actionId);
      btn.appendChild(el(doc, "strong", "acp-net-empty-card-title", titleText));
      if (hintText) btn.appendChild(el(doc, "small", "acp-net-empty-card-hint", hintText));
      return btn;
    }

    function renderEmptyActions(options) {
      var box = state.ui.emptyActions;
      if (!box) return;
      box.replaceChildren();
      var hub = el(doc, "div", "acp-net-empty-hub");
      if (options && options.nextKey) {
        hub.appendChild(el(doc, "p", "acp-net-empty-next", t(options.nextKey)));
      }
      var commands = commandsRef();
      var cards = el(doc, "div", "acp-net-empty-grid");
      if (commands) {
        var draw = emptyActionCard("draw", t("next.network.empty.draw"), t("next.network.empty.draw_hint"), true);
        bindOnce(draw, "click", function () {
          try {
            if (typeof commands.startResearch === "function") {
              commands.startResearch({ route: "drawing", source: "network.empty.draw" });
            }
          } catch (error) { /* best-effort */ }
        });
        cards.appendChild(draw);

        var importCard = emptyActionCard("import", t("next.network.empty.import_structure"), t("next.network.empty.import_hint"), false);
        bindOnce(importCard, "click", function () {
          try {
            if (typeof commands.openImport === "function") {
              commands.openImport({ source: "network.empty.import" });
            } else if (typeof commands.startResearch === "function") {
              commands.startResearch({ route: "import", source: "network.empty.import" });
            }
          } catch (error) { /* best-effort */ }
        });
        cards.appendChild(importCard);
      }
      var snapshotSource = typeof window !== "undefined" ? window.ACPRphPSnapshotSource : null;
      if (snapshotSource && typeof snapshotSource.openPicker === "function") {
        var rphCard = emptyActionCard("rph", t("next.network.empty.import_rph"), t("next.network.empty.rph_hint"), false);
        bindOnce(rphCard, "click", function () {
          try { snapshotSource.openPicker(); } catch (error) { /* best-effort */ }
        });
        cards.appendChild(rphCard);
      }
      if (cards.children.length) hub.appendChild(cards);

      var actions = el(doc, "div", "acp-net-state-actions");
      if (state.projectId) {
        var refresh = el(doc, "button", "acp-btn acp-btn--ghost", t("next.network.empty.refresh"));
        refresh.type = "button";
        refresh.setAttribute("data-net-action", "refresh");
        bindOnce(refresh, "click", function () {
          if (state.projectId) loadProject(state.projectId);
        });
        actions.appendChild(refresh);
      }
      if (state.taskRef && state.taskRef.jobId) {
        var openTask = el(doc, "button", "acp-btn acp-btn--ghost", t("next.network.empty.task"));
        openTask.type = "button";
        openTask.setAttribute("data-net-action", "empty-task");
        bindOnce(openTask, "click", function () { openTaskRef(state.taskRef); });
        actions.appendChild(openTask);
      }
      if (actions.children.length) hub.appendChild(actions);

      var switcher = typeof window !== "undefined" && window.ACPShell && window.ACPShell.projectSwitcher;
      var projects = switcher
        ? (typeof switcher._projects === "function"
          ? switcher._projects().filter(function (p) { return !(p && p.settings && p.settings.archived); })
          : (typeof switcher.recentProjects === "function" ? switcher.recentProjects() : []))
        : [];
      var others = projects.filter(function (p) { return p && p.project_id && p.project_id !== state.projectId; }).slice(0, 8);
      if (others.length) {
        var projBar = el(doc, "div", "acp-net-empty-projects");
        projBar.appendChild(el(doc, "span", "acp-net-empty-projects-label", t("next.network.empty.projects_label")));
        others.forEach(function (proj) {
          var chip = el(doc, "button", "acp-net-empty-project-chip", String(proj.name || proj.project_id));
          chip.type = "button";
          bindOnce(chip, "click", function () { switcher.openProject(proj.project_id, false); });
          projBar.appendChild(chip);
        });
        hub.appendChild(projBar);
      }
      box.appendChild(hub);
      box.hidden = !hub.children.length;
    }

    function showEmpty(message, hint, options) {
      state.network = null;
      state.graph = null;
      state.schema = "";
      state.selectedNodeId = null;
      state.selectedEdgeIndex = null;
      state.selected = { kind: "", id: "" };
      destroyGraph();
      hideAllViews();
      state.ui.head.hidden = true;
      state.ui.stateNode.hidden = false;
      state.ui.stateNode.textContent = message;
      if (hint) {
        var extra = el(doc, "span", "acp-net-state-hint", " " + hint);
        state.ui.stateNode.appendChild(extra);
      }
      renderEmptyActions(options || { nextKey: "next.network.empty.next" });
      renderSourceBanner();
      // The version/schema banner belongs to the ready graph; in the empty state
      // the same facts live in the collapsed 技术详情 block instead.
      if (state.ui.discovery) state.ui.discovery.hidden = true;
      setModuleState("empty");
      setNetState("empty");
    }

    function showLoading() {
      destroyGraph();
      hideAllViews();
      state.ui.head.hidden = true;
      state.ui.source.hidden = true;
      // Skeleton, not a spinner on a blank canvas: the shape of the panel is
      // already visible while the read is in flight.
      state.ui.stateNode.hidden = true;
      state.ui.skeleton.hidden = false;
      setModuleState("loading");
      setNetState("loading");
    }

    function appendRetry(textKey) {
      var retry = el(doc, "button", "acp-btn acp-btn--ghost", t(textKey));
      retry.type = "button";
      on(retry, "click", function () { retryLast(); });
      state.ui.stateNode.appendChild(retry);
    }

    function showError(error) {
      state.schema = "";
      destroyGraph();
      hideAllViews();
      state.ui.head.hidden = true;
      state.ui.source.hidden = true;
      state.ui.stateNode.hidden = false;
      state.ui.stateNode.textContent = t("next.network.error", { message: describeError(error) });
      appendRetry("next.network.retry");
      setModuleState("error");
      setNetState("error");
      // The graph is unknown after a failed read: never serve the previous one.
      clearCache("error");
    }

    /** 未连接: the Controller/endpoint is unreachable — never an empty success. */
    function showDisconnected(error) {
      state.schema = "";
      destroyGraph();
      hideAllViews();
      state.ui.head.hidden = true;
      state.ui.source.hidden = true;
      state.ui.stateNode.hidden = false;
      state.ui.stateNode.textContent = t("next.network.disconnected", { message: describeError(error) });
      if (error && error.snapshotResume && state.lastQuery) {
        state.lastQuery.snapshotResume = error.snapshotResume;
        state.ui.stateNode.appendChild(el(doc, "span", "acp-net-state-hint",
          t("next.network.snapshot.interrupted", { pages: error.snapshotPagesRead })));
        appendRetry("next.network.snapshot.resume");
      } else appendRetry("next.network.retry");
      setModuleState("error");
      setNetState("disconnected");
      clearCache("disconnected");
    }

    function renderNetwork() {
      if (!state.network) return;
      destroyGraph();
      hideAllViews();
      state.schema = "legacy";
      state.ui.stateNode.hidden = true;
      state.ui.viewport.hidden = false;
      var text = metaText();
      state.ui.sub.textContent = text;
      state.ui.head.hidden = !text;
      state.ui.hint.textContent = t("next.network.hint");
      // The layered layout is deterministic, so a legacy B0/B1 graph keeps its
      // ELK re-layout control; the graph.v1 view relabels both controls
      // (适应视图 / 重新布局) in renderLayeredGraph.
      state.ui.relayout.hidden = false;
      state.ui.zoomOut.setAttribute("aria-label", t("next.network.zoom_out"));
      state.ui.zoomOut.setAttribute("title", t("next.network.zoom_out"));
      state.ui.zoomIn.setAttribute("aria-label", t("next.network.zoom_in"));
      state.ui.zoomIn.setAttribute("title", t("next.network.zoom_in"));
      state.ui.fit.textContent = t("next.network.fit");
      state.ui.fit.setAttribute("aria-label", t("next.network.fit"));
      state.ui.fit.setAttribute("title", t("next.network.fit"));
      state.ui.relayout.textContent = t("next.network.relayout");
      state.ui.relayout.setAttribute("aria-label", t("next.network.relayout"));
      state.ui.relayout.setAttribute("title", t("next.network.relayout"));
      renderSourceBanner();
      if (typeof cytoscapeFn === "function") {
        try {
          renderCytoscape();
        } catch (e) {
          destroyGraph();
          state.renderer = "svg";
          state.ui.tools.hidden = true;
          if (state.ui.root) state.ui.root.setAttribute("data-net-renderer", "svg");
          syncGraphSelection();
        }
      } else {
        state.renderer = "svg";
        state.ui.tools.hidden = true;
        if (state.ui.root) state.ui.root.setAttribute("data-net-renderer", "svg");
        syncGraphSelection();
      }
      state.ui.hint.hidden = false;
      setModuleState("ready");
      setNetState("ready");
    }

    function onCanvasClick(event) {
      var target = event && event.target;
      if (!target) return;
      var nodeEl = typeof target.closest === "function" ? target.closest("[data-node]") : target;
      if (nodeEl && nodeEl.getAttribute && nodeEl.getAttribute("data-node") != null) {
        selectNode(nodeEl.getAttribute("data-node"));
        return;
      }
      var edgeEl = typeof target.closest === "function" ? target.closest("[data-edge]") : target;
      if (edgeEl && edgeEl.getAttribute && edgeEl.getAttribute("data-edge") != null) {
        selectEdge(Number(edgeEl.getAttribute("data-edge")));
      }
    }

    /** Objects the canvas currently shows, in payload order (keyboard cursor). */
    function canvasNodeOrder() {
      if (!state.graph) return [];
      var visibility = currentVisibility();
      return state.graph.nodes.filter(function (node) {
        if (visibility.hiddenNodes[node.id]) return false;
        if (state.presentation !== "expert" && EXPERT_ONLY_LAYERS[node.layer]) return false;
        return true;
      }).map(function (node) { return node.id; });
    }

    /**
     * Arrow-key traversal of the graph itself (the tree view stays the complete
     * keyboard surface). Focus moves only — no navigation; Enter re-opens the
     * fixed inspector for the current object.
     */
    function onCanvasKeydown(event) {
      if (!event) return;
      if (state.schema !== "graph_v1" || !state.graph) return;
      var order = canvasNodeOrder();
      if (!order.length) return;
      var key = event.key;
      var index = state.selected.kind === "node" ? order.indexOf(state.selected.id) : -1;
      var handled = true;
      if (key === "ArrowDown" || key === "ArrowRight") {
        selectGraphNode(order[Math.min(order.length - 1, index + 1 < 0 ? 0 : index + 1)], { silent: true });
      } else if (key === "ArrowUp" || key === "ArrowLeft") {
        selectGraphNode(order[index <= 0 ? 0 : index - 1], { silent: true });
      } else if (key === "Home") {
        selectGraphNode(order[0], { silent: true });
      } else if (key === "End") {
        selectGraphNode(order[order.length - 1], { silent: true });
      } else if (key === "Enter" || key === " ") {
        if (state.selected.kind) {
          renderGraphInspector();
          // Keyboard equivalent of the pointer/touch entry: the same card opens
          // for the focused molecule. It is a read-only surface, no navigation.
          if (state.selected.kind === "node") pinSpeciesHover(state.selected.id);
        } else selectGraphNode(order[0], { silent: true });
      } else {
        handled = false;
      }
      if (handled && typeof event.preventDefault === "function") event.preventDefault();
    }

    function nodeById(id) {
      var nodes = (state.network && state.network.nodes) || [];
      for (var i = 0; i < nodes.length; i++) {
        if (String(nodes[i].state_id) === String(id)) return nodes[i];
      }
      return null;
    }

    function selectNode(id) {
      var node = nodeById(id);
      state.selectedNodeId = String(id);
      state.selectedEdgeIndex = null;
      syncGraphSelection();
      renderNodeDetail(node);
      if (context && typeof context.setFocus === "function") {
        try { context.setFocus({ networkNodeId: String(id) }, MODULE_ID); } catch (e) { /* read-only host */ }
      }
      openStructureFor(node);
    }

    function selectEdge(index) {
      var edges = (state.network && state.network.edges) || [];
      state.selectedEdgeIndex = index;
      state.selectedNodeId = null;
      syncGraphSelection();
      renderEdgeDetail(edges[index]);
      openTaskFor(edges[index]);
    }

    /** Navigation only — every call is guarded; a click never throws. */
    function commandsRef() {
      if (commandsApi && typeof commandsApi === "object") return commandsApi;
      return typeof window !== "undefined" && window.ACPShell ? window.ACPShell.commands || null : null;
    }

    /**
     * Layered-graph node → 分子工作区. The identity is passed only when the wire
     * actually carries one: `molecule_identity_key` for a molecule identity,
     * `structure_checksum` for a structure version, and NOTHING when neither is
     * present (an unresolved structure must stay unresolved, never guessed).
     * `preview` keeps the workspace where it is (commands.openStructure:86).
     */
    function openStructureForV1(node, preview) {
      if (!node) return;
      var commands = commandsRef();
      if (!commands || typeof commands.openStructure !== "function") return;
      var ref = { nodeId: String(node.id), source: MODULE_ID };
      if (preview) ref.preview = true;
      var meta = node.metadata || {};
      var guesses = Array.isArray(meta.initial_guess_geometries) ? meta.initial_guess_geometries : [];
      var firstGuessRef = guesses.length && guesses[0] ? guesses[0].geometry_ref : null;
      var activeGref = meta.geometry_ref || firstGuessRef;
      if (activeGref && typeof activeGref === "object" && activeGref.kind) {
        ref.kind = String(activeGref.kind);
        if (activeGref.projectId) ref.projectId = String(activeGref.projectId);
        if (activeGref.path) ref.path = String(activeGref.path);
        if (activeGref.frameIndex != null) ref.frameIndex = activeGref.frameIndex;
        ref.geometryRef = activeGref;
      }
      if (node.layer !== "species" && node.structure_checksum) ref.contentChecksum = node.structure_checksum;
      else if (node.molecule_key) ref.moleculeIdentityKey = node.molecule_key;
      else if (node.structure_checksum) ref.contentChecksum = node.structure_checksum;
      if (node.task && node.task.jobId) ref.jobId = node.task.jobId;
      if (state.projectId) ref.projectId = ref.projectId || state.projectId;
      try { commands.openStructure(ref); } catch (error) { /* navigation is best-effort */ }
    }

    /** Only `lineage` opens a task: it is task genealogy. A hypothesis or a
     *  shared-structure edge has no task to open and must not pretend to. */
    function openTaskForV1(edge) {
      if (!edge || edge.relation !== "lineage") return;
      var to = state.graph && state.graph.byId[edge.to];
      var from = state.graph && state.graph.byId[edge.from];
      var task = to && to.task && to.task.jobId ? to.task : from && from.task;
      if (task && task.jobId) openTaskRef(task);
    }

    function openTaskRef(ref) {
      var commands = commandsRef();
      if (!commands || typeof commands.openTask !== "function" || !ref || !ref.jobId) return;
      var payload = { jobId: String(ref.jobId), source: MODULE_ID };
      if (typeof ref.attempt === "number") payload.attempt = ref.attempt;
      try { commands.openTask(payload); } catch (error) { /* best-effort */ }
    }

    /**
     * Node → 分子工作区. The ref carries the node identity plus the first
     * referencing task (a persisted reference); no entry id is invented, so an
     * unresolvable structure stays visible as the viewer's own error state.
     */
    /**
     * Node → 分子工作区. `commands.openStructure` wraps the whole argument as
     * `structureRef` (shell/commands.js:81-87), so these are FLAT fields — a
     * nested `structureRef` would be read by nobody. The ref carries the node
     * identity plus the first referencing task (a persisted reference); no
     * entry id is invented, so an unresolvable structure stays visible as the
     * viewer's own error state.
     *
     * Identity passthrough: a `molecule_v1` node is keyed by the molecule
     * identity (`moleculeIdentityKey`), every other node by its content
     * checksum (`contentChecksum`) — never both, never a substituted id.
     */
    function openStructureFor(node) {
      if (!node) return;
      var commands = commandsRef();
      if (!commands || typeof commands.openStructure !== "function") return;
      var taskIds = node.task_ids || [];
      var nodeId = String(node.node_id || node.state_id);
      var ref = { nodeId: nodeId, source: MODULE_ID };
      if (node.identity_kind === "molecule_v1") ref.moleculeIdentityKey = nodeId;
      else ref.contentChecksum = nodeId;
      if (taskIds.length) ref.jobId = String(taskIds[0]);
      if (state.projectId) ref.projectId = state.projectId;
      try { commands.openStructure(ref); } catch (e) { /* navigation is best-effort */ }
    }

    /** Lineage edge → 任务工作区 (`to_task` is the downstream task).
     *  `commands.openTask` requires `jobId` and only copies the camelCase
     *  `taskId` into the delivered taskRef (shell/commands.js:92-96). */
    function openTaskFor(edge) {
      if (!edge) return;
      var commands = commandsRef();
      if (!commands || typeof commands.openTask !== "function") return;
      var taskId = edge.to_task == null ? "" : String(edge.to_task);
      if (!taskId) return;
      try { commands.openTask({ taskId: taskId, jobId: taskId, source: MODULE_ID }); } catch (e) { /* best-effort */ }
    }

    function detailRow(container, label, value) {
      var row = el(doc, "div", "acp-net-detail-row");
      row.appendChild(el(doc, "span", "acp-net-detail-label", label));
      row.appendChild(el(doc, "strong", "acp-net-detail-value", value == null || value === "" ? "—" : String(value)));
      container.appendChild(row);
    }

    function openDetail(title) {
      var container = state.ui.detail;
      container.hidden = false;
      container.replaceChildren();
      container.appendChild(el(doc, "h4", "acp-net-detail-title", title));
      return container;
    }

    function renderNodeDetail(node) {
      if (!node) return;
      var container = openDetail(t("next.network.node") + " " + String(node.state_id));
      detailRow(container, t("next.network.role"), node.role);
      detailRow(container, t("next.network.energy"), node.energy_hartree != null ? numberText(node.energy_hartree, 6) + " Ha" : "");
      if (node.formula) detailRow(container, t("next.network.formula"), node.formula);
      // With a molecule identity the canonical SMILES is the readable key;
      // it is metadata only and never re-derives the node identity.
      if (node.canonical_smiles) detailRow(container, t("next.network.smiles"), node.canonical_smiles);
      if (node.atom_count != null) detailRow(container, t("next.network.atoms"), String(node.atom_count));
      if (node.task_ids && node.task_ids.length) detailRow(container, t("next.network.tasks"), node.task_ids.join(", "));
    }

    function renderEdgeDetail(edge) {
      if (!edge) return;
      var container = openDetail(t("next.network.step") + " " + String(edge.step_id || edge.ts_id || edge.relation || ""));
      detailRow(container, t("next.network.barrier"), edge.barrier_forward_kcal != null ? numberText(edge.barrier_forward_kcal, 2) + " kcal/mol" : "");
      detailRow(container, t("next.network.fidelity"), edge.fidelity);
      detailRow(container, t("next.network.status"), edge.status);
      if (edge.from_task) detailRow(container, t("next.network.edge_from"), edge.from_task);
      if (edge.to_task) detailRow(container, t("next.network.edge_to"), edge.to_task);
    }

    /* ---- mini-network cache publisher ---------------------------------- */

    /**
     * The project scope a rendered payload may be published under. `""` means
     * "do not publish": no project at all (the legacy mechanism-study
     * projection is not a project network), a non-project source kind, or a
     * payload whose own `project_id` names another project. That last case is
     * the guarantee that project A's graph is never re-keyed as project B's.
     */
    function publishScope(payloadProjectId) {
      var current = state.projectId ? String(state.projectId) : "";
      if (!current) return "";
      if (state.sourceKind !== "project") return "";
      var wire = payloadProjectId == null ? "" : String(payloadProjectId);
      if (wire && wire !== current) return "";
      return current;
    }

    function publishCache(nodes, edges, payloadProjectId) {
      var projectId = publishScope(payloadProjectId);
      if (!projectId) return;
      networkCache.put({ projectId: projectId, nodes: nodes, edges: edges });
    }

    function clearCache(reason) {
      networkCache.clear(reason);
    }

    function applyNetwork(network) {
      var nodes = (network && Array.isArray(network.nodes)) ? network.nodes : [];
      if (!nodes.length) {
        if (state.sourceKind === "project") showEmpty(t("next.network.empty.project"), metaText());
        else showEmpty(t("next.network.no_network"), t("next.network.empty_hint"));
        // The empty answer IS the rendered state: publish it (never a stale
        // graph from an earlier read of the same project).
        publishCache(cacheNodesFromLegacy([]), cacheEdgesFromLegacy([]), "");
        return;
      }
      state.network = network;
      // Leaving the layered view must not leave a stale graph behind: focus
      // following and openNetwork both key off `state.graph`.
      state.graph = null;
      state.graphWire = null;
      state.selected = { kind: "", id: "" };
      state.selectedNodeId = null;
      state.selectedEdgeIndex = null;
      renderNetwork();
      // Producer (legacy B0/B1 fallback): the payload that is on screen now is
      // the one the Validation mini map may reuse. No second read is issued.
      publishCache(cacheNodesFromLegacy(nodes), cacheEdgesFromLegacy(network.edges), network.project_id);
      state.ui.detail.hidden = true;
    }

    function requestProjectNetwork(query) {
      var path = "/api/v2/projects/" + encodeURIComponent(query.projectId) +
        "/chemistry-network?limit=" + String(query.limit);
      if (query.cursor) path += "&cursor=" + encodeURIComponent(query.cursor);
      return requestFn(path, { method: "GET" });
    }

    /** The optional graph reader: injected adapter, else the client query module. */
    function graphSourceRef() {
      // ACP-NEXT P4: an activated external RPH-P snapshot is the graph source
      // while it is open. It is a read-only DTO binding over the v2 projection
      // endpoint (js/shell/rph-p-snapshot.js); closing its banner deactivates it.
      if (typeof window !== "undefined" && window.ACPRphPSnapshotSource &&
          typeof window.ACPRphPSnapshotSource.isActive === "function" &&
          window.ACPRphPSnapshotSource.isActive()) {
        return window.ACPRphPSnapshotSource;
      }
      if (graphSource && typeof graphSource.fetchGraph === "function") return graphSource;
      if (typeof window !== "undefined" && window.ACPClient && window.ACPClient.chemistryGraph &&
        typeof window.ACPClient.chemistryGraph.fetchGraph === "function") {
        return window.ACPClient.chemistryGraph;
      }
      return null;
    }

    /**
     * One read, resolved to `{ schema, payload }` for BOTH endpoint generations.
     * The 404/405 probe and the fallback live in the client query module; when no
     * client module was wired (unit tests, a host with only the transport) this
     * degrades to the legacy B0/B1 read, which is exactly the documented
     * fallback surface.
     */
    function readProjectGraph(query) {
      var source = graphSourceRef();
      if (source) {
        var discovery = null;
        return Promise.resolve(typeof source.discover === "function" ? source.discover() : null).then(function (value) {
          discovery = value;
          return (source.fetchUnifiedGraph || source.fetchGraph).call(source, {
          projectId: String(query.projectId),
          projectName: state.projectName,
          cursor: query.cursor || null,
          limit: LIMIT,
          includeDepictions: true,
          includeBrowse: true,
          snapshotPages: !!(discovery && discovery.capabilities && discovery.capabilities.graph_pages &&
            discovery.capabilities.graph_pages.available === true),
          snapshotResume: query.snapshotResume,
          isCurrent: query.isCurrent,
          });
        }).then(function (result) {
          if (result && typeof result === "object" && result.payload !== undefined && result.schema) {
            if (result.schema === "acp3.chemistry.graph.v2") {
              return {
                schema: GRAPH_SCHEMA,
                payload: result.payload,
                discovery: discovery,
                viewScope: result.viewScope,
                chemical_space: result.chemical_space || null,
                systems: result.systems || null
              };
            }
            return Object.assign({}, result, { discovery: discovery });
          }
          return { schema: isGraphPayload(result) ? GRAPH_SCHEMA : "legacy", payload: result, discovery: discovery };
        });
      }
      if (networkSource && typeof networkSource.fetchNetwork === "function") {
        return Promise.resolve(networkSource.fetchNetwork({
          projectId: String(query.projectId),
          projectName: state.projectName,
          cursor: query.cursor || null,
          limit: LIMIT,
        })).then(function (payload) {
          return { schema: isGraphPayload(payload) ? GRAPH_SCHEMA : "legacy", payload: payload };
        });
      }
      return Promise.resolve(requestProjectNetwork({
        projectId: String(query.projectId),
        cursor: query.cursor,
        limit: LIMIT,
      })).then(function (payload) {
        return { schema: isGraphPayload(payload) ? GRAPH_SCHEMA : "legacy", payload: payload };
      });
    }

    /**
     * `mixed` must expose BOTH counts (contract §6). The layered payload has no
     * aggregate counters, so they are derived from each node's own
     * `identity_kind` — real data, never a heuristic.
     */
    function derivedIdentityCounts(mapped) {
      if (!mapped || mapped.identity_kind !== "mixed") return { identified: null, unidentified: null };
      var identified = 0;
      var unidentified = 0;
      mapped.nodes.forEach(function (node) {
        if (node.identity_kind === "molecule_v1") identified += 1;
        else if (node.identity_kind || node.molecule_key) unidentified += 1;
      });
      return { identified: identified, unidentified: unidentified };
    }

    /**
     * Apply one layered-graph payload. Re-grouping + re-layout happen only when
     * the DATA changes (first load, a merged page, a re-fetch) — never on
     * selection, filter or expansion, which keep their own state here.
     */
    function applyGraphV1(payload, options) {
      options = options || {};
      var mapped = mapGraphPayload(payload);
      if (!mapped.ok) return false;
      state.chemicalSpace = options.chemicalSpace || payload.chemical_space || null;
      state.systemsSummary = options.systems || payload.systems || null;
      state.clusterModel = null;
      if (state.graphWire && state.graphWire.viewScope !== (options.viewScope || "")) clearSpacePanel();
      if (state.graphWire && state.graphWire.snapshot_id !== (payload.snapshot_id || null)) {
        state.viewSnapshot = null;
        clearSpacePanel();
      }
      state.schema = "graph_v1";
      // Keep our OWN page cursor state: the paged merge below appends to these
      // arrays, and the caller's payload object must not be mutated.
      state.graphWire = {
        schema: payload.schema,
        project_id: payload.project_id,
        identity_kind: payload.identity_kind,
        nodes: (Array.isArray(payload.nodes) ? payload.nodes : []).slice(),
        edges: (Array.isArray(payload.edges) ? payload.edges : []).slice(),
        counts: payload.counts,
        snapshot_id: payload.snapshot_id || null,
        snapshot: payload.snapshot || null,
        diagnostics: Array.isArray(payload.diagnostics) ? payload.diagnostics.slice() : [],
        viewScope: options.viewScope || "",
        claim_records: Array.isArray(payload.claim_records) ? payload.claim_records.slice() : [],
        truncated: payload.truncated === true,
        next_cursor: payload.next_cursor == null ? null : payload.next_cursor,
      };
      state.identityKind = mapped.identity_kind;
      state.counts = derivedIdentityCounts(mapped);
      state.meta = {
        truncated: mapped.truncated,
        skipped: 0,
        next_cursor: mapped.next_cursor,
        dropped: mapped.dropped,
      };
      if (!mapped.nodes.length) {
        state.graph = null;
        if (state.sourceKind === "project") {
          showEmpty(t(state.graphWire.snapshot && !state.graphWire.snapshot.complete
            ? "next.network.snapshot.partial" : "next.network.empty.project"), null);
        } else {
          showEmpty(t("next.network.no_network"), t("next.network.empty_hint"));
        }
        // An empty project graph is a rendered answer, not "unknown": publish it
        // so the mini map states "空" instead of reusing an earlier read.
        if (state.graphWire.snapshot && !state.graphWire.snapshot.complete) clearCache("partial");
        else publishCache([], [], mapped.project_id);
        renderPartial();
        return false;
      }
      // Remember what the user had focused BEFORE the model is replaced, so a
      // deleted/merged object can be explained by its own name and identity.
      var previousSelection = {
        kind: state.selected.kind,
        id: state.selected.id,
        node: state.selected.kind === "node" && state.graph ? state.graph.byId[state.selected.id] : null,
        edge: state.selected.kind === "edge" ? edgeById(state.selected.id) : null,
      };
      state.graph = groupGraph(mapped);
      state.similarityClusters = [];
      state.similarityAnalyzed = false;
      state.spaceAnalysis = null;
      state.spaceLayoutDigest = "";
      state.clusterOverview = false;
      state.clusterFolded = Object.create(null);
      state.reactions = tsReactions(state.graph);
      // Geometry is computed once from the model and then FROZEN per object id: a
      // PATCHED update keeps every existing point and only adds new ones; a full
      // reload starts from a clean geometry.
      state.graphLayout = layoutLayered(state.graph, { fixed: options.patch ? state.positions : null });
      state.positions = freezePositions(state.graphLayout.positions, options.patch === true);
      state.graphLayout.positions = state.positions;
      if (!options.keepExpansion) state.expanded = Object.create(null);
      state.graph.lanes.forEach(function (lane) {
        if (state.expanded[lane.id] === undefined) {
          state.expanded[lane.id] = lane.children.length <= COLLAPSE_THRESHOLD;
        }
      });
      if (previousSelection.kind) {
        var present = previousSelection.kind === "node"
          ? !!state.graph.byId[previousSelection.id]
          : !!edgeById(previousSelection.id);
        if (!present) {
          var lostLabel = previousSelection.kind === "node"
            ? (previousSelection.node ? displayName(previousSelection.node) : String(previousSelection.id))
            : t("next.network.relation." + (previousSelection.edge ? previousSelection.edge.relation : ""));
          state.focusLost = {
            id: String(previousSelection.id || ""),
            label: lostLabel,
            alternatives: focusAlternatives(previousSelection.node),
          };
          state.selected = { kind: "", id: "" };
          state.selectedNodeId = null;
          announce(t("next.network.aria.focus_missing", { label: lostLabel }));
        }
      }
      var savedView = options.patch ? null : readSavedView();
      if (savedView && savedView.view) {
        Object.keys(state.positions).forEach(function (id) {
          if (validViewPoint(savedView.view.positions[id])) {
            state.positions[id] = Object.assign({}, state.positions[id], savedView.view.positions[id]);
          }
        });
      }
      renderLayeredGraph({ full: !options.patch, restoreCamera: !!(savedView && savedView.view) });
      if (savedView && savedView.view) restoreViewSnapshot(savedView.view);
      else if (savedView && savedView.changed) announce(t("next.network.aria.snapshot_view_reset"));
      // Producer (graph.v1): publish the payload that was just rendered. A patch
      // publishes the merged model, so the cache always matches the canvas.
      publishCache(cacheNodesFromMapped(mapped.nodes), cacheEdgesFromMapped(mapped.edges), mapped.project_id);
      state.ui.relayout.hidden = false;
      syncPresentationToggle();
      renderSourceBanner();
      setModuleState("ready");
      setNetState("ready");
      if (!options.patch && state.graphWire.snapshot && state.ui.restoreSpaceReport) {
        state.ui.restoreSpaceReport(savedView && savedView.view);
      }
      if (!state.chemicalSpace && state.projectId && state.projectId.indexOf("rph-snapshot:") !== 0 &&
          typeof requestFn === "function" && state.renderer === "recursive-space") {
        var reqProject = state.projectId;
        requestFn("/api/v2/projects/" + encodeURIComponent(reqProject) + "/chemistry/recursive-space", { method: "GET" })
          .then(function (cs) {
            if (state.disposed || state.projectId !== reqProject || !cs || !Array.isArray(cs.clusters)) return;
            state.chemicalSpace = cs;
            state.clusterModel = null;
            if (state.view !== "list") renderLayeredGraph({ full: true });
          })
          .catch(function () { /* optional native project recursive-space upgrade */ });
      }
      return true;
    }

    /**
     * Available alternatives after a deleted/merged focus. Candidates come from
     * the SAME persisted identity family first (molecule identity key / structure
     * checksum), then from the remaining species. A display-name match is never a
     * reason to offer — or select — an object.
     */
    function focusAlternatives(lostNode) {
      if (!state.graph) return [];
      var family = lostNode ? (lostNode.molecule_key || lostNode.structure_checksum) : "";
      var same = [];
      var others = [];
      state.graph.nodes.forEach(function (node) {
        if (node.layer !== "species") return;
        if (lostNode && node.id === lostNode.id) return;
        var key = node.molecule_key || node.structure_checksum;
        if (family && key && key === family) same.push(node);
        else others.push(node);
      });
      return same.concat(others).slice(0, 6);
    }

    /** Retry replays the EXACT query that failed (same project/limit/cursor). */
    function retryLast() {
      if (state.lastQuery && state.lastQuery.projectId) {
        loadProject(state.lastQuery.projectId, { cursor: state.lastQuery.cursor, snapshotResume: state.lastQuery.snapshotResume });
        return;
      }
      if (state.taskRef) loadLegacyTask(state.taskRef);
      else resetToIdle();
    }

    function resetToIdle() {
      state.studyId = "";
      state.network = null;
      state.graph = null;
      state.graphWire = null;
      state.schema = "";
      state.identityKind = "";
      state.counts = { identified: null, unidentified: null };
      state.sourceKind = "";
      state.meta = null;
      state.lastQuery = null;
      // Nothing is rendered any more: the mini map must not reuse an old graph.
      clearCache("idle");
      showEmpty(t("next.network.empty"), "", {});
    }

    /**
     * Project network (primary). A rejected read is an error / 未连接 state —
     * never an empty success. Both endpoint generations are accepted here.
     */
    function loadProject(projectId, options) {
      options = options || {};
      persistView();
      var token = state.token + 1;
      state.token = token;
      var gen = state.generation;
      var cursor = options.cursor ? String(options.cursor) : "";
      state.studyId = "";
      state.lastQuery = { projectId: String(projectId), cursor: cursor, snapshotResume: options.snapshotResume };
      showLoading();
      return readProjectGraph({
        projectId: String(projectId), cursor: cursor, snapshotResume: options.snapshotResume,
        isCurrent: function () { return current(gen, token); },
      }).then(function (result) {
        if (!current(gen, token)) return null;
        if (!result) return null;
        state.sourceKind = "project";
        state.discovery = result.discovery || null;
        state.wireSchema = result.payload && result.payload.schema || result.schema;
        updateCapabilities();
        state.truncationDismissed = false;
        state.loadingMore = false;
        if (result.schema === GRAPH_SCHEMA) {
          applyGraphV1(result.payload, {
            viewScope: result.viewScope,
            chemicalSpace: result.chemical_space || (result.payload && result.payload.chemical_space) || null,
            systems: result.systems || null
          });
          return null;
        }
        var graph = mapWireNetwork(result.payload);
        // The mapping keeps no project id of its own; carry the payload's so the
        // mini-network cache can refuse a misrouted answer (see publishScope).
        graph.project_id = result.payload && result.payload.project_id != null
          ? String(result.payload.project_id) : "";
        state.schema = "legacy";
        state.identityKind = graph.identity_kind;
        state.counts = { identified: graph.identified_nodes, unidentified: graph.unidentified_nodes };
        state.meta = { truncated: graph.truncated, skipped: graph.skipped.length, next_cursor: graph.next_cursor };
        applyNetwork(graph);
        return null;
      }).catch(function (error) {
        if (!current(gen, token)) return;
        if (isDisconnected(error)) showDisconnected(error);
        else showError(error);
      });
    }

    /** Legacy mechanism-study projection — only reachable without a projectId. */
    function loadLegacyTask(ref) {
      var jobId = ref && ref.jobId ? String(ref.jobId) : "";
      if (!jobId) {
        resetToIdle();
        return Promise.resolve();
      }
      var token = state.token + 1;
      state.token = token;
      var gen = state.generation;
      state.lastQuery = null;
      state.meta = null;
      state.identityKind = "legacy_mechanism";
      state.counts = { identified: null, unidentified: null };
      state.sourceKind = "legacy_mechanism";
      showLoading();
      return requestFn("/api/v1/mechanism-studies?job_id=" + encodeURIComponent(jobId), { method: "GET" })
        .then(function (studies) {
          if (!current(gen, token)) return null;
          var list = Array.isArray(studies) ? studies : (studies && studies.studies) || [];
          if (!list.length) {
            showEmpty(t("next.network.no_study"), t("next.network.empty_hint"));
            return null;
          }
          var study = list[0] || {};
          var studyId = String(study.study_id || study.id || "");
          state.studyId = studyId;
          if (!studyId) {
            showEmpty(t("next.network.no_study"), t("next.network.empty_hint"));
            return null;
          }
          return requestFn("/api/v1/mechanism-studies/" + encodeURIComponent(studyId) + "/report", { method: "GET" })
            .then(function (report) {
              if (!current(gen, token)) return;
              applyNetwork(report && report.reaction_network);
            });
        })
        .catch(function (error) {
          if (!current(gen, token)) return;
          if (isDisconnected(error)) showDisconnected(error);
          else showError(error);
        });
    }

    /** Primary source decision: project network, else the labelled legacy path. */
    function loadCurrent() {
      if (state.projectId) { loadProject(state.projectId); return Promise.resolve(); }
      if (state.taskRef) return loadLegacyTask(state.taskRef);
      resetToIdle();
      return Promise.resolve();
    }

    function current(gen, token) {
      return !state.disposed && state.mounted && state.generation === gen && state.token === token;
    }

    function applySnapshot(snapshot) {
      var ref = snapshot && snapshot.taskRef ? snapshot.taskRef : null;
      var projectId = snapshot && snapshot.projectId ? String(snapshot.projectId) : "";
      var projectName = snapshot && snapshot.projectName ? String(snapshot.projectName) : "";
      var nextJob = ref && ref.jobId ? String(ref.jobId) : "";
      var previousJob = state.taskRef && state.taskRef.jobId ? String(state.taskRef.jobId) : "";
      var previousProject = state.projectId;
      var projectChanged = projectId !== state.projectId;
      if (projectChanged) persistView();
      state.projectId = projectId;
      if (projectName) state.projectName = projectName;
      state.taskRef = nextJob ? { jobId: nextJob, attempt: ref.attempt == null ? null : Number(ref.attempt) } : null;
      // Follow focus from another panel (e.g. a search result opening a node) —
      // our own setFocus echoes back as a no-op because the ids already match.
      var focusNode = snapshot && snapshot.networkNodeId ? String(snapshot.networkNodeId) : "";
      if (projectChanged) {
        clearSpacePanel();
        localExpanded = Object.create(null);
        state.viewSnapshot = null;
        if (state.reactionEditor && state.reactionEditor.parentNode) state.reactionEditor.parentNode.removeChild(state.reactionEditor);
        state.reactionEditor = null;
        state.studyId = "";
        state.network = null;
        state.graph = null;
        state.selected = { kind: "", id: "" };
        // §13.16.9: a project switch clears the cross-project state. The cache
        // is dropped HERE, before the new read, so the mini map can never show
        // project A's neighbourhood while project B is open. The FIRST snapshot
        // of an instance is not a switch — it must not throw away a graph the
        // previous surface already rendered.
        if (previousProject) clearCache("project-switch");
        loadCurrent();
        return;
      }
      if (focusNode && state.graph && state.graph.byId[focusNode] && state.selected.id !== focusNode) {
        selectGraphNode(focusNode, { silent: true });
        return;
      }
      // The focus object is NOT in this graph (deleted / merged since it was
      // focused). Say so and offer the alternatives — never select a different
      // object that merely shares the name.
      if (focusNode && state.graph && !state.graph.byId[focusNode] && !(state.focusLost && state.focusLost.id === focusNode)) {
        state.focusLost = {
          id: focusNode,
          label: focusNode,
          alternatives: focusAlternatives(null),
        };
        state.selected = { kind: "", id: "" };
        state.selectedNodeId = null;
        syncSelectionV1();
        renderGraphInspector();
        announce(t("next.network.aria.focus_missing", { label: focusNode }));
        return;
      }
      // With a project the graph is project-scoped: a task switch does not
      // change it. Without one, the task IS the query (legacy projection).
      if (!projectId && nextJob !== previousJob) {
        state.studyId = "";
        state.network = null;
        state.graph = null;
        loadCurrent();
      }
    }

    function mount(hostEl, api) {
      api = api || {};
      hostEl = hostEl || (api.panel && api.panel.bodyEl);
      if (!hostEl) throw new Error("reaction-network: mount host missing");
      if (!doc) throw new Error("reaction-network: document missing");
      if (!requestFn) throw new Error("reaction-network: ACPClient.transport missing");
      state.host = hostEl;
      state.hostEl = hostEl;
      state.generation += 1;
      state.mounted = true;
      state.disposed = false;
      var ctx = api.context || context;
      if (api.commands) commandsApi = api.commands;
      buildDom();
      observeWidth();
      showEmpty(t("next.network.empty"), "", {});
      if (ctx && typeof ctx.getSnapshot === "function") applySnapshot(ctx.getSnapshot());
      if (ctx && typeof ctx.subscribe === "function") {
        var unsubscribe = ctx.subscribe(function (snapshot) {
          if (state.disposed) return;
          applySnapshot(snapshot);
        });
        cleanup.push(unsubscribe);
      }
      // A language change re-labels every control (the legend copy, the chips)
      // and then re-renders — dictionary-driven, no hardcoded language branch.
      var langHandler = function () {
        if (state.disposed) return;
        buildControls();
        if (state.schema === "graph_v1" && state.graph) renderLayeredGraph();
        else if (state.network) renderNetwork();
        else if (state.taskRef) loadLegacyTask(state.taskRef);
        else if (state.projectId) loadProject(state.projectId);
        else showEmpty(t("next.network.empty"), "", {});
      };
      if (doc.addEventListener) {
        doc.addEventListener("acp:langchange", langHandler);
        cleanup.push(function () { doc.removeEventListener("acp:langchange", langHandler); });
      }
      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        window.addEventListener("pagehide", persistView);
        cleanup.push(function () { window.removeEventListener("pagehide", persistView); });
      }
      return Promise.resolve();
    }

    function updateContext(snapshot) {
      if (state.disposed || !state.mounted) return;
      applySnapshot(snapshot);
    }

    function openNetwork(ref) {
      if (!ref) return;
      if (!ref.nodeId) return;
      var nodeId = String(ref.nodeId);
      if (state.schema === "graph_v1" && state.graph && state.graph.byId[nodeId]) {
        selectGraphNode(nodeId, { silent: true });
        return;
      }
      if (state.network) selectNode(nodeId);
    }
    /**
     * Leaving the network: capture the recoverable view state (centre, zoom,
     * filters, expansion, focus, presentation, view). Nothing scientific is
     * stored — the focus object comes back from WorkspaceContext on return.
     */
    function captureView() {
      if (!state.cy || typeof state.cy.zoom !== "function") return null;
      try {
        return {
          zoom: state.cy.zoom(),
          pan: typeof state.cy.pan === "function" ? state.cy.pan() : null,
          filters: {
            layers: Object.assign({}, state.filters.layers),
            relations: Object.assign({}, state.filters.relations),
            text: state.filters.text,
          },
          expanded: Object.assign({}, state.expanded),
          localExpanded: Object.assign({}, localExpanded),
          spaceLayoutDigest: state.spaceLayoutDigest,
          clusterFolded: Object.assign({}, state.clusterFolded),
          clusterOverview: state.clusterOverview,
          focus: state.focusMode,
          selected: { kind: state.selected.kind, id: state.selected.id },
          presentation: state.presentation,
          view: state.view,
        };
      } catch (error) { return null; }
    }

    function viewStamp() {
      var wire = state.graphWire;
      if (!state.graph || !wire || !wire.viewScope || wire.project_id !== state.projectId ||
          !wire.snapshot_id || !wire.snapshot || wire.snapshot.complete !== true ||
          !Number.isSafeInteger(wire.snapshot.revision)) return null;
      return {
        version: VIEW_STORAGE_VERSION,
        layout: VIEW_LAYOUT_VERSION,
        controller: wire.viewScope,
        project: wire.project_id,
        snapshot: wire.snapshot_id,
        revision: wire.snapshot.revision,
      };
    }

    function viewStorageKey(stamp) {
      return VIEW_STORAGE_PREFIX + JSON.stringify([stamp.controller, stamp.project]);
    }

    function spaceStorageKey() {
      var wire = state.graphWire;
      return wire && wire.viewScope && wire.project_id === state.projectId
        ? "acp.network.space:" + JSON.stringify([wire.viewScope, wire.project_id]) : "";
    }

    function clearSpacePanel() {
      if (state.ui.spaceDigest) state.ui.spaceDigest.value = "";
      if (state.ui.spaceStatus) state.ui.spaceStatus.textContent = "";
      if (state.ui.spaceReport) state.ui.spaceReport.replaceChildren();
    }

    function validViewPoint(point) {
      return !!point && Number.isFinite(point.x) && Number.isFinite(point.y) &&
        Math.abs(point.x) <= 1000000 && Math.abs(point.y) <= 1000000;
    }

    function persistView() {
      var stamp = viewStamp();
      if (!stamp) return;
      var view = captureView();
      if (!view || !validViewPoint(view.pan) || !Number.isFinite(view.zoom)) return;
      try {
        var positions = Object.create(null);
        Object.keys(state.positions).forEach(function (id) {
          var element = state.cy.getElementById(id);
          var live = element && typeof element.position === "function" ? element.position() : null;
          var point = validViewPoint(live) ? live : state.positions[id];
          if (validViewPoint(point)) positions[id] = { x: point.x, y: point.y };
        });
        view.positions = positions;
        view.filters.text = String(view.filters.text || "").slice(0, 256);
        var raw = JSON.stringify({ stamp: stamp, view: view });
        if (raw.length <= VIEW_STORAGE_MAX_CHARS) window.localStorage.setItem(viewStorageKey(stamp), raw);
      } catch (error) { /* storage and detached canvas are optional */ }
    }

    function readSavedView() {
      var stamp = viewStamp();
      if (!stamp) return null;
      try {
        var raw = window.localStorage.getItem(viewStorageKey(stamp));
        if (!raw || raw.length > VIEW_STORAGE_MAX_CHARS) return null;
        var record = JSON.parse(raw);
        if (!record.stamp || Object.keys(stamp).some(function (key) { return stamp[key] !== record.stamp[key]; })) {
          return { changed: true };
        }
        var view = record.view;
        if (!view || !validViewPoint(view.pan) || !Number.isFinite(view.zoom) ||
            view.zoom < 0.1 || view.zoom > 3 || !view.filters || !view.positions) return null;
        function flags(input, keys) {
          var result = Object.create(null);
          keys.forEach(function (key) {
            if (input && Object.prototype.hasOwnProperty.call(input, key) && typeof input[key] === "boolean") {
              result[key] = input[key];
            }
          });
          return result;
        }
        var lanes = state.graph.lanes.map(function (lane) { return lane.id; });
        return { view: {
          zoom: view.zoom,
          pan: view.pan,
          filters: {
            layers: flags(view.filters.layers, LAYER_KEYS),
            relations: flags(view.filters.relations, TOGGLE_RELATION_KEYS),
            text: typeof view.filters.text === "string" ? view.filters.text.slice(0, 256) : "",
          },
          expanded: flags(view.expanded, lanes),
          localExpanded: flags(view.localExpanded, lanes),
          spaceLayoutDigest: typeof view.spaceLayoutDigest === "string" && /^sha256:[0-9a-f]{64}$/.test(view.spaceLayoutDigest)
            ? view.spaceLayoutDigest : "",
          clusterFolded: flags(view.clusterFolded, lanes.map(function (id) { return "similarity-region:" + id; })),
          clusterOverview: view.clusterOverview === true,
          focus: view.focus === true,
          selected: view.selected && typeof view.selected.id === "string" ? view.selected : null,
          presentation: view.presentation,
          view: view.view,
          positions: view.positions,
        } };
      } catch (error) { return null; }
    }

    function suspend() {
      state.suspended = true;
      cancelHover();
      clearStatusbarCounts();
      state.viewSnapshot = captureView();
      persistView();
    }

    /**
     * Returning to the network: restore centre/zoom/filter/expansion/focus. No
     * request, no layout, no fit — the canvas is only resized to the container
     * and the camera is put back exactly where the user left it.
     */
    function resume() {
      state.suspended = false;
      if (state.cy) {
        try { state.cy.resize(); } catch (e) { /* viewport detached */ }
      }
      restoreViewSnapshot(state.viewSnapshot);
      updateCountsLine();
    }

    function restoreViewSnapshot(snapshot) {
      if (!snapshot) return;
      state.filters.layers = Object.assign(Object.create(null), snapshot.filters.layers);
      state.filters.relations = Object.assign(Object.create(null), snapshot.filters.relations);
      state.filters.text = snapshot.filters.text;
      state.expanded = Object.assign(Object.create(null), state.expanded, snapshot.expanded);
      localExpanded = Object.assign(Object.create(null), snapshot.localExpanded);
      state.focusMode = !!snapshot.focus;
      state.presentation = snapshot.presentation === "expert" ? "expert" : "main";
      state.view = snapshot.view === "list" ? "list" : "graph";
      syncPresentationToggle();
      if (state.ui.search) state.ui.search.value = state.filters.text;
      [[state.ui.layerChips, state.filters.layers], [state.ui.relationChips, state.filters.relations]]
        .forEach(function (pair) {
          Object.keys(pair[0] || {}).forEach(function (key) {
            pair[0][key].setAttribute("aria-pressed", pair[1][key] === false ? "false" : "true");
          });
        });
      if (state.cy) {
        applyPresentationToCy();
        try {
          if (snapshot.zoom != null && typeof state.cy.zoom === "function") state.cy.zoom(snapshot.zoom);
          if (snapshot.pan && typeof state.cy.pan === "function") state.cy.pan(snapshot.pan);
        } catch (error) { /* camera unavailable */ }
      }
      if (state.ui.list && state.ui.viewport) {
        state.ui.viewport.hidden = state.view === "list";
        state.ui.list.hidden = state.view !== "list";
      }
      if (state.ui.viewToggle) state.ui.viewToggle.textContent = state.view === "list"
        ? t("next.network.view.graph") : t("next.network.view.list");
      syncCollapsedClasses();
      refreshVisibility();
      buildList();
      renderGraphInspector();
      if (state.ui.focusToggle) {
        state.ui.focusToggle.setAttribute("aria-pressed", state.focusMode ? "true" : "false");
      }
      if (snapshot.selected && snapshot.selected.kind && state.graph) {
        if (snapshot.selected.kind === "node" && state.graph.byId[snapshot.selected.id]) {
          selectGraphNode(snapshot.selected.id, { silent: true });
        } else if (snapshot.selected.kind === "edge" && edgeById(snapshot.selected.id)) {
          selectGraphEdge(snapshot.selected.id, { silent: true });
        } else if (snapshot.selected.kind === "node") {
          // The focused object left the graph while we were away: explain it and
          // offer alternatives instead of silently focusing something else.
          state.focusLost = {
            id: String(snapshot.selected.id),
            label: String(snapshot.selected.id),
            alternatives: focusAlternatives(null),
          };
          renderGraphInspector();
        }
      }
    }

    function dispose() {
      if (state.disposed) return;
      persistView();
      state.disposed = true;
      state.mounted = false;
      state.token += 1;
      cancelHover({ force: true });
      if (state.resizeObserver) {
        try { state.resizeObserver.disconnect(); } catch (e) { /* observer already gone */ }
        state.resizeObserver = null;
      }
      destroyGraph();
      cleanup.splice(0).forEach(function (fn) {
        try { fn(); } catch (e) { /* listener already gone */ }
      });
      if (state.host && typeof state.host.replaceChildren === "function") {
        try { state.host.replaceChildren(); } catch (e) { /* host gone */ }
      }
      state.host = null;
      state.hostEl = null;
      state.ui = {};
      state.network = null;
      state.graph = null;
      state.graphWire = null;
      state.graphLayout = null;
      state.listRows = [];
      // Unmount: nothing is rendered any more. A suspended surface (a workspace
      // switch) is NOT an unmount — it keeps the cache, that is the whole point
      // of the Validation mini map.
      clearCache("unmount");
    }

    return {
      mount: mount,
      updateContext: updateContext,
      openNetwork: openNetwork,
      suspend: suspend,
      resume: resume,
      dispose: dispose,
    };
  }

  window.ACPNextReactionNetwork = {
    layout: layout,
    isolatedGrid: isolatedGrid,
    elkOptions: elkOptions,
    cytoscapeElements: cytoscapeElements,
    buildSvg: buildSvg,
    roleKind: roleKind,
    mapWireNetwork: mapWireNetwork,
    isDisconnected: isDisconnected,
    // layered graph (acp3.chemistry.graph.v1) surface — pure and testable
    GRAPH_SCHEMA: GRAPH_SCHEMA,
    LAYER_KEYS: LAYER_KEYS,
    RELATION_KEYS: RELATION_KEYS,
    CLAIM_KEYS: CLAIM_KEYS,
    isGraphPayload: isGraphPayload,
    claimInfo: claimInfo,
    mapGraphPayload: mapGraphPayload,
    groupGraph: groupGraph,
    layoutLayered: layoutLayered,
    DISPLAY_RELATION_KEYS: DISPLAY_RELATION_KEYS,
    TOGGLE_RELATION_KEYS: TOGGLE_RELATION_KEYS,
    relationOverlay: relationOverlay,
    layeredElements: layeredElements,
    visibleState: visibleState,
    countsText: countsText,
    laneHeight: laneHeight,
    // UI-03 (A-PR8) — minimal main graph + two-level detail, pure surface
    SPECIES_W: SPECIES_W,
    SPECIES_MIN_W: SPECIES_MIN_W,
    SPECIES_H: SPECIES_H,
    HOVER_DELAY_MS: HOVER_DELAY_MS,
    HOVER_W: HOVER_W,
    DEPICTION_W: DEPICTION_W,
    DEPICTION_H: DEPICTION_H,
    PRESENTATIONS: PRESENTATIONS,
    EXPERT_ONLY_LAYERS: EXPERT_ONLY_LAYERS,
    EXPERT_ONLY_RELATIONS: EXPERT_ONLY_RELATIONS,
    CLICK_COMPAT_MODES: CLICK_COMPAT_MODES,
    displayName: displayName,
    accessibleName: accessibleName,
    cornerMark: cornerMark,
    statusMark: statusMark,
    comparableBarrier: comparableBarrier,
    capsuleLabel: capsuleLabel,
    missingEvidence: missingEvidence,
    tsReactions: tsReactions,
    depictionKey: depictionKey,
    safeDepictionSvg: safeDepictionSvg,
    // ACP-NEXT P3 surface: fixed-size molecule balls, contract-A metadata display,
    // TS asset gate and the pure hover-card collision placement.
    SPECIES_BALL_D: SPECIES_BALL_D,
    STEP_GLYPH_D: STEP_GLYPH_D,
    MAX_KEY_CONFORMERS: MAX_KEY_CONFORMERS,
    conformerList: conformerList,
    speciesFacts: speciesFacts,
    factText: factText,
    dftInfo: dftInfo,
    tsAssetPresent: tsAssetPresent,
    hoverPlacement: hoverPlacement,
    // mini-network cache (plan §13.16.7): one publisher, cache-only readers
    networkCache: networkCache,
    cacheFocus: cacheFocus,
    cacheNodesFromMapped: cacheNodesFromMapped,
    cacheEdgesFromMapped: cacheEdgesFromMapped,
    cacheNodesFromLegacy: cacheNodesFromLegacy,
    cacheEdgesFromLegacy: cacheEdgesFromLegacy,
    CACHE_MAX_NODES: CACHE_MAX_NODES,
    CACHE_MAX_EDGES: CACHE_MAX_EDGES,
  };

  window.ACPNextModules = window.ACPNextModules || {};
  window.ACPNextModules[MODULE_ID] = {
    descriptor: DESCRIPTOR,
    factory: createReactionNetwork,
  };
})();

