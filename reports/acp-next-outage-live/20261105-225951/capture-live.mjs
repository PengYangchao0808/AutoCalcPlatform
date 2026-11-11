import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const OUT = path.resolve(process.argv[2]);
const TARGET_URL = process.env.DSH_LIVE_URL || 'http://127.0.0.1:62745';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => new Date().toISOString();
const requests = new Map();
const events = [];
const bodyPromises = new Set();
let phase = 'launch';
let cdp;

fs.mkdirSync(OUT, { recursive: true });
function appendJsonl(file, value) {
  fs.appendFileSync(path.join(OUT, file), JSON.stringify(value) + '\n');
}
function record(method, params = {}) {
  const row = { at: now(), phase, method, params };
  events.push(row);
  appendJsonl('events.jsonl', row);
}
function saveJson(name, value) {
  fs.writeFileSync(path.join(OUT, name), JSON.stringify(value, null, 2));
}

class Cdp {
  static async open(url) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = reject;
    });
    return new Cdp(socket);
  }
  constructor(socket) {
    this.socket = socket;
    this.seq = 0;
    this.pending = new Map();
    socket.onmessage = ({ data }) => {
      const msg = JSON.parse(data);
      if (!msg.id) {
        this.onEvent(msg.method, msg.params || {});
        return;
      }
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) entry.reject(new Error(JSON.stringify(msg.error)));
      else entry.resolve(msg.result);
    };
  }
  onEvent() {}
  call(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 30000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.call('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
  close() { this.socket.close(); }
}

function requestRow(requestId) {
  if (!requests.has(requestId)) requests.set(requestId, { requestId, firstSeenAt: now(), firstSeenPhase: phase });
  return requests.get(requestId);
}
function networkSnapshot() {
  return [...requests.values()].map((row) => ({
    ...row,
    pending: !!row.url && row.responseStatus === undefined && !row.loadingFailed && !row.loadingFinished,
  }));
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-next-outage-live-'));
const browser = spawn(CHROME, [
  '--headless=new',
  '--remote-debugging-port=0',
  `--user-data-dir=${profile}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--disable-extensions',
  '--window-size=1440,1000',
  'about:blank',
], { stdio: 'ignore', windowsHide: true });

saveJson('run-context.json', {
  tag: 'acp-next-outage-live',
  targetUrl: TARGET_URL,
  chromePath: CHROME,
  browserPid: browser.pid,
  temporaryProfile: profile,
  freshProfile: true,
  extensionsDisabled: true,
  headless: true,
  startedAt: now(),
  note: 'Only the newly created Chromium is driven. No DSH/ACP process is restarted or stopped. This new browser is left running; its WebSocket is disconnected after capture.',
});

try {
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 150 && !fs.existsSync(portFile); i++) await delay(100);
  if (!fs.existsSync(portFile)) throw new Error('DevToolsActivePort was not created');
  const port = fs.readFileSync(portFile, 'utf8').split('\n')[0];
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const tab = tabs.find((entry) => entry.type === 'page');
  if (!tab) throw new Error('No Chromium page target');
  cdp = await Cdp.open(tab.webSocketDebuggerUrl);

  cdp.onEvent = (method, params) => {
    record(method, params);
    if (method === 'Network.requestWillBeSent') {
      const row = requestRow(params.requestId);
      Object.assign(row, {
        url: params.request?.url,
        method: params.request?.method,
        postData: params.request?.postData,
        documentURL: params.documentURL,
        type: params.type,
        initiator: params.initiator,
        requestSentAt: now(),
        requestSentPhase: phase,
      });
    } else if (method === 'Network.responseReceived') {
      const row = requestRow(params.requestId);
      Object.assign(row, {
        url: params.response?.url || row.url,
        responseStatus: params.response?.status,
        responseStatusText: params.response?.statusText,
        mimeType: params.response?.mimeType,
        protocol: params.response?.protocol,
        remoteIPAddress: params.response?.remoteIPAddress,
        remotePort: params.response?.remotePort,
        fromDiskCache: params.response?.fromDiskCache,
        fromServiceWorker: params.response?.fromServiceWorker,
        responseHeaders: params.response?.headers,
        responseAt: now(),
        responsePhase: phase,
      });
    } else if (method === 'Network.loadingFinished') {
      const row = requestRow(params.requestId);
      Object.assign(row, {
        loadingFinished: true,
        encodedDataLength: params.encodedDataLength,
        finishedAt: now(),
        finishedPhase: phase,
      });
      if (row.url?.includes('/acp-api/') || (row.responseStatus ?? 0) >= 400) {
        const promise = (async () => {
          await delay(30);
          try {
            const body = await cdp.call('Network.getResponseBody', { requestId: params.requestId });
            appendJsonl('network-bodies.jsonl', {
              at: now(), phase, requestId: params.requestId, url: row.url,
              status: row.responseStatus, base64Encoded: body.base64Encoded, body: body.body,
            });
          } catch (error) {
            appendJsonl('network-bodies.jsonl', {
              at: now(), phase, requestId: params.requestId, url: row.url,
              status: row.responseStatus, bodyReadError: String(error),
            });
          }
        })();
        bodyPromises.add(promise);
        promise.finally(() => bodyPromises.delete(promise));
      }
    } else if (method === 'Network.loadingFailed') {
      const row = requestRow(params.requestId);
      Object.assign(row, {
        loadingFailed: true,
        errorText: params.errorText,
        canceled: params.canceled,
        blockedReason: params.blockedReason,
        corsErrorStatus: params.corsErrorStatus,
        failedAt: now(),
        failedPhase: phase,
      });
    }
  };

  await cdp.call('Runtime.enable');
  await cdp.call('Page.enable');
  await cdp.call('Network.enable');
  await cdp.call('Log.enable');
  await cdp.call('Inspector.enable');
  await cdp.call('Emulation.setDeviceMetricsOverride', {
    width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false,
  });

  phase = 'initial-load';
  const navigation = await cdp.call('Page.navigate', { url: TARGET_URL });
  saveJson('navigation.json', navigation);

  const findExpression = `(() => {
    const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity || 1) > 0;
    };
    const nodes = [...document.querySelectorAll('button,a,[role="button"],[role="tab"],[role="link"],span,div')];
    const candidates = nodes.filter((el) => {
      if (!visible(el)) return false;
      const text = norm(el.innerText || el.textContent);
      const r = el.getBoundingClientRect();
      return r.left < 600 && (text === 'ACP' || text === 'ACP NEXT' || text === 'ACP Next' || text.includes('ACP NEXT'));
    }).map((el, index) => {
      const r = el.getBoundingClientRect();
      return { index, tag: el.tagName, id: el.id, className: String(el.className || ''),
        role: el.getAttribute('role'), ariaLabel: el.getAttribute('aria-label'),
        text: norm(el.innerText || el.textContent), outerHTML: el.outerHTML.slice(0, 5000),
        rect: { x: r.x, y: r.y, width: r.width, height: r.height }, area: r.width * r.height,
        disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true' };
    }).sort((a, b) => {
      const exactA = a.text === 'ACP' ? 0 : 1;
      const exactB = b.text === 'ACP' ? 0 : 1;
      return exactA - exactB || a.area - b.area;
    });
    window.__acpLiveClickTarget = null;
    if (candidates.length) {
      const all = nodes.filter((el) => visible(el));
      const chosen = all.find((el) => {
        const r = el.getBoundingClientRect();
        const first = candidates[0];
        return Math.abs(r.x - first.rect.x) < 0.01 && Math.abs(r.y - first.rect.y) < 0.01 &&
          Math.abs(r.width - first.rect.width) < 0.01 && Math.abs(r.height - first.rect.height) < 0.01 &&
          norm(el.innerText || el.textContent) === first.text;
      });
      window.__acpLiveClickTarget = chosen || null;
    }
    return { found: candidates.length > 0, targetStored: !!window.__acpLiveClickTarget, candidates };
  })()`;

  let waitResult = { found: false, candidates: [] };
  for (let i = 0; i < 90; i++) {
    waitResult = await cdp.evaluate(findExpression);
    if (waitResult.found && waitResult.targetStored) break;
    await delay(500);
  }
  saveJson('sidebar-wait.json', { waitedUntil: now(), ...waitResult });
  await delay(2500);

  async function capture(label) {
    const state = await cdp.evaluate(`(() => {
      const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
      const visible = (el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden';
      };
      const describe = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { tag: el.tagName, id: el.id, className: String(el.className || ''),
          role: el.getAttribute('role'), text: norm(el.innerText || el.textContent).slice(0, 30000),
          rect: { x: r.x, y: r.y, width: r.width, height: r.height }, visible: visible(el),
          outerHTML: el.outerHTML.slice(0, 250000) };
      };
      const target = window.__acpLiveClickTarget;
      const ancestors = [];
      let p = target;
      for (let i = 0; p && i < 10; i++, p = p.parentElement) ancestors.push(describe(p));
      const mains = [...document.querySelectorAll('main,[role="main"],#main,#main-content,[class*="main" i]')]
        .filter((el, i, a) => a.indexOf(el) === i).slice(0, 30).map(describe);
      const sidebars = [...document.querySelectorAll('aside,nav,[class*="sidebar" i],[class*="side-bar" i],[class*="activitybar" i],[class*="activity-bar" i]')]
        .filter((el, i, a) => a.indexOf(el) === i).slice(0, 30).map(describe);
      const acpNodes = [...document.querySelectorAll('[id*="acp" i],[class*="acp" i],[data-acp-state],[data-acp-ready]')]
        .slice(0, 150).map(describe);
      const dialogs = [...document.querySelectorAll('[role="dialog"],[role="alert"],.error,.error-message,[class*="error" i]')]
        .filter(visible).slice(0, 50).map(describe);
      return {
        capturedAt: new Date().toISOString(), title: document.title, url: location.href,
        readyState: document.readyState, visibilityState: document.visibilityState,
        bodyText: (document.body?.innerText || '').slice(0, 80000),
        activeElement: describe(document.activeElement), acpTarget: describe(target), acpTargetAncestors: ancestors,
        mains, sidebars, acpNodes, dialogs,
        counts: { elements: document.querySelectorAll('*').length, mains: mains.length,
          sidebars: sidebars.length, acpNodes: acpNodes.length, dialogs: dialogs.length },
      };
    })()`);
    saveJson(`${label}-dom.json`, state);
    const fullDom = await cdp.evaluate('document.documentElement.outerHTML');
    fs.writeFileSync(path.join(OUT, `${label}-full-dom.html`), fullDom || '');
    const screenshot = await cdp.call('Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true, fromSurface: true,
    });
    fs.writeFileSync(path.join(OUT, `${label}-screenshot.png`), Buffer.from(screenshot.data, 'base64'));
    saveJson(`${label}-network.json`, networkSnapshot());
    return state;
  }

  phase = 'before-click';
  const before = await capture('before');
  if (!waitResult.found || !waitResult.targetStored) {
    throw new Error(`No clickable left-rail ACP target found: ${JSON.stringify(waitResult)}`);
  }

  const clickTarget = await cdp.evaluate(`(() => {
    const el = window.__acpLiveClickTarget;
    const r = el.getBoundingClientRect();
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const q = el.getBoundingClientRect();
    return { text: (el.innerText || el.textContent || '').trim(), outerHTML: el.outerHTML,
      beforeScroll: { x: r.x, y: r.y, width: r.width, height: r.height },
      rect: { x: q.x, y: q.y, width: q.width, height: q.height },
      clickPoint: { x: q.x + q.width / 2, y: q.y + q.height / 2 } };
  })()`);
  saveJson('click-target.json', clickTarget);

  phase = 'acp-click';
  await cdp.call('Input.dispatchMouseEvent', {
    type: 'mouseMoved', x: clickTarget.clickPoint.x, y: clickTarget.clickPoint.y,
  });
  await cdp.call('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: clickTarget.clickPoint.x, y: clickTarget.clickPoint.y,
    button: 'left', clickCount: 1,
  });
  await cdp.call('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: clickTarget.clickPoint.x, y: clickTarget.clickPoint.y,
    button: 'left', clickCount: 1,
  });
  record('LiveEvidence.acpClickDispatched', clickTarget);

  phase = 'after-click';
  const timeline = [];
  let elapsed = 0;
  for (const waitMs of [0, 2000, 3000, 5000, 10000, 10000]) {
    if (waitMs) await delay(waitMs);
    elapsed += waitMs;
    const sample = await cdp.evaluate(`(() => {
      const target = window.__acpLiveClickTarget;
      const visible = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden';
      };
      return { elapsedMs: ${elapsed}, at: new Date().toISOString(), url: location.href,
        title: document.title, activeElement: document.activeElement?.outerHTML?.slice(0, 2000),
        targetVisible: visible(target), targetAriaSelected: target?.getAttribute('aria-selected'),
        targetAriaCurrent: target?.getAttribute('aria-current'), targetClass: String(target?.className || ''),
        bodyText: (document.body?.innerText || '').slice(0, 20000),
        acpShells: document.querySelectorAll('#acp-shell,.acp-dsh-host,[data-acp-ready="true"]').length,
        visibleAcpNodes: [...document.querySelectorAll('[id*="acp" i],[class*="acp" i]')].filter(visible).length,
        pendingAcpRequests: ${JSON.stringify(networkSnapshot().filter((r) => r.url?.includes('/acp-api/') && r.responseStatus === undefined && !r.loadingFailed).map((r) => ({ url: r.url, method: r.method }))) } };
    })()`);
    timeline.push(sample);
    saveJson('after-click-timeline.json', timeline);
  }

  const after = await capture('after');
  await Promise.allSettled([...bodyPromises]);

  const interestingEvents = events.filter((entry) =>
    entry.method === 'Runtime.exceptionThrown' ||
    entry.method === 'Inspector.targetCrashed' ||
    entry.method === 'Log.entryAdded' ||
    (entry.method === 'Runtime.consoleAPICalled' && ['error', 'warning', 'warn'].includes(entry.params.type))
  );
  saveJson('console-pageerror-warnings.json', interestingEvents);
  saveJson('network-failures.json', networkSnapshot().filter((row) =>
    row.loadingFailed || (row.responseStatus ?? 0) >= 400
  ));
  saveJson('acp-api-requests.json', networkSnapshot().filter((row) => row.url?.includes('/acp-api/')));
  saveJson('summary.json', {
    tag: 'acp-next-outage-live', targetUrl: TARGET_URL, finishedAt: now(),
    before: { title: before.title, url: before.url, counts: before.counts },
    after: { title: after.title, url: after.url, counts: after.counts },
    clickTarget, timeline,
    acpApiRequests: networkSnapshot().filter((row) => row.url?.includes('/acp-api/')),
    errorWarningExceptionCount: interestingEvents.length,
    networkFailureCount: networkSnapshot().filter((row) => row.loadingFailed || (row.responseStatus ?? 0) >= 400).length,
    browserPid: browser.pid, browserLeftRunning: true, temporaryProfile: profile,
  });
} catch (error) {
  saveJson('run-error.json', { at: now(), phase, error: String(error), stack: error?.stack });
  try { saveJson('partial-network.json', networkSnapshot()); } catch {}
  process.exitCode = 1;
} finally {
  if (cdp) cdp.close();
  browser.unref();
}
