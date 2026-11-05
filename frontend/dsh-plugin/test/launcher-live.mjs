/**
 * Live host-half smoke: real createLauncherHandler + real AcpLauncher.exe +
 * FakeAcp.  Not a *.test.mjs file on purpose, so the unit runner never collects
 * it; the Python test invokes it with the real bundled/system Node.
 *
 * stdout: exactly two JSON response envelopes, one per line (POST, then GET).
 * stderr: diagnostics only.  Environment: ACP_LAUNCHER must point at the built
 * launcher; ACP_LAUNCHER_HOME and the fake ACP variables are inherited by the
 * launcher/supervisor through this process.
 */

import { createLauncherHandler } from '../src/launcher.js';

const CONFIG = Object.freeze({
  launcherEnv: 'ACP_LAUNCHER',
  launcherProfile: 'default',
  launcherTimeoutMs: 45_000,
});

function makeResponse() {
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

function call(handler, method) {
  return new Promise((resolve, reject) => {
    const res = makeResponse();
    const req = {
      method,
      url: '/acp-api/launcher',
      headers: {},
      resume() {},
    };
    const timer = setTimeout(() => {
      reject(new Error(`${method} did not finish within 60s`));
    }, 60_000);
    const originalEnd = res.end.bind(res);
    res.end = (chunk) => {
      originalEnd(chunk);
      clearTimeout(timer);
      let body;
      try {
        body = JSON.parse(res.body);
      } catch (error) {
        reject(new Error(`${method} response was not JSON: ${error.message}`));
        return;
      }
      resolve({ status: res.statusCode, body });
    };
    try {
      handler(req, res);
    } catch (error) {
      clearTimeout(timer);
      reject(error);
    }
  });
}

const launcher = createLauncherHandler({
  config: CONFIG,
  env: process.env,
  log: (entry) => process.stderr.write(`launcher ${JSON.stringify(entry)}\n`),
});

try {
  const post = await call(launcher.handler, 'POST');
  process.stdout.write(`${JSON.stringify(post)}\n`);
  const get = await call(launcher.handler, 'GET');
  process.stdout.write(`${JSON.stringify(get)}\n`);
} catch (error) {
  process.stderr.write(`launcher-live failed: ${error?.stack ?? error}\n`);
  process.exitCode = 1;
} finally {
  launcher.dispose();
}
