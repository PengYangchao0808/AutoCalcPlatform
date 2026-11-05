/*
 * ACP Client — chemistry preview reads (ACP3 A-PR7 / A-PR9), against the
 * committed A-PR5 wire contract (src/acp/api/v2_chemistry.py).
 *
 * Owner: frontend/js/client/** (read-only by construction: three reads on
 * zero-side-effect routes; no submit, no prepare, no draft write, no polling).
 * Version: v20261105.2
 *
 * WIRE BODY (authoritative; the request carries a Chemical IR, NOT free text —
 * there is no text-content endpoint):
 *
 *   POST /api/v2/chemistry/diagnostics
 *     { project_id, ir: { kind: "molecular"|"reaction"|"research",
 *                         payload: {<IR JSON>} },
 *       include_foundation: false }
 *     -> {schema:"acp3.chemistry.diagnostics.v1", preview_only, project_id,
 *         ir_kind, ir_digest, revision, counts:{error,warning,info},
 *         diagnostics:[{code,severity,object_kind,object_uid,field_path,
 *                       cause,action,retryable,detail}],
 *         report_fingerprint}
 *
 *   POST /api/v2/chemistry/compile-preview
 *     { project_id, ir: {kind, payload}, rulepack_id: null,
 *       include_lowering: true }
 *     -> {schema:"acp3.chemistry.plan-preview.v1", preview_only, ir_ref,
 *         compiler_version, rulepack:{rule_id,version}, plan|null, plan_id,
 *         diagnostics[], capability_view[], catalog{},
 *         lowering:null|{ok:true,…}|{ok:false,gaps},
 *         refusal:null|{code,message,where,context}, preview_fingerprint}
 *
 *   GET  /api/v2/chemistry/catalog[?project_id=…]
 *
 *   POST /chemistry/import  (ACP3 UI-05b — the ONLY way this client may obtain
 *     a Chemical IR; the server owns digest, relative path and bonds)
 *     { project_id, source: {kind: "smiles"|"molfile"|"xyz"|"asset_id",
 *                            value: "<document text | asset id>",
 *                            relative_path: null, charge: null, multiplicity: null},
 *       format_hint: null }
 *     -> {schema:"acp3.chemistry.import.v1", preview_only, project_id,
 *         ir:{kind:"molecular", payload}, ir_digest, revision,
 *         source:{digest, relative_path, kind}, diagnostics[],
 *         warnings:[str], foundation:{available, reason}}
 *
 * ABSENCE IS NOT AN ERROR. 404 / 405 / 501 — and a 2xx body that does not
 * declare the negotiated `schema` — resolve to
 * `{ available:false, status, route, reason }`; the panels render an honest
 * 不可用 state from that and never a fake plan. Real failures (5xx, transport)
 * reject unchanged.
 *
 * A 422 IS THE USEFUL ERROR PATH, not a dead branch: the server answers the
 * frozen `input_invalid` envelope
 * `{detail:{code, message, params:{rule, where}, retryable:false}}`
 * (src/acp/api/v1_routes.py::_command_error). `describeInputError()` normalises
 * that body so a panel can print the rule and the field path the IR codec
 * rejected instead of "HTTP 422".
 *
 * WHY THIS MODULE DOES NOT SYNTHESISE AN IR FROM AN IMPORTED STRUCTURE
 * /structures/parse answers a `StructureAssetModel`: asset_id, xyz, molfile,
 * formula, atom_count, charge (defaulted 0), multiplicity (defaulted 1),
 * normalized_path (usually null), plus warnings/errors. A frozen molecular IR
 * additionally requires, and the client cannot honestly provide:
 *   - `source.digest` — lowercase sha256 of the imported bytes, "produced by
 *     cccp.analysis.identity.content_sha256, never re-invented"
 *     (cccp/chemistry/ir/molecular.py:120);
 *   - `source.relative_path` — a workspace-relative posix path (a paste has
 *     none; `normalized_path` is a server-side path and is usually null);
 *   - `bonds` — only a molfile carries them; for SMILES/XYZ the parse response
 *     carries none, and `bonds: []` would assert "this species has no bonds",
 *     a false scientific statement the server would then diagnose against;
 *   - `charge`/`multiplicity` — the response's 0/1 are silent dataclass
 *     defaults, indistinguishable from a reported value, so the only honest
 *     encoding is `{"unknown_reason": "<closed code>"}`.
 * Synthesising those values in the browser would fabricate science (ANTI-UI-02).
 * So the panels accept an IR when the source reference already carries one
 * (`ref.ir = {kind, payload}`, produced by a server-side import→IR step) and
 * otherwise show an explicit 未就绪 state naming what is missing. See the
 * `C0 follow-up` note in each panel README.
 */
window.ACPClient = window.ACPClient || {};
ACPClient.chemistryPreview = (function () {
  "use strict";

  var DIAGNOSTICS_SCHEMA = "acp3.chemistry.diagnostics.v1";
  var PLAN_SCHEMA = "acp3.chemistry.plan-preview.v1";
  var CATALOG_SCHEMA = "acp3.chemistry.catalog.v1";
  var IMPORT_SCHEMA = "acp3.chemistry.import.v1";
  var DIAGNOSTICS_ROUTE = "/chemistry/diagnostics";
  var COMPILE_ROUTE = "/chemistry/compile-preview";
  var CATALOG_ROUTE = "/chemistry/catalog";
  var IMPORT_ROUTE = "/chemistry/import";
  // The closed IR kind set enforced by the server's decode step.
  var IR_KINDS = ["molecular", "reaction", "research"];
  // The closed import `source.kind` set (chemistry_import.py::SOURCE_KINDS).
  var IMPORT_KINDS = ["smiles", "molfile", "xyz", "asset_id"];

  // endpoint -> "unknown" (probe) | "ok" (served) | "absent" (skip the probe)
  var support = { diagnostics: "unknown", compile: "unknown", catalog: "unknown", import: "unknown" };

  var adapters = { v1: null, v2: null }; // injected: v1(url, opts), v2(path, opts)

  function init(deps) {
    deps = deps || {};
    if (typeof deps.v1 === "function") adapters.v1 = deps.v1;
    if (typeof deps.v2 === "function") adapters.v2 = deps.v2;
  }

  /** Structured rejection (never a bare throw from a helper). */
  function fail(code, message, extra) {
    var error = new Error(message);
    var info = { ok: false, code: code, message: message };
    if (extra) Object.keys(extra).forEach(function (key) { info[key] = extra[key]; });
    error.acpShell = info;
    return error;
  }

  /* ── request bodies (pure) ───────────────────────────────────────────── */

  function normalizeProjectId(value) {
    return value == null || value === "" ? "" : String(value);
  }

  /**
   * `{kind, payload}` validation. The closed kind set and the IR's own shape are
   * the server's business (a bad payload answers 422 `input_invalid`); this only
   * refuses to send something that is obviously not an envelope.
   */
  function isIrEnvelope(ir) {
    if (!ir || typeof ir !== "object" || Array.isArray(ir)) {
      return { ok: false, code: "E_IR", message: "ir must be { kind, payload }" };
    }
    if (typeof ir.kind !== "string" || !ir.kind) {
      return { ok: false, code: "E_IR", message: "ir.kind must be a non-empty string" };
    }
    if (!ir.payload || typeof ir.payload !== "object" || Array.isArray(ir.payload)) {
      return { ok: false, code: "E_IR", message: "ir.payload must be a JSON object" };
    }
    return { ok: true, kind: ir.kind, payload: ir.payload };
  }

  /** Readiness of one source reference: does it carry an IR at all? */
  function readIr(ref) {
    if (!ref || typeof ref !== "object") {
      return { ok: false, code: "E_NO_SOURCE", message: "no source reference" };
    }
    var check = isIrEnvelope(ref.ir);
    if (check.ok) return { ok: true, ir: { kind: check.kind, payload: check.payload } };
    return {
      ok: false,
      code: "E_IR_NOT_PROVIDED",
      message: "the source reference carries no Chemical IR (ir: { kind, payload })",
    };
  }

  function diagnosticsBody(params) {
    params = params || {};
    var payload = { project_id: normalizeProjectId(params.projectId) || null };
    var check = isIrEnvelope(params.ir);
    payload.ir = check.ok ? { kind: check.kind, payload: check.payload } : null;
    payload.include_foundation = params.includeFoundation === true;
    return payload;
  }

  function compileBody(params) {
    params = params || {};
    var payload = { project_id: normalizeProjectId(params.projectId) || null };
    var check = isIrEnvelope(params.ir);
    payload.ir = check.ok ? { kind: check.kind, payload: check.payload } : null;
    payload.rulepack_id = params.rulepackId == null || params.rulepackId === "" ? null : String(params.rulepackId);
    payload.include_lowering = params.includeLowering !== false;
    return payload;
  }

  /**
   * The import body (POST /chemistry/import).
   *
   * `charge`/`multiplicity` are sent as `null` unless the caller passes real
   * integers: an explicit `null` means "the caller did not state it", and the
   * server then uses what the source reported or emits the closed
   * `{"unknown_reason": ...}`. The parse response's `charge: 0` / `multiplicity: 1`
   * are silent dataclass defaults, so forwarding them would launder an unknown
   * into a fact — the structure-import panel therefore always sends `null`.
   */
  function importBody(params) {
    params = params || {};
    var source = params.source && typeof params.source === "object" ? params.source : {};
    var kind = typeof source.kind === "string" ? source.kind : "";
    return {
      project_id: normalizeProjectId(params.projectId) || null,
      source: {
        kind: kind,
        value: typeof source.value === "string" ? source.value : "",
        relative_path: source.relativePath == null || source.relativePath === "" ? null : String(source.relativePath),
        charge: wholeOrNull(source.charge),
        multiplicity: wholeOrNull(source.multiplicity),
      },
      format_hint: typeof params.formatHint === "string" && params.formatHint ? params.formatHint : null,
    };
  }

  /** A stated integer, or null. Never 0/1 by default, never a coerced string. */
  function wholeOrNull(value) {
    if (value == null || value === "") return null;
    var n = Number(value);
    if (!isFinite(n) || Math.floor(n) !== n) return null;
    return n;
  }

  /* ── 404/405/501 = "this Controller does not serve the A-PR5 surface yet" ── */

  function isAbsentStatus(status) {
    var n = Number(status);
    return n === 404 || n === 405 || n === 501;
  }

  function isAbsent(error) {
    if (!error) return false;
    if (error.status != null && isAbsentStatus(error.status)) return true;
    var body = error.body;
    return !!(body && typeof body === "object" && isAbsentStatus(body.status));
  }

  function isDiagnosticsPayload(payload) {
    return !!payload && typeof payload === "object" && !Array.isArray(payload) &&
      payload.schema === DIAGNOSTICS_SCHEMA;
  }

  function isPlanPayload(payload) {
    return !!payload && typeof payload === "object" && !Array.isArray(payload) &&
      payload.schema === PLAN_SCHEMA;
  }

  function isImportPayload(payload) {
    return !!payload && typeof payload === "object" && !Array.isArray(payload) &&
      payload.schema === IMPORT_SCHEMA;
  }

  /** A catalog read is optional: the negotiated schema or a usable block counts. */
  function isCatalogPayload(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
    return payload.schema === CATALOG_SCHEMA ||
      payload.catalog != null || Array.isArray(payload.capability_view);
  }

  /**
   * The frozen `422 input_invalid` envelope, normalised for the panels:
   *   {code, message, rule, where, retryable, status}
   * `rule`/`where` come from the IR codec (e.g. rule "ir_kind_unknown",
   * where "ir") and are the actionable part of a rejected request. Returns null
   * for anything that is not that envelope (a 500, a transport abort, a pile of
   * pydantic validation items).
   */
  function describeInputError(error) {
    if (!error) return null;
    var body = error.body;
    var detail = body && typeof body === "object" ? body.detail : null;
    if (!detail || typeof detail !== "object" || Array.isArray(detail)) return null;
    if (typeof detail.code !== "string" || !detail.code) return null;
    var params = detail.params && typeof detail.params === "object" ? detail.params : {};
    return {
      status: error.status == null ? null : Number(error.status),
      code: detail.code,
      message: typeof detail.message === "string" ? detail.message : "",
      rule: params.rule == null ? "" : String(params.rule),
      where: params.where == null ? "" : String(params.where),
      retryable: detail.retryable === true,
    };
  }

  function post(path, body) {
    if (typeof adapters.v2 !== "function") {
      return Promise.reject(fail("E_ADAPTER", "chemistryPreview: v2 request adapter is not initialized"));
    }
    return Promise.resolve(adapters.v2(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }));
  }

  /**
   * One read. Resolves for both "served" and "not deployed yet"; rejects only on
   * a real failure (5xx / transport / 422 / 403).
   */
  function read(key, path, body, schemaCheck) {
    if (support[key] === "absent") {
      return Promise.resolve({ available: false, status: null, route: path, reason: "memoised_absent", payload: null });
    }
    return post(path, body).then(function (payload) {
      if (!schemaCheck(payload)) {
        // A 2xx body that is not the negotiated contract is never rendered as a
        // plan: treat the route as absent and say so.
        support[key] = "absent";
        return { available: false, status: 200, route: path, reason: "schema_mismatch", payload: null };
      }
      support[key] = "ok";
      return { available: true, status: 200, route: path, reason: null, payload: payload };
    }, function (error) {
      if (!isAbsent(error)) throw error;
      support[key] = "absent";
      var status = error.status != null ? Number(error.status)
        : (error.body && error.body.status != null ? Number(error.body.status) : null);
      return { available: false, status: status, route: path, reason: "route_absent", payload: null };
    });
  }

  /** POST /chemistry/diagnostics  ({projectId, ir, includeFoundation}) */
  function runDiagnostics(params) {
    params = params || {};
    var projectId = normalizeProjectId(params.projectId);
    if (!projectId) return Promise.reject(fail("E_PROJECT", "chemistryPreview: projectId is required"));
    var check = isIrEnvelope(params.ir);
    if (!check.ok) return Promise.reject(fail(check.code, "chemistryPreview: " + check.message));
    return read("diagnostics", DIAGNOSTICS_ROUTE, diagnosticsBody(params), isDiagnosticsPayload);
  }

  /** POST /chemistry/compile-preview  ({projectId, ir, rulepackId, includeLowering}) */
  function compilePreview(params) {
    params = params || {};
    var projectId = normalizeProjectId(params.projectId);
    if (!projectId) return Promise.reject(fail("E_PROJECT", "chemistryPreview: projectId is required"));
    var check = isIrEnvelope(params.ir);
    if (!check.ok) return Promise.reject(fail(check.code, "chemistryPreview: " + check.message));
    return read("compile", COMPILE_ROUTE, compileBody(params), isPlanPayload);
  }

  /**
   * POST /chemistry/import — the server builds the Chemical IR from a document.
   *
   * This is the only way the frontend may obtain an IR: `source.digest`,
   * `source.relative_path` and `bonds` are server facts (chemistry_import.py).
   * Same absence rule as the other reads (404/405/501 → `available:false`); a
   * 422/409 rejects with the `input_invalid` envelope, which `describeInputError`
   * turns into rule/where for the panel.
   */
  function importIr(params) {
    params = params || {};
    var projectId = normalizeProjectId(params.projectId);
    if (!projectId) return Promise.reject(fail("E_PROJECT", "chemistryPreview: projectId is required"));
    var source = params.source && typeof params.source === "object" ? params.source : {};
    var kind = typeof source.kind === "string" ? source.kind : "";
    if (IMPORT_KINDS.indexOf(kind) < 0) {
      return Promise.reject(fail("E_IMPORT_SOURCE", "chemistryPreview: source.kind must be one of " + IMPORT_KINDS.join("|")));
    }
    var value = typeof source.value === "string" ? source.value : "";
    if (!value.trim()) {
      return Promise.reject(fail("E_IMPORT_VALUE", "chemistryPreview: source.value is required"));
    }
    return read("import", IMPORT_ROUTE, importBody(params), isImportPayload);
  }

  /**
   * GET /chemistry/catalog — optional. A read failure that is NOT an absent
   * route resolves to `{available:false}` (the panel decides whether the
   * capability view it already has is enough); a transport failure rejects.
   */
  function readCatalog(params) {
    params = params || {};
    if (support.catalog === "absent") {
      return Promise.resolve({ available: false, status: null, route: CATALOG_ROUTE, reason: "memoised_absent", payload: null });
    }
    if (typeof adapters.v2 !== "function") {
      return Promise.reject(fail("E_ADAPTER", "chemistryPreview: v2 request adapter is not initialized"));
    }
    var path = CATALOG_ROUTE;
    var projectId = normalizeProjectId(params.projectId);
    if (projectId) path += "?project_id=" + encodeURIComponent(projectId);
    return Promise.resolve(adapters.v2(path, { method: "GET" })).then(function (payload) {
      if (!isCatalogPayload(payload)) {
        support.catalog = "absent";
        return { available: false, status: 200, route: CATALOG_ROUTE, reason: "schema_mismatch", payload: null };
      }
      support.catalog = "ok";
      return { available: true, status: 200, route: CATALOG_ROUTE, reason: null, payload: payload };
    }, function (error) {
      var status = error && error.status != null ? Number(error.status)
        : (error && error.body && error.body.status != null ? Number(error.body.status) : null);
      // A 4xx that is not "absent" (403 / 404-as-refusal) is a real answer: no catalog.
      if (status !== null && status >= 400 && status < 500 && !isAbsent(error)) {
        support.catalog = "absent";
        return { available: false, status: status, route: CATALOG_ROUTE, reason: "refused", payload: null };
      }
      if (!isAbsent(error)) throw error;
      support.catalog = "absent";
      return { available: false, status: status, route: CATALOG_ROUTE, reason: "route_absent", payload: null };
    });
  }

  /** Test/diagnostic seam: the memoised endpoint-support decisions. */
  function supportState() {
    return {
      diagnostics: support.diagnostics,
      compile: support.compile,
      catalog: support.catalog,
      import: support.import,
    };
  }

  function resetSupport() {
    support.diagnostics = "unknown";
    support.compile = "unknown";
    support.catalog = "unknown";
    support.import = "unknown";
    return supportState();
  }

  return {
    init: init,
    runDiagnostics: runDiagnostics,
    compilePreview: compilePreview,
    importIr: importIr,
    readCatalog: readCatalog,
    diagnosticsBody: diagnosticsBody,
    compileBody: compileBody,
    importBody: importBody,
    wholeOrNull: wholeOrNull,
    isIrEnvelope: isIrEnvelope,
    readIr: readIr,
    describeInputError: describeInputError,
    isAbsent: isAbsent,
    isAbsentStatus: isAbsentStatus,
    isDiagnosticsPayload: isDiagnosticsPayload,
    isPlanPayload: isPlanPayload,
    isImportPayload: isImportPayload,
    isCatalogPayload: isCatalogPayload,
    support: supportState,
    resetSupport: resetSupport,
    IR_KINDS: IR_KINDS,
    IMPORT_KINDS: IMPORT_KINDS,
    DIAGNOSTICS_SCHEMA: DIAGNOSTICS_SCHEMA,
    PLAN_SCHEMA: PLAN_SCHEMA,
    CATALOG_SCHEMA: CATALOG_SCHEMA,
    IMPORT_SCHEMA: IMPORT_SCHEMA,
    DIAGNOSTICS_ROUTE: DIAGNOSTICS_ROUTE,
    COMPILE_ROUTE: COMPILE_ROUTE,
    CATALOG_ROUTE: CATALOG_ROUTE,
    IMPORT_ROUTE: IMPORT_ROUTE,
  };
})();
