/**
 * Host-half tests for `<apiPrefix>/launcher`.
 *
 * `node:child_process.execFile` is injected, so nothing here spawns a process:
 * every test asserts the exact argv/options the host WOULD use, the POST
 * same-origin gate, the controller binding and the response contract the
 * client half depends on.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULTS } from '../src/config.js';
import { apply } from '../src/index.js';
import {
  LAUNCHER_ALLOWED_METHODS,
  LAUNCHER_REQUEST_HEADER,
  LOOPBACK_HOSTS,
  MAX_LAUNCHER_OUTPUT_BYTES,
  MAX_LAUNCHER_REQUEST_BODY_BYTES,
  buildLauncherArgs,
  checkPostRequest,
  controllerMatches,
  createLauncherHandler,
  parseLauncherOutput,
} from '../src/launcher.js';

const LAUNCHER = 'C:\\ACP\\launcher\\acp-launcher.exe';
const PROFILE = 'default';
const DSH_HOST = '127.0.0.1:56339';
const CONTROLLER = 'http://127.0.0.1:8765';

function config(overrides = {}) {
  return Object.freeze({
    controller: CONTROLLER,
    uiBase: '/acp',
    apiPrefix: '/acp-api',
    launcherEnv: DEFAULTS.launcherEnv,
    launcherProfile: PROFILE,
    launcherTimeoutMs: 2000,
    ...overrides,
  });
}

function env(overrides = {}) {
  return Object.freeze({ ACP_LAUNCHER: LAUNCHER, ACP_API_KEY: 'top-secret-key', ...overrides });
}

/** What the DSH GUI itself sends: loopback, same origin, JSON, marker header. */
function sameOriginHeaders(overrides = {}, omit = []) {
  const headers = {
    host: DSH_HOST,
    origin: `http://${DSH_HOST}`,
    'content-type': 'application/json',
    [LAUNCHER_REQUEST_HEADER]: '1',
    'sec-fetch-site': 'same-origin',
    ...overrides,
  };
  for (const name of omit) delete headers[name];
  return headers;
}

/** Minimal ServerResponse stand-in: records status, headers and body. */
function fakeRes() {
  return {
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    statusCode: undefined,
    headers: null,
    body: '',
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(chunk) {
      this.body = chunk === undefined ? '' : Buffer.from(chunk).toString('utf8');
      this.writableEnded = true;
    },
    destroy() {
      this.destroyed = true;
    },
  };
}

/**
 * Minimal IncomingMessage stand-in. `on('data'|'end')` schedules the scripted
 * body on the next macrotask, mirroring a real request stream.
 */
function fakeReq(method, { headers, body } = {}) {
  const resolvedHeaders = headers === undefined ? sameOriginHeaders() : headers;
  const listeners = new Map();
  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    setImmediate(() => {
      const payload = body === undefined || body === null ? '' : String(body);
      if (payload.length > 0) {
        for (const fn of listeners.get('data') ?? []) fn(Buffer.from(payload, 'utf8'));
      }
      for (const fn of listeners.get('end') ?? []) fn();
    });
  };
  const req = {
    method,
    url: '/acp-api/launcher',
    headers: resolvedHeaders,
    resume() {
      schedule();
    },
    on(event, fn) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
      schedule();
      return req;
    },
    once(event, fn) {
      return req.on(event, fn);
    },
    destroy() {},
  };
  return req;
}

/** Let every resolved promise/timer callback reach the response. */
async function settle() {
  for (let index = 0; index < 6; index += 1) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/**
 * A controllable execFile: records the call and hands back the callback so the
 * test decides when — and how — the launcher "exits".
 */
function mockExecFile() {
  const calls = [];
  const execFile = (file, args, options, callback) => {
    const entry = { file, args, options, callback, killed: false };
    entry.child = {
      kill() {
        entry.killed = true;
      },
    };
    calls.push(entry);
    return entry.child;
  };
  return { calls, execFile };
}

function successResult(overrides = {}) {
  return {
    schema: 'acp.launcher.result.v1',
    ok: true,
    backend: {
      state: 'ready',
      action: 'started',
      url: CONTROLLER,
      workbenchUrl: `${CONTROLLER}/acp`,
      version: '0.3.0',
    },
    browser: { state: 'skipped' },
    warnings: [],
    ...overrides,
  };
}

function makeHandler({ configOverrides, envOverrides, execFile: injected } = {}) {
  const mock = mockExecFile();
  const launcher = createLauncherHandler({
    config: config(configOverrides),
    env: env(envOverrides),
    execFile: injected ?? mock.execFile,
  });
  return { launcher, mock };
}

/** Drive one request through the handler and wait for the response. */
async function request(handler, method, options = {}) {
  const res = fakeRes();
  handler(fakeReq(method, options), res);
  await settle();
  return res;
}

function json(res) {
  return JSON.parse(res.body);
}

// ── argv contract ──────────────────────────────────────────────────────────

test('argv is fixed and identical for both subcommands except --no-browser', () => {
  assert.deepEqual(buildLauncherArgs('status', 'default'), ['status', '--profile', 'default', '--json']);
  assert.deepEqual(buildLauncherArgs('ensure', 'default'), [
    'ensure',
    '--profile',
    'default',
    '--no-browser',
    '--json',
  ]);
  /* The profile is a validated id; it can never smuggle an extra argument. */
  assert.deepEqual(buildLauncherArgs('status', 'lab-1.a_b'), ['status', '--profile', 'lab-1.a_b', '--json']);
});

test('GET calls "status" with no shell, windowsHide and a bounded buffer', async () => {
  const { launcher, mock } = makeHandler();
  const res = await request(launcher.handler, 'GET', { headers: {} });
  assert.equal(res.statusCode, undefined, 'response must not settle before the child exits');

  assert.equal(mock.calls.length, 1);
  const call = mock.calls[0];
  assert.equal(call.file, LAUNCHER, 'the executable comes from the NAMED environment variable');
  assert.deepEqual(call.args, ['status', '--profile', 'default', '--json']);
  assert.equal(call.options.shell, false, 'never a shell');
  assert.equal(call.options.windowsHide, true);
  assert.equal(call.options.encoding, 'utf8');
  assert.equal(call.options.maxBuffer, MAX_LAUNCHER_OUTPUT_BYTES);
  assert.ok(call.options.signal, 'a dispose/abort signal is always wired');

  call.callback(null, JSON.stringify(successResult()), '');
  await settle();

  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
  const body = json(res);
  assert.equal(body.ok, true);
  assert.equal(body.result.schema, 'acp.launcher.result.v1');
  launcher.dispose();
});

test('a same-origin loopback JSON POST calls "ensure --no-browser"', async () => {
  const { launcher, mock } = makeHandler();
  const res = await request(launcher.handler, 'POST');

  assert.equal(mock.calls.length, 1, 'a legitimate same-origin ensure must still reach the launcher');
  assert.deepEqual(mock.calls[0].args, ['ensure', '--profile', 'default', '--no-browser', '--json']);

  mock.calls[0].callback(
    null,
    `${JSON.stringify(successResult({ browser: { state: 'skipped', reason: 'no-browser' } }))}\n`,
    '',
  );
  await settle();

  assert.equal(res.statusCode, 200);
  const body = json(res);
  assert.equal(body.ok, true);
  assert.equal(body.result.backend.state, 'ready');
  assert.equal(body.result.backend.action, 'started');
  assert.equal(body.result.backend.url, CONTROLLER);
  assert.equal(body.result.backend.workbenchUrl, `${CONTROLLER}/acp`);
  assert.equal(body.result.backend.version, '0.3.0');
  assert.equal(body.result.browser.state, 'skipped');
  launcher.dispose();
});

test('a charset-qualified JSON type, an https same-port origin and a missing Sec-Fetch-Site are accepted', async () => {
  const charset = makeHandler();
  const charsetRes = await request(charset.launcher.handler, 'POST', {
    headers: sameOriginHeaders({ 'content-type': 'application/json; charset=utf-8' }),
  });
  assert.equal(charset.mock.calls.length, 1, 'application/json; charset=utf-8 must pass');
  charset.mock.calls[0].callback(null, JSON.stringify(successResult()), '');
  await settle();
  assert.equal(charsetRes.statusCode, 200);

  const https = makeHandler();
  const httpsRes = await request(https.launcher.handler, 'POST', {
    headers: sameOriginHeaders({ origin: `https://${DSH_HOST}` }),
  });
  assert.equal(https.mock.calls.length, 1, 'https on the same effective port is same-origin');
  https.mock.calls[0].callback(null, JSON.stringify(successResult()), '');
  await settle();
  assert.equal(httpsRes.statusCode, 200);

  const noSite = makeHandler();
  const noSiteRes = await request(noSite.launcher.handler, 'POST', {
    headers: sameOriginHeaders({}, ['sec-fetch-site']),
  });
  assert.equal(noSite.mock.calls.length, 1);
  noSite.mock.calls[0].callback(null, JSON.stringify(successResult()), '');
  await settle();
  assert.equal(noSiteRes.statusCode, 200);

  charset.launcher.dispose();
  https.launcher.dispose();
  noSite.launcher.dispose();
});

// ── POST CSRF gate ────────────────────────────────────────────────────────

test('cross-origin, null, missing, mismatched and rebound origins are 403 with zero spawn', async () => {
  const cases = [
    ['attacker origin', sameOriginHeaders({ origin: 'http://attacker.example:56339' })],
    ['Origin: null', sameOriginHeaders({ origin: 'null' })],
    ['Origin: NULL', sameOriginHeaders({ origin: 'NULL' })],
    ['missing Origin', sameOriginHeaders({}, ['origin'])],
    ['Origin port mismatch', sameOriginHeaders({ origin: 'http://127.0.0.1:8765' })],
    ['Origin host mismatch', sameOriginHeaders({ origin: 'http://localhost:56339' })],
    ['Origin carries a path', sameOriginHeaders({ origin: `http://${DSH_HOST}/acp` })],
    ['Origin carries credentials', sameOriginHeaders({ origin: `http://u:p@${DSH_HOST}` })],
    ['DNS-rebinding host', sameOriginHeaders({ host: 'attacker.example:56339', origin: 'http://attacker.example:56339' })],
    ['rebound host with loopback origin', sameOriginHeaders({ host: 'attacker.example:56339', origin: `http://${DSH_HOST}` })],
    ['non-loopback host', sameOriginHeaders({ host: '192.168.1.10:56339', origin: 'http://192.168.1.10:56339' })],
    ['malformed host port', sameOriginHeaders({ host: '127.0.0.1:99999', origin: 'http://127.0.0.1:99999' })],
    ['Sec-Fetch-Site cross-site', sameOriginHeaders({ 'sec-fetch-site': 'cross-site' })],
    ['Sec-Fetch-Site same-site', sameOriginHeaders({ 'sec-fetch-site': 'same-site' })],
    ['Sec-Fetch-Site none', sameOriginHeaders({ 'sec-fetch-site': 'none' })],
  ];

  for (const [label, headers] of cases) {
    const { launcher, mock } = makeHandler();
    const res = await request(launcher.handler, 'POST', { headers });
    assert.equal(mock.calls.length, 0, `${label}: the launcher must never be executed`);
    assert.equal(res.statusCode, 403, label);
    const body = json(res);
    assert.equal(body.ok, false, label);
    assert.equal(body.error.retryable, false, label);
    assert.equal(body.result, undefined, label);
    launcher.dispose();
  }
});

test('checkPostRequest is pure and resolves default ports instead of string-comparing', () => {
  assert.equal(checkPostRequest({ headers: sameOriginHeaders() }), null);
  assert.equal(checkPostRequest({ headers: sameOriginHeaders({ origin: `https://${DSH_HOST}` }) }), null);
  assert.equal(checkPostRequest({
    headers: {
      host: '127.0.0.1',
      origin: 'http://127.0.0.1',
      'content-type': 'application/json',
      [LAUNCHER_REQUEST_HEADER]: '1',
    },
  }), null, 'http://127.0.0.1 and host "127.0.0.1" are the same origin');

  assert.equal(checkPostRequest({ headers: {} })?.code, 'forbidden_host');
  assert.equal(checkPostRequest({ headers: sameOriginHeaders({}, ['origin']) })?.code, 'origin_required');
  assert.equal(checkPostRequest({ headers: sameOriginHeaders({ origin: 'null' }) })?.code, 'origin_null');
  assert.equal(
    checkPostRequest({ headers: sameOriginHeaders({ host: 'evil.example:56339', origin: 'http://evil.example:56339' }) })?.code,
    'forbidden_host',
  );
});

test('a plain form or simple request is refused: content type and marker header are mandatory', async () => {
  const cases = [
    ['form content type', sameOriginHeaders({ 'content-type': 'application/x-www-form-urlencoded' }), 415],
    ['text/plain content type', sameOriginHeaders({ 'content-type': 'text/plain' }), 415],
    ['missing content type', sameOriginHeaders({}, ['content-type']), 415],
    ['missing marker header', sameOriginHeaders({}, [LAUNCHER_REQUEST_HEADER]), 400],
    ['wrong marker value', sameOriginHeaders({ [LAUNCHER_REQUEST_HEADER]: '0' }), 400],
    ['marker as "true"', sameOriginHeaders({ [LAUNCHER_REQUEST_HEADER]: 'true' }), 400],
    ['duplicated marker header', sameOriginHeaders({ [LAUNCHER_REQUEST_HEADER]: ['1', '1'] }), 400],
  ];

  for (const [label, headers, status] of cases) {
    const { launcher, mock } = makeHandler();
    const res = await request(launcher.handler, 'POST', { headers });
    assert.equal(mock.calls.length, 0, `${label}: no launcher may be started`);
    assert.equal(res.statusCode, status, label);
    assert.equal(json(res).error.retryable, false, label);
    launcher.dispose();
  }
});

test('the POST body must be empty or {}', async () => {
  const rejected = [
    ['an object with keys', '{"profile":"other"}'],
    ['an array', '[]'],
    ['null', 'null'],
    ['form encoding', 'a=1&b=2'],
    ['oversized', 'x'.repeat(MAX_LAUNCHER_REQUEST_BODY_BYTES + 100)],
  ];
  for (const [label, body] of rejected) {
    const { launcher, mock } = makeHandler();
    const res = await request(launcher.handler, 'POST', { body });
    assert.equal(mock.calls.length, 0, `${label}: no launcher may be started`);
    assert.equal(res.statusCode, 400, label);
    assert.equal(json(res).error.code, 'invalid_body', label);
    launcher.dispose();
  }

  for (const [label, body] of [['empty body', undefined], ['{} body', '{}'], ['{} with whitespace', '  { }  \n']]) {
    const { launcher, mock } = makeHandler();
    const res = await request(launcher.handler, 'POST', { body });
    await settle();
    assert.equal(mock.calls.length, 1, `${label}: must be accepted`);
    mock.calls[0].callback(null, JSON.stringify(successResult()), '');
    await settle();
    assert.equal(res.statusCode, 200, label);
    launcher.dispose();
  }
});

// ── configuration / method gates ───────────────────────────────────────────

test('an unconfigured launcher answers 503 launcher_unconfigured and spawns nothing', async () => {
  const { launcher, mock } = makeHandler({ envOverrides: { ACP_LAUNCHER: undefined, ACP_API_KEY: 'top-secret-key' } });
  const res = await request(launcher.handler, 'POST');

  assert.equal(mock.calls.length, 0, 'no process may be started without a configured launcher');
  assert.equal(res.statusCode, 503);
  const body = json(res);
  assert.equal(body.ok, false);
  assert.equal(body.error.code, 'launcher_unconfigured');
  assert.equal(body.error.retryable, false);
  assert.equal(body.result, undefined);

  /* An empty value is "not configured", not "run the empty command". */
  const empty = createLauncherHandler({ config: config(), env: { ACP_LAUNCHER: '   ' }, execFile: mock.execFile });
  const emptyRes = await request(empty.handler, 'GET');
  assert.equal(mock.calls.length, 0);
  assert.equal(emptyRes.statusCode, 503);
  assert.equal(json(emptyRes).error.code, 'launcher_unconfigured');
  empty.dispose();
  launcher.dispose();
});

test('only GET/HEAD/POST are accepted; anything else is 405 and starts nothing', async () => {
  const { launcher, mock } = makeHandler();
  for (const method of ['PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
    const res = await request(launcher.handler, method, { headers: sameOriginHeaders() });
    assert.equal(res.statusCode, 405, `${method} must be 405`);
    assert.equal(res.headers.allow, LAUNCHER_ALLOWED_METHODS.join(', '));
    assert.equal(json(res).error.code, 'method_not_allowed');
  }
  assert.equal(mock.calls.length, 0);
  launcher.dispose();
});

test('GET/HEAD are read-only: no Origin gate and never "ensure"', async () => {
  for (const method of ['GET', 'HEAD']) {
    const { launcher, mock } = makeHandler();
    const res = await request(launcher.handler, method, { headers: {} });
    await settle();
    assert.equal(mock.calls.length, 1, `${method} must run status`);
    assert.deepEqual(mock.calls[0].args, ['status', '--profile', 'default', '--json']);
    mock.calls[0].callback(null, JSON.stringify(successResult()), '');
    await settle();
    assert.equal(res.statusCode, 200);
    launcher.dispose();
  }
});

// ── failure mapping ────────────────────────────────────────────────────────

test('a non-zero exit with a structured result is 502 with the launcher error', async () => {
  const { launcher, mock } = makeHandler();
  const res = await request(launcher.handler, 'POST');

  const failed = {
    schema: 'acp.launcher.result.v1',
    ok: false,
    backend: { state: 'not_ready', action: 'none', url: '', workbenchUrl: '', version: '' },
    browser: { state: 'skipped' },
    warnings: [],
    error: {
      code: 'LOCK_TIMEOUT',
      message: 'another launcher holds the profile lock',
      retryable: true,
      logPath: 'C:\\Users\\someone\\AppData\\Local\\ACP\\launcher\\logs\\controller.log',
    },
  };
  const exitError = Object.assign(new Error('Command failed'), { code: 1, killed: false, signal: null });
  mock.calls[0].callback(exitError, JSON.stringify(failed), '');
  await settle();

  assert.equal(res.statusCode, 502);
  const body = json(res);
  assert.equal(body.ok, false);
  assert.equal(body.error.code, 'LOCK_TIMEOUT');
  assert.equal(body.error.retryable, true);
  assert.equal(body.result.backend.state, 'not_ready');
  /* The raw log path is not part of the contract the client consumes. */
  assert.equal(body.result.error.logPath, undefined);
  assert.equal(res.body.includes('AppData'), false);
  launcher.dispose();
});

test('bad JSON on stdout is 502 launcher_bad_output and is never echoed', async () => {
  const { launcher, mock } = makeHandler();
  const res = await request(launcher.handler, 'GET');

  mock.calls[0].callback(null, '<html><body>Traceback secret=abc</body></html>', 'stderr noise');
  await settle();

  assert.equal(res.statusCode, 502);
  const body = json(res);
  assert.equal(body.error.code, 'launcher_bad_output');
  assert.equal(body.result, undefined);
  assert.equal(res.body.includes('Traceback'), false);
  assert.equal(res.body.includes('stderr noise'), false);
  launcher.dispose();
});

test('a wrong schema or missing backend is treated as bad output', () => {
  assert.equal(parseLauncherOutput('{"schema":"acp.launcher.result.v1","ok":true}').ok, false);
  assert.equal(parseLauncherOutput('{"schema":"other.v1","ok":true,"backend":{}}').ok, false);
  assert.equal(parseLauncherOutput('{"ok":true,"backend":{}}').ok, false);
  assert.equal(parseLauncherOutput('').ok, false);
  assert.equal(parseLauncherOutput('not json').ok, false);
  assert.equal(parseLauncherOutput('{"schema":"acp.launcher.result.v2","ok":true,"backend":{}}').ok, true);
});

test('execFile failures are 502 launcher_unavailable without echoing a path', async () => {
  const { launcher, mock } = makeHandler();
  const res = await request(launcher.handler, 'GET');

  mock.calls[0].callback(Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }), '', '');
  await settle();

  assert.equal(res.statusCode, 502);
  assert.equal(json(res).error.code, 'launcher_unavailable');
  assert.equal(json(res).error.retryable, false);
  assert.equal(res.body.includes('ENOENT'), false);
  assert.equal(res.body.includes(LAUNCHER), false);
  launcher.dispose();
});

test('stdout overflow is 502 launcher_output_too_large', async () => {
  const { launcher, mock } = makeHandler();
  const res = await request(launcher.handler, 'GET');

  assert.equal(mock.calls[0].options.maxBuffer, MAX_LAUNCHER_OUTPUT_BYTES);
  mock.calls[0].callback(
    Object.assign(new Error('maxBuffer exceeded'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }),
    'x'.repeat(1024),
    '',
  );
  await settle();

  assert.equal(res.statusCode, 502);
  assert.equal(json(res).error.code, 'launcher_output_too_large');
  assert.ok(res.body.length < 1024, 'the oversized payload must not be forwarded');
  launcher.dispose();
});

test('a hung launcher is 504 launcher_timeout, kills only our child and tells the client to reconcile', async () => {
  const { launcher, mock } = makeHandler({ configOverrides: { launcherTimeoutMs: 100 } });
  const res = await request(launcher.handler, 'POST', { body: '{}' });
  assert.equal(res.statusCode, undefined, 'nothing is answered before the deadline');

  await new Promise((resolve) => setTimeout(resolve, 150));
  await settle();

  assert.equal(res.statusCode, 504);
  const body = json(res);
  assert.equal(body.error.code, 'launcher_timeout');
  assert.equal(body.error.retryable, true);
  assert.match(body.error.message, /may still be running/);
  assert.match(body.error.message, /reconcile/);
  assert.equal(mock.calls.length, 1);
  assert.equal(mock.calls[0].killed, true, 'the launcher process we spawned is terminated');

  /* A late callback after the timeout must not write a second response. */
  const before = res.body;
  mock.calls[0].callback(null, JSON.stringify(successResult()), '');
  await settle();
  assert.equal(res.body, before);
  launcher.dispose();
});

// ── controller binding ────────────────────────────────────────────────────

test('controllerMatches compares scheme/host/effective port, never raw strings', () => {
  assert.equal(controllerMatches({ controller: CONTROLLER }, 'http://127.0.0.1:8765'), true);
  assert.equal(controllerMatches({ controller: CONTROLLER }, 'http://127.0.0.1:8765/'), true);
  assert.equal(controllerMatches({ controller: CONTROLLER }, 'http://127.0.0.1:8765/acp'), true);
  /* Default ports are resolved on both sides. */
  assert.equal(controllerMatches({ controller: 'http://127.0.0.1' }, 'http://127.0.0.1:80'), true);
  assert.equal(controllerMatches({ controller: 'https://127.0.0.1:443' }, 'https://127.0.0.1'), true);
  /* A controller may live below a path prefix; the origin still has to match. */
  assert.equal(controllerMatches({ controller: 'https://gw.example/acp/' }, 'https://gw.example:443'), true);

  assert.equal(controllerMatches({ controller: CONTROLLER }, 'http://127.0.0.1:8766'), false);
  assert.equal(controllerMatches({ controller: CONTROLLER }, 'https://127.0.0.1:8765'), false);
  assert.equal(controllerMatches({ controller: CONTROLLER }, 'http://localhost:8765'), false);
  assert.equal(controllerMatches({ controller: CONTROLLER }, ''), false);
  assert.equal(controllerMatches({ controller: CONTROLLER }, undefined), false);
  assert.equal(controllerMatches({ controller: CONTROLLER }, 'not a url'), false);
});

test('a ready backend on another controller port is 409 controller_mismatch (GET and POST)', async () => {
  const foreign = successResult({
    backend: {
      state: 'ready',
      action: 'started',
      url: 'http://127.0.0.1:8766',
      workbenchUrl: 'http://127.0.0.1:8766/acp',
      version: '0.3.0',
    },
  });

  for (const method of ['GET', 'POST']) {
    const { launcher, mock } = makeHandler();
    const res = await request(launcher.handler, method, { body: '{}' });
    await settle();
    assert.equal(mock.calls.length, 1, method);
    mock.calls[0].callback(null, JSON.stringify(foreign), '');
    await settle();

    assert.equal(res.statusCode, 409, `${method} must refuse a foreign backend`);
    const body = json(res);
    assert.equal(body.ok, false);
    assert.equal(body.error.code, 'controller_mismatch');
    assert.equal(body.error.retryable, false);
    /* The client must not receive a mountable result. */
    assert.equal(body.result, undefined);
    /* The already-started instance is left alone. */
    assert.equal(mock.calls[0].killed, false);
    launcher.dispose();
  }
});

test('a ready backend on our controller passes, with trailing slash or default port', async () => {
  for (const backendUrl of [CONTROLLER, `${CONTROLLER}/`, `${CONTROLLER}/acp`]) {
    const { launcher, mock } = makeHandler();
    const res = await request(launcher.handler, 'POST', { body: '{}' });
    await settle();
    mock.calls[0].callback(null, JSON.stringify(successResult({
      backend: { ...successResult().backend, url: backendUrl },
    })), '');
    await settle();
    assert.equal(res.statusCode, 200, backendUrl);
    assert.equal(json(res).result.backend.url, backendUrl);
    launcher.dispose();
  }

  const defaultPort = makeHandler({ configOverrides: { controller: 'http://127.0.0.1' } });
  const res = await request(defaultPort.launcher.handler, 'GET');
  await settle();
  defaultPort.mock.calls[0].callback(null, JSON.stringify(successResult({
    backend: { ...successResult().backend, url: 'http://127.0.0.1:80' },
  })), '');
  await settle();
  assert.equal(res.statusCode, 200, 'default ports must compare equal');
  defaultPort.launcher.dispose();
});

test('a non-ready backend is not matched against the controller', async () => {
  const { launcher, mock } = makeHandler();
  const res = await request(launcher.handler, 'GET');
  await settle();
  mock.calls[0].callback(null, JSON.stringify(successResult({
    backend: { state: 'not_ready', action: 'none', url: 'http://127.0.0.1:8766', workbenchUrl: '', version: '' },
  })), '');
  await settle();
  assert.equal(res.statusCode, 200);
  assert.equal(json(res).result.backend.state, 'not_ready');
  launcher.dispose();
});

// ── concurrency ────────────────────────────────────────────────────────────

test('concurrent ensures share one promise: one spawn, identical answers, no 409', async () => {
  const { launcher, mock } = makeHandler();

  const first = fakeRes();
  const second = fakeRes();
  const third = fakeRes();
  launcher.handler(fakeReq('POST'), first);
  launcher.handler(fakeReq('POST'), second);
  launcher.handler(fakeReq('POST'), third);
  await settle();

  assert.equal(mock.calls.length, 1, 'a burst of ensures must spawn exactly one launcher');
  assert.equal(first.statusCode, undefined);
  assert.equal(second.statusCode, undefined);

  mock.calls[0].callback(null, JSON.stringify(successResult()), '');
  await settle();

  for (const res of [first, second, third]) {
    assert.equal(res.statusCode, 200);
    assert.equal(res.body, first.body, 'every concurrent ensure sees the same result');
  }
  assert.equal(json(first).ok, true);

  /* A later ensure starts a fresh call. */
  const fourth = fakeRes();
  launcher.handler(fakeReq('POST'), fourth);
  await settle();
  assert.equal(mock.calls.length, 2);
  mock.calls[1].callback(null, JSON.stringify(successResult()), '');
  await settle();
  assert.equal(fourth.statusCode, 200);
  launcher.dispose();
});

test('a failed ensure releases the single-flight slot', async () => {
  const { launcher, mock } = makeHandler();
  const failed = fakeRes();
  launcher.handler(fakeReq('POST'), failed);
  await settle();
  mock.calls[0].callback(Object.assign(new Error('no'), { code: 'ENOENT' }), '', '');
  await settle();
  assert.equal(failed.statusCode, 502);

  const retry = fakeRes();
  launcher.handler(fakeReq('POST'), retry);
  await settle();
  assert.equal(mock.calls.length, 2, 'the next ensure is allowed to spawn again');
  mock.calls[1].callback(null, JSON.stringify(successResult()), '');
  await settle();
  assert.equal(retry.statusCode, 200);
  launcher.dispose();
});

// ── secrets ────────────────────────────────────────────────────────────────

test('no response ever echoes environment values or the launcher path', async () => {
  const { launcher, mock } = makeHandler({
    envOverrides: { ACP_LAUNCHER: LAUNCHER, ACP_API_KEY: 'top-secret-key', OTHER_SECRET: 'another-secret' },
  });

  const okRes = await request(launcher.handler, 'GET', { headers: {} });
  await settle();
  mock.calls[0].callback(null, JSON.stringify(successResult()), '');
  await settle();

  assert.equal(json(okRes).result.backend.state, 'ready');
  assert.equal(LOOPBACK_HOSTS.includes('127.0.0.1'), true);

  for (const secret of ['top-secret-key', 'another-secret', LAUNCHER, 'ACP_LAUNCHER=']) {
    assert.equal(okRes.body.includes(secret), false);
  }
  launcher.dispose();
});

// ── dispose / abort ────────────────────────────────────────────────────────

test('dispose aborts an in-flight launcher call and refuses new work', async () => {
  const { launcher, mock } = makeHandler();
  const res = fakeRes();
  launcher.handler(fakeReq('POST'), res);
  await settle();

  const signal = mock.calls[0].options.signal;
  assert.equal(signal.aborted, false);
  launcher.dispose();

  assert.equal(signal.aborted, true, 'dispose must abort the spawn we own');
  await settle();
  assert.equal(res.statusCode, 503);
  assert.equal(json(res).error.code, 'launcher_unavailable');

  const afterRes = fakeRes();
  launcher.handler(fakeReq('POST'), afterRes);
  await settle();
  assert.equal(afterRes.statusCode, 503);
  assert.equal(mock.calls.length, 1, 'a disposed handler never spawns again');
});

test('dispose is idempotent and safe with nothing in flight', () => {
  const { launcher } = makeHandler();
  launcher.dispose();
  launcher.dispose();
  const res = fakeRes();
  launcher.handler(fakeReq('GET', { headers: {} }), res);
  assert.equal(res.statusCode, 503);
});

// ── route registration / disposal (src/index.js) ──────────────────────────

function stubCtx() {
  const routes = new Map();
  const disposers = [];
  const listeners = [];
  const ctx = {
    logger: { error() {}, warn() {}, debug() {} },
    effect(fn, label) {
      const disposer = fn();
      disposers.push({ label, disposer });
      return disposer;
    },
    inject(_deps, callback) {
      callback();
      return () => {};
    },
    on(event, fn) {
      listeners.push({ event, fn });
      return () => {};
    },
    webServer: {
      register(route) {
        const key = `${route.kind}:${route.path}`;
        assert.equal(routes.has(key), false, `duplicate route ${key}`);
        routes.set(key, route);
        return () => routes.delete(key);
      },
    },
  };
  return { ctx, routes, disposers, listeners };
}

test('apply() registers the exact launcher route before the apiPrefix proxy and disposes it', async () => {
  const { ctx, routes, disposers } = stubCtx();
  apply(ctx, { controller: CONTROLLER });

  const keys = [...routes.keys()];
  assert.equal(keys.length, 5);
  assert.deepEqual(keys, [
    'exact:/acp-api/health',
    'exact:/acp-api/launcher',
    'exact:/acp-api/ui/focus',
    'prefix:/acp-api',
    'prefix:/acp',
  ], 'the launcher route sits between health and the catch-all proxy');

  const launcherRoute = routes.get('exact:/acp-api/launcher');
  assert.equal(typeof launcherRoute.handler, 'function');

  /* Dispose in reverse registration order, exactly like Cordis unwinding. */
  for (const { disposer } of [...disposers].reverse()) {
    if (typeof disposer === 'function') disposer();
  }
  assert.equal(routes.size, 0, 'every route must unregister on dispose');

  /* The captured handler is dead after dispose: 503, and never a spawn. */
  const res = fakeRes();
  launcherRoute.handler(fakeReq('POST'), res);
  await settle();
  assert.equal(res.statusCode, 503);
  assert.equal(json(res).error.code, 'launcher_unavailable');
});
