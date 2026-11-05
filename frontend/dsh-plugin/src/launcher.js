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
 */

import { execFile as nodeExecFile } from 'node:child_process';

import { resolveLauncherPath } from './config.js';

/** Launcher result schema family we accept (v1 today, forward-compatible). */
export const LAUNCHER_SCHEMA = 'acp.launcher.result.v1';
export const LAUNCHER_SCHEMA_PREFIX = 'acp.launcher.result.';

export const LAUNCHER_ALLOWED_METHODS = Object.freeze(['GET', 'HEAD', 'POST']);

/** Hard cap on captured stdout+stderr; exceeding it kills the child (502). */
export const MAX_LAUNCHER_OUTPUT_BYTES = 262_144;

/** Error.message is a launcher diagnostic, not a log dump. */
const MAX_ERROR_MESSAGE_CHARS = 300;

/** Launcher codes that are worth retrying as-is (see the launcher's ErrorCodes). */
const RETRYABLE_LAUNCHER_CODES = new Set(['LOCK_TIMEOUT', 'READY_TIMEOUT', 'CONTROLLER_UNREACHABLE']);

/** execFile's own "captured more than maxBuffer" error code. */
const MAXBUFFER_CODE = 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';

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
 * @param {object} options.config normalised config (launcherEnv/launcherProfile/launcherTimeoutMs)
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

    if (!LAUNCHER_ALLOWED_METHODS.includes(method)) {
      answer(
        { status: 405, payload: errorEnvelope('method_not_allowed', 'launcher accepts GET or POST', false) },
        { allow: LAUNCHER_ALLOWED_METHODS.join(', ') },
      );
      return;
    }

    /* A POST carries no body; drain it so the keep-alive connection stays sane. */
    if (typeof req?.resume === 'function') req.resume();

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
