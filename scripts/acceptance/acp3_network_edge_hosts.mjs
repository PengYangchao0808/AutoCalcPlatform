// Render an edge-heavy graph in a real Chromium and assert the canvas facts that
// only a browser can show: relation classes, parallel-edge fan-out, label
// avoidance, container buckets and build time. The page mounts the SAME module
// asset the NEXT entry loads; the fixture is synthetic on purpose (the real BCB
// snapshot has zero declared relations).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Cdp } from '../../frontend/dsh-plugin/test/browser-smoke.mjs';

const [output] = process.argv.slice(2);
assert.ok(output, 'usage: <output-dir>');
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const frontend = path.resolve(import.meta.dirname, '..', '..', 'frontend');

const species = Array.from({ length: 8 }, (_, index) => `s${index + 1}`);
const nodes = [];
const edges = [];
species.forEach((id, index) => {
  nodes.push({ node_id: id, layer: 'species', label: `Species ${index + 1}`,
    molecule_identity_key: `m${index + 1}`, claim_status: index === 0 ? 'supported' : null });
  nodes.push({ node_id: `st${index + 1}a`, layer: 'structure', label: `conf ${index + 1}a`,
    molecule_identity_key: `m${index + 1}`, structure_checksum: `sha256:${String(index + 1).padStart(64, '0')}` });
});
nodes.push({ node_id: 'ts1', layer: 'transition_state', label: 'TS1', structure_checksum: 'sha256:' + 'a'.repeat(64), claim_status: 'inconclusive' });
const tasks = ['t1', 't2', 't3', 't4', 't5', 't6'];
tasks.forEach((id, index) => {
  nodes.push({ node_id: id, layer: 'task_attempt', label: id,
    task_ref: { job_id: `job-${index + 1}`, attempt: (index % 3) + 1, task_id: id } });
});
// Bindings make the per-task cards render; one structure gets six tasks so the
// bounded overflow card is exercised too.
nodes.find(node => node.node_id === 'st1a').metadata = {
  task_bindings: tasks.map((id, index) => ({
    task_id: id, label: id, workflow: index % 2 ? 'frequency' : 'optimize',
    recorded_status: 'COMPLETED', structure_role: index ? 'output' : 'input',
    current_task_ref: { job_id: `job-${index + 1}`, task_id: id, attempt: 1 }, sources: [],
  })),
};
edges.push(
  { edge_id: 'v-1', relation: 'verified_relation', from: 's1', to: 'ts1' },
  { edge_id: 'v-2', relation: 'verified_relation', from: 's2', to: 'ts1' },
  { edge_id: 'v-3', relation: 'verified_relation', from: 'ts1', to: 's3' },
  { edge_id: 'v-4', relation: 'verified_relation', from: 's1', to: 's3' },
  { edge_id: 'h-1', relation: 'hypothesis', from: 'st1a', to: 'st2a' },
  { edge_id: 'h-2', relation: 'hypothesis', from: 'st3a', to: 'st4a' },
  { edge_id: 'r-1', relation: 'reaction_participant', from: 's4', to: 'ts1' },
  { edge_id: 'r-2', relation: 'reaction_participant', from: 's5', to: 'ts1' },
  { edge_id: 'r-3', relation: 'reaction_participant', from: 'ts1', to: 's6' },
  // Same unordered pair, opposite directions: parallel fan-out.
  { edge_id: 'l-1', relation: 'lineage', from: 't1', to: 't2' },
  { edge_id: 'l-2', relation: 'lineage', from: 't2', to: 't1' },
  // A spanning lineage edge whose label lands on a card in between.
  { edge_id: 'l-3', relation: 'lineage', from: 'st1a', to: 'st8a' },
);
const payload = {
  schema: 'acp3.chemistry.graph.v2', project_id: 'edge-fixture',
  nodes, edges,
  counts: { species: 8, structures: 8, transition_states: 1, task_attempts: 6, edges: edges.length },
  truncated: false, next_cursor: null,
};

// A fixture analysis report (not a real similarity run): five objects, two
// groups, three pairs inside the 0.3 threshold. It exists so the canvas can be
// checked for region boxes + similarity edges in a real browser.
const space = {
  schema: 'acp3.chemistry.space.v1', project_id: 'edge-fixture',
  method: 'morgan_tanimoto_butina',
  object_ids: ['s1', 's2', 's3', 's4', 's5'],
  distance_matrix: [
    [0, 0.1, 0.2, 0.9, 0.9],
    [0.1, 0, 0.15, 0.9, 0.9],
    [0.2, 0.15, 0, 0.9, 0.9],
    [0.9, 0.9, 0.9, 0, 0.15],
    [0.9, 0.9, 0.9, 0.15, 0],
  ],
  config: { distance_threshold: 0.3 },
  clusters: [
    { representative: 's1', members: ['s1', 's2', 's3'] },
    { representative: 's4', members: ['s4', 's5'] },
  ],
  excluded: [],
  reference_positions: { s1: [0, 0], s2: [1, 0], s3: [0, 1], s4: [2, 0], s5: [2, 1] },
};

const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/css/workbench/base.css">
<link rel="stylesheet" href="/css/shell/shell.css">
<link rel="stylesheet" href="/css/modules/reaction-network.css">
<style>html,body{margin:0;height:100%;background:#090b10}</style></head>
<body><div class="acp-shell" style="height:100vh"><div id="host" style="height:100vh"></div></div>
<script src="/js/vendor/cytoscape-3.34.4.min.js"></script>
<script src="/js/modules/reaction-network/module.js"></script>
<script>
(async function () {
  var started = performance.now();
  var captured = [];
  var real = window.cytoscape;
  function proxy(options) { var cy = real(options); captured.push(cy); return cy; }
  Object.keys(real).forEach(function (key) { proxy[key] = real[key]; });
  var context = {
    getSnapshot: function () { return { projectId: 'edge-fixture', projectName: 'Edge fixture', taskRef: null, networkNodeId: null }; },
    subscribe: function () { return function () {}; },
    setFocus: function (patch) { window.__focus = patch; return patch; },
  };
  var capabilities = {
    graph_v2: { available: true }, graph_pages: { available: true }, graph_v1: { available: true },
    legacy_graph: { available: false }, similarity_preview: { available: true },
    space_analysis_publish: { available: false }, space_analysis_read: { available: true },
    collection_frame: { available: true }, conformer_analysis_read: { available: true },
    conformer_analysis_list: { available: true }, frequency_evidence_read: { available: true },
  };
  var instance = window.ACPNextModules['reaction-network'].factory({
    doc: document,
    request: function () { return Promise.resolve({}); },
    context: context,
    commands: { openTask: function () { return { ok: true }; }, openStructure: function () { return { ok: true }; } },
    graphSource: {
      fetchGraph: function () { return Promise.resolve({ schema: 'acp3.chemistry.graph.v2', payload: window.__PAYLOAD }); },
      discover: function () { return Promise.resolve({ schema: 'acp3.chemistry.network-capabilities.v1', capabilities: capabilities }); },
      analyze: function () { return Promise.resolve(window.__SPACE); },
    },
    cytoscape: proxy,
    cytoscapeElk: function () {},
  });
  window.__instance = instance;
  window.__captured = captured;
  await instance.mount(document.getElementById('host'), { context });
  window.__buildMs = Math.round(performance.now() - started);
  window.__READY = true;
})().catch(function (error) { window.__ERROR = String(error && error.stack || error); });
</script></body></html>`;

const server = http.createServer((request, response) => {
  const target = new URL(request.url, 'http://localhost').pathname;
  if (target === '/') {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(page.replace('window.__PAYLOAD', JSON.stringify(payload)).replace('window.__SPACE', JSON.stringify(space)));
    return;
  }
  const relative = target.replace(/^\/+/, '');
  const file = path.resolve(frontend, relative);
  if (!file.startsWith(frontend + path.sep) || !existsSync(file)) {
    response.writeHead(404); response.end(); return;
  }
  const type = file.endsWith('.css') ? 'text/css; charset=utf-8'
    : file.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'application/octet-stream';
  response.setHeader('Content-Type', type);
  response.end(readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const profile = await mkdtemp(path.join(os.tmpdir(), 'acp-edge-hosts-'));
const browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--no-first-run', '--disable-background-networking', '--disable-extensions', 'about:blank'],
{ windowsHide: true, stdio: 'ignore' });

async function until(check, reason) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await check()) return;
    await delay(100);
  }
  throw new Error(reason);
}

let cdp;
try {
  const portFile = path.join(profile, 'DevToolsActivePort');
  await until(() => existsSync(portFile), 'Chromium did not start');
  const port = (await readFile(portFile, 'utf8')).split('\n')[0];
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  cdp = await Cdp.open(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
  await cdp.call('Runtime.enable');
  await cdp.call('Page.enable');
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1360, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.call('Page.navigate', { url: origin + '/' });
  await until(() => cdp.evaluate('!!window.__READY || !!window.__ERROR'), 'module never mounted');
  const failure = await cdp.evaluate('window.__ERROR || null');
  assert.equal(failure, null, String(failure));
  await until(() => cdp.evaluate('document.querySelector(\'[data-module="reaction-network"]\')?.dataset.acpNetState === "ready"'), 'network never became ready');
  await cdp.evaluate(`(() => {
    const expand = document.querySelector('[data-net-action="expand-all"]');
    if (expand) expand.click();
    const fit = document.querySelector('[data-net-action="fit"]');
    if (fit) fit.click();
  })()`);
  await delay(300);

  const facts = await cdp.evaluate(`(() => {
    const cy = (window.__captured || []).slice(-1)[0];
    const edges = cy.edges();
    const nodes = cy.nodes();
    const byRelation = {};
    edges.forEach((edge) => {
      const relation = edge.data('relation');
      byRelation[relation] = (byRelation[relation] || 0) + 1;
    });
    return {
      nodes: nodes.length,
      layers: {
        species: nodes.filter((node) => node.data('layer') === 'species').length,
        structure: nodes.filter((node) => node.data('layer') === 'structure').length,
        transition_state: nodes.filter((node) => node.data('layer') === 'transition_state').length,
        task_attempt: nodes.filter((node) => node.data('layer') === 'task_attempt').length,
      },
      edges: edges.length,
      byRelation,
      parallel: edges.filter((edge) => edge.data('controlPointDistance')).length,
      labelAvoided: edges.filter((edge) => edge.data('labelOffset')).length,
      taskCards: nodes.filter((node) => String(node.data('kind')) === 'task_card').length,
      finitePositions: nodes.every((node) => Number.isFinite(node.position().x) && Number.isFinite(node.position().y)),
      bucket: document.querySelector('[data-module="reaction-network"]').dataset.netWidth,
      buildMs: window.__buildMs,
      outsideNodes: (() => {
        const box = cy.container().getBoundingClientRect();
        return cy.nodes().filter((node) => ['species', 'structure', 'transition_state'].indexOf(node.data('layer')) >= 0).filter((node) => {
          const point = node.renderedPosition();
          return point.x < -1 || point.y < -1 || point.x > box.width + 1 || point.y > box.height + 1;
        }).map((node) => String(node.data('id'))).slice(0, 8);
      })(),
      panelOverflow: (() => {
        const panel = document.querySelector('[data-module="reaction-network"]');
        return Math.max(0, panel.scrollWidth - panel.clientWidth);
      })(),
    };
  })()`);

  assert.equal(facts.finitePositions, true, 'every node has a finite position');
  assert.deepEqual(facts.layers, { species: 8, structure: 8, transition_state: 1, task_attempt: 6 },
    'eight species, eight structures, one TS and six tasks');
  assert.equal(facts.edges, 12, 'all fixture relations are drawn');
  assert.deepEqual(Object.keys(facts.byRelation).sort(),
    ['hypothesis', 'lineage', 'reaction_participant', 'verified_relation'].sort());
  assert.ok(facts.parallel >= 2, 'the opposite-direction pair fans out: ' + facts.parallel);
  assert.ok(facts.labelAvoided >= 1, 'a spanning label is pushed off a card: ' + facts.labelAvoided);
  assert.ok(facts.taskCards >= 5, 'per-task cards render (four plus overflow): ' + facts.taskCards);
  assert.equal(facts.panelOverflow, 0, 'the panel does not scroll sideways');
  assert.deepEqual(facts.outsideNodes, [], 'fit keeps every main-graph node inside the canvas');
  assert.ok(facts.buildMs < 3000, 'build stays inside the 3s budget: ' + facts.buildMs + 'ms');

  const image = await cdp.call('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(output, 'edges-1360.png'), Buffer.from(image.data, 'base64'));

  // CN-09/10: a fixture analysis must draw region boxes and similarity edges.
  await cdp.evaluate(`(() => {
    const button = [...document.querySelectorAll('button')]
      .find((node) => node.textContent.trim() === '分析结构相似性');
    if (button) button.click();
  })()`);
  await delay(700);
  const similarity = await cdp.evaluate(`(() => {
    const cy = (window.__captured || []).slice(-1)[0];
    const regions = cy.nodes().filter((node) => String(node.data('kind')) === 'similarity_region');
    const edges = cy.edges().filter((edge) => edge.data('relation') === 'similarity');
    return {
      regions: regions.length,
      regionLabels: regions.map((node) => String(node.data('label'))),
      similarityEdges: edges.length,
      labels: edges.map((edge) => String(edge.data('label'))),
    };
  })()`);
  assert.equal(similarity.regions, 2, 'both fixture groups draw a region: ' + JSON.stringify(similarity.regionLabels));
  assert.equal(similarity.similarityEdges, 4, 'the four pairs inside the 0.3 threshold draw a similarity edge');
  assert.ok(similarity.labels.includes('0.1000'),
    'the edge label is the raw Tanimoto distance: ' + JSON.stringify(similarity.labels));
  await cdp.evaluate(`(() => {
    const fit = document.querySelector('[data-net-action="fit"]');
    if (fit) fit.click();
  })()`);
  await delay(300);
  const analysedOutside = await cdp.evaluate(`(() => {
    const cy = (window.__captured || []).slice(-1)[0];
    const box = cy.container().getBoundingClientRect();
    return cy.nodes()
      .filter((node) => ['species', 'structure', 'transition_state'].indexOf(node.data('layer')) >= 0)
      .filter((node) => {
        const point = node.renderedPosition();
        return point.x < -1 || point.y < -1 || point.x > box.width + 1 || point.y > box.height + 1;
      })
      .map((node) => String(node.data('id')));
  })()`);
  assert.deepEqual(analysedOutside, [], 'the joint layout stays fittable after the analysis');
  const similarityImage = await cdp.call('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(output, 'edges-similarity-1360.png'), Buffer.from(similarityImage.data, 'base64'));

  // Narrow container: the same graph must collapse, not overflow.
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await delay(500);
  const narrow = await cdp.evaluate(`(() => {
    const panel = document.querySelector('[data-module="reaction-network"]');
    const cy = (window.__captured || []).slice(-1)[0];
    const box = cy.container().getBoundingClientRect();
    const outside = cy.nodes()
      .filter((node) => ['species', 'structure', 'transition_state'].indexOf(node.data('layer')) >= 0)
      .filter((node) => {
        const point = node.renderedPosition();
        return point.x < -1 || point.y < -1 || point.x > box.width + 1 || point.y > box.height + 1;
      })
      .map((node) => String(node.data('id')));
    return {
      bucket: panel.dataset.netWidth,
      width: panel.clientWidth,
      overflow: Math.max(0, panel.scrollWidth - panel.clientWidth),
      outside,
    };
  })()`);
  assert.equal(narrow.outside.length, 0,
    'the shrink re-fits the camera without a manual fit: ' + JSON.stringify(narrow.outside));
  assert.equal(narrow.bucket, 'compact', '390px is the compact bucket: ' + narrow.bucket);
  assert.equal(narrow.overflow, 0, 'no horizontal overflow at 390px');
  assert.ok(narrow.width <= 420, 'the container is phone-width: ' + narrow.width);
  const narrowImage = await cdp.call('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(output, 'edges-390.png'), Buffer.from(narrowImage.data, 'base64'));

  const receipt = {
    fixture: 'synthetic edge graph (8 species / 8 structures / 1 TS / 6 tasks / 12 relations)',
    wide: facts,
    similarity,
    narrow,
    screenshots: ['edges-1360.png', 'edges-similarity-1360.png', 'edges-390.png'],
    uncaughtExceptions: cdp.events.filter(event => event.method === 'Runtime.exceptionThrown').length,
  };
  assert.equal(receipt.uncaughtExceptions, 0, 'no uncaught exception');
  await writeFile(path.join(output, 'edge.receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify(receipt, null, 2));
} finally {
  cdp?.close();
  browser.kill();
  server.closeAllConnections();
  server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
