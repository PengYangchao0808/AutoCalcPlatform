# acp-next-outage-live — live evidence (partial, authentication blocked)

## Status

- Capture date: 2026-11-05 (UTC timestamps in JSON/JSONL).
- Target: `http://127.0.0.1:62745` supplied by the task.
- Browser: newly launched headless Google Chrome, temporary empty profile, extensions disabled, driven over CDP with bundled Node.
- **The ACP click was not executed.** The initial `GET /` returned `401 Unauthorized`, so the DSH shell, sidebar, and ACP button never loaded. This is an authentication limitation of the new browser run, not a conclusion that the user's ACP problem cannot be reproduced.
- No product code or configuration was changed. No DSH/ACP process was restarted or stopped. The newly launched browser was also left running to comply with the instruction not to stop processes.

## Initial browser evidence

`GET http://127.0.0.1:62745/` returned:

```text
HTTP/1.1 401 Unauthorized

dsh web authentication required; reopen the URL printed by dsh web.
```

The only DOM was a 5-element plaintext error page. There was no `main`, `sidebar`, ACP node, dialog, or clickable ACP target. Because navigation stopped at this page, there is no meaningful before/after ACP DOM comparison and no click-triggered launcher POST in this run.

Browser console/log entries:

```text
Failed to load resource: the server responded with a status of 401 (Unauthorized)
Failed to load resource: the server responded with a status of 404 (Not Found)  # /favicon.ico
```

No `Runtime.exceptionThrown`, console warning, or target crash was observed. This does **not** rule out an ACP component error: the application JavaScript shell was never reached.

## Direct live ACP API evidence (unauthenticated GET, not click-triggered)

At `2026-11-05T15:09:24Z`:

```http
GET /acp-api/health
HTTP/1.1 200 OK

{"ok":true,"controller":"http://127.0.0.1:8765","upstream":{"code":"upstream_unreachable"}}
```

```http
GET /acp-api/launcher
HTTP/1.1 503 Service Unavailable

{"ok":false,"error":{"code":"launcher_unconfigured","message":"the launcher is not configured: set the ACP_LAUNCHER environment variable on the host","retryable":false}}
```

These are direct live responses and establish a launcher/backend-layer fault at capture time: the launcher reports itself unconfigured and the controller upstream is unreachable. They do not establish which DOM state the user's click produces. Main-panel selection or a component render failure remains untested by this browser run.

## Authentication/profile limitation

DSH requires the per-process random launch token in the complete printed `/?token=...` URL. The task and `DSH_WEB_URL` supplied only the base URL. The new browser has neither the existing authenticated cookie nor the existing browser profile/extensions. The ACP plugin is host-side, so a fresh browser profile alone must not be used to infer that the user's plugin is absent or healthy. A rerun needs the complete current printed token URL.

`capture-live.mjs` accepts that URL through the `DSH_LIVE_URL` environment variable and writes a separate output directory when rerun.

## Files

- `before-screenshot.png` — actual 401 page screenshot.
- `before-dom.json`, `before-full-dom.html` — initial DOM and page state.
- `before-network.json` — root 401 and favicon 404.
- `events.jsonl` — CDP console, log, exception and network event stream.
- `network-bodies.jsonl` — exact error response bodies.
- `console-pageerror-warnings.json` — filtered console/log/pageerror evidence.
- `network-failures.json` — failed HTTP requests.
- `sidebar-wait.json`, `run-error.json` — proof that no ACP target appeared and no click occurred.
- `auth-probe/direct-health-get.txt` — health response.
- `auth-probe/direct-launcher-get.txt` — launcher response.
- `run-context.json` — browser/profile/process context.
- `capture-live.mjs` — evidence-only CDP capture harness; no product source changes.
