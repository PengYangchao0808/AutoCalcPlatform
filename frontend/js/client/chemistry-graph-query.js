/*
 * ACP Client — project chemistry graph read (acp3.chemistry.graph.v1).
 *
 * Owner: frontend/js/client/** (read-only by construction: this module has no
 * submit/prepare/write call, and every request is a GET on a read path).
 * Version: v20261105.1
 *
 * Endpoint consumed (relative path; the injected adapter owns the base URL,
 * the 8s budget and the error envelope — see js/client/transport.js):
 *
 *   GET /projects/{project_id}/chemistry/graph?limit=200[&cursor=...]
 *     -> { schema: "acp3.chemistry.graph.v1", project_id, identity_kind,
 *          nodes: [{node_id, layer, label, identity_kind,
 *                   molecule_identity_key, structure_checksum, revision,
 *                   claim_status, task_ref, metadata}],
 *          edges: [{edge_id, relation, from, to, label, evidence_ref}],
 *          counts: {species, structures, transition_states, task_attempts,
 *                   edges},
 *          truncated, next_cursor }
 *
 * FALLBACK (the reason this module exists): the backend that serves the panel
 * may still be the B0/B1 build, which only exposes the structure-version
 * network. When the new route answers 404/405/501 this module reads
 *
 *   GET /projects/{project_id}/chemistry-network?limit=200[&cursor=...]
 *
 * and tags the payload with `schema: "acp2.chemistry-network.v1"`. The absence
 * of the new route is NOT an error: the panel renders the legacy graph with its
 * existing identity-honesty banner. Real failures (5xx, transport/abort) are
 * re-thrown unchanged so the panel can render 错误+重试 / 未连接.
 *
 * The support decision is memoised per project and adapter (one 404 probe, not one
 * per project switch); `resetSupport()` exists for tests and for a host that
 * wants to re-probe a Controller it knows was upgraded.
 */
window.ACPClient = window.ACPClient || {};
ACPClient.chemistryGraph = (function () {
  "use strict";

  var SCHEMA = "acp3.chemistry.graph.v1";
  var LEGACY_SCHEMA = "acp2.chemistry-network.v1";
  var GRAPH_ROUTE = "chemistry/graph";
  var LEGACY_ROUTE = "chemistry-network";
  var DEFAULT_LIMIT = 200;
  var MAX_LIMIT = 500;
  // Server rows scanned per source kind. The default is the server's; one
  // bounded escalation finishes a project that is larger than that default.
  var MAX_SCAN_BUDGET = 20000;

  // "unknown" -> probe the new route; "graph_v1" -> it is known to exist;
  // "legacy"    -> it is known to be absent (skip the 404 on later reads).
  var support = "unknown";
  var projectSupport = Object.create(null);
  var adapterGeneration = 0;
  var controllerKey = "";
  var getControllerKey = null;
  var snapshotContinuations = new WeakMap();

  var adapters = { v1: null, v2: null }; // injected: v1(url, opts), v2(path, opts)

  function init(deps) {
    deps = deps || {};
    if (typeof deps.getControllerKey === "function") getControllerKey = deps.getControllerKey;
    if (typeof deps.v1 === "function") adapters.v1 = deps.v1;
    if (typeof deps.v2 === "function" && adapters.v2 !== deps.v2) {
      adapters.v2 = deps.v2;
      adapterGeneration += 1;
      resetSupport();
    }
    if (deps.controllerKey != null && controllerKey !== String(deps.controllerKey)) {
      controllerKey = String(deps.controllerKey);
      adapterGeneration += 1;
      resetSupport();
    }
  }

  function syncController() {
    if (getControllerKey) init({ controllerKey: getControllerKey() });
  }

  function fail(code, message) {
    var error = new Error(message);
    error.acpShell = { ok: false, code: code, message: message };
    return error;
  }

  function segment(value) {
    return encodeURIComponent(String(value));
  }

  function normalizeLimit(limit) {
    var n = Number(limit);
    if (!isFinite(n) || n <= 0) return DEFAULT_LIMIT;
    return Math.min(MAX_LIMIT, Math.max(1, Math.floor(n)));
  }

  function queryString(limit, cursor, scanBudget) {
    var out = "?limit=" + String(normalizeLimit(limit));
    if (scanBudget) out += "&scan_budget=" + String(scanBudget);
    if (cursor != null && cursor !== "") out += "&cursor=" + encodeURIComponent(String(cursor));
    return out;
  }

  /** The budget a partial projection names, or 0 when it is not budget-bound. */
  function scanBudgetHint(payload) {
    if (!payload || payload.truncated !== true) return 0;
    var diagnostics = payload.diagnostics;
    if (!Array.isArray(diagnostics)) return 0;
    var hint = 0;
    diagnostics.forEach(function (row) {
      if (!row || typeof row.code !== "string" || row.code.indexOf("_budget_exceeded") < 0) return;
      var budget = Number(row.scan_budget);
      if (!isFinite(budget) || budget <= 0) return;
      if (Math.floor(budget) > hint) hint = Math.floor(budget);
    });
    return hint;
  }

  /** Pure: the exact new-contract URL (relative — the adapter prefixes it). */
  function graphPath(projectId, options) {
    options = options || {};
    return "/projects/" + segment(projectId) + "/" + GRAPH_ROUTE +
      queryString(options.limit, options.cursor);
  }

  /** Pure: the exact B0/B1 fallback URL. */
  function legacyPath(projectId, options) {
    options = options || {};
    return "/projects/" + segment(projectId) + "/" + LEGACY_ROUTE +
      queryString(options.limit, options.cursor);
  }

  /** 404/405/501 = "this Controller does not serve the new contract yet". */
  function isAbsentStatus(status) {
    var n = Number(status);
    return n === 404 || n === 405 || n === 501;
  }

  function isAbsent(error) {
    if (!error) return false;
    if (error.status != null && isAbsentStatus(error.status)) return true;
    var body = error.body;
    return !!(body && typeof body === "object" && isAbsentStatus(body.status));
  }

  /** A payload is the new graph ONLY when it declares the negotiated schema. */
  function isGraphPayload(payload) {
    return !!payload && typeof payload === "object" && !Array.isArray(payload) &&
      payload.schema === SCHEMA && Array.isArray(payload.nodes) && Array.isArray(payload.edges);
  }

  function supportsMore(payload) {
    return !!(payload && typeof payload === "object" && payload.truncated === true &&
      payload.next_cursor != null && String(payload.next_cursor) !== "");
  }

  function readGraph(projectId, limit, cursor) {
    return Promise.resolve(adapters.v2(graphPath(projectId, { limit: limit, cursor: cursor }), { method: "GET" }))
      .then(function (payload) {
        if (!isGraphPayload(payload)) {
          throw fail("E_SCHEMA", "Invalid chemistry graph schema");
        }
        return {
          schema: SCHEMA,
          payload: payload,
          route: GRAPH_ROUTE,
          supports_more: supportsMore(payload),
        };
      });
  }

  function readLegacy(projectId, limit, cursor) {
    return Promise.resolve(adapters.v2(legacyPath(projectId, { limit: limit, cursor: cursor }), { method: "GET" }))
      .then(function (payload) {
        return {
          schema: LEGACY_SCHEMA,
          payload: payload,
          route: LEGACY_ROUTE,
          supports_more: supportsMore(payload),
        };
      });
  }

  /**
   * fetchGraph({ projectId, limit, cursor }) ->
   *   { schema, payload, route, supports_more }
   * Resolves for BOTH endpoint generations; rejects only on a real failure.
   */
  function fetchGraph(params) {
    syncController();
    params = params || {};
    var projectId = params.projectId != null ? String(params.projectId) : "";
    if (!projectId) return Promise.reject(fail("E_PROJECT", "chemistryGraph: projectId is required"));
    var missing = typeof adapters.v2 === "function" ? null : fail("E_ADAPTER", "chemistryGraph: v2 request adapter is not initialized");
    if (missing) return Promise.reject(missing);
    var limit = normalizeLimit(params.limit);
    var cursor = params.cursor == null || params.cursor === "" ? null : String(params.cursor);
    var generation = adapterGeneration;
    var attempt = projectSupport[projectId] === "legacy"
      ? readLegacy(projectId, limit, cursor)
      : readGraph(projectId, limit, cursor);
    return attempt.catch(function (error) {
      if (!isAbsent(error)) throw error;
      return readLegacy(projectId, limit, cursor);
    }).then(function (result) {
      // A project-specific 404 is not evidence that every project lacks the
      // new endpoint. A reply from an old adapter cannot downgrade a new one.
      if (generation === adapterGeneration) {
        support = result.schema === SCHEMA ? "graph_v1" : "legacy";
        projectSupport[projectId] = support;
      }
      return result;
    });
  }

  /** Test/diagnostic seam: the memoised endpoint-support decision. */
  function supportState() {
    return support;
  }

  function resetSupport() {
    support = "unknown";
    projectSupport = Object.create(null);
    snapshotContinuations = new WeakMap();
    return support;
  }

  /** CN-02 candidate consumer, shared by snapshot reads and the contract corpus.
   * Only reference/snapshot integrity is checked here; science remains opaque
   * producer-owned data, and this function never promotes a claim or identity.
   */
  function parseSnapshotPage(page, context) {
    context = context || {};
    function reject(message) { throw fail("E_SNAPSHOT", message); }
    function integer(value, minimum) { return typeof value === "number" && isFinite(value) && Math.floor(value) === value && value >= minimum; }
    function record(value) { return !!value && typeof value === "object" && !Array.isArray(value); }
    if (!record(page) || page.schema !== "acp3.chemistry.snapshot-page.v1") reject("Unsupported snapshot schema");
    if (!context.project_id || page.project_id !== context.project_id) reject("project_scope_mismatch");
    if (context.expected_snapshot_id != null && page.snapshot_id !== context.expected_snapshot_id) reject("snapshot_changed");
    if (context.expected_revision != null && page.snapshot_revision !== context.expected_revision) reject("snapshot_revision_conflict");
    if (typeof page.snapshot_id !== "string" || !page.snapshot_id || !integer(page.snapshot_revision, 1) || !integer(page.page_index, 0) || !integer(page.expires_at_unix_s, 1)) reject("Invalid snapshot identity");
    if (context.now_unix_s != null && page.expires_at_unix_s <= context.now_unix_s) reject("snapshot_expired");
    if ((page.page_index === 0 && page.cursor !== null) || (page.page_index > 0 && !page.cursor)) reject("Invalid page cursor");
    if (!Array.isArray(page.incomplete_reasons) || typeof page.complete !== "boolean") reject("Missing completeness diagnostic");
    var graph = page.graph;
    if (!graph || graph.schema !== "acp3.chemistry.graph.v2" || graph.project_id !== page.project_id || graph.snapshot_id !== page.snapshot_id || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) reject("Graph scope mismatch");
    if (page.complete && (page.next_cursor !== null || page.incomplete_reasons.length || graph.truncated)) reject("False completeness");
    if (!page.complete && !page.next_cursor && !page.incomplete_reasons.length) reject("Unexplained partial page");
    ["references", "tasks", "analyses", "display_proxies"].forEach(function (key) { if (!Array.isArray(page[key])) reject("Missing " + key); });
    var nodes = Object.create(null), edges = Object.create(null), proxies = Object.create(null), revisions = Object.create(null);
    graph.nodes.forEach(function (node) {
      if (!record(node) || !node.node_id || !node.layer || nodes[node.node_id]) reject("Duplicate or missing node");
      if (node.layer === "task_attempt" && (!node.task_ref || !integer(node.task_ref.attempt, 1) || !node.task_ref.job_id || !node.task_ref.task_id)) reject("Explicit real attempt required");
      nodes[node.node_id] = node.layer;
    });
    page.references.forEach(function (ref) {
      if (!record(ref) || ref.project_id !== page.project_id || !ref.ref_id || !ref.kind || !integer(ref.revision, 1) || nodes[ref.ref_id]) reject("Invalid scoped reference");
      nodes[ref.ref_id] = ref.kind;
      revisions[ref.ref_id] = ref.revision;
    });
    graph.edges.forEach(function (edge) {
      if (!record(edge) || !edge.edge_id || edges[edge.edge_id] || !nodes[edge.from] || !nodes[edge.to]) reject("Lost or duplicate edge reference");
      edges[edge.edge_id] = true;
    });
    if (!page.science || page.science.schema !== "acp3.chemistry.network-science.v1" || !Array.isArray(page.science.memberships) || !Array.isArray(page.science.steps)) reject("Missing scientific reference profile");
    page.science.steps.forEach(function (step) {
      if (!record(step) || !Array.isArray(step.claims)) reject("Missing claim references");
      step.claims.forEach(function (claim) {
        if (!record(claim) || nodes[claim.claim_ref] !== "claim" || revisions[claim.claim_ref] !== claim.revision) reject("claim_revision_conflict");
      });
    });
    page.tasks.forEach(function (task) {
      if (!record(task) || task.project_id !== page.project_id || nodes[task.structure_ref] !== "structure") reject("Task scope mismatch");
      if (task.attempt === null ? !task.unknown_reason : (!integer(task.attempt, 1) || !task.job_id || task.unknown_reason !== null)) reject("Unknown attempt was not explained");
    });
    page.analyses.forEach(function (analysis) {
      if (!record(analysis) || analysis.project_id !== page.project_id || !Array.isArray(analysis.member_refs) || !Array.isArray(analysis.representative_refs) || !Array.isArray(analysis.reasons)) reject("Analysis scope mismatch");
      if (nodes[analysis.artifact_ref] !== "artifact" || (analysis.original_distances_artifact_ref !== null && nodes[analysis.original_distances_artifact_ref] !== "artifact")) reject("Analysis artifact reference is missing");
      if (analysis.state === "current" && analysis.input_snapshot_id !== page.snapshot_id) reject("Current analysis uses stale input");
      if (analysis.state !== "current" && !analysis.reasons.length) reject("Unexplained analysis invalidation");
      if (new Set(analysis.member_refs).size !== analysis.member_refs.length || analysis.member_refs.some(function (ref) { return !nodes[ref]; }) || analysis.representative_refs.some(function (ref) { return analysis.member_refs.indexOf(ref) < 0; })) reject("Analysis lost its members");
    });
    page.display_proxies.forEach(function (proxy) {
      if (!record(proxy) || !proxy.proxy_id || nodes[proxy.proxy_id] || proxies[proxy.proxy_id] || !Array.isArray(proxy.member_refs) || !proxy.member_refs.length || !Array.isArray(proxy.edge_refs) || proxy.member_refs.some(function (ref) { return !nodes[ref]; }) || proxy.edge_refs.some(function (ref) { return !edges[ref]; })) reject("Display proxy lost real objects");
      proxies[proxy.proxy_id] = true;
    });
    if (!integer(page.excluded_node_count, 0) || !page.exclusions || Object.keys(page.exclusions).length !== page.excluded_node_count || Object.keys(page.exclusions).some(function (key) { return !page.exclusions[key]; })) reject("Unexplained exclusions");
    if (!integer(page.loaded_node_count, 0) || !integer(page.loaded_edge_count, 0) || page.loaded_node_count < graph.nodes.length || page.loaded_edge_count < graph.edges.length) reject("Invalid loaded count");
    ["node", "edge"].forEach(function (kind) {
      var total = page["project_" + kind + "_count"];
      var accounted = page["loaded_" + kind + "_count"] + (kind === "node" ? page.excluded_node_count : 0);
      if (total !== null && (!integer(total, 0) || total < accounted)) reject("Invalid project count");
      if (page.complete && total !== accounted) reject("False complete count");
    });
    return { page: page, scientific_validation: "producer_required" };
  }

  function readSnapshotGraph(params, options, fallback) {
    var generation = adapterGeneration;
    var projectId = String(params.projectId);
    var limit = normalizeLimit(params.limit);
    var route = "chemistry/graph-pages";
    function scopeFor(budget) {
      return JSON.stringify([generation, projectId, limit, options, budget]);
    }
    var token = params.snapshotResume;
    var saved = token && snapshotContinuations.get(token);
    if (token) snapshotContinuations.delete(token);
    var scanBudget = saved && saved.budget ? saved.budget : 0;
    var scope = scopeFor(scanBudget);
    if (saved && saved.scope !== scope) saved = null;
    var viewScope = "";
    if (controllerKey) {
      try {
        var endpoint = new URL(controllerKey, window.location.href);
        viewScope = endpoint.origin + endpoint.pathname;
      } catch (error) { /* a connection without a stable URL cannot persist a view */ }
    }

    function fence() {
      syncController();
      if (generation !== adapterGeneration) throw fail("E_CONNECTION_CHANGED", "Controller changed during snapshot read");
      if (typeof params.isCurrent === "function" && !params.isCurrent()) {
        throw fail("E_REQUEST_SUPERSEDED", "Snapshot request superseded");
      }
    }

    async function collect(saved, recovery, budget) {
      var first = saved ? saved.first : null, cursor = saved ? saved.cursor : null;
      var pageIndex = saved ? saved.pageIndex : 0;
      var nodes = saved ? saved.nodes : new Map(), edges = saved ? saved.edges : new Map();
      var claims = saved ? saved.claims : new Map(), boundaries = saved ? saved.boundaries : new Map();
      var seenCursors = saved ? saved.seenCursors : new Set(), counts = saved ? saved.counts : Object.create(null);
      var retriedTransport = false;
      function append(items, target, idField) {
        items.forEach(function (item) {
          var id = item && item[idField];
          if (typeof id !== "string" || !id || target.has(id)) throw fail("E_SNAPSHOT", "Duplicate snapshot identity");
          target.set(id, item);
        });
      }

      while (pageIndex < 512) {
        fence();
        var path = "/projects/" + segment(projectId) + "/" + route + queryString(limit, cursor, budget);
        if (options.length) path += "&" + options.join("&");
        var payload;
        try {
          payload = await adapters.v2(path, { method: "GET" });
        } catch (error) {
          fence();
          if (!first && isAbsent(error)) return fallback();
          var transportInterrupted = error && error.name === "TypeError" && error.status == null;
          if (cursor && !retriedTransport && transportInterrupted) {
            retriedTransport = true;
            continue;
          }
          if (cursor && (transportInterrupted || (error && Number(error.status) === 503))) {
            var resume = {};
            snapshotContinuations.set(resume, {
              scope: scopeFor(budget), budget: budget, first: first, cursor: cursor, pageIndex: pageIndex,
              nodes: nodes, edges: edges,
              claims: claims, boundaries: boundaries, seenCursors: seenCursors, counts: counts,
            });
            var interrupted = fail("E_SNAPSHOT_INTERRUPTED", error.message || "Snapshot read interrupted");
            interrupted.status = error.status;
            interrupted.body = error.body;
            interrupted.snapshotResume = resume;
            interrupted.snapshotPagesRead = pageIndex;
            throw interrupted;
          }
          throw error;
        }
        fence();
        var page = parseSnapshotPage(payload, {
          project_id: projectId,
          expected_snapshot_id: first && first.snapshot_id,
          expected_revision: first && first.snapshot_revision,
        }).page;
        if (page.cursor !== cursor || page.page_index !== pageIndex || (first && (
          page.expires_at_unix_s !== first.expires_at_unix_s ||
          page.project_node_count !== first.project_node_count || page.project_edge_count !== first.project_edge_count ||
          JSON.stringify(page.incomplete_reasons) !== JSON.stringify(first.incomplete_reasons) ||
          JSON.stringify(page.exclusions) !== JSON.stringify(first.exclusions)
        ))) throw fail("E_SNAPSHOT", "Inconsistent snapshot continuation");
        if (!first) first = page;
        append(page.graph.nodes, nodes, "node_id");
        append(page.graph.edges, edges, "edge_id");
        if (!Array.isArray(page.graph.claim_records)) throw fail("E_SNAPSHOT", "Missing claim records");
        append(page.graph.claim_records, claims, "claim_id");
        page.references.forEach(function (ref) {
          var previous = boundaries.get(ref.ref_id);
          if (previous && (previous.kind !== ref.kind || previous.revision !== ref.revision || previous.reason !== ref.reason)) {
            throw fail("E_SNAPSHOT", "Conflicting boundary reference");
          }
          boundaries.set(ref.ref_id, ref);
        });
        if (page.loaded_node_count !== nodes.size || page.loaded_edge_count !== edges.size) {
          throw fail("E_SNAPSHOT", "Cumulative snapshot count mismatch");
        }
        Object.keys(page.graph.counts || {}).forEach(function (key) {
          var value = page.graph.counts[key];
          if (!Number.isSafeInteger(value) || value < 0) throw fail("E_SNAPSHOT", "Invalid snapshot page count");
          counts[key] = (counts[key] || 0) + value;
        });
        if (page.next_cursor === null) {
          boundaries.forEach(function (ref, id) {
            var node = nodes.get(id);
            if ((node && node.layer !== ref.kind) || (!node && (page.complete || ref.reason !== "unresolved_endpoint"))) {
              throw fail("E_SNAPSHOT", "Snapshot lost a boundary endpoint");
            }
          });
          return {
            schema: page.graph.schema,
            route: route,
            supports_more: false,
            viewScope: viewScope,
            payload: Object.assign({}, page.graph, {
              nodes: Array.from(nodes.values()), edges: Array.from(edges.values()),
              claim_records: Array.from(claims.values()), counts: counts,
              truncated: !page.complete, next_cursor: null,
              snapshot: {
                revision: page.snapshot_revision,
                pages: pageIndex + 1,
                complete: page.complete,
                loaded_node_count: nodes.size,
                loaded_edge_count: edges.size,
                project_node_count: page.project_node_count,
                project_edge_count: page.project_edge_count,
                excluded_node_count: page.excluded_node_count,
                exclusions: page.exclusions,
                incomplete_reasons: page.incomplete_reasons.slice(),
                unresolved_references: Array.from(boundaries.values()).filter(function (ref) { return !nodes.has(ref.ref_id); }),
                recovery: recovery || null,
              },
            }),
          };
        }
        if (typeof page.next_cursor !== "string" || !page.next_cursor || seenCursors.has(page.next_cursor)) {
          throw fail("E_SNAPSHOT", "Repeated or invalid snapshot cursor");
        }
        seenCursors.add(page.next_cursor);
        cursor = page.next_cursor;
        pageIndex += 1;
      }
      throw fail("E_SNAPSHOT", "Snapshot page budget exceeded");
    }

    function run(budget, from, recovery) {
      return collect(from, recovery, budget).catch(function (error) {
        fence();
        var detail = error && error.body && error.body.detail;
        if (error && Number(error.status) === 409 && ["snapshot_changed", "snapshot_expired", "snapshot_cursor_reset_required"].indexOf(detail) >= 0) {
          return collect(null, detail, budget);
        }
        throw error;
      });
    }

    return run(scanBudget, saved, saved ? "continued" : "").then(function (result) {
      // A project above the server's default scan budget comes back partial but
      // names the budget it hit. Retry once with a larger one: the graph is then
      // complete instead of permanently truncated. The page contract is
      // unchanged — only the scanned row budget grows.
      var hint = scanBudgetHint(result && result.payload);
      if (!hint) return result;
      var next = Math.min(MAX_SCAN_BUDGET, Math.max(hint + 500, hint * 2));
      if (next <= hint) return result;
      return run(next, null, "budget_escalated");
    });
  }

  function readCollectionFrame(params) {
    syncController();
    var material = params && params.material;
    if (!params || !params.projectId || !params.taskId || !material ||
        material.role !== "collection_member" || material.availability !== "present" ||
        !material.path || !/^[0-9a-f]{64}$/.test(material.sha256 || "") ||
        !Number.isSafeInteger(material.frame_index) || material.frame_index < 0 ||
        !Number.isSafeInteger(material.line_start) || material.line_start < 1 ||
        typeof adapters.v2 !== "function") {
      return Promise.reject(fail("E_SCHEMA", "Invalid indexed collection frame"));
    }
    var project = String(params.projectId), task = String(params.taskId), generation = adapterGeneration;
    var path = "/projects/" + segment(project) + "/chemistry/collection-frame?task_id=" + segment(task) +
      "&path=" + segment(material.path) + "&sha256=" + segment(material.sha256) +
      "&frame_index=" + material.frame_index;
    return Promise.resolve(adapters.v2(path, { method: "GET" })).then(function (result) {
      syncController();
      if (generation !== adapterGeneration) throw fail("E_CONNECTION_CHANGED", "Controller changed during frame read");
      if (!result || result.schema !== "acp3.chemistry.collection-frame.v1" ||
          result.project_id !== project || result.task_id !== task || !result.material ||
          ["role", "availability", "path", "sha256", "frame_index", "line_start"].some(function (key) {
            return result.material[key] !== material[key];
          }) || typeof result.xyz !== "string" || !result.xyz.trim()) {
        throw fail("E_SCHEMA", "Collection frame reference mismatch");
      }
      return result.xyz;
    });
  }

  function listConformerAnalysis(params) {
    syncController();
    if (!params || !params.projectId || !params.jobId || !Number.isSafeInteger(params.attempt) ||
        params.attempt < 1 || typeof adapters.v2 !== "function") {
      return Promise.reject(fail("E_SCHEMA", "Invalid conformer analysis attempt"));
    }
    var project = String(params.projectId), job = String(params.jobId), generation = adapterGeneration;
    var path = "/projects/" + segment(project) + "/chemistry/conformer-analysis/" + segment(job) +
      "/" + params.attempt;
    return Promise.resolve(adapters.v2(path, { method: "GET" })).then(function (result) {
      syncController();
      if (generation !== adapterGeneration) throw fail("E_CONNECTION_CHANGED", "Controller changed during report listing");
      if (!result || result.schema !== "acp3.chemistry.conformer-analysis-list.v1" ||
          result.project_id !== project || result.job_id !== job || result.attempt !== params.attempt ||
          !Array.isArray(result.items) || result.items.some(function (item) {
            return !item || typeof item.resource_id !== "string" || !item.resource_id ||
              !Number.isSafeInteger(item.generation) || item.generation < 1 ||
              !/^sha256:[0-9a-f]{64}$/.test(item.digest || "");
          })) {
        throw fail("E_SCHEMA", "Conformer analysis list scope mismatch");
      }
      return result.items;
    });
  }

  function readEnergyEvidence(params) {
    syncController();
    if (!params || !params.projectId || !params.jobId ||
        !Number.isSafeInteger(params.attempt) || params.attempt < 1 ||
        typeof adapters.v2 !== "function") {
      return Promise.reject(fail("E_SCHEMA", "Invalid energy evidence reference"));
    }
    var project = String(params.projectId), job = String(params.jobId), generation = adapterGeneration;
    var path = "/projects/" + segment(project) + "/chemistry/energy-evidence/" + segment(job) +
      "/" + params.attempt;
    return Promise.resolve(adapters.v2(path, { method: "GET" })).then(function (result) {
      syncController();
      if (generation !== adapterGeneration) throw fail("E_CONNECTION_CHANGED", "Controller changed during energy read");
      if (!result || result.schema !== "acp3.chemistry.energy-evidence.v1" ||
          result.project_id !== project || result.job_id !== job || result.attempt !== params.attempt ||
          ["read", "absent", "unavailable"].indexOf(result.state) < 0 ||
          !Array.isArray(result.sources) || !Array.isArray(result.reasons) ||
          result.sources.some(function (source) {
            return !source || !Number.isFinite(source.energy_hartree) ||
              typeof source.condition_digest !== "string" || !source.condition_digest ||
              typeof source.unit !== "string";
          })) {
        throw fail("E_SCHEMA", "Energy evidence scope mismatch");
      }
      return result;
    });
  }

  function readFrequencyEvidence(params) {
    syncController();
    if (!params || !params.projectId || !params.jobId ||
        !Number.isSafeInteger(params.attempt) || params.attempt < 1 ||
        typeof adapters.v2 !== "function") {
      return Promise.reject(fail("E_SCHEMA", "Invalid frequency evidence reference"));
    }
    var project = String(params.projectId), job = String(params.jobId), generation = adapterGeneration;
    var path = "/projects/" + segment(project) + "/chemistry/frequency-evidence/" + segment(job) +
      "/" + params.attempt;
    return Promise.resolve(adapters.v2(path, { method: "GET" })).then(function (result) {
      syncController();
      if (generation !== adapterGeneration) throw fail("E_CONNECTION_CHANGED", "Controller changed during frequency read");
      if (!result || result.schema !== "acp3.chemistry.frequency-evidence.v1" ||
          result.project_id !== project || result.job_id !== job || result.attempt !== params.attempt ||
          ["read", "absent", "unavailable"].indexOf(result.state) < 0 ||
          !Array.isArray(result.sources) || !Array.isArray(result.reasons) ||
          result.sources.some(function (source) {
            return !source || !Number.isSafeInteger(source.mode_count) || source.mode_count < 0 ||
              !Number.isSafeInteger(source.imaginary_count) || source.imaginary_count < 0 ||
              !Array.isArray(source.imaginary) || typeof source.has_imaginary !== "boolean";
          })) {
        throw fail("E_SCHEMA", "Frequency evidence scope mismatch");
      }
      return result;
    });
  }

  function readConformerAnalysis(params) {
    syncController();
    if (!params || !params.projectId || !params.jobId || !params.artifactId ||
        !Number.isSafeInteger(params.attempt) || params.attempt < 1 ||
        !Number.isSafeInteger(params.generation) || params.generation < 1 ||
        !/^sha256:[0-9a-f]{64}$/.test(params.digest || "") ||
        typeof adapters.v2 !== "function") {
      return Promise.reject(fail("E_SCHEMA", "Invalid conformer analysis reference"));
    }
    var project = String(params.projectId), job = String(params.jobId), resource = String(params.artifactId);
    var generation = adapterGeneration;
    var path = "/projects/" + segment(project) + "/chemistry/conformer-analysis/" + segment(job) +
      "/" + params.attempt + "/" + segment(resource) + "?generation=" + params.generation +
      "&digest=" + segment(params.digest);
    return Promise.resolve(adapters.v2(path, { method: "GET" })).then(function (result) {
      syncController();
      if (generation !== adapterGeneration) throw fail("E_CONNECTION_CHANGED", "Controller changed during report read");
      var ref = result && result.artifact_ref, report = result && result.report;
      if (!result || result.schema !== "acp3.chemistry.conformer-analysis-read.v1" ||
          !ref || !ref.authorization || ref.authorization.project_id !== project || ref.job_id !== job ||
          ref.attempt !== params.attempt || ref.resource_id !== resource ||
          ref.generation !== params.generation || ref.digest !== params.digest ||
          !Array.isArray(result.sources) || !report || report.schema !== "acp3.chemistry.conformer-analysis.v1" ||
          ["computed", "no_eligible_members"].indexOf(report.state) < 0 ||
          !report.cohort || !report.analysis || !Array.isArray(report.excluded) ||
          !Array.isArray(report.analysis.clusters) ||
          report.analysis.clusters.some(function (cluster) {
            return !cluster || typeof cluster.representative !== "string" || !Array.isArray(cluster.members);
          }) || report.excluded.some(function (entry) {
            return !entry || typeof entry.id !== "string" || typeof entry.reason !== "string";
          })) {
        throw fail("E_SCHEMA", "Conformer analysis reference mismatch");
      }
      return result;
    });
  }

  function spaceAnalysis(params, restore) {
    syncController();
    if (!params || !params.projectId || typeof adapters.v2 !== "function") {
      return Promise.reject(fail("E_PROJECT", "Similarity analysis needs a project and adapter"));
    }
    var project = String(params.projectId), generation = adapterGeneration;
    var path = "/projects/" + segment(project) + "/chemistry/space-analyses";
    var digest = /^sha256:[0-9a-f]{64}$/;
    if (restore && !digest.test(params.digest || "")) return Promise.reject(fail("E_SCHEMA", "Invalid analysis digest"));
    var options = restore ? { method: "GET" } : {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params.distanceThreshold == null ? {} : { distance_threshold: params.distanceThreshold }),
    };
    if (restore) path += "?digest=" + segment(params.digest);
    return Promise.resolve(adapters.v2(path, options)).then(function (result) {
      syncController();
      if (generation !== adapterGeneration) throw fail("E_CONNECTION_CHANGED", "Controller changed during analysis");
      var ref = result && result.artifact_ref, report = result && result.report;
      var analysis = report && report.analysis;
      if (!ref || ref.schema !== "acp3.data.project-artifact-ref.v1" || ref.project_id !== project ||
          ref.resource_id !== "molecular-space" || !digest.test(ref.digest) || (restore && ref.digest !== params.digest) ||
          !report || report.schema !== "acp3.chemistry.space-analysis.v1" || report.project_id !== project ||
          !analysis || analysis.schema !== "acp3.chemistry.space.v1" || !Array.isArray(analysis.object_ids) ||
          !Array.isArray(analysis.distance_matrix) || !Array.isArray(analysis.clusters) || !Array.isArray(analysis.excluded)) {
        throw fail("E_SCHEMA", "Invalid saved similarity report");
      }
      var ids = new Set(analysis.object_ids);
      if (ids.size !== analysis.object_ids.length || ids.size > 500 || analysis.distance_matrix.length !== ids.size ||
          analysis.distance_matrix.some(function (row) {
            return !Array.isArray(row) || row.length !== ids.size || row.some(function (value) { return !Number.isFinite(value); });
          }) || analysis.clusters.some(function (cluster) {
            return !cluster || !Array.isArray(cluster.members) || !ids.has(cluster.representative) ||
              cluster.members.some(function (id) { return !ids.has(id); });
          })) throw fail("E_SCHEMA", "Invalid similarity report distances or membership");
      if (restore && (["current", "stale", "unverified"].indexOf(result.state) < 0 || !Array.isArray(result.reasons))) {
        throw fail("E_SCHEMA", "Invalid saved analysis state");
      }
      return result;
    });
  }

  return {
    discover: function () {
      syncController();
      if (typeof adapters.v2 !== "function") return Promise.reject(fail("E_ADAPTER", "No adapter"));
      var generation = adapterGeneration;
      return Promise.resolve(adapters.v2("/chemistry/network-capabilities", { method: "GET" }))
        .then(function (body) {
          if (generation !== adapterGeneration) throw fail("E_CONNECTION_CHANGED", "Controller changed during discovery");
          if (!body || body.schema !== "acp3.chemistry.network-capabilities.v1" ||
              !body.capabilities || typeof body.capabilities !== "object" || Array.isArray(body.capabilities)) {
            throw fail("E_SCHEMA", "Invalid network capability schema");
          }
          ["graph_v2", "graph_v1", "legacy_graph", "reaction_declaration", "similarity_preview"].forEach(function (key) {
            if (!body.capabilities[key] || typeof body.capabilities[key].available !== "boolean") {
              throw fail("E_SCHEMA", "Invalid network capability: " + key);
            }
          });
          return body;
        }).catch(function (error) {
          if (generation !== adapterGeneration) throw fail("E_CONNECTION_CHANGED", "Controller changed during discovery");
          if (!isAbsent(error)) throw error;
          return { schema: "acp3.chemistry.network-capabilities.v1", scope: "discovery_unavailable", capabilities: {} };
        });
    },
    declareReaction: function (body) {
      syncController();
      if (typeof adapters.v2 !== "function") return Promise.reject(fail("E_ADAPTER", "No adapter"));
      return Promise.resolve(adapters.v2("/chemistry/reactions", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      }));
    },
    fetchUnifiedGraph: function (params) {
      syncController();
      if (!params || !params.projectId || typeof adapters.v2 !== "function") return fetchGraph(params);
      var options = [];
      if (params.includeDepictions) options.push("include_depictions=true");
      if (params.includeBrowse) options.push("include_browse=true");
      if (params.snapshotPages && !params.cursor) {
        return readSnapshotGraph(params, options, function () {
          return ACPClient.chemistryGraph.fetchUnifiedGraph(Object.assign({}, params, { snapshotPages: false }));
        });
      }
      return Promise.resolve(adapters.v2("/projects/" + segment(params.projectId) +
        "/chemistry/graph-v2" + (options.length ? "?" + options.join("&") : ""), { method: "GET" })).then(function (payload) {
        if (!payload || payload.schema !== "acp3.chemistry.graph.v2" ||
            !Array.isArray(payload.nodes) || !Array.isArray(payload.edges)) throw fail("E_SCHEMA", "Invalid unified network schema");
        return { schema: payload.schema, payload: payload, route: "chemistry/graph-v2", supports_more: false };
      }).catch(function (error) {
        if (isAbsent(error)) return fetchGraph(params);
        throw error;
      });
    },
    analyze: function (params) {
      syncController();
      if (!params || !params.projectId || typeof adapters.v2 !== "function") {
        return Promise.reject(fail("E_PROJECT", "chemical space needs a project and adapter"));
      }
      return Promise.resolve(adapters.v2("/projects/" + segment(params.projectId) +
        "/chemistry/space-preview", { method: "POST" }));
    },
    saveSpaceAnalysis: function (params) { return spaceAnalysis(params, false); },
    readSpaceAnalysis: function (params) { return spaceAnalysis(params, true); },
    readCollectionFrame: readCollectionFrame,
    readConformerAnalysis: readConformerAnalysis,
    listConformerAnalysis: listConformerAnalysis,
    readFrequencyEvidence: readFrequencyEvidence,
    readEnergyEvidence: readEnergyEvidence,
    init: init,
    fetchGraph: fetchGraph,
    graphPath: graphPath,
    legacyPath: legacyPath,
    isAbsent: isAbsent,
    isAbsentStatus: isAbsentStatus,
    isGraphPayload: isGraphPayload,
    normalizeLimit: normalizeLimit,
    support: supportState,
    resetSupport: resetSupport,
    parseSnapshotPage: parseSnapshotPage,
    SCHEMA: SCHEMA,
    LEGACY_SCHEMA: LEGACY_SCHEMA,
  };
})();
