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
          text: fill(t("next.ir.value.unknown", "未知（{reason}）"), "reason", value.unknown_reason),
          reason: value.unknown_reason,
        };
      }
      return { state: "missing", text: t("next.ir.missing", "未提供"), value: null };
    }

    /** `sha256:<hex>` → its first 12 hex characters (the part a human compares). */
    function shortDigest(digest) {
      var raw = textOf(digest);
      var hex = raw.indexOf("sha256:") === 0 ? raw.slice(7) : raw;
      return hex.slice(0, 12);
    }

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
     * Map the parse result to a closed import `source.kind`.
     *
     * `asset.molfile` is set only for MOL/SDF documents (cccp/analysis/structure/
     * parsers.py: the XYZ and SMILES parsers never set it), so a molblock is both
     * the parsed document and the perceivable one — it wins. Otherwise the
     * server-reported `detected_format` names the document, and `value` is exactly
     * the text that was parsed. A document kind with no import path (log / gjf /
     * inp) stays 未就绪 instead of being re-encoded into another format.
     */
    function importSource(asset, inputText, detectedFormat) {
      var format = textOf(detectedFormat).toLowerCase();
      var hasBlock = !!(asset && typeof asset.molfile === "string" && asset.molfile.trim());
      var kind = "";
      if (format === "mol" || format === "sdf" || (hasBlock && format === "")) kind = "molfile";
      else if (format === "smiles" || format === "smi") kind = "smiles";
      else if (format === "xyz") kind = "xyz";
      if (!inputText || !textOf(inputText).trim()) return { ok: false, reason: "input", format: format || "unknown" };
      if (!kind) return { ok: false, reason: "format", format: format || "unknown" };
      return { ok: true, kind: kind, value: inputText };
    }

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
  window.ACPNextModules = window.ACPNextModules || {};
  window.ACPNextModules["structure-import"] = { descriptor: { id: "structure-import", interfaceVersion: 1, version: "0.3.0", provides: ["structure.import"], binds: [], hosts: ["acp-web"], supportedInstancing: "single" }, factory: create };
})();

