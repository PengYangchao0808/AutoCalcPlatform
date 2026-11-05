/**
 * Host-half tests for `<apiPrefix>/launcher`.
 *
 * `node:child_process.execFile` is injected, so nothing here spawns a process:
 * every test asserts the exact argv/options the host WOULD use, plus the
 * response contract the client half depends on.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULTS } from '../src/config.js';
import { apply } from '../src/index.js';
import {
  LAUNCHER_ALLOWED_METHODS,
  MAX_LAUNCHER_OUTPUT_BYTES,
  buildLauncherArgs,
  createLauncherHandler,
  parseLauncherOutput,
} from '../src/launcher.js';

const LAUNCHER = 'C:\\ACP\\launcher\\acp-launcher.exe';
const PROFILE = 'default';

function config(overrides = {}) {
  return Object.freeze({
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

function fakeReq(method) {
  const calls = [];
  return {
    method,
    url: '/acp-api/launcher',
    headers: {},
    resume() {
      calls.push('resume');
    },
  };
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
      url: 'http://127.0.0.1:8765',
      workbenchUrl: 'http://127.0.0.1:8765/acp',
      version: '0.3.0',
    },
    browser: { state: 'skipped' },
    warnings: [],
    ...overrides,
  };
}

async function run(method, { configOverrides, envOverrides, execFile: injected } = {}) {
  const mock = mockExecFile();
  const launcher = createLauncherHandler({
    config: config(configOverrides),
    env: env(envOverrides),
    execFile: injected ?? mock.execFile,
  });
  const res = fakeRes();
  launcher.handler(fakeReq(method), res);
  await settle();
  return { launcher, mock, res };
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
  const mock = mockExecFile();
  const { launcher, res } = await run('GET', { execFile: mock.execFile });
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

test('POST calls "ensure --no-browser" and answers the success envelope', async () => {
  const mock = mockExecFile();
  const res = fakeRes();
  const launcher = createLauncherHandler({
    config: config(),
    env: env(),
    execFile: mock.execFile,
  });
  launcher.handler(fakeReq('POST'), res);
  await settle();

  assert.equal(mock.calls.length, 1);
  assert.deepEqual(mock.calls[0].args, ['ensure', '--profile', 'default', '--no-browser', '--json']);

  mock.calls[0].callback(null, `${JSON.stringify(successResult({ browser: { state: 'skipped', reason: 'no-browser' } }))}\n`, '');
  await settle();

  assert.equal(res.statusCode, 200);
  const body = json(res);
  assert.equal(body.ok, true);
  assert.equal(body.result.backend.state, 'ready');
  assert.equal(body.result.backend.action, 'started');
  assert.equal(body.result.backend.url, 'http://127.0.0.1:8765');
  assert.equal(body.result.backend.workbenchUrl, 'http://127.0.0.1:8765/acp');
  assert.equal(body.result.backend.version, '0.3.0');
  assert.equal(body.result.browser.state, 'skipped');
  launcher.dispose();
});

// ── configuration / method gates ───────────────────────────────────────────

test('an unconfigured launcher answers 503 launcher_unconfigured and spawns nothing', async () => {
  const mock = mockExecFile();
  const res = fakeRes();
  const launcher = createLauncherHandler({
    config: config(),
    env: { ACP_API_KEY: 'top-secret-key' }, // launcher variable absent
    execFile: mock.execFile,
  });
  launcher.handler(fakeReq('POST'), res);
  await settle();

  assert.equal(mock.calls.length, 0, 'no process may be started without a configured launcher');
  assert.equal(res.statusCode, 503);
  const body = json(res);
  assert.equal(body.ok, false);
  assert.equal(body.error.code, 'launcher_unconfigured');
  assert.equal(body.error.retryable, false);
  assert.equal(body.result, undefined);

  /* An empty value is "not configured", not "run the empty command". */
  const emptyRes = fakeRes();
  const emptyHandler = createLauncherHandler({ config: config(), env: { ACP_LAUNCHER: '   ' }, execFile: mock.execFile });
  emptyHandler.handler(fakeReq('GET'), emptyRes);
  await settle();
  assert.equal(mock.calls.length, 0);
  assert.equal(emptyRes.statusCode, 503);
  assert.equal(json(emptyRes).error.code, 'launcher_unconfigured');
  emptyHandler.dispose();
  launcher.dispose();
});

test('only GET/HEAD/POST are accepted; anything else is 405 and starts nothing', async () => {
  const mock = mockExecFile();
  const launcher = createLauncherHandler({ config: config(), env: env(), execFile: mock.execFile });
  for (const method of ['PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
    const res = fakeRes();
    launcher.handler(fakeReq(method), res);
    await settle();
    assert.equal(res.statusCode, 405, `${method} must be 405`);
    assert.equal(res.headers.allow, LAUNCHER_ALLOWED_METHODS.join(', '));
    assert.equal(json(res).error.code, 'method_not_allowed');
  }
  assert.equal(mock.calls.length, 0);
  launcher.dispose();
});

test('HEAD is served like GET (status only, never ensure)', async () => {
  const mock = mockExecFile();
  const launcher = createLauncherHandler({ config: config(), env: env(), execFile: mock.execFile });
  const res = fakeRes();
  launcher.handler(fakeReq('HEAD'), res);
  await settle();
  assert.equal(mock.calls.length, 1);
  assert.equal(mock.calls[0].args[0], 'status');
  mock.calls[0].callback(null, JSON.stringify(successResult()), '');
  await settle();
  assert.equal(res.statusCode, 200);
  launcher.dispose();
});

// ── failure mapping ────────────────────────────────────────────────────────

test('a non-zero exit with a structured result is 502 with the launcher error', async () => {
  const mock = mockExecFile();
  const launcher = createLauncherHandler({ config: config(), env: env(), execFile: mock.execFile });
  const res = fakeRes();
  launcher.handler(fakeReq('POST'), res);
  await settle();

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
  const mock = mockExecFile();
  const launcher = createLauncherHandler({ config: config(), env: env(), execFile: mock.execFile });
  const res = fakeRes();
  launcher.handler(fakeReq('GET'), res);
  await settle();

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
  const mock = mockExecFile();
  const launcher = createLauncherHandler({ config: config(), env: env(), execFile: mock.execFile });
  const res = fakeRes();
  launcher.handler(fakeReq('GET'), res);
  await settle();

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
  const mock = mockExecFile();
  const launcher = createLauncherHandler({ config: config(), env: env(), execFile: mock.execFile });
  const res = fakeRes();
  launcher.handler(fakeReq('GET'), res);
  await settle();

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
  const mock = mockExecFile();
  const launcher = createLauncherHandler({
    config: config({ launcherTimeoutMs: 100 }),
    env: env(),
    execFile: mock.execFile,
  });
  const res = fakeRes();
  launcher.handler(fakeReq('POST'), res);
  await settle();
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

// ── concurrency ────────────────────────────────────────────────────────────

test('concurrent ensures share one promise: one spawn, identical answers, no 409', async () => {
  const mock = mockExecFile();
  const launcher = createLauncherHandler({ config: config(), env: env(), execFile: mock.execFile });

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
  const mock = mockExecFile();
  const launcher = createLauncherHandler({ config: config(), env: env(), execFile: mock.execFile });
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
  const mock = mockExecFile();
  const launcher = createLauncherHandler({
    config: config(),
    env: { ACP_LAUNCHER: LAUNCHER, ACP_API_KEY: 'top-secret-key', OTHER_SECRET: 'another-secret' },
    execFile: mock.execFile,
  });

  const okRes = fakeRes();
  launcher.handler(fakeReq('GET'), okRes);
  await settle();
  mock.calls[0].callback(null, JSON.stringify(successResult()), '');
  await settle();

  const okBody = json(okRes);
  assert.equal(okBody.result.backend.state, 'ready');

  for (const res of [okRes]) {
    assert.equal(res.body.includes('top-secret-key'), false);
    assert.equal(res.body.includes('another-secret'), false);
    assert.equal(res.body.includes(LAUNCHER), false);
    assert.equal(res.body.includes('ACP_LAUNCHER='), false);
  }
  launcher.dispose();
});

// ── dispose / abort ────────────────────────────────────────────────────────

test('dispose aborts an in-flight launcher call and refuses new work', async () => {
  const mock = mockExecFile();
  const launcher = createLauncherHandler({ config: config(), env: env(), execFile: mock.execFile });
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
  const launcher = createLauncherHandler({ config: config(), env: env(), execFile: mockExecFile().execFile });
  launcher.dispose();
  launcher.dispose();
  const res = fakeRes();
  launcher.handler(fakeReq('GET'), res);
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
  apply(ctx, { controller: 'http://127.0.0.1:8765' });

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

