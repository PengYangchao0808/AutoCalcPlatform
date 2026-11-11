// Replay the same BCB Controller through installed NEXT assets and the DSH plugin.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { apply } from '../../frontend/dsh-plugin/src/index.js';
import { Cdp } from '../../frontend/dsh-plugin/test/browser-smoke.mjs';

const [controller, project, alternate, output, mode] = process.argv.slice(2);
assert.ok(controller && project && alternate && output,
  'usage: <loopback-controller> <project> <alternate-project> <output> [--scan|--collection|--report]');
assert.ok(mode === undefined || ['--scan', '--collection', '--report'].includes(mode));
const endpoint = new URL(controller);
assert.equal(endpoint.protocol, 'http:');
assert.equal(endpoint.hostname, '127.0.0.1');
assert.equal(endpoint.pathname, '/');
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const profile = await mkdtemp(path.join(os.tmpdir(), 'acp-bcb-hosts-'));
const routes = [], disposers = [], injection = [];
apply({
  logger: { error: console.error, warn: console.warn },
  inject(_services, callback) { callback(); },
  effect(callback) { disposers.push(callback()); },
  on(_event, callback) { callback(injection); },
  webServer: { register(route) { routes.push(route); } },
}, { controller, readOnly: true });
assert.equal(routes.length, 5);
const global = injection.find(row => row.kind === 'global');
const scripts = injection.filter(row => row.kind === 'script-src').map(row => `<script src="${row.src}"></script>`).join('');
const styles = injection.filter(row => row.kind === 'html').map(row => row.html).join('');
const server = http.createServer((request, response) => {
  const target = new URL(request.url, 'http://localhost').pathname;
  if (target === '/') {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(`<!doctype html><meta charset="utf-8">${styles}<main id="panel" class="acp-dsh-mount" style="height:820px;width:1200px"></main><script>window.${global.name}=${JSON.stringify(global.value)};</script>${scripts}`);
    return;
  }
  const route = routes.find(row => row.kind === 'exact' && target === row.path) ||
    routes.find(row => row.kind === 'prefix' && (target === row.path || target.startsWith(row.path + '/')));
  if (route) route.handler(request, response);
  else { response.writeHead(404); response.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--no-first-run', '--disable-background-networking', '--disable-extensions', 'about:blank'], {
  windowsHide: true, stdio: 'ignore',
});

async function until(check, reason) {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await check()) return;
    await delay(125);
  }
  throw new Error(reason);
}

const network = '[data-module="reaction-network"]';
const ready = network + '[data-acp-net-state="ready"]';
const expression = (selector, operation) => `document.querySelector(${JSON.stringify(selector)})${operation}`;
let cdp;
async function waitFor(selector) {
  await until(() => cdp.evaluate('!!' + expression(selector, '')), 'missing ' + selector);
}
async function click(selector) {
  await waitFor(selector);
  await cdp.evaluate(`(() => {
    const node = ${expression(selector, '')};
    const disclosure = node.closest('details');
    if (disclosure && node.tagName !== 'SUMMARY') disclosure.open = true;
    node.click();
  })()`);
}
async function choose(id) {
  await click('#acp-project-btn');
  await click(`[data-project-id="${id}"]`);
  await click('#acp-tab-research');
}
async function screenshot(name) {
  const image = await cdp.call('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(output, name + '.png'), Buffer.from(image.data, 'base64'));
}
// Layout facts for the fixed inspector: the report form, the detail rows and the
// panel's own scroll extents. Asserted, not just screenshotted — a text-on-text
// regression is otherwise only visible to a human reading the PNG.
async function inspectLayout() {
  return cdp.evaluate(`(() => {
    const detail = document.querySelector('[data-module="reaction-network"] [data-net-inspector="node"]');
    if (!detail) return null;
    const box = detail.getBoundingClientRect();
    const rows = [...detail.querySelectorAll('.acp-net-detail-row')].map(node => {
      const rect = node.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, height: rect.height,
        label: (node.querySelector('.acp-net-detail-label')?.textContent || node.textContent)
          .trim().slice(0, 48) };
    }).filter(row => row.height > 0).sort((a, b) => a.top - b.top);
    const overlaps = [];
    for (let index = 1; index < rows.length; index += 1) {
      if (rows[index].top < rows[index - 1].bottom - 0.5) {
        overlaps.push({ previous: rows[index - 1].label, next: rows[index].label,
          gap: Math.round((rows[index].top - rows[index - 1].bottom) * 10) / 10 });
      }
    }
    const form = detail.querySelector('[data-net-report-form]');
    const controls = form ? [...form.querySelectorAll('input, select')].map(node => {
      const rect = node.getBoundingClientRect();
      return { tag: node.tagName.toLowerCase(), width: Math.round(rect.width),
        outside: Math.max(0, Math.round(rect.right - box.right)) };
    }) : [];
    return {
      clientWidth: detail.clientWidth, scrollWidth: detail.scrollWidth,
      clientHeight: detail.clientHeight, scrollHeight: detail.scrollHeight,
      horizontalOverflow: Math.max(0, detail.scrollWidth - detail.clientWidth),
      rows: rows.length, overlaps, controls,
      widestControl: controls.reduce((widest, row) => Math.max(widest, row.width), 0),
    };
  })()`);
}
async function mountHost(name, url) {
  await cdp.call('Page.navigate', { url });
  await bootHost(name);
}
async function bootHost(name) {
  if (name === 'dsh') {
    await until(() => cdp.evaluate('!!window.ACPDSH'), 'DSH mount API unavailable');
    const mounted = await cdp.evaluate('ACPDSH.mount(document.getElementById("panel"),{sessionId:"cn14-bcb"})');
    assert.equal(mounted.ok, true, JSON.stringify(mounted));
    assert.equal(mounted.readOnly, true);
  }
  await waitFor('#acp-shell[data-acp-ready="true"]');
  await choose(project);
}
async function verifyHost(name, url) {
  const before = cdp.events.length;
  await mountHost(name, url);
  await waitFor(ready + ' canvas');
  await screenshot(name + '-bcb-graph');
  await click(ready + ' [data-net-action="expand-all"]');
  await click(ready + ' [data-net-action="view"]');
  const species = ready + ' [role="treeitem"][data-net-layer="species"]';
  const structures = ready + ' [role="treeitem"][data-net-layer="structure"]';
  await waitFor(structures);
  const labels = await cdp.evaluate(`[...document.querySelectorAll(${JSON.stringify(species)})].map(row=>row.querySelector(".acp-net-row-label").textContent)`);
  assert.deepEqual(labels.sort(), ['INT_P', 'INT_S']);
  await click(structures);
  await waitFor(ready + ' [data-net-inspector="node"]');
  await screenshot(name + '-bcb-structure');
  await choose(alternate);
  await until(() => cdp.evaluate(`!document.querySelector(${JSON.stringify(species)})`), name + ' retained BCB species after switching project');
  await choose(project);
  await waitFor(ready + ' [data-net-action="view"]');
  assert.equal(await cdp.evaluate(`document.querySelector(${JSON.stringify(ready)}).dataset.netRenderer`), 'cytoscape');
  if (name === 'dsh') {
    assert.equal(await cdp.evaluate('typeof window.cytoscape'), 'undefined', 'DSH host must not acquire renderer globals');
  }
  const exceptions = cdp.events.slice(before).filter(event => event.method === 'Runtime.exceptionThrown');
  assert.deepEqual(exceptions, []);
  return { project, species: labels, structureInspector: true, projectSwitch: true, uncaughtExceptions: 0 };
}

async function verifyScan(name, url) {
  const before = cdp.events.length;
  await mountHost(name, url);
  await waitFor(ready);
  await click(ready + ' [data-net-action="view"]');
  const response = await fetch(controller + '/api/v2/projects/' + encodeURIComponent(project) +
    '/chemistry/graph-pages?limit=200&include_browse=true');
  assert.equal(response.status, 200);
  const page = await response.json();
  assert.equal(page.project_id, project);
  const scan = page.graph.nodes.find(node => node.metadata.research_materials?.requested_points === 21);
  assert.ok(scan, 'the historical successful scan must have its prepared index');
  const materials = scan.metadata.research_materials.materials;
  const frames = materials.filter(item => item.role === 'scan_frame');
  const candidates = materials.filter(item => item.role === 'candidate');
  assert.equal(frames.length, 21);
  assert.equal(candidates.length, 2);
  const inspector = ready + ' [data-net-inspector="node"]';
  await click(ready + ' [role="treeitem"][data-node-id=' + JSON.stringify(scan.node_id) + ']');
  await click(inspector + ' details.acp-net-trace > summary');
  const inspectorBody = await cdp.evaluate(expression(inspector, '.innerText'));
  assert.match(inspectorBody, /21\s*\/\s*21/);
  const checks = [];
  for (const candidate of candidates) {
    const frame = frames.find(item => item.frame_index === candidate.frame_index);
    assert.ok(frame);
    const location = `(() => {
      const rows = [...${expression(inspector, '')}.querySelectorAll('.acp-net-detail-row')];
      const index = rows.findIndex(row =>
        row.querySelector('.acp-net-detail-label')?.textContent === ${JSON.stringify(candidate.label)} &&
        row.querySelector('button')?.textContent.startsWith(${JSON.stringify(candidate.path + ' · ')}));
      if (index < 0) return null;
      const row = rows[index + 1], button = row.querySelector('button');
      return button?.textContent.startsWith(${JSON.stringify(frame.path + ' · ')})
        ? { button, content: row.nextElementSibling } : null;
    })()`;
    const linked = await cdp.evaluate('!!' + location);
    if (!linked) {
      const observed = await cdp.evaluate(`[...${expression(inspector, '')}.querySelectorAll('.acp-net-detail-row')]
        .filter(row => row.textContent.includes('s2_candidates') || row.textContent.includes(${JSON.stringify(frame.path)}))
        .map(row => ({ text: row.textContent, button: !!row.querySelector('button') }))`);
      throw new Error(JSON.stringify({ candidate: candidate.path, frame: frame.path, observed }));
    }
    await cdp.evaluate(location + '.button.click()');
    await until(() => cdp.evaluate('!'+ location + '.content.hidden'), 'source frame read failed for ' + frame.path);
    const sha256 = await cdp.evaluate(`(async () => {
      const bytes = new TextEncoder().encode(${location}.content.textContent);
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        octet => octet.toString(16).padStart(2, '0')).join('');
    })()`);
    assert.equal(sha256, frame.sha256);
    const alternateRead = await fetch(controller + '/api/v2/projects/' + encodeURIComponent(alternate) +
      '/file?path=' + encodeURIComponent(frame.path));
    assert.equal(alternateRead.status, 404, 'another project must not resolve the historical frame');
    checks.push({ candidate: candidate.path, frame: frame.path, sha256 });
  }
  await screenshot(name + '-historical-scan');
  await cdp.call('Page.reload', { ignoreCache: true });
  await bootHost(name);
  const selected = ready + ' [role="treeitem"][data-node-id=' + JSON.stringify(scan.node_id) + '][aria-selected="true"]';
  await waitFor(selected);
  await waitFor(inspector);
  assert.equal(await cdp.evaluate(expression(selected, '.closest(".acp-net-list").hidden')), false);
  await screenshot(name + '-historical-scan-reloaded');
  assert.deepEqual(cdp.events.slice(before).filter(event => event.method === 'Runtime.exceptionThrown'), []);
  return { project, task: scan.node_id, frames: frames.length, sourceFrameReads: checks, reloadRestoredTask: true, uncaughtExceptions: 0 };
}

async function verifyCollection(name, url) {
  await mountHost(name, url);
  await waitFor(ready);
  await click(ready + ' [data-net-action="view"]');
  const projectUrl = '/api/v2/projects/' + encodeURIComponent(project);
  const response = await fetch(controller + projectUrl + '/chemistry/graph-pages?limit=200&include_browse=true');
  assert.equal(response.status, 200);
  const page = await response.json();
  assert.equal(page.project_id, project);
  const inspector = ready + ' [data-net-inspector="node"]';
  const checks = [];
  for (const node of page.graph.nodes) {
    const members = node.metadata.research_materials?.materials.filter(row => row.role === 'collection_member') || [];
    if (!members.length) continue;
    await click(ready + ' [role="treeitem"][data-node-id=' + JSON.stringify(node.node_id) + ']');
    await click(inspector + ' details.acp-net-trace > summary');
    for (const member of members) {
      const query = new URLSearchParams({
        task_id: node.node_id, path: member.path, sha256: member.sha256, frame_index: member.frame_index,
      });
      const route = '/chemistry/collection-frame?' + query;
      const expected = await fetch(controller + projectUrl + route);
      assert.equal(expected.status, 200);
      const frame = await expected.json();
      const lines = frame.xyz.trimEnd().split('\n');
      assert.equal(lines.length, Number(lines[0]) + 2, 'expected exactly one XYZ geometry');
      const row = `[...${expression(inspector, '')}.querySelectorAll('.acp-net-detail-row')].find(row =>
        row.querySelector('.acp-net-detail-label')?.textContent.endsWith(${JSON.stringify(' ' + member.frame_index)}) &&
        row.querySelector('button')?.textContent.startsWith(${JSON.stringify(member.path + ' · ')}))`;
      assert.equal(await cdp.evaluate('!!(' + row + ')'), true, 'indexed member must be readable');
      await cdp.evaluate('(' + row + ').querySelector("button").click()');
      const content = '(' + row + ').nextElementSibling';
      await until(() => cdp.evaluate('!' + content + '.hidden'), 'collection frame read failed');
      assert.equal(await cdp.evaluate(content + '.textContent'), frame.xyz);
      const foreign = await fetch(controller + '/api/v2/projects/' + encodeURIComponent(alternate) + route);
      assert.equal(foreign.status, 404);
      checks.push({ task: node.node_id, path: member.path, index: member.frame_index,
        lineStart: member.line_start, collectionDigest: member.sha256 });
    }
  }
  assert.equal(checks.length, 3, 'expected two historical INT_S members and one INT_P member');
  await screenshot(name + '-historical-collection');
  return { project, collectionMembers: checks, foreignProjectStatus: 404 };
}

async function verifyConformerReport(name, url) {
  const before = cdp.events.length;
  await mountHost(name, url);
  await waitFor(ready);
  await click(ready + ' [data-net-action="view"]');
  const job = 'cn14-conformer-report-fixture';
  const inspector = ready + ' [data-net-inspector="node"]';
  const panel = inspector + ' details.acp-net-trace:has(form)';
  const form = panel + ' form';
  const list = form + ' select';
  await click(ready + ' [role="treeitem"][data-node-id=' + JSON.stringify(job) + ']');
  // CN-05 bottom-bar linkage: the shell status must name the task the network
  // just selected, not "未选择任务".
  await until(() => cdp.evaluate(
    `(document.getElementById('acp-next-status')||{}).textContent?.includes(${JSON.stringify(job)}) === true`),
    'the shell bottom bar must follow the selected task');
  // CN-08: the frequency panel reads the attempt's prepared products. This
  // fixture publishes none, so the honest answer is "no product", not zero modes.
  const frequency = inspector + ' details[data-net-frequency-evidence]';
  await click(frequency + ' > summary');
  await until(() => cdp.evaluate(expression(frequency,
    '.innerText.includes("任务目录不在本机")')), 'frequency evidence must render its absent state');
  const frequencyState = await cdp.evaluate(expression(frequency, '.getAttribute("data-net-frequency-evidence")'));
  assert.equal(frequencyState, job);
  const frequencyNotice = await cdp.evaluate(expression(frequency, '.innerText'));
  assert.match(frequencyNotice, /不是 TS \/ 极小值判定/, 'frequency evidence is labelled as evidence');
  // CN-07: the energy panel reads the attempt's prepared products. This fixture
  // publishes none, so the honest answer is "task directory not local", never a
  // fabricated number or a subtraction.
  const energy = inspector + ' details[data-net-energy-evidence]';
  await click(energy + ' > summary');
  await until(() => cdp.evaluate(expression(energy, '.innerText.includes("任务目录不在本机")')),
    'energy evidence must render its unavailable state');
  const energyNotice = await cdp.evaluate(expression(energy, '.innerText'));
  assert.match(energyNotice, /本面板不做减法/, 'the energy panel says it does not compare');
  await click(panel + ' > summary');
  const attempt = expression(form + ' input[type="number"]', '');
  assert.equal(await cdp.evaluate(attempt + '.value'), '2');
  await until(() => cdp.evaluate(expression(panel, '.innerText.includes("此尝试没有可读取的报告版本")')),
    'the current attempt must display its empty report list');
  await cdp.evaluate(`(() => { const input = ${attempt}; input.value = '1'; input.dispatchEvent(new Event('change')); })()`);
  await until(() => cdp.evaluate(expression(list, '.options.length === 3 && !' + expression(list, '.hidden'))),
    'historical attempt must list both versions');
  const checks = [];
  const details = panel + ' details.acp-net-trace:has(pre)';
  for (const value of ['0', '1']) {
    await cdp.evaluate(`(() => {
      const select = ${expression(list, '')};
      select.value = ${JSON.stringify(value)};
      select.dispatchEvent(new Event('change'));
    })()`);
    await click(form + ' button[type="submit"]');
    await waitFor(details + ' pre');
    const payload = await cdp.evaluate('JSON.parse(' + expression(details + ' pre', '.textContent') + ')');
    assert.deepEqual(payload.report.analysis.distance_matrix, [[0, 0.5], [0.5, 0]]);
    assert.ok(payload.report.excluded.some(row => row.id === 'unmapped' && row.reason === 'explicit_atom_mapping_required'));
    assert.equal(payload.sources.length, 3);
    assert.ok(payload.sources.every(source => source.collection?.resource_id === 'fixture-collection'));
    const digest = await cdp.evaluate(expression(form, '.querySelectorAll("input[type=text]")[1].value'));
    assert.match(digest, /^sha256:[0-9a-f]{64}$/);
    checks.push({ digest, threshold: payload.report.analysis.config.threshold, sources: payload.sources.length });
  }
  assert.deepEqual(checks.map(row => row.threshold).sort(), [0.1, 0.5]);
  await click(details + ' > summary');
  await screenshot(name + '-conformer-report');
  // The reported defect: attempt-2 details overlapped and the panel scrolled
  // sideways. Both are geometry facts, so they are asserted on the live DOM.
  const layout = await inspectLayout();
  assert.ok(layout, name + ': the report inspector must be measurable');
  assert.deepEqual(layout.overlaps, [], name + ': detail rows must not overlap ' + JSON.stringify(layout.overlaps));
  assert.equal(layout.horizontalOverflow, 0, name + ': inspector must not scroll horizontally ' + layout.scrollWidth + '>' + layout.clientWidth);
  assert.deepEqual(layout.controls.filter(row => row.outside > 0), [],
    name + ': report fields must fit the inspector ' + JSON.stringify(layout.controls));
  assert.ok(layout.rows >= 4, name + ': the inspector rows must be measured, saw ' + layout.rows);
  await cdp.evaluate(expression(form, '.querySelectorAll("input[type=text]")[1].value = "sha256:" + "0".repeat(64)'));
  await click(form + ' button[type="submit"]');
  await until(() => cdp.evaluate(expression(panel, '.innerText.includes("工件当前不可读或与索引版本不符")')),
    'an incorrect digest must fail without retaining the last report');
  assert.equal(await cdp.evaluate('!!' + expression(details + ' pre', '')), false);
  const foreign = await fetch(controller + '/api/v2/projects/' + encodeURIComponent(alternate) +
    '/chemistry/conformer-analysis/' + job + '/1');
  assert.equal(foreign.status, 404);
  assert.deepEqual(cdp.events.slice(before).filter(event => event.method === 'Runtime.exceptionThrown'), []);
  return { project, job, currentAttempt: 2, restoredAttempt: 1, versions: checks,
    invalidDigestRefused: true, foreignProjectStatus: 404,
    bottomBarTask: job,
    frequencyState: 'unavailable',
    frequencyReason: 'task_directory_missing',
    energyState: 'unavailable',
    energyReason: 'task_directory_missing',
    layout: { rows: layout.rows, overlapCount: layout.overlaps.length,
      horizontalOverflow: layout.horizontalOverflow, widestControl: layout.widestControl } };
}

try {
  const portFile = path.join(profile, 'DevToolsActivePort');
  await until(() => existsSync(portFile), 'Chromium did not start');
  const port = (await readFile(portFile, 'utf8')).split('\n')[0];
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  cdp = await Cdp.open(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
  await cdp.call('Runtime.enable');
  await cdp.call('Page.enable');
  await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1360, height: 900, deviceScaleFactor: 1, mobile: false });
  const receipt = {};
  const verify = mode === '--scan' ? verifyScan : mode === '--collection' ? verifyCollection :
    mode === '--report' ? verifyConformerReport : verifyHost;
  receipt.next = await verify('next', controller + '/next/');
  await writeFile(path.join(output, 'next.receipt.json'), JSON.stringify(receipt.next, null, 2) + '\n');
  receipt.dsh = await verify('dsh', `http://127.0.0.1:${server.address().port}/`);
  await writeFile(path.join(output, 'browser.receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify(receipt, null, 2));
} catch (error) {
  if (cdp) {
    const diagnostic = await cdp.evaluate(`({url:location.href,
      status:(document.getElementById('acp-next-status')||{}).textContent||"",
      focus:(()=>{try{return window.ACPShell&&ACPShell.context?ACPShell.context.getSnapshot():null;}catch(e){return String(e);}})(),
      regions:(()=>{try{return window.ACPShell&&ACPShell.globalRegions?ACPShell.globalRegions.lifecycle():null;}catch(e){return String(e);}})(),
      graphApi:(()=>{try{var g=window.ACPClient&&ACPClient.chemistryGraph;return g?Object.keys(g):null;}catch(e){return String(e);}})(),
      network:[...document.querySelectorAll(${JSON.stringify(network)})].map(node=>({
        state:node.dataset.acpNetState,renderer:node.dataset.netRenderer,text:node.textContent.slice(-1200),
      })),
      workspace:document.querySelector('#acp-shell')?.dataset.workspace,
      text:document.body.innerText.slice(0,800)})`);
    await writeFile(path.join(output, 'browser.failure.json'), JSON.stringify(diagnostic, null, 2) + '\n');
    console.error(JSON.stringify(diagnostic));
    await screenshot('browser-failure');
  }
  throw error;
} finally {
  cdp?.close();
  browser.kill();
  server.closeAllConnections();
  server.close();
  disposers.reverse().forEach(dispose => dispose?.());
  assert.equal(path.dirname(path.resolve(profile)), path.resolve(os.tmpdir()));
  assert.ok(path.basename(profile).startsWith('acp-bcb-hosts-'));
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
