/** Isolated Chromium checks using fixtures or an exported local BCB graph. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Cdp } from '../../dsh-plugin/test/browser-smoke.mjs';

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const repo = path.dirname(frontend);
const output = path.resolve(process.argv[2] || path.join(repo, 'reports/bcb_network_audit_20261106/cn01-browser'));
const graphExport = process.argv[3];
const fixture = graphExport
  ? JSON.parse(fs.readFileSync(path.resolve(graphExport), 'utf8'))
  : JSON.parse(fs.readFileSync(path.join(repo, 'tests/fixtures/acp3/network/unified-network.json'), 'utf8')).graph;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const operations = ['graph_v2', 'graph_v1', 'legacy_graph', 'reaction_declaration', 'similarity_preview'];
const calls = [];
let mode = 'new';
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/') {
    const theme = url.searchParams.get('theme') === 'light' ? 'light' : 'dark';
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><html lang="zh-CN" data-theme="${theme}"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
      <link rel="stylesheet" href="/css/workbench/base.css"><link rel="stylesheet" href="/css/shell/shell.css">
      <link rel="stylesheet" href="/css/modules/reaction-network.css">
      <style>body{margin:0}#panel{height:900px;width:100%;min-height:700px}</style><div id="panel" class="acp-shell"></div>
      <script src="/js/adapters/dsh/theme.js"></script>
      <script src="/js/vendor/cytoscape-3.34.4.min.js"></script>
      <script src="/js/client/chemistry-graph-query.js"></script>
      <script src="/js/modules/reaction-network/module.js"></script><script>
      const request = async (p,o) => {const r=await fetch(p,o);const b=await r.json();if(!r.ok){const e=new Error('HTTP '+r.status);e.status=r.status;throw e;}return b;};
      ACPClient.chemistryGraph.init({v2:request});
      const context={getSnapshot:()=>({projectId:${JSON.stringify(fixture.project_id)},projectName:'Network'}),subscribe:()=>()=>{}};
      const cyFactory = (options) => (window.networkCanvas=cytoscape(options));
      window.ACPAdapters.dsh.theme.applyNextRoles(document,{shellTarget:document.getElementById('panel'),scheme:${JSON.stringify(theme)}});
      window.instance=ACPNextModules['reaction-network'].factory({doc:document,request,context,cytoscape:cyFactory});
      instance.mount(document.getElementById('panel'),{context});</script></html>`);
    return;
  }
  if (url.pathname.startsWith('/js/') || url.pathname.startsWith('/css/')) {
    const file = path.resolve(frontend, '.' + url.pathname);
    if (!file.startsWith(frontend + path.sep) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
    res.setHeader('content-type', file.endsWith('.css') ? 'text/css' : 'text/javascript');
    res.end(fs.readFileSync(file)); return;
  }
  calls.push({ mode, method: req.method, path: url.pathname, query: url.search });
  res.setHeader('content-type', 'application/json');
  if (url.pathname === '/chemistry/network-capabilities') {
    if (mode === 'old') { res.writeHead(404).end('{}'); return; }
    if (mode === 'broken') { res.end('{"schema":"broken"}'); return; }
    if (mode === 'failure') { res.writeHead(500).end('{}'); return; }
    res.end(JSON.stringify({ schema: 'acp3.chemistry.network-capabilities.v1', backend_version: 'fixture-20261107',
      scope: 'mounted_http_operations_only', capabilities: Object.fromEntries(operations.map(key => [key, { available: true }])) })); return;
  }
  if (url.pathname.endsWith('/chemistry/graph-v2') && mode !== 'old') { res.end(JSON.stringify(fixture)); return; }
  if (url.pathname.endsWith('/chemistry/graph')) {
    res.end(JSON.stringify({ ...fixture, schema: 'acp3.chemistry.graph.v1', nodes: fixture.nodes.filter(n => n.layer === 'species'), edges: [] })); return;
  }
  res.writeHead(404).end('{}');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-cn01-browser-'));
const browser = spawn(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
  '--no-default-browser-check', '--disable-background-networking', '--disable-extensions', 'about:blank'
], { stdio: 'ignore', windowsHide: true });
let cdp;
const results = [];
try {
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await delay(100);
  assert.ok(fs.existsSync(portFile), 'Chromium did not start');
  const port = fs.readFileSync(portFile, 'utf8').split('\n')[0];
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  cdp = await Cdp.open(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
  await cdp.call('Runtime.enable'); await cdp.call('Page.enable');
  fs.mkdirSync(output, { recursive: true });
  for (const scenario of graphExport ? ['dark', 'light'] : ['new', 'old', 'broken', 'failure']) {
    mode = graphExport ? 'new' : scenario;
    await cdp.call('Emulation.setDeviceMetricsOverride', { width: 390, height: 920, deviceScaleFactor: 1, mobile: false });
    await cdp.call('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/?theme=${scenario}` });
    let state;
    for (let i = 0; i < 100; i++) {
      state = await cdp.evaluate(`document.querySelector('[data-acp-net-state]')?.getAttribute('data-acp-net-state')`);
      if (['ready', 'error', 'disconnected'].includes(state)) break;
      await delay(50);
    }
    assert.equal(state, ['new', 'old'].includes(mode) ? 'ready' : 'error', scenario);
    const buttons = await cdp.evaluate(`[...document.querySelectorAll('button')].filter(b=>['声明反应假设','分析结构相似性'].includes(b.textContent)).map(b=>({label:b.textContent,disabled:b.disabled,title:b.title}))`);
    if (['new', 'old'].includes(scenario)) {
      assert.equal(buttons.length, 2);
      assert.ok(buttons.every(b => b.disabled === (scenario === 'old')));
      if (scenario === 'old') assert.ok(buttons.every(b => b.title.includes('后端')));
    }
    assert.equal(await cdp.evaluate('document.documentElement.scrollWidth > innerWidth'), false, '390px horizontal overflow');
    if (graphExport) {
      const cards = await cdp.evaluate(`networkCanvas.nodes('.is-molecule-card:visible').map(node=>({
        label:node.data('mainLabel'), box:node.renderedBoundingBox({includeLabels:false}),
        artwork:node.style('background-image').startsWith('data:image/svg+xml,'),
        taskSummary:decodeURIComponent(node.data('cardImage')).includes('1 项任务')
      }))`);
      assert.deepEqual(cards.map(card => card.label).sort(), ['INT_P', 'INT_S']);
      assert.ok(cards.every(card => card.artwork && card.taskSummary));
      const viewport = await cdp.evaluate('({width:networkCanvas.width(),height:networkCanvas.height(),zoom:networkCanvas.zoom()})');
      assert.ok(viewport.zoom <= 1.25);
      assert.ok(cards.every(({box}) => box.x1 >= 0 && box.x2 <= viewport.width && box.y1 >= 0 && box.y2 <= viewport.height));
      const [a, b] = cards.map(card => card.box);
      assert.ok(a.x2 <= b.x1 || b.x2 <= a.x1 || a.y2 <= b.y1 || b.y2 <= a.y1);
      assert.equal(await cdp.evaluate("document.querySelectorAll('[data-net-action=fit]').length"), 1);
      await cdp.evaluate("document.querySelector('.acp-net-disclosure summary').focus()");
      await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
      await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      assert.equal(await cdp.evaluate("document.querySelector('.acp-net-disclosure').open"), true);
      await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      assert.equal(await cdp.evaluate("document.querySelector('.acp-net-disclosure').open"), false);
      await cdp.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
      const point = await cdp.evaluate(`(() => {
        const box = document.querySelector('.acp-net-disclosure summary').getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      })()`);
      await cdp.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await cdp.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await delay(100);
      assert.equal(await cdp.evaluate("document.querySelector('.acp-net-disclosure').open"), true);
      await cdp.evaluate("document.querySelector('.acp-net-disclosure').open = false");
      results.push({ scenario, cards, viewport });
    }
    await delay(250);
    const { data } = await cdp.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(output, scenario + '.png'), Buffer.from(data, 'base64'));
    if (!graphExport) results.push({ scenario, state, buttons });
  }
  assert.ok(calls.every(call => call.method === 'GET'), 'Opening a network never analyzes or writes');
  const errors = cdp.events.filter(event => event.method === 'Runtime.exceptionThrown');
  assert.equal(errors.length, 0, 'uncaught browser exception');
  if (graphExport) assert.ok(calls.some(call => call.query.includes('include_depictions=true')));
  fs.writeFileSync(path.join(output, 'receipt.json'), JSON.stringify({ status: 'PASS', evidence: graphExport ? 'isolated browser using exported BCB graph' : 'isolated browser fixture', results, calls }, null, 2) + '\n');
  console.log('PASS: ' + (graphExport ? 'BCB export cards and disclosures' : 'CN-01 new/old/schema/5xx') + ', 390px; screenshots in ' + output);
} finally {
  if (cdp) cdp.close();
  browser.kill(); server.closeAllConnections(); server.close();
  await delay(400);
  assert.equal(path.dirname(profile), path.resolve(os.tmpdir()));
  assert.ok(path.basename(profile).startsWith('acp-cn01-browser-'));
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (error) { console.warn('Browser profile retained:', error.code); }
}
