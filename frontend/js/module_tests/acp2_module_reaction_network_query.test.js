/* ACP 2.0 module test — chemistry-graph query facade
 * (frontend/js/client/chemistry-graph-query.js).
 *
 * Pinned:
 *   - the new-contract URL `GET /projects/{id}/chemistry/graph?limit&cursor` is
 *     the first read, with the limit clamped and the cursor URI-encoded;
 *   - an absent route (404 / 405 / 501, or a 2xx body that is not the
 *     negotiated schema) falls back to the B0/B1 `chemistry-network` read and
 *     tags the payload `acp2.chemistry-network.v1` — absence is never an error;
 *   - the support decision is memoised, so a second read does not pay the 404
 *     probe again; `resetSupport()` re-probes;
 *   - a real failure (5xx, transport) is re-thrown unchanged and does NOT
 *     downgrade the endpoint decision;
 *   - a missing projectId / adapter rejects with a structured error.
 */
"use strict";

module.exports.register = async function (h) {
  const { test, assert, assertEq, loadScript, makeSandbox } = h;
  const CLIENT_PATH = "js/client/chemistry-graph-query.js";
  const SCHEMA = "acp3.chemistry.graph.v1";
  const LEGACY_SCHEMA = "acp2.chemistry-network.v1";

  function load(fetchImpl) {
    const sandbox = makeSandbox({});
    loadScript(CLIENT_PATH, sandbox);
    const calls = [];
    const api = sandbox.ACPClient.chemistryGraph;
    api.init({
      v1: () => Promise.reject(new Error("v1 must not be used")),
      v2: (path, opts) => {
        calls.push({ path, opts });
        return fetchImpl(path, opts, calls.length);
      },
    });
    return { api, calls };
  }

  function graphPayload(extra) {
    return Object.assign({
      schema: SCHEMA,
      project_id: "p1",
      identity_kind: "structure_content_v1",
      nodes: [{ node_id: "n1", layer: "structure", label: "n1" }],
      edges: [],
      counts: { structures: 1 },
      truncated: false,
      next_cursor: null,
    }, extra || {});
  }

  function httpError(status) {
    const error = new Error("HTTP " + status);
    error.status = status;
    return error;
  }

  await test("chemistry-graph: the new-contract URL is built with a clamped limit and an encoded cursor", () => {
    const { api } = load(() => Promise.resolve(graphPayload()));
    assertEq(api.graphPath("p 1", { limit: 200 }), "/projects/p%201/chemistry/graph?limit=200");
    assertEq(api.graphPath("p1", { limit: 0 }), "/projects/p1/chemistry/graph?limit=200",
      "a non-positive limit falls back to the default");
    assertEq(api.graphPath("p1", { limit: 9999 }), "/projects/p1/chemistry/graph?limit=500",
      "the wire contract caps the page at 500");
    assertEq(api.graphPath("p1", { limit: 50, cursor: "a/b c" }),
      "/projects/p1/chemistry/graph?limit=50&cursor=a%2Fb%20c");
    assertEq(api.legacyPath("p1", { limit: 200 }), "/projects/p1/chemistry-network?limit=200");
    assertEq(api.isAbsentStatus(404), true);
    assertEq(api.isAbsentStatus(405), true);
    assertEq(api.isAbsentStatus(501), true);
    assertEq(api.isAbsentStatus(500), false);
    assertEq(api.isAbsentStatus(403), false);
    assertEq(api.isGraphPayload(graphPayload()), true);
    assertEq(api.isGraphPayload({ schema: "acp2.chemistry-network.v1", nodes: [] }), false);
    assertEq(api.isGraphPayload(null), false);
  });

  await test("chemistry-graph: the layered graph is read first and kept when the route exists", async () => {
    const payload = graphPayload({ truncated: true, next_cursor: "c2" });
    const { api, calls } = load(() => Promise.resolve(payload));
    const result = await api.fetchGraph({ projectId: "p1", limit: 200 });
    assertEq(calls.length, 1, "one read");
    assertEq(calls[0].path, "/projects/p1/chemistry/graph?limit=200");
    assertEq(calls[0].opts.method, "GET");
    assertEq(result.schema, SCHEMA);
    assertEq(result.payload, payload);
    assertEq(result.route, "chemistry/graph");
    assertEq(result.supports_more, true, "truncated + cursor is a paged result");
    assertEq(api.support(), "graph_v1");

    const next = await api.fetchGraph({ projectId: "p1", cursor: "c2" });
    assertEq(next.route, "chemistry/graph");
    assertEq(calls[1].path, "/projects/p1/chemistry/graph?limit=200&cursor=c2",
      "a later page keeps the new route");
    assertEq(calls.length, 2);
  });

  await test("chemistry-graph: an absent route falls back to the B0/B1 network, once", async () => {
    const legacy = { project_id: "p1", identity_kind: "structure_content_v1", nodes: [], edges: [] };
    const { api, calls } = load((path) => {
      if (path.indexOf("/chemistry/graph") !== -1) return Promise.reject(httpError(404));
      return Promise.resolve(legacy);
    });
    const result = await api.fetchGraph({ projectId: "p1" });
    assertEq(calls.length, 2, "probe, then the documented fallback");
    assertEq(calls[1].path, "/projects/p1/chemistry-network?limit=200");
    assertEq(result.schema, LEGACY_SCHEMA, "the payload is tagged, not mistaken for a graph");
    assertEq(result.route, "chemistry-network");
    assertEq(api.support(), "legacy");

    const second = await api.fetchGraph({ projectId: "p1" });
    assertEq(second.schema, LEGACY_SCHEMA);
    assertEq(calls.length, 3, "the memoised decision skips the 404 probe");
    assertEq(calls[2].path, "/projects/p1/chemistry-network?limit=200");

    api.resetSupport();
    assertEq(api.support(), "unknown");
    await api.fetchGraph({ projectId: "p1" });
    assertEq(calls[3].path, "/projects/p1/chemistry/graph?limit=200", "reset re-probes");
  });

  await test("chemistry-graph: 405/501 and a foreign 2xx body are treated as absent, a 5xx is not", async () => {
    for (const status of [405, 501]) {
      const { api, calls } = load((path) => (path.indexOf("/chemistry/graph") !== -1
        ? Promise.reject(httpError(status))
        : Promise.resolve({ nodes: [], edges: [] })));
      const result = await api.fetchGraph({ projectId: "p1" });
      assertEq(result.schema, LEGACY_SCHEMA, "status " + status + " → fallback");
      assertEq(calls.length, 2);
    }

    // A 2xx body that is not the negotiated schema is never rendered as a graph.
    const foreign = load((path) => (path.indexOf("/chemistry/graph") !== -1
      ? Promise.resolve({ detail: "not here yet" })
      : Promise.resolve({ nodes: [], edges: [] })));
    const foreignResult = await foreign.api.fetchGraph({ projectId: "p1" });
    assertEq(foreignResult.schema, LEGACY_SCHEMA, "unexpected 2xx body → fallback");
    assertEq(foreign.calls.length, 2);

    // A real server error is NOT swallowed into a silent legacy read.
    const broken = load((path) => (path.indexOf("/chemistry/graph") !== -1
      ? Promise.reject(httpError(500))
      : Promise.resolve({ nodes: [], edges: [] })));
    let error = null;
    try {
      await broken.api.fetchGraph({ projectId: "p1" });
    } catch (caught) {
      error = caught;
    }
    assert(!!error, "500 propagates");
    assertEq(error.status, 500);
    assertEq(broken.calls.length, 1, "no fallback read after a real failure");
    assertEq(broken.api.support(), "unknown", "the endpoint decision is not downgraded by a failure");
  });

  await test("chemistry-graph: a missing project or adapter is a structured rejection", async () => {
    const { api } = load(() => Promise.resolve(graphPayload()));
    let missingProject = null;
    try {
      await api.fetchGraph({});
    } catch (error) {
      missingProject = error;
    }
    assert(!!missingProject, "projectId is required");
    assertEq(missingProject.acpShell && missingProject.acpShell.code, "E_PROJECT");

    const empty = makeSandbox({});
    loadScript(CLIENT_PATH, empty);
    let missingAdapter = null;
    try {
      await empty.ACPClient.chemistryGraph.fetchGraph({ projectId: "p1" });
    } catch (error) {
      missingAdapter = error;
    }
    assert(!!missingAdapter, "an uninitialised adapter rejects instead of calling fetch");
    assertEq(missingAdapter.acpShell && missingAdapter.acpShell.code, "E_ADAPTER");
  });
};
