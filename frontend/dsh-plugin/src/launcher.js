/**
 * `<apiPrefix>/launcher` — host-side control of the ACP Windows launcher.
 *
 * The browser never names a command, a path or an argument. The host decides:
 *   GET  <apiPrefix>/launcher  ->  <launcher> status --profile <profile> --json
 *   POST <apiPrefix>/launcher  ->  <launcher> ensure --profile <profile>
 *                                             --no-browser --json
 * where `<launcher>` comes from the environment variable NAMED by
 * `config.launcherEnv` (read from the host process env, never from a request)
 * and `<profile>` is the validated `config.launcherProfile` id.
 *
 * Invariants:
 *  - no shell: `execFile` is used with a fixed argv array and `shell: false`;
 *  - stdout/stderr are bounded (`maxBuffer`) and never echoed as HTML;
 *  - every call has a wall-clock timeout; only the child WE spawned is killed,
 *    never a process we did not start;
 *  - `dispose()` aborts in-flight calls, so removing the plugin row cannot leave
 *    a handler writing into a dead response;
 *  - the response is always the structured envelope
 *      success: {ok:true, result:<acp.launcher.result.v1>}
 *      failure: {ok:false, error:{code,message,retryable}, result?:<raw result>}
 *    and never a raw launcher stdout/stderr transcript.
 *
 * POST is a state-changing control action, so it is CSRF-hardened:
 *   - the Host header must name a loopback host (the launcher only ever manages
 *     a local backend, so a DNS-rebound attacker hostname is refused outright);
 *   - `Origin` is mandatory and must match the Host header (scheme http/https,
 *     hostname and EFFECTIVE port — default ports are resolved, not string
 *     compared); `Origin: null` is refused;
 *   - `Sec-Fetch-Site`, when present, must be `same-origin`;
 *   - `Content-Type` must be `application/json` (charset allowed) and the
 *     custom header `x-acp-launcher-request: 1` must be present, so a plain
 *     HTML form or a "simple" cross-site request can never reach the launcher;
 *   - the body must be empty or exactly `{}`.
 * GET/HEAD stay read-only (they only ever run `status`).
 */

import { execFile as nodeExecFile } from 'node:child_process';

import { resolveLauncherPath } from './config.js';

/** Launcher result schema family we accept (v1 today, forward-compatible). */
export const LAUNCHER_SCHEMA = 'acp.launcher.result.v1';
export const LAUNCHER_SCHEMA_PREFIX = 'acp.launcher.result.';

export const LAUNCHER_ALLOWED_METHODS = Object.freeze(['GET', 'HEAD', 'POST']);

/** Hard cap on captured stdout+stderr; exceeding it kills the child (502). */
export const MAX_LAUNCHER_OUTPUT_BYTES = 262_144;

/** Hard cap on a POST body; only `""` or `{}` is accepted anyway. */
export const MAX_LAUNCHER_REQUEST_BODY_BYTES = 1024;

/** The custom header a cross-site form/ajax cannot send without a CORS preflight. */
export const LAUNCHER_REQUEST_HEADER = 'x-acp-launcher-request';

/** Hostnames the launcher control route answers for (the DSH host is local). */
export const LOOPBACK_HOSTS = Object.freeze(['127.0.0.1', 'localhost', '::1']);

/** `application/json`, optionally with a charset parameter. */
const JSON_CONTENT_TYPE_RE = /^application\/json(?:\s*;\s*charset\s*=\s*"?[A-Za-z0-9._-]+"?)?$/i;

/** Error.message is a launcher diagnostic, not a log dump. */
const MAX_ERROR_MESSAGE_CHARS = 300;

/** Launcher codes that are worth retrying as-is (see the launcher's ErrorCodes). */
const RETRYABLE_LAUNCHER_CODES = new Set(['LOCK_TIMEOUT', 'READY_TIMEOUT', 'CONTROLLER_UNREACHABLE']);

/** execFile's own "captured more than maxBuffer" error code. */
const MAXBUFFER_CODE = 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';

const LOOPBACK_HOST_SET = new Set(LOOPBACK_HOSTS);

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sendJson(res, status, payload, extraHeaders) {
  if (!res || res.headersSent || res.writableEnded) {
    if (res && typeof res.destroy === 'function') res.destroy();
    return;
  }
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length),
    'cache-control': 'no-cache',
    ...extraHeaders,
  });
  res.end(body);
}

/** Success envelope: the launcher's own result object, unmodified. */
export function okEnvelope(result) {
  return { ok: true, result };
}

/** Failure envelope: a small, allowlisted error plus the optional raw result. */
export function errorEnvelope(code, message, retryable, result) {
  const payload = { ok: false, error: { code, message, retryable: retryable === true } };
  if (result !== undefined) payload.result = result;
  return payload;
}

/**
 * Fixed argv for one subcommand. Nothing here is derived from the request.
 * @param {'status'|'ensure'} command
 * @param {string} profile validated profile id
 * @returns {string[]}
 */
export function buildLauncherArgs(command, profile) {
  const args = [command, '--profile', profile];
  /* `ensure` would otherwise pop a browser; the host always asks for JSON. */
  if (command === 'ensure') args.push('--no-browser');
  args.push('--json');
  return args;
}

/**
 * Read one request header as a string. A repeated header arrives as an array
 * and is treated as ABSENT: duplicated security headers are never trusted.
 * @param {object} req
 * @param {string} name lower-case header name
 * @returns {string|undefined}
 */
function headerValue(req, name) {
  const raw = req?.headers?.[name];
  return typeof raw === 'string' ? raw : undefined;
}

/** Strip IPv6 brackets so `[::1]` and `::1` compare equal. */
function normaliseHostname(value) {
  const text = String(value ?? '').trim().toLowerCase();
  return text.startsWith('[') && text.endsWith(']') ? text.slice(1, -1) : text;
}

/**
 * Parse a `Host` header into {hostname, port|null}.
 * @returns {{hostname:string, port:number|null}|null} null when malformed
 */
function parseHostHeader(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  if (text.length === 0) return null;

  let hostname;
  let portText = null;
  if (text.startsWith('[')) {
    const close = text.indexOf(']');
    if (close === -1) return null;
    hostname = text.slice(0, close + 1);
    const rest = text.slice(close + 1);
    if (rest.length > 0) {
      if (!rest.startsWith(':')) return null;
      portText = rest.slice(1);
    }
  } else {
    const colon = text.indexOf(':');
    if (colon === -1) {
      hostname = text;
    } else {
      /* A second colon means a bare IPv6 literal without brackets: refuse it. */
      if (text.indexOf(':', colon + 1) !== -1) return null;
      hostname = text.slice(0, colon);
      portText = text.slice(colon + 1);
    }
  }
  if (hostname.length === 0) return null;
  if (portText !== null) {
    if (!/^\d{1,5}$/.test(portText)) return null;
    const port = Number(portText);
    if (port < 1 || port > 65535) return null;
    return { hostname: normaliseHostname(hostname), port };
  }
  return { hostname: normaliseHostname(hostname), port: null };
}

/** Effective port of a URL: explicit, else the scheme default. */
function effectivePort(url) {
  if (url.port !== '') return Number(url.port);
  return url.protocol === 'https:' ? 443 : 80;
}

/**
 * CSRF / same-origin gate for the state-changing POST. Pure and total.
 * @param {object} req
 * @returns {null|{status:number, code:string, message:string}} null when allowed
 */
export function checkPostRequest(req) {
  const host = parseHostHeader(headerValue(req, 'host'));
  if (host === null) {
    return { status: 403, code: 'forbidden_host', message: 'the Host header must be a loopback host with a valid port' };
  }
  if (!LOOPBACK_HOST_SET.has(host.hostname)) {
    return { status: 403, code: 'forbidden_host', message: 'the launcher control route only answers on a loopback host' };
  }

  const originRaw = headerValue(req, 'origin');
  if (originRaw === undefined || originRaw.trim() === '') {
    return { status: 403, code: 'origin_required', message: 'a same-origin Origin header is required' };
  }
  if (originRaw.trim().toLowerCase() === 'null') {
    return { status: 403, code: 'origin_null', message: 'Origin: null is not a same-origin request' };
  }

  let origin;
  try {
    origin = new URL(originRaw.trim());
  } catch {
    return { status: 403, code: 'origin_mismatch', message: 'the Origin header is not a valid origin' };
  }
  if (origin.protocol !== 'http:' && origin.protocol !== 'https:') {
    return { status: 403, code: 'origin_mismatch', message: 'the Origin header must be http or https' };
  }
  if (origin.username !== '' || origin.password !== '') {
    return { status: 403, code: 'origin_mismatch', message: 'the Origin header must not carry credentials' };
  }
  /* A browser sends a bare origin; anything with a path/query/fragment is not
   * one and is refused rather than "normalised" into acceptance. */
  if (origin.pathname !== '/' || origin.search !== '' || origin.hash !== '') {
    return { status: 403, code: 'origin_mismatch', message: 'the Origin header must be a bare origin' };
  }
  if (normaliseHostname(origin.hostname) !== host.hostname) {
    return { status: 403, code: 'origin_mismatch', message: 'the Origin host does not match the Host header' };
  }
  /* Compare EFFECTIVE ports: `http://h` and `http://h:80` are the same origin,
   * and a Host header without a port means "the default for the Origin scheme". */
  const originPort = effectivePort(origin);
  const hostPort = host.port === null ? (origin.protocol === 'https:' ? 443 : 80) : host.port;
  if (originPort !== hostPort) {
    return { status: 403, code: 'origin_mismatch', message: 'the Origin port does not match the Host header' };
  }

  const site = headerValue(req, 'sec-fetch-site');
  if (site !== undefined && site.trim().toLowerCase() !== 'same-origin') {
    return { status: 403, code: 'cross_site_request', message: 'Sec-Fetch-Site must be same-origin' };
  }

  const contentType = headerValue(req, 'content-type');
  if (typeof contentType !== 'string' || !JSON_CONTENT_TYPE_RE.test(contentType.trim())) {
    return {
      status: 415,
      code: 'unsupported_media_type',
      message: 'the launcher request body must be application/json',
    };
  }

  if (headerValue(req, LAUNCHER_REQUEST_HEADER)?.trim() !== '1') {
    return {
      status: 400,
      code: 'launcher_header_required',
      message: `the ${LAUNCHER_REQUEST_HEADER}: 1 header is required`,
    };
  }

  return null;
}

/**
 * Read and validate a POST body: only empty or `{}` is accepted, and the read
 * itself is bounded so a hostile body cannot grow memory.
 * @param {object} req
 * @returns {Promise<{ok:true}|{ok:false, status:number, code:string, message:string}>}
 */
function readRequestBody(req) {
  return new Promise((resolve) => {
    let size = 0;
    let overflow = false;
    let done = false;
    const chunks = [];
    const finish = (value) => {
      if (done) return;
      done = true;
      resolve(value);
    };
    const invalid = (message) => finish({ ok: false, status: 400, code: 'invalid_body', message });

    req.on('data', (chunk) => {
      if (overflow || done) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      size += buffer.length;
      if (size > MAX_LAUNCHER_REQUEST_BODY_BYTES) {
        overflow = true;
        chunks.length = 0;
        finish({
          ok: false,
          status: 400,
          code: 'invalid_body',
          message: 'the launcher request body must be empty or {}',
        });
        return;
      }
      chunks.push(buffer);
    });
    req.on('end', () => {
      if (overflow || done) return;
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (text === '') {
        finish({ ok: true });
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        invalid('the launcher request body must be empty or {}');
        return;
      }
      if (!isPlainObject(parsed) || Object.keys(parsed).length !== 0) {
        invalid('the launcher request body must be empty or {}');
        return;
      }
      finish({ ok: true });
    });
    req.on('error', () => invalid('the launcher request body could not be read'));
  });
}

/**
 * Normalise a URL to the three parts that identify a controller origin.
 * @param {unknown} value
 * @returns {{protocol:string, hostname:string, port:number}|null}
 */
function originParts(value) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  return {
    protocol: url.protocol,
    hostname: normaliseHostname(url.hostname),
    port: effectivePort(url),
  };
}

/**
 * True when the launcher reports the backend this plugin is configured to proxy
 * to. Compared as `scheme + hostname + EFFECTIVE port` — never as strings, and
 * default ports / trailing slashes / extra path segments are normalised so
 * `http://127.0.0.1`, `http://127.0.0.1:80/` and `http://127.0.0.1:80/acp`
 * are the same controller.
 * @param {{controller:string}} config
 * @param {unknown} backendUrl the launcher's `backend.url`
 * @returns {boolean}
 */
export function controllerMatches(config, backendUrl) {
  const expected = originParts(config?.controller);
  const actual = originParts(backendUrl);
  if (expected === null || actual === null) return false;
  return expected.protocol === actual.protocol
    && expected.hostname === actual.hostname
    && expected.port === actual.port;
}

/**
 * Reduce a launcher `error` object to the allowlisted fields the client uses.
 * Paths (e.g. `logPath`) and anything unrecognised are dropped.
 * @param {unknown} raw
 * @returns {{code:string, message:string, retryable:boolean}}
 */
export function normalizeLauncherError(raw) {
  const source = isPlainObject(raw) ? raw : {};
  const code = typeof source.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(source.code)
    ? source.code
    : 'LAUNCHER_FAILED';
  let message = typeof source.message === 'string' ? source.message : 'the launcher reported a failure';
  if (message.length > MAX_ERROR_MESSAGE_CHARS) message = `${message.slice(0, MAX_ERROR_MESSAGE_CHARS)}…`;
  const retryable = typeof source.retryable === 'boolean'
    ? source.retryable
    : RETRYABLE_LAUNCHER_CODES.has(code);
  return { code, message, retryable };
}

/**
 * Parse and shape-check the launcher's `--json` stdout.
 * @param {string} stdout
 * @returns {{ok:true, value:object}|{ok:false}}
 */
export function parseLauncherOutput(stdout) {
  const text = typeof stdout === 'string' ? stdout.trim() : '';
  if (text.length === 0) return { ok: false };
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  if (!isPlainObject(parsed)) return { ok: false };
  if (typeof parsed.ok !== 'boolean') return { ok: false };
  if (!isPlainObject(parsed.backend)) return { ok: false };
  if (typeof parsed.schema !== 'string' || !parsed.schema.startsWith(LAUNCHER_SCHEMA_PREFIX)) return { ok: false };
  return { ok: true, value: parsed };
}

/**
 * Install the launcher route handler.
 * @param {object} options
 * @param {object} options.config normalised config (controller/launcherEnv/launcherProfile/launcherTimeoutMs)
 * @param {Record<string,string|undefined>} [options.env] host environment (defaults to process.env)
 * @param {Function} [options.log] metadata-only logger
 * @param {Function} [options.execFile] injection point for tests; defaults to node:child_process.execFile
 * @returns {{handler:(req:object,res:object)=>void, dispose:()=>void}}
 */
export function createLauncherHandler({ config, env, log, execFile = nodeExecFile } = {}) {
  /* One promise per in-flight `ensure`: concurrent POSTs share it (no 409, no
   * duplicate spawn). `status` stays independent — it starts nothing. */
  let inflight = null;
  let disposed = false;
  /** @type {Set<() => void>} cancels for every in-flight launcher call */
  const pending = new Set();

  /**
   * Run one launcher subcommand and resolve an outcome — never rejects.
   * @param {'status'|'ensure'} command
   * @param {string} launcherPath
   * @returns {Promise<{status:number,payload:object}>}
   */
  function invoke(command, launcherPath) {
    return new Promise((resolve) => {
      let settled = false;
      let timedOut = false;
      let timer = null;
      let child = null;
      const controller = new AbortController();

      const finish = (status, payload) => {
        if (settled) return;
        settled = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        pending.delete(cancel);
        resolve({ status, payload });
      };

      const cancel = () => {
        finish(503, errorEnvelope(
          'launcher_unavailable',
          'the launcher request was cancelled because the host is shutting down',
          true,
        ));
        /* Only our own child is signalled — a backend the launcher started is
         * a different process and is never touched from here. */
        try {
          controller.abort();
        } catch {
          /* an already-aborted controller is not an error */
        }
      };

      pending.add(cancel);

      const onExit = (error, stdout) => {
        if (settled) return;
        if (timedOut) return; // the timeout outcome already answered
        /* Node reports a signal/abort/maxBuffer failure with a STRING code; a
         * plain non-zero exit carries the numeric exit code (or null). */
        const stringCode = typeof error?.code === 'string' ? error.code : null;
        if (error?.name === 'AbortError' || stringCode === 'ABORT_ERR') {
          finish(503, errorEnvelope(
            'launcher_unavailable',
            'the launcher request was aborted',
            true,
          ));
          return;
        }
        if (stringCode === MAXBUFFER_CODE) {
          finish(502, errorEnvelope(
            'launcher_output_too_large',
            `the launcher wrote more than ${MAX_LAUNCHER_OUTPUT_BYTES} bytes; output was discarded`,
            false,
          ));
          return;
        }
        if (stringCode !== null) {
          /* ENOENT / EACCES / EPERM: the configured executable could not run.
           * The path is deliberately not echoed. */
          finish(502, errorEnvelope(
            'launcher_unavailable',
            'the configured launcher could not be executed',
            false,
          ));
          return;
        }

        const parsed = parseLauncherOutput(stdout);
        if (!parsed.ok) {
          finish(502, errorEnvelope(
            'launcher_bad_output',
            'the launcher did not return a valid acp.launcher.result JSON document',
            false,
          ));
          return;
        }
        if (parsed.value.ok === true) {
          /* A ready backend must be the one this plugin proxies to, otherwise
           * the browser would mount an instance the host cannot reach (or the
           * wrong one). The launcher is NOT stopped: it already reported a
           * healthy backend and killing it is not this handler's business. */
          const state = parsed.value.backend?.state;
          if (state === 'ready' && !controllerMatches(config, parsed.value.backend?.url)) {
            finish(409, errorEnvelope(
              'controller_mismatch',
              'the launcher backend origin does not match the configured controller; the backend was left running',
              false,
            ));
            return;
          }
          finish(200, okEnvelope(parsed.value));
          return;
        }
        const failure = normalizeLauncherError(parsed.value.error);
        finish(502, errorEnvelope(
          failure.code,
          failure.message,
          failure.retryable,
          { ...parsed.value, error: failure },
        ));
      };

      try {
        child = execFile(launcherPath, buildLauncherArgs(command, config.launcherProfile), {
          /* No shell: the argv array reaches the executable verbatim. */
          shell: false,
          windowsHide: true,
          encoding: 'utf8',
          maxBuffer: MAX_LAUNCHER_OUTPUT_BYTES,
          signal: controller.signal,
        }, onExit);
      } catch {
        finish(502, errorEnvelope(
          'launcher_unavailable',
          'the configured launcher could not be executed',
          false,
        ));
        return;
      }

      /* A launcher that already answered (or a synchronous failure above) must
       * not get a deadline timer. */
      if (settled) return;

      timer = setTimeout(() => {
        timedOut = true;
        /* Answer first, then terminate the child we started. Whatever backend the
         * launcher may already have spawned is NOT ours to kill: the next
         * status/ensure reconciles with it. */
        finish(504, errorEnvelope(
          'launcher_timeout',
          `the launcher did not finish within ${config.launcherTimeoutMs} ms; it was terminated, `
            + 'but a backend it already started may still be running — run status (or ensure) to reconcile',
          true,
        ));
        try {
          if (child && typeof child.kill === 'function') child.kill();
        } catch {
          /* an already-exited child is not an error */
        }
      }, config.launcherTimeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
    });
  }

  function ensureOnce(launcherPath) {
    if (inflight === null) {
      inflight = invoke('ensure', launcherPath).finally(() => {
        inflight = null;
      });
    }
    return inflight;
  }

  function handle(req, res) {
    const method = String(req?.method ?? '').toUpperCase();
    const startedAt = Date.now();
    const emit = (status) => {
      if (typeof log === 'function') log({ method, path: req?.url ?? '/', status, ms: Date.now() - startedAt });
    };
    const answer = (outcome, extraHeaders) => {
      sendJson(res, outcome.status, outcome.payload, extraHeaders);
      emit(outcome.status);
    };
    const drain = () => {
      if (typeof req?.resume === 'function') req.resume();
    };

    if (!LAUNCHER_ALLOWED_METHODS.includes(method)) {
      answer(
        { status: 405, payload: errorEnvelope('method_not_allowed', 'launcher accepts GET or POST', false) },
        { allow: LAUNCHER_ALLOWED_METHODS.join(', ') },
      );
      return;
    }

    if (disposed) {
      answer({
        status: 503,
        payload: errorEnvelope('launcher_unavailable', 'launcher control is shutting down', true),
      });
      return;
    }

    /** resolve the launcher and run the subcommand */
    const runLauncher = () => {
      if (disposed) {
        answer({
          status: 503,
          payload: errorEnvelope('launcher_unavailable', 'launcher control is shutting down', true),
        });
        return;
      }
      const launcherPath = resolveLauncherPath(config, env ?? process.env);
      if (launcherPath === undefined) {
        /* Not configured is a first-class state, not a crash: no process is
         * started and no environment value is echoed. */
        answer({
          status: 503,
          payload: errorEnvelope(
            'launcher_unconfigured',
            `the launcher is not configured: set the ${config.launcherEnv} environment variable on the host`,
            false,
          ),
        });
        return;
      }

      const work = method === 'POST' ? ensureOnce(launcherPath) : invoke('status', launcherPath);
      work.then(
        (outcome) => answer(outcome),
        () => answer({
          status: 502,
          payload: errorEnvelope('launcher_failed', 'the launcher request failed', true),
        }),
      );
    };

    /* GET/HEAD only ever run `status`: no body, no side effect, no CSRF gate. */
    if (method !== 'POST') {
      runLauncher();
      return;
    }

    const problem = checkPostRequest(req);
    if (problem !== null) {
      drain();
      answer({
        status: problem.status ?? 403,
        payload: errorEnvelope(problem.code, problem.message, false),
      });
      return;
    }

    readRequestBody(req).then(
      (body) => {
        if (body.ok !== true) {
          answer({ status: body.status, payload: errorEnvelope(body.code, body.message, false) });
          return;
        }
        runLauncher();
      },
      () => answer({
        status: 400,
        payload: errorEnvelope('invalid_body', 'the launcher request body could not be read', false),
      }),
    );
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    inflight = null;
    for (const cancel of [...pending]) cancel();
    pending.clear();
  }

  return { handler: handle, dispose };
}
