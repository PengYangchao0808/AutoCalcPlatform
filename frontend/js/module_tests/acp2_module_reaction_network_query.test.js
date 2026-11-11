/* ACP 2.0 module test — chemistry-graph query facade
 * (frontend/js/client/chemistry-graph-query.js).
 *
 * Pinned:
 *   - the new-contract URL `GET /projects/{id}/chemistry/graph?limit&cursor` is
 *     the first read, with the limit clamped and the cursor URI-encoded;
 *   - an absent route (404 / 405 / 501) falls back to the B0/B1 `chemistry-network` read and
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

  await test("unified query: explicit v2, absent-route fallback and honest schema failures", async () => {
    const sandbox = makeSandbox();
    loadScript(CLIENT_PATH, sandbox);
    const api = sandbox.ACPClient.chemistryGraph;
    const calls = [];
    api.init({ v2: (path, options) => {
      calls.push({ path, options });
      return { schema: "acp3.chemistry.graph.v2", nodes: [], edges: [] };
    } });
    const result = await api.fetchUnifiedGraph({ projectId: "p" });
    assertEq(result.schema, "acp3.chemistry.graph.v2");
    assertEq(calls[0].path, "/projects/p/chemistry/graph-v2");
    api.init({ v2: path => path.includes("graph-v2")
      ? Promise.reject({ status: 404 }) : graphPayload() });
    assertEq((await api.fetchUnifiedGraph({ projectId: "p" })).schema, SCHEMA);
    api.init({ v2: () => ({ schema: "broken" }) });
    let error;
    try { await api.fetchUnifiedGraph({ projectId: "p" }); } catch (e) { error = e; }
    assert(!!error, "schema mismatch must not become an empty graph");
  });

  function load(fetchImpl, globals) {
    const sandbox = makeSandbox(globals);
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

  function snapshotPage(index, snapshot) {
    const first = index === 0;
    const id = first ? "a" : "b";
    return {
      schema: "acp3.chemistry.snapshot-page.v1", project_id: "p", snapshot_id: snapshot,
      snapshot_revision: 1, page_index: index, cursor: first ? null : "page-2",
      next_cursor: first ? "page-2" : null, expires_at_unix_s: 4102444800,
      complete: !first, incomplete_reasons: [], project_node_count: 2, project_edge_count: 1,
      loaded_node_count: first ? 1 : 2, loaded_edge_count: 1, excluded_node_count: 0, exclusions: {},
      graph: {
        schema: "acp3.chemistry.graph.v2", project_id: "p", snapshot_id: snapshot,
        nodes: [{ node_id: id, layer: "species" }],
        edges: first ? [{ edge_id: "edge", from: "a", to: "b" }] : [],
        claim_records: first ? [] : [{ claim_id: "claim" }], counts: { species: 1, edges: first ? 1 : 0 },
        truncated: first,
      },
      references: first ? [{ ref_id: "b", project_id: "p", kind: "species", revision: 1, reason: "outside_page" }] : [],
      science: { schema: "acp3.chemistry.network-science.v1", memberships: [], steps: [] },
      tasks: [], analyses: [], display_proxies: [],
    };
  }

  await test("snapshot query merges cross-page edges and retries an interrupted continuation", async () => {
    const { api, calls } = load((path, opts, n) => {
      if (n === 2) return Promise.reject(new TypeError("network disconnected"));
      return snapshotPage(path.includes("cursor=") ? 1 : 0, "snapshot-1");
    });
    const result = await api.fetchUnifiedGraph({ projectId: "p", limit: 1, snapshotPages: true, includeBrowse: true });
    assertEq(result.route, "chemistry/graph-pages");
    assertEq(calls[0].path, "/projects/p/chemistry/graph-pages?limit=1&include_browse=true");
    assertEq(calls[1].path, calls[2].path);
    assertEq(result.payload.nodes.map(n => n.node_id).join(","), "a,b");
    assertEq(result.payload.edges[0].to, "b");
    assertEq(result.payload.claim_records[0].claim_id, "claim");
    assertEq(result.payload.snapshot.complete, true);
    assertEq(result.payload.counts.species, 2);
  });

  await test("snapshot query escapes a named scan budget once and keeps every other truncation", async () => {
    function page(snapshot, complete, budget, reasons) {
      return {
        schema: "acp3.chemistry.snapshot-page.v1", project_id: "p", snapshot_id: snapshot,
        snapshot_revision: 1, page_index: 0, cursor: null, next_cursor: null,
        expires_at_unix_s: 4102444800, complete: complete,
        incomplete_reasons: complete ? [] : reasons,
        project_node_count: complete ? 1 : null, project_edge_count: 0,
        loaded_node_count: 1, loaded_edge_count: 0, excluded_node_count: 0, exclusions: {},
        graph: {
          schema: "acp3.chemistry.graph.v2", project_id: "p", snapshot_id: snapshot,
          nodes: [{ node_id: snapshot, layer: "species" }], edges: [], claim_records: [],
          counts: { species: 1, edges: 0 }, truncated: !complete,
          diagnostics: complete || !budget ? [] : [{ code: "snapshot_source_budget_exceeded", scan_budget: budget }],
        },
        references: [], science: { schema: "acp3.chemistry.network-science.v1", memberships: [], steps: [] },
        tasks: [], analyses: [], display_proxies: [],
      };
    }
    const paths = [];
    const { api } = load((path) => {
      paths.push(path);
      const budget = Number((/scan_budget=(\d+)/.exec(path) || [])[1] || 0);
      return budget === 0 ? page("small", false, 2000, ["snapshot_source_budget_exceeded"])
        : page("large", true, 0, []);
    });
    const result = await api.fetchUnifiedGraph({ projectId: "p", limit: 500, snapshotPages: true });
    assertEq(paths.length, 2, "exactly one escalation, not a loop");
    assertEq(paths[1].indexOf("scan_budget=4000") >= 0, true, "the retry doubles the named budget: " + paths[1]);
    assertEq(result.payload.snapshot_id, "large");
    assertEq(result.payload.snapshot.complete, true);
    assertEq(result.payload.snapshot.recovery, "budget_escalated");

    const unrelated = [];
    const bounded = load((path) => {
      unrelated.push(path);
      return page("partial", false, 0, ["unresolved_edge_endpoint"]);
    });
    const partial = await bounded.api.fetchUnifiedGraph({ projectId: "p", limit: 500, snapshotPages: true });
    assertEq(unrelated.length, 1, "a non-budget truncation is not re-read");
    assertEq(partial.payload.snapshot.complete, false);
    assertEq(partial.payload.snapshot.incomplete_reasons, ["unresolved_edge_endpoint"]);
  });

  await test("snapshot interruption resumes verified pages or resets on server expiration", async () => {
    const params = { projectId: "p", limit: 1, snapshotPages: true };
    for (const expired of [false, true]) {
      const { api, calls } = load((path, opts, n) => {
        if (n === 2 || n === 3) return Promise.reject(new TypeError("still offline"));
        if (n === 4 && expired) return Promise.reject({ status: 409, body: { detail: "snapshot_expired" } });
        return snapshotPage(path.includes("cursor=") ? 1 : 0, expired && n > 4 ? "fresh" : "original");
      });
      let interrupted;
      try { await api.fetchUnifiedGraph(params); } catch (error) { interrupted = error; }
      assertEq(interrupted.acpShell.code, "E_SNAPSHOT_INTERRUPTED");
      assertEq(interrupted.snapshotPagesRead, 1);
      const result = await api.fetchUnifiedGraph({ ...params, snapshotResume: interrupted.snapshotResume });
      assertEq(calls[1].path, calls[3].path, "explicit retry reuses the failed cursor");
      assertEq(result.payload.snapshot.recovery, expired ? "snapshot_expired" : "continued");
      assertEq(result.payload.snapshot_id, expired ? "fresh" : "original");
      assertEq(result.payload.nodes.map(n => n.node_id).join(","), "a,b");
      if (expired) assertEq(calls[4].path, calls[0].path, "expiration restarts from page one");
    }
  });

  await test("snapshot query restarts once on an explicit server reset and rejects mixed snapshots", async () => {
    const reset = load((path, opts, n) => {
      if (n === 2) return Promise.reject({ status: 409, body: { detail: "snapshot_changed" } });
      return snapshotPage(path.includes("cursor=") ? 1 : 0, n === 1 ? "old" : "fresh");
    });
    const params = { projectId: "p", limit: 1, snapshotPages: true };
    assertEq((await reset.api.fetchUnifiedGraph(params)).payload.snapshot_id, "fresh");
    assertEq(reset.calls[2].path, reset.calls[0].path);
    const mixed = load((path, opts, n) => snapshotPage(n - 1, n === 1 ? "old" : "other"));
    let error;
    try { await mixed.api.fetchUnifiedGraph(params); } catch (caught) { error = caught; }
    assertEq(error && error.acpShell.code, "E_SNAPSHOT");
    const missing = load(path => path.includes("graph-pages") ? Promise.reject(httpError(404))
      : { schema: "acp3.chemistry.graph.v2", nodes: [], edges: [] });
    assertEq((await missing.api.fetchUnifiedGraph(params)).route, "chemistry/graph-v2");
    const lost = load((path, opts, n) => n === 1 ? snapshotPage(0, "old") : Promise.reject(httpError(404)));
    try { await lost.api.fetchUnifiedGraph(params); } catch (caught) { error = caught; }
    assertEq(error.status, 404);
    assertEq(lost.calls.length, 2);
  });

  await test("snapshot query stops reading superseded project pages", async () => {
    let active = true;
    const { api, calls } = load(() => {
      active = false;
      return snapshotPage(0, "old-project");
    });
    let error;
    try {
      await api.fetchUnifiedGraph({ projectId: "p", snapshotPages: true, isCurrent: () => active });
    } catch (caught) { error = caught; }
    assertEq(error && error.acpShell.code, "E_REQUEST_SUPERSEDED");
    assertEq(calls.length, 1);
  });

  await test("snapshot view scope uses the controller path without credentials or query", async () => {
    const { api } = load(path => snapshotPage(path.includes("cursor=") ? 1 : 0, "scope"), {
      URL, location: { href: "https://host.example/workbench" },
    });
    api.init({ controllerKey: "https://name:secret@controller.example/api/v2?token=private" });
    const result = await api.fetchUnifiedGraph({ projectId: "p", snapshotPages: true });
    assertEq(result.viewScope, "https://controller.example/api/v2");
  });

  await test("saved similarity validates scope and restores the exact digest by GET", async () => {
    const digest = "sha256:" + "a".repeat(64);
    const artifact_ref = { schema: "acp3.data.project-artifact-ref.v1", project_id: "p", resource_id: "molecular-space", digest };
    const report = { schema: "acp3.chemistry.space-analysis.v1", project_id: "p", analysis: {
      schema: "acp3.chemistry.space.v1", object_ids: ["a", "b"], distance_matrix: [[0, 0.3], [0.3, 0]], clusters: [], excluded: [],
    } };
    const { api, calls } = load(() => ({ artifact_ref, report, state: "stale", reasons: ["input_snapshot_changed"] }));
    assertEq((await api.saveSpaceAnalysis({ projectId: "p" })).artifact_ref.digest, digest);
    assertEq(calls[0].opts.method, "POST");
    assertEq((await api.readSpaceAnalysis({ projectId: "p", digest })).state, "stale");
    assertEq(calls[1].opts.method, "GET");
    assert(calls[1].path.includes(encodeURIComponent(digest)));
    let error;
    try { await api.readSpaceAnalysis({ projectId: "foreign", digest }); } catch (caught) { error = caught; }
    assertEq(error.acpShell.code, "E_SCHEMA");
  });

  await test("indexed collection frame reads fence project, task and source locator", async () => {
    const material = { role: "collection_member", availability: "present", path: "geometry/set one.xyz",
      sha256: "a".repeat(64), frame_index: 1, line_start: 32 };
    const result = { schema: "acp3.chemistry.collection-frame.v1", project_id: "p", task_id: "task",
      material, xyz: "1\nframe 1\nH 0 0 0\n" };
    const { api, calls } = load((_path, _options, number) => number === 1 ? result :
      { ...result, material: { ...material, line_start: 1 } });
    const params = { projectId: "p", taskId: "task", material };
    assertEq(await api.readCollectionFrame(params), result.xyz);
    assertEq(calls[0].opts.method, "GET");
    assert(calls[0].path.includes("path=geometry%2Fset%20one.xyz"));
    assert(calls[0].path.endsWith("&frame_index=1"));
    let error;
    try { await api.readCollectionFrame(params); } catch (caught) { error = caught; }
    assertEq(error.acpShell.code, "E_SCHEMA");
    error = null;
    try { await api.readCollectionFrame({ ...params, material: { ...material, availability: "missing" } }); }
    catch (caught) { error = caught; }
    assertEq(error.acpShell.code, "E_SCHEMA");
    assertEq(calls.length, 2, "missing source must not trigger a read");
  });

  await test("network discovery preserves unknown, absent and broken responses separately", async () => {
    const capabilities = {};
    for (const key of ["graph_v2", "graph_v1", "legacy_graph", "reaction_declaration", "similarity_preview"]) {
      capabilities[key] = { available: key === "graph_v2" };
    }
    const body = { schema: "acp3.chemistry.network-capabilities.v1", capabilities };
    const good = load(() => body);
    assertEq((await good.api.discover()).capabilities.graph_v2.available, true);
    assertEq(good.calls[0].path, "/chemistry/network-capabilities");
    assertEq(good.calls[0].opts.method, "GET");
    const absent = load(() => Promise.reject(httpError(404)));
    assertEq((await absent.api.discover()).scope, "discovery_unavailable");
    for (const result of [{}, { schema: body.schema, capabilities: {} }, { schema: body.schema, capabilities: [] }]) {
      const broken = load(() => result);
      let error;
      try { await broken.api.discover(); } catch (caught) { error = caught; }
      assertEq(error && error.acpShell.code, "E_SCHEMA");
    }
    const broken = load(() => Promise.reject(httpError(500)));
    let error;
    try { await broken.api.discover(); } catch (caught) { error = caught; }
    assertEq(error && error.status, 500);
  });

  await test("conformer report reads enforce the requested generation, attempt and project", async () => {
    const digest = "sha256:" + "b".repeat(64);
    const params = { projectId: "p", jobId: "job", attempt: 1, artifactId: "resource", generation: 1, digest };
    const ref = { authorization: { project_id: "p" }, job_id: "job", attempt: 1,
      resource_id: "resource", generation: 1, digest };
    const result = { schema: "acp3.chemistry.conformer-analysis-read.v1", artifact_ref: ref, sources: [],
      report: { schema: "acp3.chemistry.conformer-analysis.v1", state: "computed",
        cohort: {}, excluded: [], analysis: { clusters: [] } } };
    const replies = [result, ...[
      { generation: 2 }, { attempt: 2 }, { authorization: { project_id: "foreign" } },
    ].map(change => ({ ...result, artifact_ref: { ...ref, ...change } }))];
    const { api, calls } = load((_path, _options, count) => replies[count - 1]);
    assertEq(await api.readConformerAnalysis(params), result);
    assertEq(calls[0].opts.method, "GET");
    assertEq(calls[0].path,
      "/projects/p/chemistry/conformer-analysis/job/1/resource?generation=1&digest=" + encodeURIComponent(digest));
    for (let index = 1; index < replies.length; index++) {
      let error;
      try { await api.readConformerAnalysis(params); } catch (caught) { error = caught; }
      assertEq(error.acpShell.code, "E_SCHEMA");
    }
  });

  await test("frequency evidence read enforces project, job and attempt", async () => {
    const body = () => ({
      schema: "acp3.chemistry.frequency-evidence.v1", project_id: "p", job_id: "j", attempt: 2,
      state: "read",
      sources: [{ product_id: "m", label: "f", path: "f.json", kind: "frequency_modes",
        mode_count: 3, imaginary_count: 1, imaginary: [-1.5], has_imaginary: true }],
      truncated: false, reasons: [],
    });
    const { api, calls } = load(() => Promise.resolve(body()));
    const result = await api.readFrequencyEvidence({ projectId: "p", jobId: "j", attempt: 2 });
    assertEq(calls[0].path, "/projects/p/chemistry/frequency-evidence/j/2");
    assertEq(result.sources[0].imaginary, [-1.5]);
    for (const wrong of [
      { projectId: "q", jobId: "j", attempt: 2 },
      { projectId: "p", jobId: "k", attempt: 2 },
      { projectId: "p", jobId: "j", attempt: 1 },
    ]) {
      let error;
      try { await api.readFrequencyEvidence(wrong); } catch (caught) { error = caught; }
      assertEq(error.acpShell.code, "E_SCHEMA", "scope mismatch is rejected: " + JSON.stringify(wrong));
    }
    const malformed = load(() => Promise.resolve({
      schema: "acp3.chemistry.frequency-evidence.v1", project_id: "p", job_id: "j", attempt: 2,
      state: "read", sources: [{ mode_count: "3" }], truncated: false, reasons: [],
    }));
    let strict;
    try { await malformed.api.readFrequencyEvidence({ projectId: "p", jobId: "j", attempt: 2 }); }
    catch (caught) { strict = caught; }
    assertEq(strict.acpShell.code, "E_SCHEMA", "a non-integer mode count is not trusted");
  });

  await test("energy evidence read enforces project, job and attempt and requires a condition digest", async () => {
    const body = () => ({
      schema: "acp3.chemistry.energy-evidence.v1", project_id: "p", job_id: "j", attempt: 2,
      state: "read", truncated: false, reasons: [],
      sources: [{ product_id: "e1", label: "opt", path: "energy/opt.json", step_id: "opt",
        step_kind: "opt", energy_hartree: -154.1, unit: "hartree", method: "r2SCAN-3c",
        condition_digest: "sha256:" + "c".repeat(64), conditions: { method: "r2SCAN-3c" } }],
    });
    const { api, calls } = load(() => Promise.resolve(body()));
    const result = await api.readEnergyEvidence({ projectId: "p", jobId: "j", attempt: 2 });
    assertEq(calls[0].path, "/projects/p/chemistry/energy-evidence/j/2");
    assertEq(result.sources[0].energy_hartree, -154.1);
    for (const wrong of [
      { projectId: "q", jobId: "j", attempt: 2 },
      { projectId: "p", jobId: "k", attempt: 2 },
      { projectId: "p", jobId: "j", attempt: 1 },
    ]) {
      let error;
      try { await api.readEnergyEvidence(wrong); } catch (caught) { error = caught; }
      assertEq(error.acpShell.code, "E_SCHEMA");
    }
    const broken = load(() => Promise.resolve({
      schema: "acp3.chemistry.energy-evidence.v1", project_id: "p", job_id: "j", attempt: 2,
      state: "read", truncated: false, reasons: [],
      sources: [{ energy_hartree: -1, unit: "hartree" }],
    }));
    let strict;
    try { await broken.api.readEnergyEvidence({ projectId: "p", jobId: "j", attempt: 2 }); }
    catch (caught) { strict = caught; }
    assertEq(strict.acpShell.code, "E_SCHEMA", "a value without a condition digest is not trusted");
  });
  await test("conformer report list rejects a different attempt and malformed versions", async () => {
    const item = { resource_id: "resource", generation: 1, digest: "sha256:" + "b".repeat(64) };
    const result = { schema: "acp3.chemistry.conformer-analysis-list.v1", project_id: "p",
      job_id: "job", attempt: 1, items: [item] };
    const replies = [result, { ...result, attempt: 2 }, { ...result, items: [{ ...item, digest: "bad" }] }];
    const { api, calls } = load((_path, _options, count) => replies[count - 1]);
    const params = { projectId: "p", jobId: "job", attempt: 1 };
    assertEq(await api.listConformerAnalysis(params), [item]);
    assertEq(calls[0], { path: "/projects/p/chemistry/conformer-analysis/job/1", opts: { method: "GET" } });
    for (let index = 1; index < replies.length; index++) {
      let error;
      try { await api.listConformerAnalysis(params); } catch (caught) { error = caught; }
      assertEq(error.acpShell.code, "E_SCHEMA");
    }
  });

  await test("network discovery fences in-flight responses after Controller change with the same adapter", async () => {
    let key = "controller-a", release;
    const { api } = load(() => new Promise(resolve => { release = resolve; }));
    api.init({ getControllerKey: () => key });
    const pending = api.discover();
    key = "controller-b";
    api.init({ controllerKey: key });
    release({});
    let error;
    try { await pending; } catch (caught) { error = caught; }
    assertEq(error && error.acpShell.code, "E_CONNECTION_CHANGED");
  });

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
    assertEq(api.isGraphPayload({ schema: SCHEMA, nodes: {}, edges: [] }), false);
    assertEq(api.isGraphPayload({ schema: SCHEMA, nodes: [] }), false);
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

  await test("chemistry-graph: only absent routes fall back; invalid schemas and 5xx remain errors", async () => {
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
    let schemaError;
    try { await foreign.api.fetchGraph({ projectId: "p1" }); } catch (error) { schemaError = error; }
    assertEq(schemaError && schemaError.acpShell.code, "E_SCHEMA");
    assertEq(foreign.calls.length, 1, "schema corruption must not trigger fallback");
    assertEq(foreign.api.support(), "unknown");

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
  await test("chemistry-graph: a missing project never downgrades another project", async () => {
    const { api, calls } = load(path => {
      if (path.includes("/missing/chemistry/graph")) return Promise.reject(httpError(404));
      if (path.includes("/chemistry-network")) return Promise.resolve({nodes: [], edges: []});
      return Promise.resolve(graphPayload({project_id: "BCB"}));
    });
    await api.fetchGraph({projectId: "missing"});
    const result = await api.fetchGraph({projectId: "BCB"});
    assertEq(result.schema, SCHEMA);
    assert(calls[2].path.includes("/BCB/chemistry/graph"));
  });

  await test("chemistry-graph: a Controller adapter change clears absence and fences late replies", async () => {
    let release;
    const { api } = load(() => new Promise(resolve => { release = resolve; }));
    const oldRead = api.fetchGraph({ projectId: "p1" });
    const calls = [];
    api.init({ v2: path => { calls.push(path); return Promise.resolve(graphPayload()); } });
    assertEq(api.support(), "unknown");
    await api.fetchGraph({ projectId: "p1" });
    release(graphPayload());
    await oldRead;
    assertEq(api.support(), "graph_v1");
    assertEq(calls.length, 1);

    api.init({ v2: path => path.includes("/chemistry/graph")
      ? Promise.reject(httpError(404)) : Promise.resolve({ nodes: [], edges: [] }) });
    await api.fetchGraph({ projectId: "p1" });
    assertEq(api.support(), "legacy");
    api.init({ v2: () => Promise.resolve(graphPayload()) });
    assertEq(api.support(), "unknown");
    assertEq((await api.fetchGraph({ projectId: "p1" })).schema, SCHEMA);
  });

};
