/* file: js/modules/structure-import/module.js */
/* B view: real structure import only. No drawing surface or implied Ketcher capability.
 *
 * ACP3 A-PR7 + UI-05b extension — the intake half of 导入 → 诊断 → 计划预览:
 *   - a successful server parse now offers two EXPLICIT next actions,
 *     「用该结构做化学诊断」 and 「生成科学计划预览」, carrying the SAME source
 *     reference into the diagnostics / plan-preview panels;
 *   - after the parse this panel calls `POST /api/v2/chemistry/import` so the
 *     SERVER builds the Chemical IR (`source.digest` / `source.relative_path` /
 *     `bonds` are facts only the server can state). The returned
 *     `{kind, payload}` rides on `structureRef.ir`, which is exactly what both
 *     preview panels read;
 *   - `charge` / `multiplicity` are NOT taken from the parse response: its 0/1 are
 *     silent dataclass defaults, so forwarding or displaying them would launder an
 *     unknown into a fact. The import body therefore always states `null`, and the
 *     values the block SHOWS come from the IR the server built (its provider reads
 *     `M  CHG` out of a molfile, for instance): an integer is printed as itself, the
 *     closed `{"unknown_reason": …}` object is printed as 未知（reason）, and the row
 *     is marked 来源：服务端 IR. A real value is never hidden, an unknown is never
 *     invented;
 *   - the import's `warnings` are rendered as IMPORT NOTES, never as findings, and
 *     an empty `bonds` list is explained as 「未感知到键」 (or, when perception ran
 *     and simply found none, as 「该 IR 未包含任何键」) — two different claims,
 *     worded differently;
 *   - nothing is submitted: parse, import and both previews are zero-side-effect
 *     reads; no task, no draft, no calculation;
 *   - the existing honest notice stays: the 2D drawing surface is NOT integrated
 *     and this module never pretends otherwise.
 *
 * XYZ is atoms-only by contract (chemistry_import.py: FOUNDATION_FORMATS is
 * `ir | mol | smiles`, so an XYZ document is never offered to the foundation).
 * An XYZ-sourced import therefore answers `bonds: []` with
 * `bond_perception_skipped:source_format_not_perceived` and
 * `foundation.available: false`; that is expected, not a bug — closing it is a
 * later perception slice, not something the UI may paper over.
 *
 * Cross-panel state: the WorkspaceContext `structureRef` field is the single
 * carrier (ACPShell.context.setFocus). The panel hop reuses the shell's own
 * resolution primitive (`ACPShell.layout.findPanelFor`, the same lookup
 * commands.js uses) and the panel's `loadSource(ref)` instance method — no
 * second state store and no new command surface.
 */
(function () {
  "use strict";

  /* ── module-level source/IR helpers (ONE implementation, shared by the
   *    legacy instance and the modal; nothing re-implements these rules) ── */

  function importT(key, fallback) {
    var shell = window.ACPShell;
    var i18n = shell && shell.i18n;
    if (i18n && typeof i18n.t === "function") {
      var value = i18n.t(key);
      if (value && value !== key) return value;
    }
    return fallback == null ? key : fallback;
  }

  function fillTemplate(template, key, value) {
    return String(template).split("{" + key + "}").join(String(value));
  }

  /**
   * Map a parsed document to a closed import `source.kind`.
   *
   * `asset.molfile` is set only for MOL/SDF documents (cccp/analysis/structure/
   * parsers.py: the XYZ and SMILES parsers never set it), so a molblock is both
   * the parsed document and the perceivable one — it wins. Otherwise the
   * server-reported `detected_format` names the document, and `value` is exactly
   * the text that was parsed. A document kind with no import path (log / gjf /
   * inp) stays 未就绪 instead of being re-encoded into another format.
   */
  function importSource(asset, inputText, detectedFormat) {
    var format = detectedFormat == null ? "" : String(detectedFormat).toLowerCase();
    var hasBlock = !!(asset && typeof asset.molfile === "string" && asset.molfile.trim());
    var kind = "";
    if (format === "mol" || format === "sdf" || (hasBlock && format === "")) kind = "molfile";
    else if (format === "smiles" || format === "smi") kind = "smiles";
    else if (format === "xyz") kind = "xyz";
    if (!inputText || !String(inputText).trim()) return { ok: false, reason: "input", format: format || "unknown" };
    if (!kind) return { ok: false, reason: "format", format: format || "unknown" };
    return { ok: true, kind: kind, value: inputText };
  }

  /**
   * One IR scalar, in the two shapes the frozen schema allows:
   *   integer            -> {state: "known", text: "0"}
   *   {unknown_reason: X} -> {state: "unknown", text: "未知（X）"}
   * Anything else (missing, null, a stray object) is 未提供 — never 0/1.
   */
  function readIrFact(value) {
    if (typeof value === "number" && isFinite(value) && Math.floor(value) === value) {
      return { state: "known", text: String(value), value: value };
    }
    if (value && typeof value === "object" && typeof value.unknown_reason === "string" && value.unknown_reason) {
      return {
        state: "unknown",
        text: fillTemplate(importT("next.ir.value.unknown", "未知（{reason}）"), "reason", value.unknown_reason),
        reason: value.unknown_reason
      };
    }
    return { state: "missing", text: importT("next.ir.missing", "未提供"), value: null };
  }

  /** `sha256:<hex>` → its first 12 hex characters (the part a human compares). */
  function shortDigest(digest) {
    var raw = digest == null ? "" : String(digest);
    var hex = raw.indexOf("sha256:") === 0 ? raw.slice(7) : raw;
    return hex.slice(0, 12);
  }

  function create(deps) {
    var doc = document, disposed = false, generation = 0, parsed = null, lastFilename = "", lastInput = "";
    var context = deps.context || null;
    // Optional seam: { importIr(params) } returning the chemistryPreview envelope.
    var irSource = deps.irSource || null;

    var state = {
      projectId: "",
      detectedFormat: "",
      irPhase: "idle", // idle | skipped | importing | ready | unavailable | failed
      ir: null,
      importInfo: null,
      irMissing: null, // {reason, status, code, rule, where, format, kind}
      irError: null, // {code, rule, where, message}
      irToken: 0,
    };

    function el(tag, cls, text) { var n = doc.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
    function request(path, options) {
      var base = window.ACPShell.env ? window.ACPShell.env.apiBase() : "/api/v1";
      return window.ACPClient.transport.request(base + path, options);
    }
    function shell() { return window.ACPShell || null; }

    /**
     * Shell dictionary first, then the zh literal beside it. The strings that
     * already shipped here stay zh-only on purpose; only the A-PR7 / UI-05b
     * additions are bilingual (keys under next.import.* and next.ir.*).
     */
    function t(key, fallback) {
      var s = shell();
      var i18n = s && s.i18n;
      if (i18n && typeof i18n.t === "function") {
        var value = i18n.t(key);
        if (value && value !== key) return value;
      }
      return fallback == null ? key : fallback;
    }

    function describeError(error) {
      if (!error) return "unknown error";
      var body = error.body;
      if (body && typeof body === "object") {
        var detail = body.detail;
        if (detail && typeof detail === "object" && detail.message) {
          return (detail.code ? detail.code + " — " : "") + detail.message;
        }
        if (typeof detail === "string") return detail;
      }
      return error.message ? String(error.message) : String(error);
    }

    function readInputError(error) {
      if (!error) return null;
      var body = error.body;
      var detail = body && typeof body === "object" ? body.detail : null;
      if (!detail || typeof detail !== "object" || Array.isArray(detail)) return null;
      if (typeof detail.code !== "string" || !detail.code) return null;
      var params = detail.params && typeof detail.params === "object" ? detail.params : {};
      return {
        code: detail.code,
        message: typeof detail.message === "string" ? detail.message : "",
        rule: params.rule == null ? "" : String(params.rule),
        where: params.where == null ? "" : String(params.where),
      };
    }

    function textOf(value) { return value == null ? "" : String(value); }

    // readIrFact / shortDigest / importSource are module-level (the single
    // implementation shared by this legacy instance and the modal).

    function copyDigest(live, digest) {
      var nav = typeof window !== "undefined" ? window.navigator : null;
      var announce = function (ok) {
        if (!live) return;
        live.textContent = ok
          ? t("next.ir.source.copied", "已复制来源摘要")
          : t("next.ir.source.copy_failed", "复制失败：请手动选择文本。");
      };
      if (nav && nav.clipboard && typeof nav.clipboard.writeText === "function") {
        try {
          Promise.resolve(nav.clipboard.writeText(textOf(digest))).then(function () { announce(true); }, function () { announce(false); });
          return true;
        } catch (error) {
          announce(false);
          return false;
        }
      }
      // No clipboard API (older host / tests): never fake success.
      announce(false);
      return false;
    }

    /**
     * Map the parse result to a closed import `source.kind` (module-level
     * `importSource` is the single implementation).
     */
    function resetIr() {
      state.irToken += 1;
      state.irPhase = "idle";
      state.ir = null;
      state.importInfo = null;
      state.irMissing = null;
      state.irError = null;
    }

    function irKinds() {
      var client = typeof window !== "undefined" ? window.ACPClient : null;
      return client && client.chemistryPreview && Array.isArray(client.chemistryPreview.IR_KINDS)
        ? client.chemistryPreview.IR_KINDS : null;
    }

    function importApi() {
      if (irSource && typeof irSource.importIr === "function") return irSource.importIr.bind(irSource);
      var client = typeof window !== "undefined" ? window.ACPClient : null;
      if (client && client.chemistryPreview && typeof client.chemistryPreview.importIr === "function") {
        return client.chemistryPreview.importIr.bind(client.chemistryPreview);
      }
      return null;
    }

    /** Build the Chemical IR server-side for the structure that was just parsed. */
    function startImport(ui) {
      resetIr();
      var projectId = state.projectId;
      if (!projectId) {
        state.irPhase = "skipped";
        state.irMissing = { reason: "project" };
        renderIr(ui);
        setNextEnabled(ui, true);
        return Promise.resolve({ ok: false, code: "E_PROJECT" });
      }
      var source = importSource(parsed, lastInput, state.detectedFormat);
      if (!source.ok) {
        state.irPhase = "skipped";
        state.irMissing = { reason: source.reason, format: source.format };
        renderIr(ui);
        setNextEnabled(ui, true);
        return Promise.resolve({ ok: false, code: source.reason === "format" ? "E_IMPORT_FORMAT" : "E_IMPORT_INPUT" });
      }
      var run = importApi();
      if (!run) {
        state.irPhase = "failed";
        state.irError = { code: "E_CLIENT", rule: "", where: "", message: "ACPClient.chemistryPreview is not available" };
        renderIr(ui);
        setNextEnabled(ui, true);
        return Promise.resolve({ ok: false, code: "E_CLIENT" });
      }
      var token = state.irToken + 1;
      state.irToken = token;
      state.irPhase = "importing";
      renderIr(ui);
      setNextEnabled(ui, false);
      // charge / multiplicity: deliberately null (see the module header).
      var params = {
        projectId: projectId,
        source: { kind: source.kind, value: source.value, relativePath: null, charge: null, multiplicity: null },
        formatHint: null,
      };
      return Promise.resolve(run(params)).then(function (result) {
        if (disposed || token !== state.irToken) return { ok: false, code: "E_STALE" };
        if (!result || result.available !== true) {
          state.irPhase = "unavailable";
          state.irMissing = {
            reason: "unavailable",
            status: result ? result.status : null,
            route: result ? result.route : "/chemistry/import",
          };
          renderIr(ui);
          setNextEnabled(ui, true);
          return { ok: false, code: "E_UNAVAILABLE", message: "import route absent" };
        }
        var payload = result.payload || {};
        var ir = payload.ir && typeof payload.ir === "object" ? payload.ir : null;
        var kinds = irKinds();
        if (!ir || typeof ir.kind !== "string" || !ir.payload || typeof ir.payload !== "object") {
          // A 200 that carries no usable IR is 未就绪, never a guess.
          state.irPhase = "skipped";
          state.irMissing = { reason: "unknown" };
          renderIr(ui);
          setNextEnabled(ui, true);
          return { ok: false, code: "E_IMPORT_NO_IR" };
        }
        if (kinds && kinds.indexOf(ir.kind) < 0) {
          state.irPhase = "skipped";
          state.irMissing = { reason: "kind", kind: ir.kind };
          renderIr(ui);
          setNextEnabled(ui, true);
          return { ok: false, code: "E_IMPORT_KIND" };
        }
        state.ir = { kind: ir.kind, payload: ir.payload };
        state.importInfo = {
          schema: payload.schema,
          ir_digest: payload.ir_digest || "",
          revision: payload.revision == null ? null : payload.revision,
          source: payload.source && typeof payload.source === "object" ? payload.source : null,
          warnings: Array.isArray(payload.warnings) ? payload.warnings.slice() : [],
          foundation: payload.foundation && typeof payload.foundation === "object" ? payload.foundation : null,
          diagnostics_count: Array.isArray(payload.diagnostics) ? payload.diagnostics.length : 0,
        };
        state.irMissing = null;
        state.irError = null;
        state.irPhase = "ready";
        renderIr(ui);
        setNextEnabled(ui, true);
        return { ok: true, ir: state.ir, import: state.importInfo };
      }).catch(function (error) {
        if (disposed || token !== state.irToken) return { ok: false, code: "E_STALE" };
        var input = readInputError(error);
        state.irPhase = "failed";
        state.irError = input
          ? { code: input.code, rule: input.rule, where: input.where, message: input.message }
          : { code: "", rule: "", where: "", message: describeError(error) };
        state.irMissing = { reason: "rejected", code: state.irError.code || "input_invalid" };
        renderIr(ui);
        setNextEnabled(ui, true);
        return { ok: false, code: "E_IMPORT", message: state.irError.message };
      });
    }

    /** The source reference handed to every downstream chemistry panel. */
    function sourceRef(action) {
      if (!parsed) return null;
      return {
        // `kind`/`text` keep the reference readable by the existing
        // structure-render and configuration hops.
        source: "structure-import",
        kind: "inline-xyz",
        text: parsed.xyz || "",
        // `content` is what the user imported, verbatim (the panels use it only as
        // a change tag; the IR is what the server reads).
        content: lastInput,
        format: state.detectedFormat || "auto",
        filename: lastFilename,
        asset: {
          formula: parsed.formula || null,
          atom_count: parsed.atom_count == null ? null : parsed.atom_count,
        },
        // The server-built Chemical IR and its provenance. Absent when the import
        // could not run; both panels then render 未就绪 and name the reason.
        ir: state.ir || null,
        import: state.importInfo || null,
        ir_missing: state.ir ? null : state.irMissing,
        // The user's click is the explicit instruction; each panel runs ONE
        // zero-side-effect read for it and never again for the same input.
        action: action,
      };
    }

    /** Publish the reference, then let the shell focus the owning panel. */
    function handOff(action, providesTag) {
      var ref = sourceRef(action);
      if (!ref) return false;
      var s = shell();
      if (s && s.context && typeof s.context.setFocus === "function") {
        s.context.setFocus({ structureRef: ref }, "structure-import:" + action);
      }
      var target = s && s.layout && typeof s.layout.findPanelFor === "function"
        ? s.layout.findPanelFor("structureRef", providesTag)
        : null;
      if (target && s.layout && typeof s.layout.switchWorkspace === "function" && target.workspaceId) {
        s.layout.switchWorkspace(target.workspaceId, { focusTarget: target.instanceId });
      }
      // A mounted instance gets the reference immediately; one that mounts from
      // the switch above reads it from the context snapshot.
      if (target && target.instance && typeof target.instance.loadSource === "function") {
        try { target.instance.loadSource(ref); } catch (error) { /* panel is gone; context still carries it */ }
      }
      // The context write always happened; the return value says whether a panel
      // of THIS layout is there to receive it (the caller says so plainly).
      return !!target;
    }

    /* ── IR block rendering (import notes ≠ findings) ─────────────────── */

    function setNextEnabled(ui, enabled) {
      ui.diagnose.disabled = !enabled || !parsed;
      ui.preview.disabled = !enabled || !parsed;
    }

    function warningsOf(info) {
      return info && Array.isArray(info.warnings) ? info.warnings : [];
    }

    function perceptionWarning(info) {
      var found = null;
      warningsOf(info).forEach(function (code) {
        var text = textOf(code);
        if (!found && (text.indexOf("bond_perception_skipped") === 0 || text.indexOf("bond_perception_dropped") === 0)) {
          found = text;
        }
      });
      return found;
    }

    function fill(template, key, value) {
      return template.split("{" + key + "}").join(value);
    }

    function renderIr(ui) {
      var box = ui.ir;
      if (!box) return;
      box.replaceChildren();
      box.setAttribute("data-import-ir", state.irPhase);
      if (state.irPhase === "idle") { box.hidden = true; return; }
      box.hidden = false;
      box.appendChild(el("h3", "acp-import-ir-title", t("next.ir.title", "导入结果（服务端生成）")));

      if (state.irPhase === "importing") {
        box.appendChild(el("p", "acp-import-ir-state", t("next.ir.state.importing", "正在由服务端生成 Chemical IR…")));
        return;
      }

      if (state.irPhase === "unavailable") {
        var missing = state.irMissing || {};
        box.appendChild(el("p", "acp-import-ir-state",
          fill(t("next.ir.blocked.unavailable", "导入接口不可用：HTTP {status}。服务端需要部署 /api/v2/chemistry/import。"),
            "status", String(missing.status == null ? "?" : missing.status))));
        return;
      }

      if (state.irPhase === "failed") {
        var error = state.irError || {};
        box.appendChild(el("p", "acp-import-ir-state is-error",
          fill(t("next.ir.error.title", "导入失败：{code}"), "code", error.code || "input_invalid")));
        if (error.rule || error.where) {
          box.appendChild(el("p", "acp-import-ir-detail",
            fill(fill(t("next.ir.error.where", "规则：{rule} · 位置：{where}"), "rule", error.rule || t("next.ir.missing", "未提供")),
              "where", error.where || t("next.ir.missing", "未提供"))));
        }
        if (error.message) box.appendChild(el("p", "acp-import-ir-detail", error.message));
        return;
      }

      if (state.irPhase === "skipped") {
        var reason = state.irMissing || {};
        var line;
        if (reason.reason === "project") line = t("next.ir.blocked.project", "未选择项目：导入需要 project_id，请先在顶栏选择项目。");
        else if (reason.reason === "format") {
          line = fill(t("next.ir.blocked.format", "文档类型 {format} 还没有导入路径（当前支持 molfile / xyz / smiles）。"),
            "format", reason.format || "unknown");
        } else if (reason.reason === "input") line = t("next.ir.blocked.input", "没有可用于导入的原文。");
        else if (reason.reason === "kind") {
          line = fill(t("next.ir.blocked.kind", "服务端返回的 IR 类型 {kind} 不在 molecular / reaction / research 之内。"),
            "kind", reason.kind || "unknown");
        } else line = t("next.ir.blocked.unknown", "导入没有完成，原因未记录。");
        box.appendChild(el("p", "acp-import-ir-state", line));
        return;
      }

      // ready: facts, then foundation/bonds, then import notes, then the receipt.
      var info = state.importInfo || {};
      var facts = doc.createElement("dl");
      facts.className = "acp-import-ir-facts";
      function fact(labelKey, fallbackLabel, value, extra) {
        var row = doc.createElement("div");
        row.className = "acp-import-ir-row";
        row.appendChild(el("dt", "", t(labelKey, fallbackLabel)));
        row.appendChild(el("dd", "", value ? String(value) : t("next.ir.missing", "未提供")));
        if (extra) row.setAttribute("data-import-fact-extra", extra);
        return row;
      }
      facts.appendChild(fact("next.ir.digest", "IR 摘要", info.ir_digest));
      facts.appendChild(fact("next.ir.source_kind", "导入类型", info.source && info.source.kind));
      facts.appendChild(fact("next.ir.facts.revision", "修订", info.revision));
      // Charge / multiplicity come from the IR the SERVER built (its provider reads
      // `M  CHG` out of a molfile, for instance). The parse response's 0/1 are
      // dataclass defaults and are never displayed: a real value must be shown, an
      // unknown must be shown AS unknown, and neither may be invented here.
      var payload = state.ir && state.ir.payload ? state.ir.payload : {};
      [["charge", "next.ir.facts.charge", "电荷"], ["multiplicity", "next.ir.facts.multiplicity", "多重度"]]
        .forEach(function (spec) {
          var value = readIrFact(payload[spec[0]]);
          var row = fact(spec[1], spec[2], value.text);
          row.setAttribute("data-import-ir-value", spec[0]);
          row.setAttribute("data-import-ir-value-state", value.state);
          row.appendChild(el("span", "acp-import-ir-provenance", t("next.ir.provenance.server_ir", "来源：服务端 IR")));
          facts.appendChild(row);
        });
      box.appendChild(facts);

      var foundation = info.foundation || null;
      var perception = perceptionWarning(info);
      if (foundation && foundation.available === false) {
        box.appendChild(el("p", "acp-import-ir-warn",
          fill(t("next.ir.bonds.foundation_unavailable", "键感知不可用（{reason}）：bonds 为空只表示“未感知到键”，不代表该物种没有键。"),
            "reason", foundation.reason || t("next.ir.missing", "未提供"))));
      } else if (perception) {
        box.appendChild(el("p", "acp-import-ir-warn",
          fill(t("next.ir.bonds.unperceived_body", "本次导入没有做键感知（{code}）：bonds 为空只表示“未感知到键”，不代表该物种没有键。"),
            "code", perception)));
      } else if (foundation && foundation.available === true) {
        box.appendChild(el("p", "acp-import-ir-ok", t("next.ir.bonds.perceived", "键感知已运行")));
      }

      var warnings = warningsOf(info);
      if (warnings.length) {
        box.appendChild(el("p", "acp-import-ir-notes-title", t("next.ir.warnings.title", "导入提示")));
        var list = el("ul", "acp-import-ir-notes");
        warnings.forEach(function (code) {
          var item = el("li", "", String(code));
          item.setAttribute("data-import-warning", String(code));
          list.appendChild(item);
        });
        box.appendChild(list);
      }
      if (info.diagnostics_count) {
        box.appendChild(el("p", "acp-import-ir-notes-hint",
          fill(t("next.ir.diagnostics.count", "导入时诊断 {count} 条，明细见化学诊断"), "count", String(info.diagnostics_count))));
      }

      // Source receipt (§13.16.5: the import must be traceable to its source).
      // It closes the block: the short digest is always visible, the full value
      // stays behind <details>, and a copy control feeds its own live region.
      var source = info.source && typeof info.source === "object" ? info.source : null;
      var digestText = source && typeof source.digest === "string" ? source.digest : "";
      if (digestText) {
        var receipt = el("details", "acp-import-ir-source");
        receipt.setAttribute("data-import-source-digest", "true");
        receipt.appendChild(el("summary", "", t("next.ir.source.title", "来源摘要（点击展开完整摘要）")));
        var shortRow = el("p", "acp-import-ir-detail",
          t("next.ir.source.short", "来源摘要") + "：" + shortDigest(digestText));
        shortRow.setAttribute("data-import-source-short", shortDigest(digestText));
        receipt.appendChild(shortRow);
        var code = el("code", "acp-import-ir-digest", digestText);
        code.setAttribute("data-import-source-full", digestText);
        receipt.appendChild(code);
        var copyStatus = el("p", "acp-import-ir-copy-status", "");
        copyStatus.setAttribute("role", "status");
        copyStatus.setAttribute("aria-live", "polite");
        var copy = el("button", "acp-import-ir-copy", t("next.ir.source.copy", "复制完整摘要"));
        copy.type = "button";
        copy.setAttribute("data-import-action", "copy-digest");
        copy.addEventListener("click", function () { copyDigest(copyStatus, digestText); });
        receipt.appendChild(copy);
        receipt.appendChild(copyStatus);
        box.appendChild(receipt);
      }
    }

    function mount(host) {
      var page = el("div", "acp-import-page");
      var notice = el("div", "acp-import-notice"); notice.textContent = "可导入 SMILES、XYZ、SDF、MOL、GJF 与 ORCA 输入。分子绘制、ChemDraw 与截图识别暂不可用。"; page.appendChild(notice);
      var work = el("div", "acp-import-work");
      var tools = el("aside", "acp-import-tools"); tools.setAttribute("aria-label", "绘制工具可用性");
      [["↖", "选择"], ["╱", "单键 / 双键"], ["⬡", "环与元素"], ["▲", "立体化学"]].forEach(function (spec) { var b = el("button", "", spec[0]); b.type = "button"; b.disabled = true; b.title = spec[1] + "：绘图器暂不可用"; b.setAttribute("aria-label", b.title); tools.appendChild(b); }); work.appendChild(tools);
      var paper = el("div", "acp-import-paper"); var title = el("h2", "", "导入结构"); var hint = el("p", "", "粘贴结构文本或选择文件；服务端解析成功后可做化学诊断、查看科学计划预览，或进入三维结构与任务配置。");
      var label = el("label", "", "结构内容"); var textarea = doc.createElement("textarea"); textarea.id = "acp-structure-import-text"; textarea.setAttribute("aria-label", "结构内容"); textarea.placeholder = "例如：CCO，或粘贴 XYZ 坐标…"; label.appendChild(textarea);
      var file = doc.createElement("input"); file.type = "file"; file.setAttribute("aria-label", "选择结构文件"); file.accept = ".xyz,.sdf,.mol,.gjf,.com,.inp,.txt";
      var actions = el("div", "acp-import-actions"); var parse = el("button", "acp-btn acp-btn--primary", "解析结构"); parse.type = "button"; var view = el("button", "acp-btn", "进入三维结构"); view.type = "button"; view.disabled = true; var configure = el("button", "acp-btn", "为此结构配置任务"); configure.type = "button"; configure.disabled = true; actions.appendChild(parse); actions.appendChild(view); actions.appendChild(configure);
      var status = el("p", "acp-import-status", "尚未导入结构"); status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
      var imports = el("div", "acp-quick-import"), choose = el("button", "", "导入结构文件"), smiles = el("button", "", "SMILES 输入");
      choose.type = smiles.type = "button"; file.hidden = true;
      choose.addEventListener("click", function() { file.click(); }); smiles.addEventListener("click", function() { textarea.focus(); });
      imports.appendChild(choose); imports.appendChild(smiles); imports.appendChild(file);
      paper.appendChild(imports); paper.appendChild(title); paper.appendChild(hint); paper.appendChild(label); paper.appendChild(actions);

      // ── server-built Chemical IR (import notes, never findings) ──
      var irBox = el("section", "acp-import-ir");
      irBox.setAttribute("aria-label", t("next.ir.title", "导入结果（服务端生成）"));
      irBox.hidden = true;


      // ── ACP3 next actions (only after a successful parse) ──
      var next = el("section", "acp-import-next");
      next.setAttribute("aria-label", "化学诊断与计划预览");
      next.hidden = true;
      var nextTitle = el("h3", "", t("next.import.next_title", "下一步：化学诊断与计划预览"));
      var nextHint = el("p", "acp-import-next-hint", t("next.import.next_hint", "两者都是只读预览：不会创建任务、不提交计算。预览请求需要 Chemical IR；导入结果还没有 IR 时，面板会说明缺什么，不会自行补造。"));
      var nextActions = el("div", "acp-import-next-actions");
      var diagnose = el("button", "acp-btn", t("next.import.action.diagnostics", "用该结构做化学诊断")); diagnose.type = "button";
      diagnose.setAttribute("data-import-next", "diagnostics");
      diagnose.disabled = true;
      var preview = el("button", "acp-btn", t("next.import.action.preview", "生成科学计划预览")); preview.type = "button";
      preview.setAttribute("data-import-next", "plan-preview");
      preview.disabled = true;
      nextActions.appendChild(diagnose); nextActions.appendChild(preview);
      next.appendChild(nextTitle); next.appendChild(nextHint); next.appendChild(nextActions);
      var nextStatus = el("p", "acp-import-next-status", "");
      nextStatus.setAttribute("role", "status"); nextStatus.setAttribute("aria-live", "polite");
      next.appendChild(nextStatus);


      var properties = el("aside", "acp-import-properties"); properties.appendChild(el("h3", "", "结构属性与诊断"));
      properties.appendChild(status); properties.appendChild(irBox); properties.appendChild(next);
      work.appendChild(paper); work.appendChild(properties); page.appendChild(work); host.appendChild(page);

      var ui = { ir: irBox, diagnose: diagnose, preview: preview, nextStatus: nextStatus };

      // The parse's `charge`/`multiplicity` are dataclass defaults (0/1), so the
      // status line reports only what the document itself states: formula + atoms.
      function setReady(asset) { parsed = asset; view.disabled = !(asset && asset.xyz); configure.disabled = !(asset && asset.xyz); next.hidden = !(asset && asset.xyz); var bits = []; if (asset.formula) bits.push(asset.formula); if (asset.atom_count != null) bits.push(asset.atom_count + " 个原子"); status.textContent = "解析成功" + (bits.length ? " · " + bits.join(" · ") : ""); }
      function run() {
        var content = textarea.value.trim(); if (!content) { status.textContent = "请先粘贴结构文本或选择文件。"; textarea.focus(); return; }
        var gen = ++generation; parsed = null; view.disabled = configure.disabled = true; parse.disabled = true; parse.textContent = "解析中…"; status.textContent = "正在由服务端解析结构…";
        // A new input invalidates the previous next-action target immediately.
        next.hidden = true; diagnose.disabled = true; preview.disabled = true; nextStatus.textContent = "";
        resetIr(); renderIr(ui);
        lastInput = content;
        state.detectedFormat = "";
        request("/structures/parse", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: content, format: "auto", filename: lastFilename }), timeoutMs: 0 }).then(function (body) {
          if (disposed || gen !== generation) return;
          if (!body || body.ok === false || !Array.isArray(body.structures) || !body.structures.length || !body.structures[0].xyz) throw new Error(body && body.errors && body.errors[0] || "未解析到可显示的三维结构");
          state.detectedFormat = typeof body.detected_format === "string" ? body.detected_format : "";
          setReady(body.structures[0]);
          // The IR is built server-side for exactly this parsed document.
          startImport(ui);
        }).catch(function (e) { if (!disposed && gen === generation) status.textContent = "结构解析失败：" + ((e && e.message) || String(e)); }).then(function () { if (!disposed && gen === generation) { parse.disabled = false; parse.textContent = "解析结构"; } });
      }
      function open(asset, config) { if (!parsed || !parsed.xyz) return; var payload = { kind: "inline-xyz", text: parsed.xyz, frameIndex: 0, source: "structure-import" }; if (config) { deps.commands.openConfiguration(payload); } else { deps.commands.openStructure(payload); } }
      parse.addEventListener("click", run); view.addEventListener("click", function () { open(parsed, false); }); configure.addEventListener("click", function () { open(parsed, true); });
      diagnose.addEventListener("click", function () {
        if (!parsed) return;
        var moved = handOff("diagnose", "chemistry.diagnostics");
        nextStatus.textContent = moved
          ? t("next.import.moved.diagnostics", "已把该结构交给化学诊断面板（只读检查，未提交任何任务）。")
          : t("next.import.no_panel.diagnostics", "当前布局没有化学诊断面板：可在「配置布局」中把 chemistry-diagnostics 放到任一位置。");
      });
      preview.addEventListener("click", function () {
        if (!parsed) return;
        var moved = handOff("preview", "chemistry.plan");
        nextStatus.textContent = moved
          ? t("next.import.moved.preview", "已把该结构交给计划预览面板（只读预览，未提交任何任务）。")
          : t("next.import.no_panel.preview", "当前布局没有计划预览面板：可在「配置布局」中把 plan-preview 放到任一位置。");
      });
      function readFile(f) { if (!f) return; if (f.size > 20 * 1024 * 1024) { status.textContent = "文件超过 20 MiB，请选择更小的结构文件。"; return; } lastFilename = f.name || ""; f.text().then(function(text) { if (!disposed) { textarea.value = text; run(); } }).catch(function(e) { status.textContent = "文件读取失败：" + e.message; }); }
      file.addEventListener("change", function() { readFile(file.files && file.files[0]); file.value = ""; });
      paper.addEventListener("dragover", function(e) { e.preventDefault(); });
      paper.addEventListener("drop", function(e) { e.preventDefault(); readFile(e.dataTransfer.files[0]); });
    }

    function updateContext(snapshot) {
      if (disposed) return;
      state.projectId = snapshot && snapshot.projectId ? String(snapshot.projectId) : "";
    }

    return {
      mount: mount,
      updateContext: updateContext,
      // test seams: the closed-source mapping, the IR phase, the live state, and
      // the two pure readers behind the receipt (integer-or-unknown, short digest)
      _importSource: importSource,
      _readIrFact: readIrFact,
      _shortDigest: shortDigest,
      _state: state,
      dispose: function () { disposed = true; generation += 1; resetIr(); },
    };
  }
  /* ══════════════════════════════════════════════════════════════════════
   * ACP3 A-PR7 / UI-05b (P2) — the structure-import MODAL.
   *
   * The full-page import panel above stays as the legacy/compat instance (the
   * shell registry still resolves it and the hand-off tests exercise it), but
   * the APPLICATION no longer routes imports through a page-sized textarea.
   * Every import source lives in one modal:
   *
   *   文件 / 粘贴文本 / 任务 / RPH-P
   *
   * Rules (design plan §三, contract §4):
   *   - drag & drop exists ONLY inside the modal's small drop zone; the page
   *     never receives a drop;
   *   - a source is parsed into a PREVIEW first (server `/structures/parse`);
   *     nothing replaces the current molecule until 「导入并预览」 is pressed;
   *   - closing (X / Esc / 取消 / backdrop) keeps the current object and the
   *     draft: the modal never writes to the canvas itself, it hands a candidate
   *     to `onConfirm` and the caller decides;
   *   - no request is made on open, and no request is made on close;
   *   - an XYZ preview explicitly says 「二维拓扑未感知」 (coordinates do not
   *     imply bonds);
   *   - a source that is not connected (RPH-P snapshot adapter) is shown as
   *     NOT CONNECTED, never as a fake list.
   * ══════════════════════════════════════════════════════════════════════ */

  var MODAL_ID = "acp-import-modal";

  var MODAL_ZH = {
    "next.import.modal.title": "导入结构",
    "next.import.modal.lead": "文件、粘贴文本、任务或 RPH-P 结果都在这个窗口里。先预览，确认后才替换当前结构；关闭不会改动当前对象与草稿。",
    "next.import.modal.source.file": "文件",
    "next.import.modal.source.text": "粘贴文本",
    "next.import.modal.source.task": "任务",
    "next.import.modal.source.rphp": "RPH-P",
    "next.import.modal.file.hint": "把结构文件拖到这个小区域，或选择文件（XYZ / MOL / SDF / SMILES / GJF / ORCA 输入）。整页不接受拖放。",
    "next.import.modal.file.choose": "选择结构文件",
    "next.import.modal.file.none": "尚未选择文件",
    "next.import.modal.file.too_large": "文件超过 20 MiB，请选择更小的结构文件。",
    "next.import.modal.text.hint": "粘贴 SMILES、MOL/SDF 或 XYZ 文本。",
    "next.import.modal.text.placeholder": "例如：CCO，或粘贴 MOL / XYZ 文本…",
    "next.import.modal.task.hint": "从已有任务文件导入：填写任务 ID 与任务内相对路径。",
    "next.import.modal.task.job": "任务 ID",
    "next.import.modal.task.path": "文件路径",
    "next.import.modal.task.load": "读取任务文件",
    "next.import.modal.task.loading": "正在读取任务文件…",
    "next.import.modal.task.failed": "读取任务文件失败：{message}",
    "next.import.modal.rphp.hint": "扫描 RPH 快照、批次目录或机理图，自动登记为独立 ACP 项目。",
    "next.import.modal.rphp.open": "浏览并登记 RPH 结果…",
    "next.import.modal.preview.choose": "先选择一个来源，再预览。",
    "next.import.modal.preview.loading": "正在由服务端解析结构（预览，不替换当前结构）…",
    "next.import.modal.preview.ready": "预览：{format} · {formula} · {atoms} 个原子",
    "next.import.modal.preview.unknown": "预览：{format}（服务端未返回公式 / 原子数）",
    "next.import.modal.preview.xyz": "二维拓扑未感知：XYZ 只有原子坐标，服务端键感知完成前不显示二维结构。",
    "next.import.modal.preview.failed": "预览失败：{message}",
    "next.import.modal.preview.unavailable": "解析接口不可用：{message}",
    "next.import.modal.action.preview": "预览",
    "next.import.modal.action.confirm": "导入并预览",
    "next.import.modal.action.cancel": "取消",
    "next.import.modal.action.close": "关闭",
    "next.import.modal.confirmed": "已导入并预览：{name}。",
    "next.import.modal.no_preview": "还没有可确认的预览：先选择来源并预览。",
    "next.import.modal.no_content": "没有可导入的内容：先选择文件或粘贴文本。"
  };

  function createImportModal(options) {
    options = options || {};
    var disposed = false;
    var doc = (window.ACPShell && window.ACPShell.env && ACPShell.env.doc)
      ? ACPShell.env.doc() : window.document;
    var bodyHost = options.host || (doc && doc.body) || null;
    var request = typeof options.request === "function" ? options.request : function (path, opts) {
      var base = window.ACPShell && window.ACPShell.env ? ACPShell.env.apiBase() : "/api/v1";
      return window.ACPClient.transport.request(base + path, opts);
    };
    var state = {
      source: "file",           // file | text | task | rphp
      phase: "idle",            // idle | previewing | ready | failed
      filename: "",
      content: "",
      candidate: null,          // {content, filename, source}
      preview: null,            // {format, formula, atom_count, xyz}
      error: null,
      token: 0,
      rphpConnected: false
    };
    var ui = {};
    var previousFocus = options.triggerEl || null;
    var onKeyDown = null;

    function t(key, vars) {
      var shell = window.ACPShell && window.ACPShell.i18n;
      var value = null;
      if (shell && typeof shell.t === "function") {
        var found = shell.t(key);
        if (found && found !== key) value = found;
      }
      if (value == null && Object.prototype.hasOwnProperty.call(MODAL_ZH, key)) value = MODAL_ZH[key];
      if (value == null) value = key;
      return fill(value, vars);
    }

    function fill(template, vars) {
      var out = String(template == null ? "" : template);
      if (!vars) return out;
      Object.keys(vars).forEach(function (name) {
        out = out.split("{" + name + "}").join(String(vars[name]));
      });
      return out;
    }

    function el(tag, cls, text) {
      var node = doc.createElement(tag);
      if (cls) node.className = cls;
      if (text != null) node.textContent = text;
      return node;
    }

    function setStatus(text, isError) {
      if (!ui.status) return;
      ui.status.textContent = text || "";
      ui.status.hidden = !text;
      ui.status.className = "acp-import-modal-status" + (isError ? " is-error" : "");
    }

    function candidateFromText(text, filename, source) {
      var value = String(text == null ? "" : text);
      return { content: value, filename: filename || "", source: source || state.source };
    }

    function refreshButtons() {
      if (ui.previewBtn) ui.previewBtn.disabled = !state.candidate;
      if (ui.confirmBtn) ui.confirmBtn.disabled = state.phase !== "ready" || !state.preview;
    }

    function showSource(source) {
      state.source = source;
      ["file", "text", "task", "rphp"].forEach(function (id) {
        if (ui.panes && ui.panes[id]) ui.panes[id].hidden = id !== source;
      });
      if (ui.tabs) {
        ui.tabs.forEach(function (tab) {
          tab.setAttribute("aria-selected", tab.getAttribute("data-acp-import-source") === source ? "true" : "false");
          tab.className = "acp-import-modal-tab" + (tab.getAttribute("data-acp-import-source") === source ? " is-active" : "");
        });
      }
      setStatus("");
      refreshButtons();
    }

    function setCandidate(candidate) {
      state.candidate = candidate;
      state.content = candidate ? candidate.content : "";
      state.filename = candidate ? candidate.filename : "";
      state.phase = "idle";
      state.preview = null;
      state.error = null;
      if (ui.previewBox) ui.previewBox.hidden = true;
      refreshButtons();
    }

    function noteFile(file) {
      if (!file) return;
      if (file.size > 20 * 1024 * 1024) {
        setStatus(t("next.import.modal.file.too_large"), true);
        return;
      }
      var name = file.name || "";
      state.filename = name;
      if (ui.fileName) ui.fileName.textContent = name || t("next.import.modal.file.none");
      var reader = file.text ? file.text() : null;
      if (!reader || typeof reader.then !== "function") {
        // No File.text in this host: keep the name, ask the user to paste text.
        setStatus(t("next.import.modal.no_content"), true);
        return;
      }
      Promise.resolve(reader).then(function (text) {
        if (disposed) return;
        setCandidate(candidateFromText(text, name, "file"));
        setStatus(t("next.import.modal.preview.choose"), false);
      }, function (error) {
        if (disposed) return;
        setStatus(String(error && error.message || error), true);
      });
    }

    function preview() {
      if (!state.candidate) {
        setStatus(t("next.import.modal.no_content"), true);
        return Promise.resolve({ ok: false, code: "E_NO_CONTENT" });
      }
      if (!String(state.candidate.content || "").trim()) {
        setStatus(t("next.import.modal.no_content"), true);
        return Promise.resolve({ ok: false, code: "E_NO_CONTENT" });
      }
      var token = state.token + 1;
      state.token = token;
      state.phase = "previewing";
      state.error = null;
      refreshButtons();
      setStatus(t("next.import.modal.preview.loading"), false);
      var payload = {
        content: state.candidate.content,
        format: "auto",
        filename: state.candidate.filename || ""
      };
      return Promise.resolve(request("/structures/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        timeoutMs: 0
      })).then(function (body) {
        if (disposed || token !== state.token) return { ok: false, code: "E_STALE" };
        var asset = body && Array.isArray(body.structures) && body.structures.length ? body.structures[0] : null;
        if (!asset || !asset.xyz) {
          var message = firstModalError(body) || "服务端未返回可预览结构";
          state.phase = "failed";
          state.error = { code: "E_PARSE", message: message };
          setStatus(t("next.import.modal.preview.failed", { message: message }), true);
          refreshButtons();
          return { ok: false, code: "E_PARSE", message: message };
        }
        state.phase = "ready";
        state.preview = {
          format: typeof body.detected_format === "string" ? body.detected_format : "",
          formula: asset.formula || null,
          atom_count: asset.atom_count == null ? null : asset.atom_count,
          xyz: asset.xyz || "",
          molfile: asset.molfile || null
        };
        renderPreview();
        refreshButtons();
        return { ok: true, preview: state.preview };
      }).catch(function (error) {
        if (disposed || token !== state.token) return { ok: false, code: "E_STALE" };
        var message = error && error.message ? String(error.message) : String(error);
        state.phase = "failed";
        state.error = { code: "E_REQUEST", message: message };
        setStatus(t("next.import.modal.preview.unavailable", { message: message }), true);
        refreshButtons();
        return { ok: false, code: "E_REQUEST", message: message };
      });
    }

    function firstModalError(body) {
      if (body && Array.isArray(body.errors) && body.errors.length) {
        var first = body.errors[0];
        return typeof first === "string" ? first : (first && first.message ? String(first.message) : "");
      }
      return "";
    }

    function renderPreview() {
      if (!ui.previewBox) return;
      ui.previewBox.hidden = false;
      ui.previewBox.replaceChildren ? ui.previewBox.replaceChildren() : (ui.previewBox.textContent = "");
      var preview = state.preview || {};
      var format = preview.format || "unknown";
      var title = preview.formula || preview.atom_count != null
        ? t("next.import.modal.preview.ready", {
          format: format,
          formula: preview.formula || t("next.editor.props.missing", "未提供"),
          atoms: preview.atom_count == null ? "?" : preview.atom_count
        })
        : t("next.import.modal.preview.unknown", { format: format });
      var head = el("p", "acp-import-modal-preview-title", title);
      head.setAttribute("data-acp-import-preview", "ready");
      ui.previewBox.appendChild(head);
      if (String(format).toLowerCase() === "xyz") {
        var warn = el("p", "acp-import-modal-preview-warn", t("next.import.modal.preview.xyz"));
        warn.setAttribute("data-acp-import-topology", "not-perceived");
        ui.previewBox.appendChild(warn);
      }
    }

    function confirm() {
      if (state.phase !== "ready" || !state.preview) {
        setStatus(t("next.import.modal.no_preview"), true);
        return { ok: false, code: "E_NO_PREVIEW" };
      }
      var candidate = state.candidate || {};
      var ref = {
        source: "structure-import-modal",
        content: candidate.content || "",
        filename: candidate.filename || "",
        format: state.preview.format || "auto",
        detection: state.preview.format || "auto",
        asset: {
          formula: state.preview.formula,
          atom_count: state.preview.atom_count,
          xyz: state.preview.xyz,
          molfile: state.preview.molfile
        }
      };
      setStatus(t("next.import.modal.confirmed", {
        name: candidate.filename || (state.preview.format || "document")
      }), false);
      if (typeof options.onConfirm === "function") {
        try { options.onConfirm(ref); } catch (error) { /* consumer gone */ }
      }
      close("confirmed");
      return { ok: true, ref: ref };
    }

    function close(reason) {
      if (disposed) return;
      disposed = true;
      state.token += 1;
      if (onKeyDown && doc && typeof doc.removeEventListener === "function") {
        try { doc.removeEventListener("keydown", onKeyDown); } catch (error) { /* doc gone */ }
      }
      onKeyDown = null;
      if (ui.overlay && ui.overlay.parentNode && ui.overlay.parentNode.removeChild) {
        try { ui.overlay.parentNode.removeChild(ui.overlay); } catch (error) { /* host gone */ }
      }
      if (previousFocus && typeof previousFocus.focus === "function") {
        try { previousFocus.focus(); } catch (error) { /* focus target gone */ }
      }
      if (typeof options.onClose === "function") {
        try { options.onClose({ reason: reason || "cancel" }); } catch (error) { /* consumer gone */ }
      }
    }

    function trapFocus(event) {
      if (!event || event.key !== "Tab" || !ui.overlay) return;
      var focusables = [];
      (function walk(node) {
        (node.children || []).forEach(function (child) {
          if (child.disabled) return;
          if (child.tagName === "BUTTON" || child.tagName === "INPUT" || child.tagName === "TEXTAREA" || child.tagName === "SELECT") {
            focusables.push(child);
          }
          walk(child);
        });
      })(ui.overlay);
      if (!focusables.length) return;
      var first = focusables[0];
      var last = focusables[focusables.length - 1];
      if (event.shiftKey && event.target === first) {
        if (event.preventDefault) event.preventDefault();
        if (typeof last.focus === "function") last.focus();
      } else if (!event.shiftKey && event.target === last) {
        if (event.preventDefault) event.preventDefault();
        if (typeof first.focus === "function") first.focus();
      }
    }

    function build() {
      var overlay = el("div", "acp-import-modal-overlay", null);
      overlay.setAttribute("data-acp-import-modal", "true");
      overlay.setAttribute("role", "presentation");
      var dialog = el("section", "acp-import-modal", null);
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.setAttribute("aria-labelledby", "acp-import-modal-title");
      dialog.setAttribute("data-acp-import-modal-dialog", "true");

      var head = el("header", "acp-import-modal-head", null);
      var title = el("h2", "acp-import-modal-title", t("next.import.modal.title"));
      title.setAttribute("id", "acp-import-modal-title");
      head.appendChild(title);
      head.appendChild(el("p", "acp-import-modal-lead", t("next.import.modal.lead")));
      var closeBtn = el("button", "acp-import-modal-close", "×");
      closeBtn.type = "button";
      closeBtn.setAttribute("aria-label", t("next.import.modal.action.close"));
      closeBtn.setAttribute("data-acp-import-action", "close");
      closeBtn.addEventListener("click", function () { close("close"); });
      head.appendChild(closeBtn);
      dialog.appendChild(head);

      var tabs = el("div", "acp-import-modal-tabs", null);
      tabs.setAttribute("role", "tablist");
      var tabNodes = [];
      [["file", "next.import.modal.source.file"], ["text", "next.import.modal.source.text"],
        ["task", "next.import.modal.source.task"], ["rphp", "next.import.modal.source.rphp"]]
        .forEach(function (spec) {
          var tab = el("button", "acp-import-modal-tab", t(spec[1]));
          tab.type = "button";
          tab.setAttribute("role", "tab");
          tab.setAttribute("data-acp-import-source", spec[0]);
          tab.setAttribute("aria-selected", spec[0] === state.source ? "true" : "false");
          tab.addEventListener("click", function () { showSource(spec[0]); });
          tabs.appendChild(tab);
          tabNodes.push(tab);
        });
      dialog.appendChild(tabs);

      var panes = {};
      // 文件
      var filePane = el("div", "acp-import-modal-pane", null);
      filePane.setAttribute("data-acp-import-pane", "file");
      var drop = el("div", "acp-import-modal-drop", t("next.import.modal.file.hint"));
      drop.setAttribute("role", "button");
      drop.setAttribute("tabindex", "0");
      drop.setAttribute("data-acp-import-drop", "true");
      var pick = doc.createElement("input");
      pick.type = "file";
      pick.accept = ".xyz,.sdf,.mol,.smi,.smiles,.gjf,.com,.inp,.txt";
      pick.hidden = true;
      pick.setAttribute("aria-label", t("next.import.modal.file.choose"));
      var choose = el("button", "acp-import-modal-action", t("next.import.modal.file.choose"));
      choose.type = "button";
      choose.setAttribute("data-acp-import-action", "choose-file");
      choose.addEventListener("click", function () { if (typeof pick.click === "function") pick.click(); });
      var fileName = el("p", "acp-import-modal-file", t("next.import.modal.file.none"));
      fileName.setAttribute("data-acp-import-filename", "true");
      drop.addEventListener("click", function () { if (typeof pick.click === "function") pick.click(); });
      drop.addEventListener("dragover", function (event) { if (event && event.preventDefault) event.preventDefault(); drop.classList.add("is-dragging"); });
      drop.addEventListener("dragleave", function () { drop.classList.remove("is-dragging"); });
      drop.addEventListener("drop", function (event) {
        if (event && event.preventDefault) event.preventDefault();
        drop.classList.remove("is-dragging");
        var files = event && event.dataTransfer ? event.dataTransfer.files : null;
        if (files && files.length) noteFile(files[0]);
      });
      pick.addEventListener("change", function () {
        var files = pick.files || [];
        if (files.length) noteFile(files[0]);
        pick.value = "";
      });
      filePane.appendChild(drop);
      filePane.appendChild(choose);
      filePane.appendChild(pick);
      filePane.appendChild(fileName);
      panes.file = filePane;

      // 粘贴文本
      var textPane = el("div", "acp-import-modal-pane", null);
      textPane.setAttribute("data-acp-import-pane", "text");
      textPane.hidden = true;
      textPane.appendChild(el("p", "acp-import-modal-hint", t("next.import.modal.text.hint")));
      var textArea = doc.createElement("textarea");
      textArea.className = "acp-import-modal-text";
      textArea.setAttribute("data-acp-import-text", "true");
      textArea.setAttribute("aria-label", t("next.import.modal.source.text"));
      textArea.setAttribute("placeholder", t("next.import.modal.text.placeholder"));
      textArea.setAttribute("spellcheck", "false");
      textArea.addEventListener("input", function () {
        setCandidate(candidateFromText(textArea.value == null ? "" : textArea.value, "", "text"));
      });
      textPane.appendChild(textArea);
      panes.text = textPane;

      // 任务
      var taskPane = el("div", "acp-import-modal-pane", null);
      taskPane.setAttribute("data-acp-import-pane", "task");
      taskPane.hidden = true;
      taskPane.appendChild(el("p", "acp-import-modal-hint", t("next.import.modal.task.hint")));
      var jobLabel = el("label", "acp-import-modal-field", t("next.import.modal.task.job"));
      var jobInput = doc.createElement("input");
      jobInput.setAttribute("data-acp-import-task-job", "true");
      jobInput.setAttribute("aria-label", t("next.import.modal.task.job"));
      jobLabel.appendChild(jobInput);
      var pathLabel = el("label", "acp-import-modal-field", t("next.import.modal.task.path"));
      var pathInput = doc.createElement("input");
      pathInput.setAttribute("data-acp-import-task-path", "true");
      pathInput.setAttribute("aria-label", t("next.import.modal.task.path"));
      pathLabel.appendChild(pathInput);
      var taskLoad = el("button", "acp-import-modal-action", t("next.import.modal.task.load"));
      taskLoad.type = "button";
      taskLoad.setAttribute("data-acp-import-action", "load-task");
      taskLoad.addEventListener("click", function () { loadTaskFile(jobInput, pathInput); });
      taskPane.appendChild(jobLabel);
      taskPane.appendChild(pathLabel);
      taskPane.appendChild(taskLoad);
      panes.task = taskPane;

      // RPH-P
      var rphpPane = el("div", "acp-import-modal-pane", null);
      rphpPane.setAttribute("data-acp-import-pane", "rphp");
      rphpPane.hidden = true;
      rphpPane.appendChild(el("p", "acp-import-modal-hint", t("next.import.modal.rphp.hint")));
      var openRphBtn = el("button", "acp-import-modal-action acp-import-modal-action--primary", t("next.import.modal.rphp.open"));
      openRphBtn.type = "button";
      openRphBtn.setAttribute("data-acp-import-action", "open-rph");
      openRphBtn.addEventListener("click", function () {
        close("rph");
        var rph = typeof window !== "undefined" ? window.ACPRphPSnapshotSource : null;
        if (rph && typeof rph.openPicker === "function") rph.openPicker();
      });
      rphpPane.appendChild(openRphBtn);
      panes.rphp = rphpPane;

      dialog.appendChild(filePane);
      dialog.appendChild(textPane);
      dialog.appendChild(taskPane);
      dialog.appendChild(rphpPane);

      var previewBox = el("section", "acp-import-modal-preview", null);
      previewBox.setAttribute("data-acp-import-preview-box", "true");
      previewBox.hidden = true;
      dialog.appendChild(previewBox);

      var status = el("p", "acp-import-modal-status", "");
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      status.hidden = true;
      dialog.appendChild(status);

      var footer = el("footer", "acp-import-modal-actions", null);
      var cancel = el("button", "acp-import-modal-action", t("next.import.modal.action.cancel"));
      cancel.type = "button";
      cancel.setAttribute("data-acp-import-action", "cancel");
      cancel.addEventListener("click", function () { close("cancel"); });
      var previewBtn = el("button", "acp-import-modal-action", t("next.import.modal.action.preview"));
      previewBtn.type = "button";
      previewBtn.setAttribute("data-acp-import-action", "preview");
      previewBtn.disabled = true;
      previewBtn.addEventListener("click", function () { preview(); });
      var confirmBtn = el("button", "acp-import-modal-action is-primary", t("next.import.modal.action.confirm"));
      confirmBtn.type = "button";
      confirmBtn.setAttribute("data-acp-import-action", "confirm");
      confirmBtn.disabled = true;
      confirmBtn.addEventListener("click", function () { confirm(); });
      footer.appendChild(cancel);
      footer.appendChild(previewBtn);
      footer.appendChild(confirmBtn);
      dialog.appendChild(footer);

      overlay.appendChild(dialog);
      ui = {
        overlay: overlay, dialog: dialog, tabs: tabNodes, panes: panes,
        previewBox: previewBox, status: status, fileName: fileName,
        previewBtn: previewBtn, confirmBtn: confirmBtn, textArea: textArea
      };
      if (bodyHost && bodyHost.appendChild) bodyHost.appendChild(overlay);
      // Move focus INTO the dialog. Leaving it on the opener is a trap hole,
      // and the shell panel title's Esc ladder stops propagation: Escape then
      // cannot reach this dialog's own document handler.
      dialog.setAttribute("tabindex", "-1");
      if (typeof dialog.focus === "function") {
        try { dialog.focus(); } catch (error) { /* host without focus */ }
      }
      onKeyDown = function (event) {
        if (!event || disposed) return;
        if (event.key === "Escape") {
          if (event.preventDefault) event.preventDefault();
          close("escape");
          return;
        }
        trapFocus(event);
      };
      if (doc && typeof doc.addEventListener === "function") doc.addEventListener("keydown", onKeyDown);
      showSource(state.source);
      if (ui.previewBtn) ui.previewBtn.disabled = true;
      if (ui.confirmBtn) ui.confirmBtn.disabled = true;
    }

    function loadTaskFile(jobInput, pathInput) {
      var jobId = jobInput && jobInput.value != null ? String(jobInput.value).trim() : "";
      var path = pathInput && pathInput.value != null ? String(pathInput.value).trim() : "";
      if (!jobId || !path) {
        setStatus(t("next.import.modal.task.failed", { message: "任务 ID 与文件路径都必填" }), true);
        return Promise.resolve({ ok: false, code: "E_FIELDS" });
      }
      setStatus(t("next.import.modal.task.loading"), false);
      var segments = path.split("/").filter(function (part) { return part.length > 0; })
        .map(function (part) { return encodeURIComponent(part); }).join("/");
      return Promise.resolve(request("/jobs/" + encodeURIComponent(jobId) + "/files/" + segments, {
        method: "GET", timeoutMs: 0
      })).then(function (body) {
        if (disposed) return { ok: false, code: "E_DISPOSED" };
        var text = typeof body === "string" ? body : (body && typeof body.content === "string" ? body.content : "");
        if (!text) {
          setStatus(t("next.import.modal.task.failed", { message: "响应没有文件内容" }), true);
          return { ok: false, code: "E_EMPTY" };
        }
        setCandidate(candidateFromText(text, path.split("/").pop() || path, "task"));
        setStatus(t("next.import.modal.preview.choose"), false);
        return { ok: true };
      }, function (error) {
        if (disposed) return { ok: false, code: "E_DISPOSED" };
        var message = error && error.message ? String(error.message) : String(error);
        setStatus(t("next.import.modal.task.failed", { message: message }), true);
        return { ok: false, code: "E_REQUEST", message: message };
      });
    }

    build();

    return {
      close: close,
      dispose: function () { close("dispose"); },
      // Test seams (pure reads + explicit actions).
      _state: function () { return state; },
      _ui: function () { return ui; },
      _showSource: showSource,
      _setText: function (text) {
        if (ui.textArea) ui.textArea.value = String(text == null ? "" : text);
        setCandidate(candidateFromText(text, "", "text"));
        return state.candidate;
      },
      _preview: preview,
      _confirm: confirm,
      _setCandidateFile: function (file) { noteFile(file); return state.candidate; }
    };
  }

  window.ACPNextModules = window.ACPNextModules || {};
  window.ACPNextModules["structure-import"] = {
    descriptor: { id: "structure-import", interfaceVersion: 1, version: "0.4.0", provides: ["structure.import"], binds: [], hosts: ["acp-web"], supportedInstancing: "single" },
    factory: create,
    /*
     * Module-level surface other surfaces consume:
     *   api.openModal(opts)  — the ONLY application import entry (canvas/viewer);
     *   api.importSource / api.readIrFact / api.shortDigest — the single closed
     *   source-kind mapping and IR scalar readers (never re-implemented).
     */
    api: {
      openModal: createImportModal,
      importSource: importSource,
      readIrFact: readIrFact,
      shortDigest: shortDigest
    }
  };
})();

