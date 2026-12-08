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
