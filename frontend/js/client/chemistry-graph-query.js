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
 * network. When the new route answers 404/405/501 — or answers 2xx with a body
 * that is not the negotiated schema — this module reads
 *
 *   GET /projects/{project_id}/chemistry-network?limit=200[&cursor=...]
 *
 * and tags the payload with `schema: "acp2.chemistry-network.v1"`. The absence
 * of the new route is NOT an error: the panel renders the legacy graph with its
 * existing identity-honesty banner. Real failures (5xx, transport/abort) are
 * re-thrown unchanged so the panel can render 错误+重试 / 未连接.
 *
 * The support decision is memoised per module lifetime (one 404 probe, not one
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

  // "unknown" -> probe the new route; "graph_v1" -> it is known to exist;
  // "legacy"    -> it is known to be absent (skip the 404 on later reads).
  var support = "unknown";

  var adapters = { v1: null, v2: null }; // injected: v1(url, opts), v2(path, opts)

  function init(deps) {
    deps = deps || {};
    if (typeof deps.v1 === "function") adapters.v1 = deps.v1;
    if (typeof deps.v2 === "function") adapters.v2 = deps.v2;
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

  function queryString(limit, cursor) {
    var out = "?limit=" + String(normalizeLimit(limit));
    if (cursor != null && cursor !== "") out += "&cursor=" + encodeURIComponent(String(cursor));
    return out;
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
      payload.schema === SCHEMA;
  }

  function supportsMore(payload) {
    return !!(payload && typeof payload === "object" && payload.truncated === true &&
      payload.next_cursor != null && String(payload.next_cursor) !== "");
  }

  function readGraph(projectId, limit, cursor) {
    return Promise.resolve(adapters.v2(graphPath(projectId, { limit: limit, cursor: cursor }), { method: "GET" }))
      .then(function (payload) {
        if (!isGraphPayload(payload)) {
          // A 2xx body that is not the negotiated schema is never rendered as an
          // empty graph: treat the route as absent and read the legacy network.
          support = "legacy";
          return readLegacy(projectId, limit, cursor);
        }
        support = "graph_v1";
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
    params = params || {};
    var projectId = params.projectId != null ? String(params.projectId) : "";
    if (!projectId) return Promise.reject(fail("E_PROJECT", "chemistryGraph: projectId is required"));
    var missing = typeof adapters.v2 === "function" ? null : fail("E_ADAPTER", "chemistryGraph: v2 request adapter is not initialized");
    if (missing) return Promise.reject(missing);
    var limit = normalizeLimit(params.limit);
    var cursor = params.cursor == null || params.cursor === "" ? null : String(params.cursor);
    var attempt = support === "legacy"
      ? readLegacy(projectId, limit, cursor)
      : readGraph(projectId, limit, cursor);
    return attempt.catch(function (error) {
      if (!isAbsent(error)) throw error;
      support = "legacy";
      return readLegacy(projectId, limit, cursor);
    });
  }

  /** Test/diagnostic seam: the memoised endpoint-support decision. */
  function supportState() {
    return support;
  }

  function resetSupport() {
    support = "unknown";
    return support;
  }

  return {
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
    SCHEMA: SCHEMA,
    LEGACY_SCHEMA: LEGACY_SCHEMA,
  };
})();
