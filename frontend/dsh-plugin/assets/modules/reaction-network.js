/* file: js/modules/reaction-network/module.js */
/*
 * ACP Next — reaction-network panel (UI-04, read-only).
 *
 * SOURCE A — the layered chemistry graph (`acp3.chemistry.graph.v1`), read
 * through `deps.graphSource` / `ACPClient.chemistryGraph`
 * (js/client/chemistry-graph-query.js), which owns the route, the 404/405
 * feature probe and the fallback to SOURCE B. Rendering (this file):
 *   - a deterministic layered layout: species lanes with their structures /
 *     conformers nested inside, transition states in their own band and task
 *     attempts in a tertiary band. Geometry is computed ONCE from the model, so
 *     expanding a species, filtering or selecting never re-runs a layout;
 *   - the four relations and the five claim states are encoded by style AND
 *     text (never colour alone); a persistent legend names each one;
 *   - selecting shows an inspector (layer, identity level, molecule key /
 *     structure checksum, revision, claim, task/attempt, evidence reference);
 *     nothing is navigated away implicitly;
 *   - an equivalent accessible tree view carries the same data for keyboard
 *     users, with aria-live announcements for selection changes.
 *
 * SOURCE B — the B0/B1 project network (contract
 * docs/reference/next-change/ACP_Chemistry_Network_Contract_20261103.md §4/§6):
 *   GET /api/v2/projects/{projectId}/chemistry-network?limit=200[&cursor=...]
 * Nodes are STRUCTURE VERSIONS keyed by `content_checksum`, not molecules; the
 * identity banner is driven by `identity_kind` and must not upgrade the claim.
 * Plug in `deps.networkSource.fetchNetwork({projectId, projectName, cursor,
 * limit})` to replace the HTTP read (same wire payload) — no other seam.
 *
 * LEGACY FALLBACK — only when the workspace has NO projectId (a standalone task
 * view). The `mechanism` workflow is retired, so this is historical display:
 *   GET /api/v1/mechanism-studies?job_id=...   -> studies for one task
 *   GET /api/v1/mechanism-studies/{id}/report  -> { reaction_network, ... }
 * That path is labelled `source: "legacy_mechanism"` in the banner.
 *
 * Cytoscape.js renders the real node/edge graph; cytoscape-elk + elkjs provide
 * deterministic left-to-right layered positioning. Isolated nodes are excluded
 * from ELK and placed in a deterministic grid below the connected components.
 * A compact SVG/preset fallback remains for a missing browser dependency:
 *   - no chemistry is inferred here: nodes/edges/names are rendered verbatim,
 *     unknown relations are dropped, a node without `node_id` is dropped
 *     (an identity is never invented);
 *   - four states are distinct: 未连接 (transport/503), 空态, 就绪, 错误+重试.
 *     A rejected read is NEVER rendered as an empty success;
 *   - node click publishes `networkNodeId` + navigates via
 *     `commands.openStructure`; edge click navigates via `commands.openTask`.
 *     Every command call is guarded — a handler never throws.
 *   - read-only: no submit, no candidate write, no polling timer.
 *
 * Shell wiring: descriptor provides `network.read`, binds `networkNodeId`;
 * `ACPShell.commands.openNetwork(ref)` resolves the panel.
 */
(function () {
  "use strict";

  var MODULE_ID = "reaction-network";
  var LIMIT = 200;
  var COL_W = 220;
  var ROW_H = 96;
  var NODE_W = 136;
  var NODE_H = 52;
  var PAD = 24;
  var GRID_COL_W = 144;
  var GRID_ROW_H = 84;
  var GRID_GAP = 112;
  var FIT_PAD = 40;
  var elkRegistration = { cytoscape: null, extension: null };

  /* ── layered graph (acp3.chemistry.graph.v1) constants ──────────────── */

  var GRAPH_SCHEMA = "acp3.chemistry.graph.v1";
  // Closed enums of the wire contract. Anything else is DROPPED (never guessed
  // into a layer, an edge or a claim) and reported in `dropped`.
  var LAYER_KEYS = ["species", "structure", "conformer", "transition_state", "task_attempt"];
  var RELATION_KEYS = ["lineage", "shared_structure", "verified_relation", "hypothesis"];
  var CLAIM_KEYS = ["supported", "refuted", "inconclusive", "not_evaluated"];
  // Deterministic geometry. NOTHING here reads the viewport: a resize re-fits the
  // camera, it never re-computes positions (no layout thrash on select/filter).
  var LANE_W = 244;
  var LANE_GAP_X = 24;
  var LANE_GAP_Y = 28;
  var LANE_PAD = 12;

  /* ── NEXT V3.1 §13.16.6: minimal main graph + two-level detail ───────── */

  // Main-graph object box: 120—220 × 42 px. The species node fills the lane's
  // inner width (LANE_W − 2·LANE_PAD = 220), the maximum of the spec range.
  var SPECIES_W = 220;
  var SPECIES_MIN_W = 120;
  var SPECIES_H = 42;
  var HEADER_H = SPECIES_H;
  // Hover: the pointer must rest 180 ms; the preview is 240 px wide with a
  // 216×136 2D depiction on a light plate.
  var HOVER_DELAY_MS = 180;
  var HOVER_W = 240;
  var DEPICTION_W = 216;
  var DEPICTION_H = 136;
  var HOVER_CACHE_MAX = 64;
  // Presentation transform. Expert-only layers/relations are hidden in the main
  // graph — the model and the accessible tree keep every record regardless.
  var PRESENTATIONS = ["main", "expert"];
  var EXPERT_ONLY_LAYERS = { structure: true, conformer: true, task_attempt: true };
  var EXPERT_ONLY_RELATIONS = { lineage: true, shared_structure: true };
  // Click semantics. "focus_only" is the UI-03 default (selecting only sets the
  // object focus); "legacy" restores the pre-UI-03 publish/navigate behaviour so
  // the B0/B1 acceptance path can run until the new semantics are accepted.
  var CLICK_COMPAT_MODES = { focus_only: true, legacy: true };
  var DEFAULT_CLICK_COMPAT = "focus_only";
  // Small status marker glyphs. A claim the backend never set draws NOTHING —
  // "no marker" is the honest rendering of "no claim".
  var STATUS_GLYPH = {
    supported: "✓",
    refuted: "✕",
    inconclusive: "?",
    not_evaluated: "·",
  };
  var CHILD_W = 104;
  var CHILD_H = 42;
  var CHILD_COLS = 2;
  var CHILD_GAP_X = 8;
  var CHILD_GAP_Y = 8;
  var CHILD_TOP = 10;
  var LANE_COLS_MAX = 4;
  var BAND_TITLE_H = 26;
  var BAND_GAP_Y = 26;
  var BAND_CELL_GAP_X = 12;
  var BAND_CELL_GAP_Y = 8;
  var TASK_W = 116;
  var TASK_H = 36;
  // A species with more children than this starts collapsed (its children are
  // laid out anyway, so expanding it is instant and moves nothing else).
  var COLLAPSE_THRESHOLD = 8;
  var WIDTH_BUCKETS = [
    { min: 1200, name: "wide" },
    { min: 1024, name: "mid" },
    { min: 850, name: "narrow" },
    { min: 0, name: "compact" },
  ];

  // Stable input order + a fixed seed make ELK repeatable. Connected components
  // are separated by ELK itself; no synthetic component edges are introduced.
  var ELK_OPTIONS = {
    "elk.algorithm": "layered",
    "elk.direction": "RIGHT",
    "elk.separateConnectedComponents": true,
    "elk.randomSeed": 1,
    "elk.spacing.componentComponent": 96,
    "elk.spacing.nodeNode": 42,
    "elk.layered.spacing.nodeNodeBetweenLayers": 92,
    "elk.layered.spacing.edgeNodeBetweenLayers": 32,
    "elk.layered.spacing.edgeEdgeBetweenLayers": 24,
  };

  var DESCRIPTOR = {
    id: MODULE_ID,
    interfaceVersion: 1,
    // 0.5.0 (§13.16.7 mini network): publishes `window.ACPNetworkCache` so the
    // Validation surface can reuse the rendered graph — cache-only `peek`, no
    // second project-network request, no second layout. 0.4.0 (UI-03 / A-PR8):
    // minimal main graph (species name + marks only), two-level detail (hover 2D
    // preview + fixed inspector), presentation transform for the structure/task
    // layers, TS capsules + reaction junctions, patch-only graph updates,
    // focus-only selection. The B0/B1 structure-version renderer is unchanged
    // behind the same contract.
    version: "0.5.0",
    provides: ["network.read"],
    binds: ["networkNodeId"],
    capabilities: { requires: [], provides: ["network.read"] },
    hosts: ["acp-web"],
    supportedInstancing: "single",
    configSchemaVersion: 0,
    error: { titleKey: "next.network.errorTitle", messageKey: "next.network.errorMessage" },
  };

  var ZH = {
    "next.network.title": "反应网络",
    "next.network.empty": "选择项目后查看项目化学网络。",
    "next.network.empty_hint": "反应网络来自历史 mechanism 研究；现役工作流不产出该数据。",
    "next.network.empty.project": "该项目暂无结构",
    "next.network.loading": "正在读取反应网络…",
    "next.network.disconnected": "未连接：{message}",
    "next.network.truncated": "已截断",
    "next.network.skipped": "跳过 {count} 条记录",
    "next.network.source.structure_content_v1": "结构版本网络 · 未做分子归集",
    "next.network.source.molecule_v1": "分子网络",
    "next.network.source.mixed": "分子网络（含未识别结构）",
    "next.network.source.legacy_mechanism": "遗留机理记录",
    "next.network.identified": "{count} 个已识别",
    "next.network.unidentified": "{count} 个未识别",
    "next.network.no_study": "该任务没有关联的 mechanism 研究。",
    "next.network.no_network": "研究报告未包含 reaction_network。",
    "next.network.error": "反应网络加载失败：{message}",
    "next.network.retry": "重试",
    "next.network.node": "节点",
    "next.network.role": "角色",
    "next.network.energy": "能量",
    "next.network.step": "步骤",
    "next.network.barrier": "正向能垒",
    "next.network.fidelity": "保真度",
    "next.network.status": "状态",
    "next.network.formula": "化学式",
    "next.network.smiles": "规范 SMILES",
    "next.network.atoms": "原子数",
    "next.network.tasks": "引用任务",
    "next.network.edge_from": "上游任务",
    "next.network.edge_to": "下游任务",
    "next.network.fit": "适应画布",
    "next.network.fit_view": "适应视图",
    "next.network.relayout": "重新布局",
    "next.network.zoom_in": "放大",
    "next.network.zoom_out": "缩小",
    "next.network.hint": "滚轮缩放，拖动空白区域平移；点击节点或箭头查看冻结字段。",
    "next.network.hint.graph": "滚轮缩放，拖动空白区域平移；悬停 180ms 显示二维预览，单击节点或边进入固定详情；Esc 关闭预览。",
    "next.network.errorTitle": "反应网络不可用",
    "next.network.errorMessage": "reaction-network 模块加载失败，请查看控制台。",
    // Layered graph vocabulary. Mirrors the shell dictionary (i18n.js); this copy
    // is the standalone/test fallback when the shell i18n is not loaded.
    "next.network.layer.species": "物种",
    "next.network.layer.structure": "结构",
    "next.network.layer.conformer": "构象",
    "next.network.layer.transition_state": "过渡态",
    "next.network.layer.task_attempt": "任务/尝试",
    "next.network.relation.lineage": "谱系",
    "next.network.relation.shared_structure": "同结构",
    "next.network.relation.verified_relation": "已验证",
    "next.network.relation.hypothesis": "假设",
    "next.network.relation.lineage.note": "任务上下游，不是反应路径",
    "next.network.relation.shared_structure.note": "两个任务引用同一结构版本",
    "next.network.relation.verified_relation.note": "有证据记录的化学关系",
    "next.network.relation.hypothesis.note": "未验证的研究假设",
    "next.network.claim.supported": "已支持",
    "next.network.claim.refuted": "已反驳",
    "next.network.claim.inconclusive": "未定论",
    "next.network.claim.not_evaluated": "未评估",
    "next.network.claim.none": "无声明记录",
    "next.network.claim.unknown": "{value}（未登记声明状态）",
    "next.network.identity.molecule_v1": "分子身份",
    "next.network.identity.structure_content_v1": "结构内容哈希",
    "next.network.identity.unidentified": "未识别身份",
    "next.network.legend": "图例",
    "next.network.legend.edges": "边类型",
    "next.network.legend.claims": "声明状态",
    "next.network.legend.layers": "层级",
    "next.network.legend.show": "展开图例",
    "next.network.legend.hide": "收起图例",
    "next.network.filter.layers": "层级筛选",
    "next.network.filter.relations": "边类型筛选",
    "next.network.filter.search": "按标签过滤",
    "next.network.filter.search_placeholder": "输入标签片段",
    "next.network.filter.empty": "没有匹配的节点。",
    "next.network.view.graph": "图视图",
    "next.network.view.list": "列表视图",
    "next.network.focus.on": "聚焦邻域",
    "next.network.focus.off": "显示全部",
    "next.network.expand_all": "展开全部",
    "next.network.collapse_all": "折叠全部",
    "next.network.expand": "展开",
    "next.network.collapse": "折叠",
    "next.network.count.species": "{count} 物种",
    "next.network.count.structures": "{count} 结构",
    "next.network.count.conformers": "{count} 构象",
    "next.network.count.transition_states": "{count} 过渡态",
    "next.network.count.task_attempts": "{count} 任务/尝试",
    "next.network.count.edges": "{count} 边",
    "next.network.band.tasks": "任务与尝试",
    "next.network.band.structures": "未归属结构",
    "next.network.band.conformers": "未归属构象",
    "next.network.band.ts": "过渡态",
    "next.network.inspector": "检查器",
    "next.network.inspector.empty": "选择节点或边查看详情。",
    "next.network.inspector.layer": "层级",
    "next.network.inspector.identity": "身份层级",
    "next.network.inspector.molecule_key": "分子身份键",
    "next.network.inspector.checksum": "结构校验和",
    "next.network.inspector.revision": "修订",
    "next.network.inspector.claim": "声明状态",
    "next.network.inspector.task": "关联任务",
    "next.network.inspector.attempt": "尝试",
    "next.network.inspector.task_id": "任务标识",
    "next.network.inspector.evidence": "证据引用",
    "next.network.inspector.no_evidence": "无证据记录",
    "next.network.inspector.relation": "关系类型",
    "next.network.inspector.from": "起点",
    "next.network.inspector.to": "终点",
    "next.network.inspector.node_id": "节点标识",
    "next.network.inspector.open_structure": "打开分子工作区",
    "next.network.inspector.open_task": "打开任务",
    "next.network.inspector.clear": "清除选择",
    "next.network.inspector.children": "{count} 个结构归属该物种",
    "next.network.partial.title": "部分结果",
    "next.network.partial.message": "当前显示 {shown} 个节点，还有更多可加载。",
    "next.network.partial.load_more": "加载更多",
    "next.network.partial.loading": "正在加载更多…",
    "next.network.partial.dismiss": "关闭提示",
    "next.network.partial.exhausted": "已加载全部",
    "next.network.dropped": "已忽略 {nodes} 个节点、{edges} 条边（未知枚举或缺少标识）",
    "next.network.renderer.list_only": "画布不可用，已切换为列表视图。",
    "next.network.empty.refresh": "重新读取",
    "next.network.empty.task": "打开当前任务",
    "next.network.empty.next": "在任务配置中提交一次结构任务后，这里会显示该项目的化学网络。",
    "next.network.aria.graph": "化学网络画布",
    "next.network.aria.list": "化学网络列表",
    "next.network.aria.selected_node": "已选择{layer}：{label}",
    "next.network.aria.selected_edge": "已选择关系 {relation}：{from} → {to}",
    "next.network.aria.cleared": "已清除选择",
    "next.network.aria.missing": "之前选择的项目已不在当前数据中",
    "next.network.load_more_error": "加载更多失败：{message}",
    // UI-03 (A-PR8) — contractual copy mirrored 1:1 with shell i18n (zh + en).
    "next.network.unnamed": "未命名物种",
    "next.network.identity_hint": "只读标识：{id}",
    "next.network.presentation.more": "更多层级",
    "next.network.presentation.fewer": "收起到主图",
    "next.network.presentation.main": "主图",
    "next.network.presentation.expert": "专家层",
    "next.network.presentation.main_note": "主图只显示物种名称与后端已持久化的关系；结构、构象和任务层是可恢复的呈现变换，数据与可访问树不被删除。",
    "next.network.presentation.expert_note": "专家层恢复现有全部层级：结构、构象、任务/尝试与谱系。",
    "next.network.conformer.none": "结构记录，尚未构象聚类",
    "next.network.ts.capsule": "过渡态",
    "next.network.ts.evidence_missing": "TS 证据待补",
    "next.network.ts.energy_incomparable": "能量不可比较",
    "next.network.ts.evidence_source": "来源：{source}",
    "next.network.ts.junction": "反应连接点",
    "next.network.ts.junction_note": "多反应物/产物经连接点汇合，不压成不守计量的二元箭头",
    "next.network.ts.multiple_note": "每个过渡态是独立对象，从不合并",
    "next.network.barrier.kind": "能量类型：{kind}",
    "next.network.barrier.reference": "参考态：{reference}",
    "next.network.barrier.method": "方法入口：{method}",
    "next.network.hover.region": "悬停预览：{label}",
    "next.network.hover.unavailable": "二维结构暂不可用",
    "next.network.hover.unavailable_note": "不以三维视图替代。",
    "next.network.hover.structures": "结构 {count}",
    "next.network.hover.tasks": "任务 {count}",
    "next.network.hover.claim": "声明：{claim}",
    "next.network.hover.missing": "缺证据：{items}",
    "next.network.hover.escape": "按 Esc 关闭预览",
    "next.network.hover.cached": "只读缓存 · 不触发准备/质检",
    "next.network.inspector.view_3d": "查看 3D",
    "next.network.inspector.view_task": "查看任务",
    "next.network.inspector.section_missing": "缺证据清单",
    "next.network.inspector.no_missing": "后端未登记缺证据项",
    "next.network.inspector.section_structures": "结构/构象",
    "next.network.inspector.section_tasks": "Task Pills",
    "next.network.inspector.no_tasks": "无关联任务",
    "next.network.inspector.section_source": "来源与 claim 版本",
    "next.network.inspector.ids": "标识（可复制）",
    "next.network.inspector.ids_show": "展开标识",
    "next.network.inspector.ids_hide": "收起标识",
    "next.network.inspector.copy": "复制",
    "next.network.inspector.copied": "已复制",
    "next.network.inspector.copy_failed": "复制不可用",
    "next.network.inspector.focus_only": "选择只改变焦点，不跳转页面。",
    "next.network.inspector.structure_of": "结构 {index}/{total}",
    "next.network.focus.missing_title": "原聚焦对象已不在当前图中",
    "next.network.focus.missing_note": "不会按名称自动跳到另一个对象；请从下列可用替代中选择。",
    "next.network.focus.alternatives": "可用替代",
    "next.network.focus.no_alternatives": "当前图没有可用替代。",
    "next.network.legend.menu": "图例菜单",
    "next.network.legend.menu_open": "打开图例菜单",
    "next.network.legend.menu_close": "关闭图例菜单",
    "next.network.aria.hover": "预览 {label}",
    "next.network.aria.hover_closed": "预览已关闭",
    "next.network.aria.presentation": "已显示{layer}",
    "next.network.aria.selected_node_id": "已选择{layer}：{label}（只读标识 {identity}）",
    "next.network.aria.focus_missing": "原聚焦对象 {label} 已不在图中，未按名称跳转",
  };

  function t(key, vars) {
    var shell = typeof window !== "undefined" && window.ACPShell ? window.ACPShell.i18n : null;
    if (shell && typeof shell.t === "function") {
      var translated = shell.t(key, vars);
      if (translated && translated !== key) return translated;
    }
    var value = Object.prototype.hasOwnProperty.call(ZH, key) ? ZH[key] : key;
    if (vars) {
      Object.keys(vars).forEach(function (name) {
        value = value.split("{" + name + "}").join(String(vars[name]));
      });
    }
    return value;
  }

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function el(doc, tag, cls, text) {
    var node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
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

  function numberText(value, digits) {
    var n = Number(value);
    if (!isFinite(n)) return "—";
    return n.toFixed(digits == null ? 2 : digits);
  }

  function roleKind(role) {
    var text = String(role || "").toLowerCase();
    if (text.indexOf("ts") !== -1 || text.indexOf("transition") !== -1) return "ts";
    if (text.indexOf("react") !== -1 || text.indexOf("start") !== -1) return "reactant";
    if (text.indexOf("prod") !== -1 || text.indexOf("end") !== -1) return "product";
    if (text.indexOf("inter") !== -1 || text.indexOf("int") !== -1) return "intermediate";
    return "unknown";
  }

  /* ── pure layout ───────────────────────────────────────────────────── */

  /**
   * Deterministic centre positions for isolated nodes. The column count depends
   * only on the number of nodes, never on viewport size or Math.random().
   */
  function isolatedGrid(ids, origin) {
    ids = Array.isArray(ids) ? ids : [];
    origin = origin || {};
    var startX = Number(origin.x) || 0;
    var startY = Number(origin.y) || 0;
    var columns = Math.max(1, Math.ceil(Math.sqrt(ids.length)));
    var positions = {};
    ids.forEach(function (id, index) {
      positions[id] = {
        x: startX + (index % columns) * GRID_COL_W,
        y: startY + Math.floor(index / columns) * GRID_ROW_H,
        column: index % columns,
        row: Math.floor(index / columns),
      };
    });
    return { positions: positions, columns: columns, rows: Math.ceil(ids.length / columns) };
  }

  function elkOptions() {
    var copy = {};
    Object.keys(ELK_OPTIONS).forEach(function (key) { copy[key] = ELK_OPTIONS[key]; });
    return copy;
  }

  /**
   * Single-component BFS fallback. Cycles degrade to declaration-order roots;
   * unknown endpoints are dropped. The outer layout owns component/grid bands.
   */
  function layoutComponent(network) {
    var nodes = (network && Array.isArray(network.nodes)) ? network.nodes.slice() : [];
    var edges = (network && Array.isArray(network.edges)) ? network.edges.slice() : [];
    var byId = Object.create(null);
    var order = [];
    nodes.forEach(function (node, index) {
      var id = String(node && node.state_id != null ? node.state_id : "node_" + index);
      byId[id] = node;
      order.push(id);
    });
    var incoming = Object.create(null);
    var outgoing = Object.create(null);
    order.forEach(function (id) { incoming[id] = 0; outgoing[id] = []; });
    edges.forEach(function (edge) {
      var from = String(edge && edge.source_state_id);
      var to = String(edge && edge.sink_state_id);
      if (!byId[from] || !byId[to]) return;
      incoming[to] += 1;
      outgoing[from].push(to);
    });
    var depth = Object.create(null);
    var queue = [];
    order.forEach(function (id) { if (!incoming[id]) queue.push(id); });
    if (!queue.length && order.length) queue.push(order[0]);
    queue.forEach(function (id) { depth[id] = 0; });
    while (queue.length) {
      var current = queue.shift();
      (outgoing[current] || []).forEach(function (next) {
        var candidate = depth[current] + 1;
        if (depth[next] == null || candidate < depth[next]) {
          depth[next] = candidate;
          queue.push(next);
        }
      });
    }
    order.forEach(function (id) { if (depth[id] == null) depth[id] = 0; });
    var rows = Object.create(null);
    var positions = {};
    order.forEach(function (id) {
      var d = depth[id];
      rows[d] = (rows[d] || 0) + 1;
      positions[id] = {
        id: id,
        depth: d,
        x: PAD + d * COL_W,
        y: PAD + (rows[d] - 1) * ROW_H,
        w: NODE_W,
        h: NODE_H,
        node: byId[id],
      };
    });
    var maxDepth = 0;
    order.forEach(function (id) { if (depth[id] > maxDepth) maxDepth = depth[id]; });
    var maxRows = 0;
    Object.keys(rows).forEach(function (d) { if (rows[d] > maxRows) maxRows = rows[d]; });
    return {
      nodes: order.map(function (id) { return positions[id]; }),
      edges: edges.map(function (edge, index) {
        return { edge: edge, index: index, from: positions[String(edge.source_state_id)], to: positions[String(edge.sink_state_id)] };
      }).filter(function (item) { return item.from && item.to; }),
      width: PAD * 2 + maxDepth * COL_W + NODE_W,
      height: PAD * 2 + Math.max(1, maxRows) * ROW_H - (ROW_H - NODE_H),
    };
  }

  /**
   * Component-aware deterministic fallback/model. ELK replaces the connected
   * bands in the primary renderer; zero-degree nodes always use this grid.
   */
  function layout(network) {
    var nodes = (network && Array.isArray(network.nodes)) ? network.nodes.slice() : [];
    var edges = (network && Array.isArray(network.edges)) ? network.edges.slice() : [];
    var byId = Object.create(null);
    var order = [];
    nodes.forEach(function (node, index) {
      var id = String(node && node.state_id != null ? node.state_id : "node_" + index);
      byId[id] = node;
      order.push(id);
    });
    var adjacent = Object.create(null);
    var degree = Object.create(null);
    order.forEach(function (id) { adjacent[id] = []; degree[id] = 0; });
    var validEdges = [];
    edges.forEach(function (edge, index) {
      var from = String(edge && edge.source_state_id);
      var to = String(edge && edge.sink_state_id);
      if (!byId[from] || !byId[to]) return;
      adjacent[from].push(to);
      adjacent[to].push(from);
      degree[from] += 1;
      degree[to] += 1;
      validEdges.push({ edge: edge, index: index, fromId: from, toId: to });
    });

    var components = [];
    var visited = Object.create(null);
    order.forEach(function (id) {
      if (!degree[id] || visited[id]) return;
      var component = [];
      var queue = [id];
      visited[id] = true;
      while (queue.length) {
        var current = queue.shift();
        component.push(current);
        adjacent[current].forEach(function (next) {
          if (!visited[next]) { visited[next] = true; queue.push(next); }
        });
      }
      components.push(component);
    });

    var positions = {};
    var nextY = PAD;
    components.forEach(function (component, componentIndex) {
      var member = Object.create(null);
      component.forEach(function (id) { member[id] = true; });
      var subNetwork = {
        nodes: component.map(function (id) { return byId[id]; }),
        edges: validEdges.filter(function (item) { return member[item.fromId] && member[item.toId]; })
          .map(function (item) { return item.edge; }),
      };
      var sub = layoutComponent(subNetwork);
      sub.nodes.forEach(function (item) {
        item.y += nextY - PAD;
        item.component = componentIndex;
        item.isolated = false;
        positions[item.id] = item;
      });
      nextY += Math.max(ROW_H, sub.height);
    });

    var isolatedIds = order.filter(function (id) { return !degree[id]; });
    var grid = isolatedGrid(isolatedIds, { x: PAD, y: components.length ? nextY + GRID_GAP : PAD });
    isolatedIds.forEach(function (id) {
      var p = grid.positions[id];
      positions[id] = {
        id: id, depth: 0, component: null, isolated: true,
        x: p.x, y: p.y, w: NODE_W, h: NODE_H, node: byId[id],
      };
    });
    var maxRight = NODE_W + PAD * 2;
    var maxBottom = NODE_H + PAD * 2;
    order.forEach(function (id) {
      var item = positions[id];
      if (!item) return;
      maxRight = Math.max(maxRight, item.x + item.w + PAD);
      maxBottom = Math.max(maxBottom, item.y + item.h + PAD);
    });
    return {
      nodes: order.map(function (id) { return positions[id]; }),
      edges: validEdges.map(function (item) {
        return { edge: item.edge, index: item.index, from: positions[item.fromId], to: positions[item.toId] };
      }),
      isolated: isolatedIds,
      isolatedGrid: grid,
      width: maxRight,
      height: maxBottom,
    };
  }

  /** Cytoscape projection: identities and edges come only from the real graph.
   * Labels are plain text, never HTML. */
  function cytoscapeElements(network) {
    var graph = layout(network);
    var elements = graph.nodes.map(function (item) {
      var node = item.node || {};
      var kind = roleKind(node.role);
      return {
        group: "nodes",
        data: { id: item.id, nodeId: item.id, label: String(node.label || item.id), kind: kind },
        classes: "is-" + kind + (item.isolated ? " is-isolated" : ""),
        position: { x: item.x + item.w / 2, y: item.y + item.h / 2 },
      };
    });
    graph.edges.forEach(function (item) {
      elements.push({
        group: "edges",
        data: {
          id: "edge_" + String(item.index),
          source: item.from.id,
          target: item.to.id,
          edgeIndex: item.index,
          label: barrierLabel(item.edge),
        },
      });
    });
    return elements;
  }

  /** Deterministic SVG string; `options.selectedNodeId/selectedEdgeIndex`. */
  function buildSvg(network, options) {
    options = options || {};
    var graph = layout(network);
    var parts = [];
    parts.push('<svg class="acp-net-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
      String(Math.max(graph.width, 320)) + " " + String(Math.max(graph.height, 200)) + '" role="img">');
    parts.push('<defs><marker id="acp-net-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">' +
      '<path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor"/></marker></defs>');

    graph.edges.forEach(function (item) {
      var from = item.from;
      var to = item.to;
      var x1 = from.x + from.w;
      var y1 = from.y + from.h / 2;
      var x2 = to.x;
      var y2 = to.y + to.h / 2;
      var mid = x1 + (x2 - x1) / 2;
      var selected = options.selectedEdgeIndex === item.index ? " is-selected" : "";
      parts.push('<g class="acp-net-edge' + selected + '" data-edge="' + String(item.index) + '">');
      parts.push('<path d="M ' + String(x1) + " " + String(y1) + " C " + String(mid) + " " + String(y1) +
        ", " + String(mid) + " " + String(y2) + ", " + String(x2) + " " + String(y2) +
        '" fill="none" stroke="currentColor" stroke-width="1.4" marker-end="url(#acp-net-arrow)"/>');
      var label = barrierLabel(item.edge);
      if (label) {
        parts.push('<text class="acp-net-edge-label" x="' + String(mid) + '" y="' + String((y1 + y2) / 2 - 6) +
          '" text-anchor="middle">' + esc(label) + "</text>");
      }
      parts.push("</g>");
    });

    graph.nodes.forEach(function (item) {
      var node = item.node || {};
      var kind = roleKind(node.role);
      var selected = options.selectedNodeId && String(options.selectedNodeId) === item.id ? " is-selected" : "";
      parts.push('<g class="acp-net-node is-' + kind + selected + '" data-node="' + esc(item.id) + '">');
      if (kind === "ts") {
        var cx = item.x + item.w / 2;
        var cy = item.y + item.h / 2;
        var points = [
          String(cx) + "," + String(item.y),
          String(item.x + item.w) + "," + String(cy),
          String(cx) + "," + String(item.y + item.h),
          String(item.x) + "," + String(cy),
        ].join(" ");
        parts.push('<polygon points="' + points + '" class="acp-net-shape"/>');
      } else {
        parts.push('<rect x="' + String(item.x) + '" y="' + String(item.y) + '" width="' + String(item.w) +
          '" height="' + String(item.h) + '" rx="7" class="acp-net-shape"/>');
      }
      parts.push('<text class="acp-net-node-label" x="' + String(item.x + item.w / 2) + '" y="' +
        String(item.y + item.h / 2 - 2) + '" text-anchor="middle">' + esc(node.label || item.id) + "</text>");
      var energy = node.energy_hartree != null ? numberText(node.energy_hartree, 4) + " Ha" : String(node.role || "");
      parts.push('<text class="acp-net-node-meta" x="' + String(item.x + item.w / 2) + '" y="' +
        String(item.y + item.h / 2 + 13) + '" text-anchor="middle">' + esc(energy) + "</text>");
      parts.push("</g>");
    });

    parts.push("</svg>");
    return { svg: parts.join(""), graph: graph };
  }

  function barrierLabel(edge) {
    var barrier = edge && edge.barrier_forward_kcal;
    if (barrier == null || !isFinite(Number(barrier))) return "";
    return numberText(barrier, 1) + " kcal/mol";
  }

  /* ── wire → internal graph (contract §4) ───────────────────────────── */

  var RELATIONS = { lineage: true };
  // `mixed` = some structures carry a molecule identity, some only a content
  // hash (contract §4). It must stay visible — never folded into molecule_v1.
  var IDENTITY_KINDS = { structure_content_v1: true, molecule_v1: true, mixed: true, legacy_mechanism: true };

  function text(value) {
    return value == null ? "" : String(value);
  }

  function textList(value) {
    if (!Array.isArray(value)) return [];
    return value.filter(function (item) { return item != null && String(item) !== ""; })
      .map(function (item) { return String(item); });
  }

  /** Non-negative count from the wire, or null when the field is absent. */
  function countOrNull(value) {
    var n = Number(value);
    if (value == null || typeof value === "boolean" || !isFinite(n) || n < 0) return null;
    return Math.floor(n);
  }

  /**
   * Pure mapping of the project chemistry-network payload into the internal
   * renderer shape (`state_id`/`role`/`label`), keeping the identity fields so
   * a click can navigate. Discipline (contract §2/§3/§7):
   *   - `node_id` is the only identity: a node without it is dropped, never
   *     replaced by a name, formula, SMILES or index;
   *   - `relation` is a closed enum: an unknown relation is dropped, never
   *     guessed into an edge;
   *   - a lineage edge is only drawn when BOTH tasks resolve to a rendered
   *     node (i.e. the reference is persisted) — no speculative edges;
   *   - `canonical_smiles`/`inchikey` are display metadata only, never an
   *     identity key (contract §7.1/§7.2);
   *   - extra wire fields are ignored.
   */
  function mapWireNetwork(payload) {
    payload = payload && typeof payload === "object" ? payload : {};
    var identityKind = text(payload.identity_kind);
    var nodes = [];
    var byTask = Object.create(null);
    (Array.isArray(payload.nodes) ? payload.nodes : []).forEach(function (raw) {
      if (!raw || typeof raw !== "object") return;
      var nodeId = text(raw.node_id);
      if (!nodeId) return;
      var taskIds = textList(raw.task_ids);
      var names = textList(raw.molecule_names);
      var formula = text(raw.formula);
      var canonicalSmiles = text(raw.canonical_smiles);
      var nodeKind = text(raw.identity_kind) || identityKind;
      var label = names.length ? names[0] : (formula || "");
      // A molecule-identity node may have no display name and no formula; its
      // SMILES is the next honest display key before the raw node id.
      if (!label && nodeKind === "molecule_v1") label = canonicalSmiles;
      if (!label) label = nodeId;
      var node = {
        state_id: nodeId,
        node_id: nodeId,
        identity_kind: nodeKind,
        scheme: text(raw.scheme),
        task_ids: taskIds,
        molecule_names: names,
        canonical_smiles: canonicalSmiles,
        inchikey: text(raw.inchikey),
        formula: formula,
        charge: typeof raw.charge === "number" ? raw.charge : null,
        multiplicity: typeof raw.multiplicity === "number" ? raw.multiplicity : null,
        atom_count: typeof raw.atom_count === "number" ? raw.atom_count : null,
        role: "structure",
        label: label,
      };
      taskIds.forEach(function (taskId) { if (!byTask[taskId]) byTask[taskId] = nodeId; });
      nodes.push(node);
    });
    var edges = [];
    (Array.isArray(payload.edges) ? payload.edges : []).forEach(function (raw) {
      if (!raw || typeof raw !== "object") return;
      var relation = text(raw.relation);
      if (!RELATIONS[relation]) return;
      var fromTask = text(raw.from_task);
      var toTask = text(raw.to_task);
      if (!fromTask || !toTask) return;
      var fromNode = byTask[fromTask];
      var toNode = byTask[toTask];
      if (!fromNode || !toNode || fromNode === toNode) return;
      edges.push({
        source_state_id: fromNode,
        sink_state_id: toNode,
        relation: relation,
        from_task: fromTask,
        to_task: toTask,
        depth: typeof raw.depth === "number" ? raw.depth : 1,
      });
    });
    return {
      nodes: nodes,
      edges: edges,
      identity_kind: identityKind,
      // Identity-level counts (contract §4): only the mixed banner reports them.
      identified_nodes: countOrNull(payload.identified_nodes),
      unidentified_nodes: countOrNull(payload.unidentified_nodes),
      truncated: payload.truncated === true,
      next_cursor: payload.next_cursor == null ? null : String(payload.next_cursor),
      skipped: Array.isArray(payload.skipped) ? payload.skipped.slice() : [],
    };
  }

  /* ── layered graph: wire → model → geometry ─────────────────────────── */

  /** Every layer/relation is visible by default; chips only ever narrow. */
  function freshFilters() {
    var layers = Object.create(null);
    LAYER_KEYS.forEach(function (key) { layers[key] = true; });
    var relations = Object.create(null);
    RELATION_KEYS.forEach(function (key) { relations[key] = true; });
    return { layers: layers, relations: relations, text: "" };
  }

  /** Identity abbreviations are display-only; the full id stays authoritative. */
  function abbreviated(id) {
    var value = text(id);
    if (/^sha256:/.test(value) && value.length > 20) return value.slice(0, 19) + "…";
    if (/^mol_/.test(value) && value.length > 15) return value.slice(0, 14) + "…";
    return value;
  }

  /**
   * Claim status is a closed enum plus "none". An unregistered value is kept RAW
   * (never silently folded into "not evaluated") so the panel cannot invent a
   * scientific judgement the backend did not make.
   */
  function claimInfo(value) {
    var raw = text(value);
    if (!raw) return { key: "none", raw: "" };
    if (CLAIM_KEYS.indexOf(raw) !== -1) return { key: raw, raw: raw };
    return { key: "unknown", raw: raw };
  }

  function claimText(claim) {
    if (!claim || claim.key === "none") return "";
    if (claim.key === "unknown") return t("next.network.claim.unknown", { value: claim.raw });
    return t("next.network.claim." + claim.key);
  }

  function isGraphPayload(payload) {
    return !!payload && typeof payload === "object" && !Array.isArray(payload) &&
      text(payload.schema) === GRAPH_SCHEMA;
  }

  /**
   * A comparable barrier needs every field a reader must see: the energy kind
   * (ΔE / ΔH / ΔG), the numeric value, the unit, the reference state and the
   * method entry point. A partial object is NOT comparable — the caller then
   * renders "TS 证据待补 · 能量不可比较" instead of a number it cannot defend.
   * @returns {{kind:string,value:number,unit:string,reference_state:string,method_ref:string,source:string}|null}
   */
  function comparableBarrier(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    if (raw.value == null || raw.value === "") return null;
    var value = Number(raw.value);
    if (!isFinite(value)) return null;
    var kind = text(raw.kind);
    var unit = text(raw.unit);
    var reference = text(raw.reference_state);
    var method = text(raw.method_ref) || text(raw.method);
    if (!kind || !unit || !reference || !method) return null;
    return {
      kind: kind,
      value: value,
      unit: unit,
      reference_state: reference,
      method_ref: method,
      source: text(raw.source),
    };
  }

  /** Named-or-unnamed display rule (§13.16.6): a missing name is stated, never
   *  replaced by an id, an index or a formula. */
  function displayName(node) {
    if (!node) return "";
    if (node.labelled === false) return t("next.network.unnamed");
    return node.label;
  }

  /** The type / charge-spin corner mark: only what the wire actually carries. */
  function cornerMark(node) {
    var meta = (node && node.metadata) || {};
    var bits = [];
    if (meta.charge != null && meta.charge !== "") {
      var charge = Number(meta.charge);
      if (isFinite(charge) && charge !== 0) bits.push(charge > 0 ? "+" + charge : String(charge));
    }
    if (meta.multiplicity != null && meta.multiplicity !== "") {
      var multiplicity = Number(meta.multiplicity);
      if (isFinite(multiplicity) && multiplicity !== 1) bits.push("M" + multiplicity);
    }
    return bits.join("·");
  }

  /** Small status marker: a claim the backend never set draws nothing. */
  function statusMark(node) {
    var key = node && node.claim ? node.claim.key : "";
    return STATUS_GLYPH[key] || "";
  }

  function centroid(ids, positions) {
    var x = 0;
    var y = 0;
    var n = 0;
    (ids || []).forEach(function (id) {
      var point = positions && positions[id];
      if (!point) return;
      x += point.x;
      y += point.y;
      n += 1;
    });
    return n ? { x: x / n, y: y / n } : null;
  }

  function midpointOf(a, b) {
    if (!a || !b) return a || b || null;
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  /**
   * One reaction per transition state. `verified_relation` edges incident to a
   * TS split into a reactant side (`→ TS`) and a product side (`TS →`). A side
   * with more than one participant needs a reaction junction: the graph must
   * not compress it into a binary arrow that breaks stoichiometry. Multiple
   * TSs are never merged — the key is the TS id.
   */
  function tsReactions(grouped) {
    grouped = grouped || {};
    var edges = grouped.edges || [];
    var byId = grouped.byId || {};
    return (grouped.nodes || []).filter(function (node) {
      return node.layer === "transition_state";
    }).map(function (node) {
      var reactants = [];
      var products = [];
      var barrier = null;
      edges.forEach(function (edge) {
        if (edge.relation !== "verified_relation") return;
        if (edge.to === node.id && byId[edge.from]) {
          if (reactants.indexOf(edge.from) === -1) reactants.push(edge.from);
          if (!barrier && edge.barrier) barrier = edge.barrier;
        } else if (edge.from === node.id && byId[edge.to]) {
          if (products.indexOf(edge.to) === -1) products.push(edge.to);
          if (!barrier && edge.barrier) barrier = edge.barrier;
        }
      });
      return {
        id: node.id,
        ts: node,
        reactants: reactants,
        products: products,
        participants: reactants.length + products.length,
        is_reaction: reactants.length > 0 || products.length > 0,
        junction: reactants.length > 1 || products.length > 1,
        barrier: barrier,
      };
    });
  }

  function reactionById(reactions, tsId) {
    var list = Array.isArray(reactions) ? reactions : [];
    for (var index = 0; index < list.length; index += 1) {
      if (list[index].id === tsId) return list[index];
    }
    return null;
  }

  /**
   * Capsule copy for one transition state. With a comparable barrier the text
   * names ΔE/ΔH/ΔG, the unit, the reference state and the method entry; without
   * one it names BOTH missing facts and never shows 0 or an example number.
   */
  function capsuleLabel(reaction) {
    var lines = [t("next.network.ts.capsule")];
    var barrier = reaction ? reaction.barrier : null;
    if (barrier) {
      lines.push(barrier.kind + " " + numberText(barrier.value, 1) + " " + barrier.unit);
      lines.push(t("next.network.barrier.reference", { reference: barrier.reference_state }));
    } else {
      lines.push(t("next.network.ts.evidence_missing") + " · " + t("next.network.ts.energy_incomparable"));
    }
    return lines.join("\n");
  }

  /** Missing-evidence list for one object (§13.16.6). Every entry names the
   *  source of the gap; an empty list is reported as "not recorded", never as
   *  "no gap exists". */
  function missingEvidence(node, options) {
    options = options || {};
    var reaction = options.reaction || null;
    var items = [];
    if (node && node.layer === "transition_state" && (!reaction || !reaction.barrier)) {
      items.push(t("next.network.ts.evidence_missing") + " · " + t("next.network.ts.energy_incomparable"));
      items.push(t("next.network.ts.evidence_source", {
        source: reaction && reaction.is_reaction
          ? t("next.network.relation.verified_relation.note")
          : t("next.network.inspector.no_evidence"),
      }));
    }
    if (options.conformers === 0) items.push(t("next.network.conformer.none"));
    return items;
  }

  /** Cache key of a prepared 2D depiction: structure digest + depiction version
   *  + theme. No prepare, no QC, no full-graph scan is ever keyed off this. */
  function depictionKey(node, theme) {
    if (!node) return "";
    var digest = text(node.structure_checksum) || text(node.molecule_key) || text(node.id);
    if (!digest) return "";
    var depiction = node.metadata && node.metadata.depiction ? node.metadata.depiction : null;
    var version = depiction ? text(depiction.version) || "0" : "0";
    return digest + "|" + version + "|" + text(theme || "dark");
  }

  /**
   * Sanitise a prepared SVG depiction before it is shown. This is not a full
   * parser: it is a closed allowlist that REJECTS anything active (script,
   * handler attributes, foreignObject, javascript: URLs, external references).
   * A rejected or absent depiction renders the explicit unavailable state — the
   * 3D view is never substituted.
   */
  function safeDepictionSvg(svg) {
    var value = text(svg);
    if (!value) return null;
    if (value.indexOf("<svg") === -1) return null;
    if (/<\s*script/i.test(value)) return null;
    if (/<\s*foreignObject/i.test(value)) return null;
    if (/<\s*image\b/i.test(value)) return null;
    if (/javascript\s*:/i.test(value)) return null;
    if (/\son[a-z]+\s*=/i.test(value)) return null;
    if (/\s(href|xlink:href)\s*=\s*["']\s*(?!#)/i.test(value)) return null;
    return value;
  }

  var COUNT_FIELDS = ["species", "structures", "conformers", "transition_states", "task_attempts", "edges"];
  var COUNT_LABEL_KEYS = {
    species: "next.network.count.species",
    structures: "next.network.count.structures",
    conformers: "next.network.count.conformers",
    transition_states: "next.network.count.transition_states",
    task_attempts: "next.network.count.task_attempts",
    edges: "next.network.count.edges",
  };

  function graphCounts(raw) {
    if (!raw || typeof raw !== "object") return null;
    var out = {};
    var any = false;
    COUNT_FIELDS.forEach(function (field) {
      var n = countOrNull(raw[field]);
      out[field] = n;
      if (n !== null) any = true;
    });
    return any ? out : null;
  }

  /** Only fields the wire actually sent are reported — no derived totals. */
  function countsText(counts) {
    if (!counts) return "";
    var parts = [];
    COUNT_FIELDS.forEach(function (field) {
      if (counts[field] == null) return;
      parts.push(t(COUNT_LABEL_KEYS[field], { count: counts[field] }));
    });
    return parts.join(" · ");
  }

  /**
   * Pure mapping of the layered graph payload. Discipline (contract §2/§3/§7):
   *   - `node_id` is the only identity: a node without it is dropped and
   *     counted, never replaced by a name, formula, SMILES or index;
   *   - `layer` and `relation` are closed enums: an unknown value is dropped
   *     and counted, never guessed into the graph;
   *   - an edge needs BOTH endpoints to be rendered nodes and is not a
   *     self-loop; duplicate `edge_id`s are dropped, not merged;
   *   - `claim_status` outside the enum stays raw (see claimInfo);
   *   - `label` is display-only; a missing label falls back to the abbreviated
   *     node id, never to a chemical guess.
   */
  function mapGraphPayload(payload) {
    var out = {
      ok: false,
      schema: "",
      project_id: "",
      identity_kind: "",
      nodes: [],
      edges: [],
      counts: null,
      truncated: false,
      next_cursor: null,
      has_more: false,
      dropped: { nodes: 0, edges: 0 },
    };
    if (!payload || typeof payload !== "object") return out;
    out.schema = text(payload.schema);
    if (out.schema !== GRAPH_SCHEMA) return out;
    out.ok = true;
    out.project_id = text(payload.project_id);
    out.identity_kind = text(payload.identity_kind);

    var seenNodes = Object.create(null);
    (Array.isArray(payload.nodes) ? payload.nodes : []).forEach(function (raw) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) { out.dropped.nodes += 1; return; }
      var nodeId = text(raw.node_id);
      if (!nodeId || seenNodes[nodeId]) { out.dropped.nodes += 1; return; }
      var layer = text(raw.layer);
      if (LAYER_KEYS.indexOf(layer) === -1) { out.dropped.nodes += 1; return; }
      seenNodes[nodeId] = true;
      var task = raw.task_ref && typeof raw.task_ref === "object" && !Array.isArray(raw.task_ref) ? raw.task_ref : null;
      var wireLabel = text(raw.label);
      out.nodes.push({
        id: nodeId,
        node_id: nodeId,
        layer: layer,
        // `labelled` keeps the difference between "the backend sent no name" and
        // "the backend sent this name": the main graph shows 未命名物种 for the
        // former instead of promoting the abbreviated id to a user name.
        labelled: wireLabel !== "",
        label: wireLabel || abbreviated(nodeId),
        main_label: wireLabel,
        identity_kind: text(raw.identity_kind),
        molecule_key: text(raw.molecule_identity_key),
        structure_checksum: text(raw.structure_checksum),
        revision: (typeof raw.revision === "number" && isFinite(raw.revision)) ? raw.revision : null,
        claim: claimInfo(raw.claim_status),
        task: task ? {
          jobId: text(task.job_id),
          attempt: (typeof task.attempt === "number" && isFinite(task.attempt)) ? task.attempt : null,
          taskId: text(task.task_id),
        } : null,
        metadata: (raw.metadata && typeof raw.metadata === "object" && !Array.isArray(raw.metadata)) ? raw.metadata : {},
        parent: null,
      });
    });

    var seenEdges = Object.create(null);
    (Array.isArray(payload.edges) ? payload.edges : []).forEach(function (raw) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) { out.dropped.edges += 1; return; }
      var relation = text(raw.relation);
      if (RELATION_KEYS.indexOf(relation) === -1) { out.dropped.edges += 1; return; }
      var from = text(raw.from);
      var to = text(raw.to);
      if (!seenNodes[from] || !seenNodes[to] || from === to) { out.dropped.edges += 1; return; }
      var edgeId = text(raw.edge_id) || (relation + ":" + from + ">" + to);
      if (seenEdges[edgeId]) { out.dropped.edges += 1; return; }
      seenEdges[edgeId] = true;
      out.edges.push({
        id: edgeId,
        edge_id: text(raw.edge_id),
        relation: relation,
        from: from,
        to: to,
        label: text(raw.label),
        evidence_ref: text(raw.evidence_ref),
        // A comparable barrier is ONLY the one the backend persisted with every
        // field a reader needs (kind, value, unit, reference state, method
        // entry). Anything less maps to null and the capsule says the evidence
        // is missing — never 0, never an example value.
        barrier: comparableBarrier(raw.barrier),
      });
    });

    out.counts = graphCounts(payload.counts);
    out.truncated = payload.truncated === true;
    out.next_cursor = payload.next_cursor == null || payload.next_cursor === ""
      ? null : String(payload.next_cursor);
    out.has_more = out.truncated === true && out.next_cursor !== null;
    return out;
  }

  /** Distinct referencing task ids of one or more nodes, in wire order. */
  function taskJobIds() {
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < arguments.length; i += 1) {
      var value = arguments[i];
      if (!value) continue;
      var nodes = Array.isArray(value) ? value : [value];
      nodes.forEach(function (node) {
        var jobId = node && node.task ? node.task.jobId : "";
        if (jobId && !seen[jobId]) { seen[jobId] = true; out.push(jobId); }
      });
    }
    return out;
  }

  /**
   * Species lanes + their members. Nesting uses ONLY the identity the backend
   * already grouped by (`molecule_identity_key` equality) — never a name,
   * SMILES or InChIKey comparison (contract §7.1/§7.2). A node whose key is
   * absent, or whose key has no species anchor, stays in the unassigned band:
   * membership is never inferred. `task_attempt` nodes are never nested; they are
   * the tertiary band.
   */
  function groupGraph(mapped) {
    mapped = mapped || {};
    var nodes = Array.isArray(mapped.nodes) ? mapped.nodes : [];
    var edges = Array.isArray(mapped.edges) ? mapped.edges : [];
    var byId = Object.create(null);
    var laneById = Object.create(null);
    var lanes = [];
    nodes.forEach(function (node) {
      byId[node.id] = node;
      if (node.layer !== "species") return;
      var lane = { id: node.id, node: node, children: [] };
      laneById[node.id] = lane;
      lanes.push(lane);
    });
    var anchorByKey = Object.create(null);
    lanes.forEach(function (lane) {
      var key = lane.node.molecule_key;
      if (key && !anchorByKey[key]) anchorByKey[key] = lane;
    });
    var orphans = { structure: [], conformer: [], transition_state: [] };
    var tasks = [];
    nodes.forEach(function (node) {
      if (node.layer === "species") return;
      if (node.layer === "task_attempt") { tasks.push(node); return; }
      var anchor = node.molecule_key ? anchorByKey[node.molecule_key] : null;
      if (anchor && anchor.id !== node.id) {
        node.parent = anchor.id;
        anchor.children.push(node);
        return;
      }
      node.parent = null;
      if (orphans[node.layer]) orphans[node.layer].push(node);
    });
    return {
      schema: mapped.schema,
      project_id: mapped.project_id,
      identity_kind: mapped.identity_kind,
      counts: mapped.counts || null,
      nodes: nodes,
      edges: edges,
      lanes: lanes,
      orphans: orphans,
      tasks: tasks,
      byId: byId,
      laneById: laneById,
      truncated: mapped.truncated === true,
      next_cursor: mapped.next_cursor || null,
      dropped: mapped.dropped || { nodes: 0, edges: 0 },
    };
  }

  /** Height of one species lane: header + a 2-column child grid. */
  function laneHeight(childCount) {
    var rows = Math.ceil((Number(childCount) || 0) / CHILD_COLS);
    if (!rows) return LANE_PAD * 2 + HEADER_H;
    return LANE_PAD * 2 + HEADER_H + CHILD_TOP + rows * CHILD_H + (rows - 1) * CHILD_GAP_Y;
  }

  function laneBits(lane) {
    var bits = [];
    if (lane.children.length) {
      bits.push(t("next.network.count.structures", { count: lane.children.length }));
    }
    var jobs = taskJobIds(lane.node, lane.children);
    if (jobs.length) bits.push(t("next.network.count.task_attempts", { count: jobs.length }));
    var claim = claimText(lane.node.claim);
    if (claim) bits.push(claim);
    return bits;
  }

  /**
   * Deterministic geometry for the whole graph: species lanes in a wrapped grid,
   * their members nested inside, then the unassigned structure / conformer /
   * transition-state bands and finally the tertiary task band.
   *
   * Called ONCE per payload. It reads no viewport value, no selection and no
   * expansion state, so selecting, filtering or expanding cannot move a node
   * (that is the whole "no layout thrash" requirement, structurally).
   */
  function layoutLayered(grouped) {
    grouped = grouped || {};
    var lanes = Array.isArray(grouped.lanes) ? grouped.lanes : [];
    var orphans = grouped.orphans || { structure: [], conformer: [], transition_state: [] };
    var tasks = Array.isArray(grouped.tasks) ? grouped.tasks : [];
    var positions = Object.create(null);
    var laneBoxes = [];
    var bands = [];
    var width = 0;
    var height = 0;
    var laneCols = Math.max(1, Math.min(LANE_COLS_MAX, lanes.length));

    var cells = lanes.map(function (lane, index) {
      return {
        lane: lane,
        col: index % laneCols,
        row: Math.floor(index / laneCols),
        height: laneHeight(lane.children.length),
      };
    });
    var rowHeights = [];
    cells.forEach(function (cell) {
      rowHeights[cell.row] = Math.max(rowHeights[cell.row] || 0, cell.height);
    });
    var rowTops = [];
    var cursorY = 0;
    for (var row = 0; row < rowHeights.length; row += 1) {
      rowTops[row] = cursorY;
      cursorY += (rowHeights[row] || 0) + LANE_GAP_Y;
    }

    cells.forEach(function (cell) {
      var lane = cell.lane;
      var x = cell.col * (LANE_W + LANE_GAP_X);
      var top = rowTops[cell.row] || 0;
      laneBoxes.push({ id: lane.id, x: x, y: top, w: LANE_W, h: cell.height });
      // The species object box is the main-graph node: 120—220 × 42 px.
      positions[lane.id] = {
        x: x + LANE_W / 2,
        y: top + LANE_PAD + SPECIES_H / 2,
        w: SPECIES_W,
        h: SPECIES_H,
      };
      positions["lane:" + lane.id] = {
        x: x + LANE_W / 2,
        y: top + cell.height / 2,
        w: LANE_W,
        h: cell.height,
      };
      var cols = Math.min(CHILD_COLS, Math.max(1, lane.children.length));
      var innerW = LANE_W - LANE_PAD * 2;
      var gridW = cols * CHILD_W + (cols - 1) * CHILD_GAP_X;
      var startX = x + LANE_PAD + (innerW - gridW) / 2;
      lane.children.forEach(function (child, index) {
        var childRow = Math.floor(index / CHILD_COLS);
        var childCol = index % CHILD_COLS;
        positions[child.id] = {
          x: startX + childCol * (CHILD_W + CHILD_GAP_X) + CHILD_W / 2,
          y: top + LANE_PAD + HEADER_H + CHILD_TOP +
            childRow * (CHILD_H + CHILD_GAP_Y) + CHILD_H / 2,
          w: CHILD_W,
          h: CHILD_H,
        };
      });
      width = Math.max(width, x + LANE_W);
      height = Math.max(height, top + cell.height);
    });

    var laneRowWidth = laneCols * LANE_W + Math.max(0, laneCols - 1) * LANE_GAP_X;
    var bandWidth = Math.max(laneRowWidth, 720);
    var bandY = lanes.length ? height + LANE_GAP_Y + BAND_GAP_Y : 0;

    function placeBand(key, items, cellW, cellH) {
      if (!items.length) return;
      var cols = Math.max(1, Math.floor((bandWidth + BAND_CELL_GAP_X) / (cellW + BAND_CELL_GAP_X)));
      var rows = Math.ceil(items.length / cols);
      var bandH = BAND_TITLE_H + rows * cellH + (rows - 1) * BAND_CELL_GAP_Y + 8;
      bands.push({ key: key, x: 0, y: bandY, w: bandWidth, h: bandH, count: items.length });
      items.forEach(function (item, index) {
        var itemRow = Math.floor(index / cols);
        var itemCol = index % cols;
        positions[item.id] = {
          x: itemCol * (cellW + BAND_CELL_GAP_X) + cellW / 2,
          y: bandY + BAND_TITLE_H + itemRow * (cellH + BAND_CELL_GAP_Y) + cellH / 2,
          w: cellW,
          h: cellH,
        };
      });
      bandY += bandH + BAND_GAP_Y;
      width = Math.max(width, bandWidth);
      height = Math.max(height, bandY - BAND_GAP_Y);
    }

    placeBand("structures", orphans.structure || [], CHILD_W, CHILD_H);
    placeBand("conformers", orphans.conformer || [], CHILD_W, CHILD_H);
    placeBand("ts", orphans.transition_state || [], CHILD_W, CHILD_H);
    placeBand("tasks", tasks, TASK_W, TASK_H);

    return {
      positions: positions,
      lanes: laneBoxes,
      bands: bands,
      width: Math.max(width, 320),
      height: Math.max(height, 200),
    };
  }

  function nodeLabelText(node, lane) {
    var lines = [];
    if (node.layer === "species") {
      lines.push("▾ " + node.label);
      var bits = lane ? laneBits(lane) : [];
      if (bits.length) lines.push(bits.join(" · "));
      return lines.join("\n");
    }
    lines.push(node.label);
    var meta = [t("next.network.layer." + node.layer)];
    var claim = claimText(node.claim);
    if (claim) meta.push(claim);
    lines.push(meta.join(" · "));
    return lines.join("\n");
  }

  /** Collapsed lanes keep their at-a-glance counts — that is the point of them. */
  function collapsedLabelText(node, lane) {
    if (node.layer !== "species" || !lane) return "";
    var bits = laneBits(lane);
    var lines = ["▸ " + node.label];
    if (bits.length) lines.push(bits.join(" · "));
    return lines.join("\n");
  }

  /** Accessible name: the user name PLUS a read-only identifier, so duplicate
   *  names stay distinguishable in the a11y tree. A name never participates in
   *  identity — the identifier is display-only and the id stays authoritative. */
  function accessibleName(node) {
    if (!node) return "";
    var name = displayName(node);
    var identity = text(node.id);
    if (!identity || identity === name) return name;
    return name + " · " + t("next.network.identity_hint", { id: abbreviated(identity) });
  }

  /** Presentation classes of one element: `is-main` XOR `is-expert`, plus the
   *  one view the element belongs to.
   *  @param {"expert"|"mark"|null} layerOf "expert" = only in the expert layers,
   *    "mark" = main-graph decoration only, null = visible in BOTH views. */
  function presentationClasses(classes, presentation, layerOf) {
    var list = Array.isArray(classes) ? classes : [];
    if (presentation === "expert") list.push("is-expert");
    else list.push("is-main");
    if (layerOf === "expert") list.push("is-expert-only");
    if (layerOf === "mark") list.push("is-main-only");
    return list;
  }

  /** Cytoscape projection of the layered graph (preset positions, no layout).
   *
   * `options.presentation` ("main" default | "expert") is a PRESENTATION
   * transform only: every node and edge is still emitted, the expert-only ones
   * simply carry `is-expert-only` and are hidden by CSS in the main graph. No
   * record is dropped from the model and the accessible tree keeps them all.
   *
   * Marks are real canvas objects too — the alternative (drawing corners inside
   * a Cytoscape label) would put the status into the name, which is exactly
   * what the main graph must not do.
   */
  function layeredElements(grouped, layout, options) {
    options = options || {};
    var presentation = options.presentation === "expert" ? "expert" : "main";
    var reactions = Array.isArray(options.reactions) ? options.reactions : tsReactions(grouped);
    var junctionTs = Object.create(null);
    reactions.forEach(function (reaction) { if (reaction.junction) junctionTs[reaction.id] = true; });
    var elements = [];
    layout = layout || { positions: Object.create(null), lanes: [], bands: [] };
    (layout.lanes || []).forEach(function (box) {
      elements.push({
        group: "nodes",
        data: { id: "lane:" + box.id, kind: "lane", w: box.w, h: box.h, label: "" },
        classes: presentationClasses(["is-lane"], presentation, "expert"),
        selectable: false,
        position: { x: box.x + box.w / 2, y: box.y + box.h / 2 },
      });
    });
    (layout.bands || []).forEach(function (band) {
      elements.push({
        group: "nodes",
        data: { id: "bandbox:" + band.key, kind: "band", w: band.w, h: band.h, label: "" },
        classes: presentationClasses(["is-band-box"], presentation, "expert"),
        selectable: false,
        position: { x: band.x + band.w / 2, y: band.y + band.h / 2 },
      });
      elements.push({
        group: "nodes",
        data: {
          id: "band:" + band.key,
          kind: "band",
          w: band.w,
          h: BAND_TITLE_H,
          label: t("next.network.band." + band.key),
        },
        classes: presentationClasses(["is-band-title"], presentation, "expert"),
        selectable: false,
        position: { x: band.x + band.w / 2, y: band.y + BAND_TITLE_H / 2 },
      });
    });
    grouped.nodes.forEach(function (node) {
      var point = layout.positions[node.id];
      if (!point) return;
      var lane = node.parent ? grouped.laneById[node.parent]
        : (node.layer === "species" ? grouped.laneById[node.id] : null);
      var reaction = node.layer === "transition_state" ? reactionById(reactions, node.id) : null;
      elements.push({
        group: "nodes",
        data: {
          id: node.id,
          nodeId: node.id,
          w: point.w,
          h: point.h,
          // `label` keeps the expert text in BOTH presentations (the inspector
          // and the tree read it); the main graph swaps to `mainLabel`/`capsuleLabel`
          // through CSS, so switching never rewrites data.
          label: nodeLabelText(node, lane),
          collapsedLabel: collapsedLabelText(node, lane),
          mainLabel: displayName(node),
          ariaLabel: accessibleName(node),
          capsuleLabel: node.layer === "transition_state" ? capsuleLabel(reaction) : "",
          junction: reaction && reaction.junction ? "true" : "",
          layer: node.layer,
          claim: node.claim.key,
        },
        classes: presentationClasses(
          ["is-" + node.layer, "is-claim-" + node.claim.key],
          presentation,
          EXPERT_ONLY_LAYERS[node.layer] ? "expert" : null
        ),
        position: { x: point.x, y: point.y },
      });

      if (node.layer !== "species") return;
      // Corner mark (type / charge-spin) and status marker: separate, small,
      // non-selectable canvas objects so the node label stays the plain name.
      var corner = cornerMark(node);
      if (corner) {
        elements.push({
          group: "nodes",
          data: {
            id: "mark:corner:" + node.id, kind: "mark", w: 22, h: 14, label: corner,
            proxyNodeId: node.id, mark: "corner",
          },
          classes: presentationClasses(["is-mark", "is-mark-corner"], presentation, "mark"),
          selectable: false,
          position: { x: point.x + point.w / 2 - 12, y: point.y - point.h / 2 + 8 },
        });
      }
      var status = statusMark(node);
      if (status) {
        elements.push({
          group: "nodes",
          data: {
            id: "mark:status:" + node.id, kind: "mark", w: 18, h: 14, label: status,
            proxyNodeId: node.id, mark: "status",
          },
          classes: presentationClasses(["is-mark", "is-mark-status"], presentation, "mark"),
          selectable: false,
          position: { x: point.x + point.w / 2 - 12, y: point.y + point.h / 2 - 8 },
        });
      }
    });

    // Reaction junctions: one per multi-participant reaction, at the meeting
    // point between the two sides. It never merges two transition states.
    reactions.forEach(function (reaction) {
      if (!reaction.junction) return;
      var left = midpointOf(centroid(reaction.reactants, layout.positions),
        layout.positions[reaction.id]);
      var right = midpointOf(centroid(reaction.products, layout.positions),
        layout.positions[reaction.id]);
      var point = midpointOf(left, right) || layout.positions[reaction.id];
      if (!point) return;
      elements.push({
        group: "nodes",
        data: {
          id: "junction:" + reaction.id, kind: "junction", w: 104, h: 22,
          label: t("next.network.ts.junction"), note: t("next.network.ts.junction_note"),
          proxyNodeId: reaction.id, mark: "junction",
        },
        classes: presentationClasses(["is-junction-mark"], presentation, "mark"),
        selectable: false,
        position: { x: point.x, y: point.y },
      });
    });

    grouped.edges.forEach(function (edge) {
      var classes = ["is-relation-" + edge.relation];
      // A junction reaction edge carries no binary arrowhead: the stoichometry
      // is expressed by the junction, not by compressing it into one arrow.
      if (junctionTs[edge.from] || junctionTs[edge.to]) classes.push("is-junction");
      elements.push({
        group: "edges",
        data: {
          id: edge.id,
          edgeId: edge.id,
          source: edge.from,
          target: edge.to,
          relation: edge.relation,
          label: t("next.network.relation." + edge.relation),
          junction: junctionTs[edge.from] || junctionTs[edge.to] ? "true" : "",
        },
        classes: presentationClasses(
          classes,
          presentation,
          EXPERT_ONLY_RELATIONS[edge.relation] ? "expert" : null
        ),
      });
    });
    return elements;
  }

  /** Undirected adjacency of rendered nodes (focus-neighbourhood lookups). */
  function adjacencyOf(grouped) {
    var map = Object.create(null);
    (grouped.edges || []).forEach(function (edge) {
      (map[edge.from] || (map[edge.from] = [])).push(edge.to);
      (map[edge.to] || (map[edge.to] = [])).push(edge.from);
    });
    return map;
  }

  function matchesQuery(node, query) {
    if (!query) return true;
    var label = node.label || "";
    var id = node.id || "";
    return label.toLowerCase().indexOf(query) !== -1 || id.toLowerCase().indexOf(query) !== -1;
  }

  /**
   * Visibility model for one interaction state (layer chips, relation chips,
   * label text, per-species expansion, focus neighbourhood). Pure and cheap; the
   * canvas turns it into `is-hidden` / `is-dimmed` classes, so filtering and
   * expanding never run a layout.
   */
  function visibleState(grouped, options) {
    options = options || {};
    var layers = options.layers || {};
    var relations = options.relations || {};
    var expanded = options.expanded || {};
    var query = String(options.text || "").trim().toLowerCase();
    var hiddenNodes = Object.create(null);
    var hiddenEdges = Object.create(null);
    var dimNodes = Object.create(null);
    var dimEdges = Object.create(null);

    grouped.nodes.forEach(function (node) {
      if (layers[node.layer] === false) { hiddenNodes[node.id] = true; return; }
      if (node.parent && expanded[node.parent] === false) { hiddenNodes[node.id] = true; return; }
      if (!matchesQuery(node, query)) {
        // A species stays visible when one of its members matches the query, so
        // a hit is never shown without its anchor.
        var lane = node.layer === "species" ? grouped.laneById[node.id] : null;
        var memberHit = false;
        if (lane) {
          for (var i = 0; i < lane.children.length; i += 1) {
            if (matchesQuery(lane.children[i], query)) { memberHit = true; break; }
          }
        }
        if (!memberHit) hiddenNodes[node.id] = true;
      }
    });

    grouped.edges.forEach(function (edge) {
      if (relations[edge.relation] === false) { hiddenEdges[edge.id] = true; return; }
      if (hiddenNodes[edge.from] || hiddenNodes[edge.to]) hiddenEdges[edge.id] = true;
    });

    if (options.focus && options.focusId) {
      var keep = Object.create(null);
      keep[options.focusId] = true;
      var neighbours = adjacencyOf(grouped);
      (neighbours[options.focusId] || []).forEach(function (id) { keep[id] = true; });
      var focusNode = grouped.byId[options.focusId];
      if (focusNode && focusNode.parent) keep[focusNode.parent] = true;
      var lane = grouped.laneById[options.focusId];
      if (lane) lane.children.forEach(function (child) { keep[child.id] = true; });
      grouped.nodes.forEach(function (node) { if (!keep[node.id]) dimNodes[node.id] = true; });
      grouped.edges.forEach(function (edge) {
        if (hiddenEdges[edge.id]) return;
        if (!keep[edge.from] && !keep[edge.to]) dimEdges[edge.id] = true;
      });
    }

    return {
      hiddenNodes: hiddenNodes,
      hiddenEdges: hiddenEdges,
      dimNodes: dimNodes,
      dimEdges: dimEdges,
      visibleCount: grouped.nodes.length - Object.keys(hiddenNodes).length,
    };
  }

  /** Transport failure (no HTTP answer) or an explicit 503 → 未连接, not empty. */
  function isDisconnected(error) {
    if (!error) return false;
    var status = error.status != null ? Number(error.status)
      : (error.body && error.body.status != null ? Number(error.body.status) : NaN);
    if (status !== status) return true; // NaN: no HTTP response at all
    if (status === 0 || status === 503) return true;
    var code = typeof error.code === "string" ? error.code : "";
    return code === "unavailable" || code === "ECONNREFUSED" || code === "ENOTFOUND";
  }

  /* ── mini network cache: the single publisher (plan §13.16.7) ─────────
   *
   * The Validation surface draws a 260×180 first-order neighbourhood of the
   * focused object from data that is ALREADY on screen here. It must never
   * issue a second project-network request and never run a second layout.
   *
   * `window.ACPNetworkCache` is published exactly like `window.ACPViewerSlot`
   * (molecule-viewer) and `window.ACPGeometryStore`: this module is the only
   * WRITER, a consumer only calls `peek`. Consequences that are part of the
   * contract:
   *   - `peek` is SYNCHRONOUS and cache-only. No transport call, no promise, no
   *     retry lives on that path: a miss is a miss;
   *   - the entry is scoped to ONE project. A `peek` for another project is a
   *     miss even when a clear point was somehow skipped, so project A's graph
   *     can never be served to project B;
   *   - `version` only moves when the payload really changes (the same payload
   *     re-rendered keeps its version); `updatedAt` is informational only and
   *     is never read to make a decision;
   *   - `clear(reason)` drops the entry on a project switch, on unmount and on
   *     an error where the graph is unknown.
   */
  var CACHE_ID_MAX = 160;
  var CACHE_LABEL_MAX = 120;
  var CACHE_KIND_MAX = 40;
  // Defensive bound. A project graph is read page by page (LIMIT per page), so
  // the cache never has to hold more than this; a runaway payload is truncated
  // rather than kept whole.
  var CACHE_MAX_NODES = 1024;
  var CACHE_MAX_EDGES = 2048;

  function cacheText(value, max) {
    if (value == null) return "";
    var out = String(value);
    return out.length > max ? out.slice(0, max) : out;
  }

  /** `focus` may be `{kind, id}`, a bare id, or nothing. Always normalized. */
  function cacheFocus(focus) {
    if (focus == null) return null;
    if (typeof focus === "object" && !Array.isArray(focus)) {
      var id = focus.id == null ? "" : String(focus.id);
      if (!id) return null;
      return { kind: cacheText(focus.kind, CACHE_KIND_MAX), id: cacheText(id, CACHE_ID_MAX) };
    }
    var raw = String(focus);
    return raw ? { kind: "", id: cacheText(raw, CACHE_ID_MAX) } : null;
  }

  function cacheNodeEntry(raw) {
    if (!raw || typeof raw !== "object") return null;
    var id = cacheText(raw.id, CACHE_ID_MAX).trim();
    if (!id) return null;
    return { id: id, label: cacheText(raw.label, CACHE_LABEL_MAX), kind: cacheText(raw.kind, CACHE_KIND_MAX) };
  }

  function cacheEdgeEntry(raw, ids) {
    if (!raw || typeof raw !== "object") return null;
    var source = cacheText(raw.source, CACHE_ID_MAX).trim();
    var target = cacheText(raw.target, CACHE_ID_MAX).trim();
    if (!source || !target || source === target) return null;
    if (ids && (!ids[source] || !ids[target])) return null;
    return { source: source, target: target, label: cacheText(raw.label, CACHE_LABEL_MAX) };
  }

  /**
   * The published object. One instance per page: the module owns it, the
   * Validation mini map only reads it.
   */
  function createNetworkCache() {
    var entry = null;
    var version = 0;
    var signature = "";
    var reads = 0;
    var misses = 0;
    var puts = 0;
    var clears = 0;
    var lastClear = "";

    function projectScope(value) {
      return value == null ? "" : String(value);
    }
    function stamp() {
      try { return new Date().toISOString(); } catch (error) { return ""; }
    }
    function copyNodes(list) {
      return list.map(function (node) { return { id: node.id, label: node.label, kind: node.kind }; });
    }
    function copyEdges(list) {
      return list.map(function (edge) { return { source: edge.source, target: edge.target, label: edge.label }; });
    }
    function stats() {
      return {
        reads: reads,
        misses: misses,
        puts: puts,
        clears: clears,
        version: version,
        projectId: entry ? entry.projectId : null,
        nodes: entry ? entry.nodes.length : 0,
        edges: entry ? entry.edges.length : 0,
        lastClear: lastClear,
      };
    }

    return {
      /**
       * Cache-only read. NEVER issues a request: when the entry is missing, the
       * project does not match, or no project was named, the answer is `null`.
       */
      peek: function (query) {
        query = query || {};
        var projectId = projectScope(query.projectId);
        if (!entry || !projectId || entry.projectId !== projectId) {
          misses += 1;
          return null;
        }
        reads += 1;
        return {
          projectId: entry.projectId,
          version: entry.version,
          updatedAt: entry.updatedAt,
          // The query is echoed back so a caller can confirm which focus the
          // neighbourhood it draws belongs to.
          focus: cacheFocus(query.focus),
          nodes: copyNodes(entry.nodes),
          edges: copyEdges(entry.edges),
        };
      },
      /**
       * Store the last successfully rendered graph payload. An empty graph IS a
       * rendered answer (the surface states "no objects"), so it is stored too;
       * a payload with no project scope is not stored at all.
       */
      put: function (payload) {
        payload = payload || {};
        var projectId = projectScope(payload.projectId);
        if (!projectId) return null;
        var ids = Object.create(null);
        var nodes = [];
        (Array.isArray(payload.nodes) ? payload.nodes : []).forEach(function (raw) {
          if (nodes.length >= CACHE_MAX_NODES) return;
          var node = cacheNodeEntry(raw);
          if (!node || ids[node.id]) return;
          ids[node.id] = true;
          nodes.push(node);
        });
        var edges = [];
        (Array.isArray(payload.edges) ? payload.edges : []).forEach(function (raw) {
          if (edges.length >= CACHE_MAX_EDGES) return;
          var edge = cacheEdgeEntry(raw, ids);
          if (edge) edges.push(edge);
        });
        var next = JSON.stringify({ projectId: projectId, nodes: nodes, edges: edges });
        if (next !== signature) {
          version += 1;
          signature = next;
        }
        entry = {
          projectId: projectId,
          version: version,
          updatedAt: stamp(),
          nodes: nodes,
          edges: edges,
        };
        puts += 1;
        return { projectId: projectId, version: version };
      },
      /** Drop the entry. Reasons are diagnostic only — never a decision input. */
      clear: function (reason) {
        entry = null;
        signature = "";
        clears += 1;
        lastClear = reason == null ? "" : String(reason);
        return stats();
      },
      stats: stats,
    };
  }

  var networkCache = createNetworkCache();
  // Published like `window.ACPViewerSlot`: one writer, read-only consumers.
  window.ACPNetworkCache = networkCache;

  /** The cached shape of a rendered graph.v1 model (display fields only). */
  function cacheNodesFromMapped(nodes) {
    return (Array.isArray(nodes) ? nodes : []).map(function (node) {
      return { id: node.id, label: node.label, kind: node.layer };
    });
  }
  function cacheEdgesFromMapped(edges) {
    return (Array.isArray(edges) ? edges : []).map(function (edge) {
      return { source: edge.from, target: edge.to, label: edge.label || edge.relation };
    });
  }
  /** The cached shape of a rendered legacy B0/B1 projection. */
  function cacheNodesFromLegacy(nodes) {
    return (Array.isArray(nodes) ? nodes : []).map(function (node) {
      return { id: node.node_id, label: node.label, kind: node.role || node.identity_kind };
    });
  }
  function cacheEdgesFromLegacy(edges) {
    return (Array.isArray(edges) ? edges : []).map(function (edge) {
      return { source: edge.source_state_id, target: edge.sink_state_id, label: edge.relation };
    });
  }

  /* ── module ────────────────────────────────────────────────────────── */

  function createReactionNetwork(deps) {
    deps = deps || {};
    var doc = deps.doc || (typeof document !== "undefined" ? document : null);
    var requestFn = deps.request || (typeof window !== "undefined" && window.ACPClient && window.ACPClient.transport
      ? function (path, opts) { return window.ACPClient.transport.request(path, opts); }
      : null);
    var context = deps.context || null;
    // Optional adapter seam: same wire payload as the HTTP read.
    var networkSource = deps.networkSource || null;
    // Optional layered-graph reader ({fetchGraph}) — the client query module is
    // picked up from window.ACPClient when no adapter is injected.
    var graphSource = deps.graphSource || null;
    var commandsApi = deps.commands || null;
    var cytoscapeFn = deps.cytoscape || (typeof window !== "undefined" ? window.cytoscape : null);
    var cytoscapeElkExtension = deps.cytoscapeElk || (typeof window !== "undefined" ? window.cytoscapeElk : null);
    // Optional read-only depiction cache. `peek({digest, version, theme})` must
    // be synchronous and side-effect free: a miss renders 二维结构暂不可用. There
    // is no prepare/QC/scan call anywhere in the hover path.
    var depictionSource = deps.depictionSource || null;

    var state = {
      generation: 0,
      mounted: false,
      disposed: false,
      suspended: false,
      host: null,
      hostEl: null,
      projectId: "",
      projectName: "",
      taskRef: null,
      studyId: "",
      network: null,
      identityKind: "",
      counts: { identified: null, unidentified: null },
      sourceKind: "",
      // "legacy" (B0/B1 structure-version network) or "graph_v1" (layered graph)
      schema: "",
      graphWire: null,
      graph: null,
      graphLayout: null,
      // One reaction per transition state (pure projection of the same edges).
      reactions: [],
      expanded: Object.create(null),
      filters: freshFilters(),
      focusMode: false,
      view: "graph",
      // UI-03: "main" (default minimal graph) | "expert" (all layers restored).
      presentation: "main",
      // "focus_only" (UI-03 default) | "legacy" (pre-UI-03 click semantics).
      clickCompat: DEFAULT_CLICK_COMPAT,
      // Frozen geometry: id → {x, y, w, h}. A data update only adds entries, so
      // a patch never moves an object the user is already looking at.
      positions: Object.create(null),
      // Hover preview bookkeeping. Nothing here can reach the request path.
      hover: { nodeId: "", timer: null, token: 0, visible: false, generation: 0, projectId: "" },
      depictionCache: Object.create(null),
      depictionCacheOrder: [],
      // Restored by resume(): centre / zoom / filters / expansion / focus.
      viewSnapshot: null,
      // Depiction cache key part (host theme). The cache is keyed by structure
      // digest + depiction version + theme, so a theme switch cannot reuse a
      // plate rendered for the other background.
      theme: deps.theme ? String(deps.theme) : "dark",
      // Explanation shown when the focused object left the graph.
      focusLost: null,
      legendCollapsed: false,
      truncationDismissed: false,
      loadingMore: false,
      notice: "",
      widthBucket: "wide",
      listRows: [],
      listCursor: 0,
      meta: null,
      lastQuery: null,
      selectedNodeId: null,
      selectedEdgeIndex: null,
      // graph_v1 selection: { kind: "node"|"edge"|"", id }
      selected: { kind: "", id: "" },
      ui: {},
      token: 0,
      cy: null,
      layout: null,
      layoutToken: 0,
      renderer: "svg",
      resizeObserver: null,
    };
    // UI-03 click compatibility. `deps.clickCompat` switches the graph_v1 click
    // semantics; the B0/B1 + legacy renderers always keep their shipped
    // behaviour (that renderer IS the compatibility surface).
    if (deps.clickCompat && CLICK_COMPAT_MODES[deps.clickCompat]) state.clickCompat = deps.clickCompat;
    var cleanup = [];

    function on(node, type, handler) {
      if (!node || typeof node.addEventListener !== "function") return;
      node.addEventListener(type, handler);
      cleanup.push(function () {
        if (typeof node.removeEventListener === "function") node.removeEventListener(type, handler);
      });
    }

    function buildDom() {
      var root = el(doc, "div", "acp-net");
      root.setAttribute("data-acp-module-state", "empty");
      root.setAttribute("data-module", MODULE_ID);
      root.setAttribute("data-net-width", state.widthBucket);

      var head = el(doc, "header", "acp-net-head");
      var sub = el(doc, "p", "acp-net-sub", "");
      head.appendChild(sub);
      head.hidden = true;
      root.appendChild(head);

      // Identity honesty banner: driven by `identity_kind`, never by guesswork.
      var source = el(doc, "p", "acp-net-source", "");
      source.hidden = true;
      root.appendChild(source);

      // Partial-result affordance (truncated payload) — dismissible, loadable.
      var partial = el(doc, "div", "acp-net-partial");
      partial.hidden = true;
      root.appendChild(partial);

      var stateNode = el(doc, "p", "acp-net-state", t("next.network.empty"));
      stateNode.setAttribute("aria-live", "polite");
      root.appendChild(stateNode);

      // Loading is a skeleton, not a spinner on a blank canvas.
      var skeleton = el(doc, "div", "acp-net-skeleton");
      skeleton.setAttribute("aria-hidden", "true");
      skeleton.hidden = true;
      for (var index = 0; index < 4; index += 1) {
        skeleton.appendChild(el(doc, "div", "acp-net-skeleton-row"));
      }
      root.appendChild(skeleton);

      // Empty state offers the next action instead of a dead canvas. Placed AFTER
      // the state node so the retry control stays the first button in the panel.
      var emptyActions = el(doc, "div", "acp-net-empty-actions");
      emptyActions.hidden = true;
      root.appendChild(emptyActions);

      var controls = el(doc, "div", "acp-net-controls");
      controls.hidden = true;
      root.appendChild(controls);

      var body = el(doc, "div", "acp-net-body");

      var viewport = el(doc, "div", "acp-net-viewport");
      viewport.hidden = true;
      viewport.setAttribute("data-acp-net-view", "graph");
      var tools = el(doc, "div", "acp-net-tools");
      tools.setAttribute("role", "toolbar");
      tools.setAttribute("aria-label", t("next.network.title"));

      function tool(action, labelKey, textValue, icon) {
        var button = el(doc, "button", "acp-net-tool" + (icon ? " acp-net-tool--icon" : ""), textValue);
        button.type = "button";
        button.setAttribute("data-net-action", action);
        button.setAttribute("aria-label", t(labelKey));
        button.setAttribute("title", t(labelKey));
        tools.appendChild(button);
        return button;
      }

      var zoomOut = tool("zoom-out", "next.network.zoom_out", "−", true);
      var zoomIn = tool("zoom-in", "next.network.zoom_in", "+", true);
      var fit = tool("fit", "next.network.fit_view", t("next.network.fit_view"), false);
      var relayout = tool("relayout", "next.network.relayout", t("next.network.relayout"), false);
      viewport.appendChild(tools);

      var canvas = el(doc, "div", "acp-net-canvas");
      canvas.setAttribute("role", "application");
      canvas.setAttribute("aria-label", t("next.network.aria.graph"));
      // Focusable: Esc must be able to hand focus back to the graph, and every
      // control has to be reachable by keyboard.
      canvas.setAttribute("tabindex", "0");
      viewport.appendChild(canvas);

      // Hover preview. Fixed 240 px wide, 216×136 light plate for the 2D
      // depiction; it is a read-only snapshot of already-prepared data.
      var hover = el(doc, "div", "acp-net-hover");
      hover.hidden = true;
      hover.setAttribute("data-net-hover", "empty");
      hover.setAttribute("role", "region");
      viewport.appendChild(hover);

      // Equivalent accessible view of the same data (keyboard traversal).
      var list = el(doc, "div", "acp-net-list");
      list.hidden = true;
      list.setAttribute("aria-label", t("next.network.aria.list"));

      body.appendChild(viewport);
      body.appendChild(list);
      root.appendChild(body);

      // Inspector: docked on wide layouts, a drawer below 850px (CSS).
      var detail = el(doc, "aside", "acp-net-detail acp-net-inspector");
      detail.hidden = true;
      detail.setAttribute("aria-label", t("next.network.inspector"));
      body.appendChild(detail);

      var hint = el(doc, "p", "acp-net-hint", t("next.network.hint"));
      hint.hidden = true;
      root.appendChild(hint);

      var live = el(doc, "p", "acp-net-live", "");
      live.setAttribute("role", "status");
      live.setAttribute("aria-live", "polite");
      live.setAttribute("aria-atomic", "true");
      root.appendChild(live);

      state.host.replaceChildren(root);
      state.ui = {
        root: root, head: head, sub: sub, source: source, partial: partial,
        viewport: viewport, tools: tools, canvas: canvas, stateNode: stateNode,
        skeleton: skeleton, emptyActions: emptyActions, controls: controls,
        body: body, list: list, detail: detail, hint: hint, live: live, hover: hover,
        zoomOut: zoomOut, zoomIn: zoomIn, fit: fit, relayout: relayout,
      };
      on(canvas, "click", onCanvasClick);
      on(canvas, "keydown", onCanvasKeydown);
      on(canvas, "mouseleave", function () { cancelHover(); });
      on(hover, "mouseenter", keepHover);
      on(hover, "mouseleave", function () { cancelHover(); });
      on(zoomOut, "click", function () { zoomGraph(1 / 1.25); });
      on(zoomIn, "click", function () { zoomGraph(1.25); });
      on(fit, "click", function () { fitGraph(); });
      on(relayout, "click", function () {
        // Explicit re-layout: the ONLY path that recomputes geometry.
        if (state.schema === "graph_v1") { recomputeLayout(); return; }
        runGraphLayout();
      });
      on(list, "keydown", onListKeydown);
      // Esc closes the hover preview and returns focus (document level so the
      // pointer can be anywhere over the canvas).
      if (doc && typeof doc.addEventListener === "function") {
        var escapeHandler = function (event) {
          if (!event || event.key !== "Escape" || state.disposed) return;
          if (!state.hover.visible) return;
          if (typeof event.preventDefault === "function") event.preventDefault();
          cancelHover({ restoreFocus: true });
          announce(t("next.network.aria.hover_closed"));
        };
        doc.addEventListener("keydown", escapeHandler);
        cleanup.push(function () { doc.removeEventListener("keydown", escapeHandler); });
      }
      buildControls();
    }

    /** Transient-DOM listener: the node is replaced on the next render, so it is
     *  deliberately NOT registered for teardown (no unbounded cleanup growth). */
    function bindOnce(node, type, handler) {
      if (!node || typeof node.addEventListener !== "function") return;
      node.addEventListener(type, handler);
    }

    function controlButton(action, labelKey, textValue) {
      var button = el(doc, "button", "acp-net-control", textValue);
      button.type = "button";
      button.setAttribute("data-net-action", action);
      button.setAttribute("aria-label", t(labelKey));
      button.setAttribute("title", t(labelKey));
      return button;
    }

    /**
     * Summary + filters + legend. Rebuilt on a language change (cheap) so every
     * visible string goes through the shell dictionary. The legend is a
     * persistent key, not a hover tooltip: the four relations and the five claim
     * states are named in text, never encoded by colour alone.
     */
    function buildControls() {
      var ui = state.ui;
      if (!ui.controls) return;
      ui.controls.replaceChildren();

      var summary = el(doc, "div", "acp-net-summary");
      var counts = el(doc, "p", "acp-net-counts", "");
      summary.appendChild(counts);
      var dropped = el(doc, "p", "acp-net-dropped", "");
      dropped.hidden = true;
      summary.appendChild(dropped);
      ui.controls.appendChild(summary);

      var toggles = el(doc, "div", "acp-net-toggles");
      var viewToggle = controlButton("view", "next.network.view.list", t("next.network.view.list"));
      viewToggle.setAttribute("aria-pressed", state.view === "list" ? "true" : "false");
      // Expert control: restores the full layering (presentation transform only).
      var presentationToggle = controlButton("presentation",
        state.presentation === "main" ? "next.network.presentation.more" : "next.network.presentation.fewer",
        state.presentation === "main"
          ? t("next.network.presentation.more") : t("next.network.presentation.fewer"));
      presentationToggle.setAttribute("aria-pressed", state.presentation === "expert" ? "true" : "false");
      presentationToggle.setAttribute("data-net-presentation", state.presentation);
      var focusToggle = controlButton("focus", "next.network.focus.on", t("next.network.focus.on"));
      focusToggle.setAttribute("aria-pressed", state.focusMode ? "true" : "false");
      var expandAll = controlButton("expand-all", "next.network.expand_all", t("next.network.expand_all"));
      var collapseAll = controlButton("collapse-all", "next.network.collapse_all", t("next.network.collapse_all"));
      var legendToggle = controlButton("legend", "next.network.legend.show", t("next.network.legend"));
      legendToggle.setAttribute("aria-expanded", state.legendCollapsed ? "false" : "true");
      [viewToggle, presentationToggle, focusToggle, expandAll, collapseAll, legendToggle].forEach(function (button) {
        toggles.appendChild(button);
      });
      ui.controls.appendChild(toggles);

      var filters = el(doc, "div", "acp-net-filters");
      filters.appendChild(el(doc, "span", "acp-net-filter-label", t("next.network.filter.layers")));
      var layerChips = {};
      LAYER_KEYS.forEach(function (key) {
        var chip = el(doc, "button", "acp-net-chip", t("next.network.layer." + key));
        chip.type = "button";
        chip.setAttribute("data-net-layer", key);
        chip.setAttribute("aria-pressed", state.filters.layers[key] === false ? "false" : "true");
        layerChips[key] = chip;
        filters.appendChild(chip);
      });
      filters.appendChild(el(doc, "span", "acp-net-filter-label", t("next.network.filter.relations")));
      var relationChips = {};
      RELATION_KEYS.forEach(function (key) {
        var chip = el(doc, "button", "acp-net-chip is-relation-" + key, t("next.network.relation." + key));
        chip.type = "button";
        chip.setAttribute("data-net-relation", key);
        chip.setAttribute("aria-pressed", state.filters.relations[key] === false ? "false" : "true");
        relationChips[key] = chip;
        filters.appendChild(chip);
      });
      var search = el(doc, "input", "acp-net-search");
      search.type = "text";
      search.value = state.filters.text;
      search.setAttribute("data-net-search", "1");
      search.setAttribute("aria-label", t("next.network.filter.search"));
      search.setAttribute("placeholder", t("next.network.filter.search_placeholder"));
      filters.appendChild(search);
      ui.controls.appendChild(filters);

      var legend = el(doc, "div", "acp-net-legend");
      legend.setAttribute("data-net-legend", state.legendCollapsed ? "collapsed" : "open");
      var relationGroup = el(doc, "div", "acp-net-legend-group");
      relationGroup.appendChild(el(doc, "p", "acp-net-legend-title", t("next.network.legend.edges")));
      RELATION_KEYS.forEach(function (key) {
        var item = el(doc, "div", "acp-net-legend-item");
        var swatch = el(doc, "span", "acp-net-swatch is-relation-" + key);
        swatch.setAttribute("aria-hidden", "true");
        item.appendChild(swatch);
        var copy = el(doc, "span", "acp-net-legend-copy");
        copy.appendChild(el(doc, "span", "acp-net-legend-name", t("next.network.relation." + key)));
        copy.appendChild(el(doc, "span", "acp-net-legend-note", t("next.network.relation." + key + ".note")));
        item.appendChild(copy);
        relationGroup.appendChild(item);
      });
      legend.appendChild(relationGroup);

      var claimGroup = el(doc, "div", "acp-net-legend-group");
      claimGroup.appendChild(el(doc, "p", "acp-net-legend-title", t("next.network.legend.claims")));
      ["supported", "refuted", "inconclusive", "not_evaluated", "none"].forEach(function (key) {
        var item = el(doc, "div", "acp-net-legend-item");
        var swatch = el(doc, "span", "acp-net-swatch is-claim-" + key);
        swatch.setAttribute("aria-hidden", "true");
        item.appendChild(swatch);
        var copy = el(doc, "span", "acp-net-legend-copy");
        copy.appendChild(el(doc, "span", "acp-net-legend-name", t("next.network.claim." + key)));
        item.appendChild(copy);
        claimGroup.appendChild(item);
      });
      legend.appendChild(claimGroup);
      ui.controls.appendChild(legend);

      ui.counts = counts;
      ui.dropped = dropped;
      ui.viewToggle = viewToggle;
      ui.presentationToggle = presentationToggle;
      ui.focusToggle = focusToggle;
      ui.expandAll = expandAll;
      ui.collapseAll = collapseAll;
      ui.legendToggle = legendToggle;
      ui.legend = legend;
      ui.search = search;
      ui.layerChips = layerChips;
      ui.relationChips = relationChips;

      on(viewToggle, "click", toggleView);
      on(presentationToggle, "click", togglePresentation);
      on(focusToggle, "click", toggleFocusMode);
      on(expandAll, "click", function () { setAllExpanded(true); });
      on(collapseAll, "click", function () { setAllExpanded(false); });
      on(legendToggle, "click", toggleLegend);
      LAYER_KEYS.forEach(function (key) {
        on(layerChips[key], "click", function () { toggleFilter("layers", key); });
      });
      RELATION_KEYS.forEach(function (key) {
        on(relationChips[key], "click", function () { toggleFilter("relations", key); });
      });
      on(search, "input", function () {
        state.filters.text = String(search.value || "");
        refreshVisibility();
        buildList();
      });
      ui.viewToggle.textContent = state.view === "list" ? t("next.network.view.graph") : t("next.network.view.list");
      ui.viewToggle.setAttribute("aria-label", ui.viewToggle.textContent);
      ui.focusToggle.textContent = state.focusMode ? t("next.network.focus.off") : t("next.network.focus.on");
      ui.focusToggle.setAttribute("aria-label", ui.focusToggle.textContent);
      syncLegendToggle();
      updateCountsLine();
    }

    /** Legend toggle copy. Below 1024 px the legend is a MENU (the panel width is
     *  the container's, not the window's), so the control announces a menu. */
    function syncLegendToggle() {
      var toggle = state.ui.legendToggle;
      if (!toggle) return;
      var menu = state.widthBucket === "narrow" || state.widthBucket === "compact";
      toggle.setAttribute("data-net-legend-menu", menu ? "menu" : "inline");
      toggle.setAttribute("aria-expanded", state.legendCollapsed ? "false" : "true");
      toggle.setAttribute("aria-label", menu
        ? (state.legendCollapsed ? t("next.network.legend.menu_open") : t("next.network.legend.menu_close"))
        : (state.legendCollapsed ? t("next.network.legend.show") : t("next.network.legend.hide")));
      toggle.setAttribute("title", t("next.network.legend." + (state.legendCollapsed ? "show" : "hide")));
    }

    /** Push the legend state to the DOM (collapsed = a menu below 1024 px). */
    function applyLegendState() {
      if (state.ui.legend) {
        state.ui.legend.setAttribute("data-net-legend", state.legendCollapsed ? "collapsed" : "open");
      }
      syncLegendToggle();
    }

    function toggleLegend() {
      state.legendCollapsed = !state.legendCollapsed;
      applyLegendState();
    }

    function collapseLegend() {
      if (state.legendCollapsed) return;
      state.legendCollapsed = true;
      applyLegendState();
    }

    function graphStyle() {
      return [
        { selector: "node", style: {
          width: 18, height: 18, shape: "ellipse",
          "background-color": "#8295a9", "border-width": 1.2, "border-color": "#c0ccda",
          label: "data(label)", color: "#e5edf5", "font-size": 11,
          "font-family": "SFMono-Regular, Consolas, monospace",
          "text-valign": "bottom", "text-halign": "center", "text-margin-y": 9,
          "text-wrap": "ellipsis", "text-max-width": 150,
          "text-background-color": "#0d1219", "text-background-opacity": 0.88,
          "text-background-padding": 3,
          "overlay-opacity": 0, "overlay-padding": 7,
        } },
        { selector: "node.is-reactant", style: { "background-color": "#559ff2", "border-color": "#8bc2ff" } },
        { selector: "node.is-product", style: { "background-color": "#4caf8b", "border-color": "#83d5b8" } },
        { selector: "node.is-ts", style: { shape: "diamond", width: 21, height: 21, "background-color": "#c79643", "border-color": "#e5bd72" } },
        { selector: "node.is-intermediate", style: { "background-color": "#9680c7", "border-color": "#c0afe8" } },
        { selector: "node:selected", style: {
          "background-color": "#4ea1ff", "border-color": "#e5f2ff", "border-width": 2.4,
          color: "#ffffff", "text-background-color": "#162b40", "text-background-opacity": 1,
        } },
        { selector: "edge", style: {
          width: 1.35, "line-color": "#5d7185", "target-arrow-color": "#7890a6",
          "target-arrow-shape": "triangle", "arrow-scale": 0.85,
          "curve-style": "bezier", "control-point-step-size": 48,
          label: "data(label)", color: "#a9b8c8", "font-size": 9,
          "font-family": "SFMono-Regular, Consolas, monospace",
          "text-background-color": "#0d1219", "text-background-opacity": 0.92,
          "text-background-padding": 3, "overlay-opacity": 0, "overlay-padding": 6,
        } },
        { selector: "edge:selected", style: {
          width: 2.2, "line-color": "#4ea1ff", "target-arrow-color": "#4ea1ff", color: "#d8ebff",
        } },
      ];
    }

    function destroyGraph() {
      state.layoutToken += 1;
      if (state.layout && typeof state.layout.stop === "function") {
        try { state.layout.stop(); } catch (e) { /* layout already finished */ }
      }
      state.layout = null;
      if (state.cy && typeof state.cy.destroy === "function") {
        try { state.cy.destroy(); } catch (e) { /* renderer already gone */ }
      }
      state.cy = null;
      if (state.ui.canvas && typeof state.ui.canvas.replaceChildren === "function") {
        state.ui.canvas.replaceChildren();
      }
    }

    function ensureElkRegistered() {
      if (!cytoscapeFn || !cytoscapeElkExtension || typeof cytoscapeFn.use !== "function") return false;
      if (elkRegistration.cytoscape !== cytoscapeFn || elkRegistration.extension !== cytoscapeElkExtension) {
        cytoscapeFn.use(cytoscapeElkExtension);
        elkRegistration = { cytoscape: cytoscapeFn, extension: cytoscapeElkExtension };
      }
      return true;
    }

    function fitGraph() {
      if (!state.cy) return;
      try {
        state.cy.resize();
        state.cy.fit(state.cy.elements(), FIT_PAD);
      } catch (e) { /* viewport may have been detached */ }
    }

    function zoomGraph(factor) {
      if (!state.cy) return;
      try {
        state.cy.zoom({
          level: state.cy.zoom() * factor,
          renderedPosition: { x: state.cy.width() / 2, y: state.cy.height() / 2 },
        });
      } catch (e) { /* viewport may have been detached */ }
    }

    function placeIsolatedGrid(cy) {
      if (!state.network || !cy) return;
      var isolatedIds = layout(state.network).isolated;
      if (!isolatedIds.length) return;
      var connected = cy.nodes().filter(function (node) { return isolatedIds.indexOf(node.id()) === -1; });
      var origin = { x: 0, y: 0 };
      if (connected.length) {
        var box = connected.boundingBox();
        origin = { x: box.x1, y: box.y2 + GRID_GAP };
      }
      var grid = isolatedGrid(isolatedIds, origin);
      isolatedIds.forEach(function (id) {
        var node = cy.getElementById(id);
        var p = grid.positions[id];
        if (node && p) node.position({ x: p.x, y: p.y });
      });
    }

    function runGraphLayout() {
      var cy = state.cy;
      if (!cy || !state.network) return;
      var graph = layout(state.network);
      var isolatedIds = graph.isolated;
      var connected = cy.nodes().filter(function (node) { return isolatedIds.indexOf(node.id()) === -1; });
      if (!connected.length) {
        if (state.ui.root) state.ui.root.setAttribute("data-net-layout", "grid");
        placeIsolatedGrid(cy);
        fitGraph();
        return;
      }
      var hasElk = false;
      try { hasElk = ensureElkRegistered(); } catch (e) { hasElk = false; }
      if (!hasElk) {
        if (state.ui.root) state.ui.root.setAttribute("data-net-layout", "preset");
        placeIsolatedGrid(cy);
        fitGraph();
        return;
      }
      var token = state.layoutToken + 1;
      state.layoutToken = token;
      if (state.ui.root) state.ui.root.setAttribute("data-net-layout", "elk");
      var layoutElements = connected.add(cy.edges());
      try {
        state.layout = layoutElements.layout({
          name: "elk",
          fit: false,
          animate: false,
          nodeDimensionsIncludeLabels: true,
          elk: elkOptions(),
          stop: function () {
            if (state.disposed || state.cy !== cy || state.layoutToken !== token) return;
            state.layout = null;
            placeIsolatedGrid(cy);
            fitGraph();
          },
        });
        state.layout.run();
      } catch (e) {
        state.layout = null;
        if (state.ui.root) state.ui.root.setAttribute("data-net-layout", "preset");
        placeIsolatedGrid(cy);
        fitGraph();
      }
    }

    function syncGraphSelection() {
      if (state.cy) {
        try {
          state.cy.elements().unselect();
          var id = state.selectedNodeId != null ? String(state.selectedNodeId)
            : (state.selectedEdgeIndex != null ? "edge_" + String(state.selectedEdgeIndex) : "");
          if (id) {
            var selected = state.cy.getElementById(id);
            if (selected && typeof selected.select === "function") selected.select();
          }
        } catch (e) { /* selection is visual only */ }
        return;
      }
      if (!state.network || !state.ui.canvas) return;
      var built = buildSvg(state.network, {
        selectedNodeId: state.selectedNodeId,
        selectedEdgeIndex: state.selectedEdgeIndex,
      });
      state.ui.canvas.innerHTML = built.svg;
    }

    function renderCytoscape() {
      var cy = cytoscapeFn({
        container: state.ui.canvas,
        elements: cytoscapeElements(state.network),
        style: graphStyle(),
        minZoom: 0.15,
        maxZoom: 3,
        wheelSensitivity: 0.2,
        zoomingEnabled: true,
        userZoomingEnabled: true,
        panningEnabled: true,
        userPanningEnabled: true,
        boxSelectionEnabled: false,
        autounselectify: true,
      });
      state.cy = cy;
      state.renderer = "cytoscape";
      state.ui.tools.hidden = false;
      if (state.ui.root) state.ui.root.setAttribute("data-net-renderer", "cytoscape");
      cy.on("tap", "node", function (event) {
        if (state.disposed || !event || !event.target) return;
        selectNode(event.target.data("nodeId"));
      });
      cy.on("tap", "edge", function (event) {
        if (state.disposed || !event || !event.target) return;
        selectEdge(Number(event.target.data("edgeIndex")));
      });
      syncGraphSelection();
      runGraphLayout();
    }

    /* ── layered graph renderer (acp3.chemistry.graph.v1) ─────────────── */

    /**
     * Style contract (never colour alone — every state below is also a text
     * token in the node/edge label or in the persistent legend):
     *   lineage            thin solid grey, "tee" terminator, label 谱系/Lineage
     *   shared_structure   dotted teal, no arrow, label 同结构/Shared structure
     *   verified_relation  solid 2px accent + triangle, label 已验证/Verified
     *   hypothesis         6/4 dashed amber + vee, label 假设/Hypothesis
     *   layer              shape: species=header chip, structure=rounded box,
     *                      conformer=cut corner, TS=hexagon, task=round tag
     *   claim              border colour/width: supported green, refuted red,
     *                      inconclusive amber, not evaluated neutral hairline,
     *                      none = no ring — always with the claim text in the label
     *
     * The literals below ARE the ACP palette values (bg-canvas #0e1419,
     * border #24303b, text #e5edf5, accent #4ea1ff, green #38c172, red #e55353,
     * amber #f2b84b, text-tertiary #6b7b8a, viewer-overlay #7fd4e6): a canvas
     * cannot resolve CSS custom properties, so the values are inlined here and
     * nowhere else outside css/workbench/base.css.
     */
    function layeredStyle() {
      return [
        { selector: "node", style: {
          width: "data(w)", height: "data(h)", shape: "round-rectangle",
          "background-color": "#141c26", "background-opacity": 1,
          "border-width": 1, "border-color": "#24303b",
          label: "data(label)", color: "#e5edf5", "font-size": 10,
          "font-family": "SFMono-Regular, Consolas, monospace",
          "text-valign": "center", "text-halign": "center",
          "text-wrap": "wrap", "text-max-width": "data(w)",
          "text-justification": "center", "line-height": 1.25,
          "overlay-opacity": 0, "overlay-padding": 6,
        } },
        { selector: "node.is-lane", style: {
          "background-color": "#0e1419", "background-opacity": 0.55,
          "border-width": 1, "border-color": "#24303b", "border-style": "dashed",
          label: "", events: "no",
        } },
        { selector: "node.is-band-box", style: {
          "background-color": "#0e1419", "background-opacity": 0.35,
          "border-width": 1, "border-color": "#1e2832", "border-style": "dashed",
          label: "", events: "no",
        } },
        { selector: "node.is-band-title", style: {
          "background-opacity": 0, "border-width": 0,
          "text-valign": "center", "text-halign": "left",
          "font-size": 11, color: "#b0bec8", events: "no",
        } },
        { selector: "node.is-species", style: {
          "background-color": "#16222f", "font-size": 11, "font-weight": "bold",
          "border-color": "#2c3d4d",
        } },
        { selector: "node.is-conformer", style: { shape: "cut-rectangle", "background-color": "#131b24" } },
        { selector: "node.is-transition_state", style: {
          shape: "hexagon", "background-color": "#221c10", "border-color": "#3a3020",
        } },
        { selector: "node.is-task_attempt", style: {
          shape: "round-tag", "background-color": "#101720", "font-size": 9.5,
        } },
        { selector: "node.is-claim-supported", style: { "border-color": "#38c172", "border-width": 2.4 } },
        { selector: "node.is-claim-refuted", style: { "border-color": "#e55353", "border-width": 2.4 } },
        { selector: "node.is-claim-inconclusive", style: { "border-color": "#f2b84b", "border-width": 2.4 } },
        { selector: "node.is-claim-not_evaluated", style: { "border-color": "#6b7b8a", "border-width": 1.6, "border-style": "dashed" } },
        { selector: "node.is-claim-unknown", style: { "border-color": "#6b7b8a", "border-width": 1.6, "border-style": "dotted" } },
        { selector: "node.is-collapsed", style: { label: "data(collapsedLabel)" } },
        // ── presentation transform (§13.16.6) ───────────────────────────
        // Expert-only layers (structures/conformers/tasks, lane + band chrome,
        // lineage/shared-structure edges) are hidden in the MAIN graph only.
        // The elements stay in the canvas, so restoring them is a class patch —
        // no request, no re-layout, no moved node.
        { selector: "node.is-main.is-expert-only", style: { display: "none" } },
        { selector: "edge.is-main.is-expert-only", style: { display: "none" } },
        { selector: "node.is-expert.is-main-only", style: { display: "none" } },
        // Main graph object: the user name and nothing else. The corner mark and
        // the status marker are separate canvas objects (below), never label text.
        { selector: "node.is-species.is-main", style: { label: "data(mainLabel)" } },
        // TS keeps its own object; in the main graph it is a capsule that names
        // the evidence state (ΔE/ΔH/ΔG or the explicit missing copy).
        { selector: "node.is-transition_state.is-main", style: {
          shape: "round-rectangle", label: "data(capsuleLabel)",
          "background-color": "#221c10", "border-color": "#4a3c22",
        } },
        { selector: "node.is-mark", style: {
          "background-opacity": 0, "border-width": 0, events: "no",
          "font-size": 9, color: "#b0bec8", "text-valign": "center", "text-halign": "center",
        } },
        { selector: "node.is-mark-corner", style: { color: "#8fd0ff" } },
        { selector: "node.is-mark-status", style: { "font-size": 10 } },
        { selector: "node.is-junction-mark", style: {
          shape: "round-tag", "background-color": "#1b2430", "border-width": 1,
          "border-color": "#3a4a5c", "border-style": "dashed",
          "font-size": 9, color: "#c6d4e0", "text-valign": "center", "text-halign": "center",
        } },
        { selector: "node:selected", style: {
          "outline-width": 2, "outline-color": "#e5edf5", "outline-offset": 2,
          "text-background-color": "#16222f", "text-background-opacity": 1,
          "text-background-padding": 2, color: "#ffffff",
        } },
        { selector: "node.is-dimmed", style: { opacity: 0.16 } },
        { selector: "node.is-hidden", style: { display: "none" } },
        { selector: "edge", style: {
          width: 1.2, "line-color": "#5d7185", "target-arrow-color": "#7890a6",
          "curve-style": "bezier", "control-point-step-size": 40,
          label: "data(label)", color: "#a9b8c8", "font-size": 9,
          "font-family": "SFMono-Regular, Consolas, monospace",
          "text-rotation": "autorotate", "text-margin-y": -6,
          "text-background-color": "#0e1419", "text-background-opacity": 0.92,
          "text-background-padding": 2,
          "overlay-opacity": 0, "overlay-padding": 6,
        } },
        { selector: "edge.is-relation-lineage", style: {
          width: 1.2, "line-style": "solid", "line-color": "#6b7b8a",
          "target-arrow-shape": "tee", "target-arrow-color": "#6b7b8a", color: "#9aa9b6",
        } },
        { selector: "edge.is-relation-shared_structure", style: {
          width: 1.2, "line-style": "dotted", "line-color": "#7fd4e6",
          "target-arrow-shape": "none", color: "#a9c9d4",
        } },
        { selector: "edge.is-relation-verified_relation", style: {
          width: 2, "line-color": "#4ea1ff", "target-arrow-shape": "triangle",
          "target-arrow-color": "#4ea1ff", color: "#bcd8f7",
        } },
        { selector: "edge.is-relation-hypothesis", style: {
          width: 1.6, "line-style": "dashed", "line-dash-pattern": [6, 4],
          "line-color": "#f2b84b", "target-arrow-shape": "vee",
          "target-arrow-color": "#f2b84b", color: "#f2d79a",
        } },
        // A multi-participant reaction is drawn through its junction, never as a
        // binary arrow: the arrowhead is removed so the edge cannot assert a
        // stoichiometry the record does not have.
        { selector: "edge.is-junction", style: { "target-arrow-shape": "none", "line-style": "solid" } },
        { selector: "edge:selected", style: {
          width: 2.6, "outline-width": 2, "outline-color": "#e5edf5", "outline-offset": 1,
          color: "#ffffff", "text-background-opacity": 1,
        } },
        { selector: "edge.is-dimmed", style: { opacity: 0.16 } },
        { selector: "edge.is-hidden", style: { display: "none" } },
      ];
    }

    function setClass(id, className, enabled) {
      var cy = state.cy;
      if (!cy || !id) return;
      var element = null;
      try { element = cy.getElementById(id); } catch (error) { element = null; }
      if (!element) return;
      if (typeof element.empty === "function" && element.empty()) return;
      if (enabled) {
        if (typeof element.addClass === "function") element.addClass(className);
      } else if (typeof element.removeClass === "function") {
        element.removeClass(className);
      }
    }

    function edgeById(id) {
      var edges = (state.graph && state.graph.edges) || [];
      for (var index = 0; index < edges.length; index += 1) {
        if (edges[index].id === String(id)) return edges[index];
      }
      return null;
    }

    function bandItems(key) {
      if (!state.graph) return [];
      if (key === "tasks") return state.graph.tasks;
      if (key === "ts") return state.graph.orphans.transition_state;
      if (key === "conformers") return state.graph.orphans.conformer;
      return state.graph.orphans.structure;
    }

    var BAND_LAYER = {
      structures: "structure",
      conformers: "conformer",
      ts: "transition_state",
      tasks: "task_attempt",
    };

    function isExpanded(laneId) {
      var value = state.expanded[laneId];
      if (value === undefined) {
        var lane = state.graph && state.graph.laneById[laneId];
        return lane ? lane.children.length <= COLLAPSE_THRESHOLD : true;
      }
      return value !== false;
    }

    function resolvedExpanded() {
      var map = Object.create(null);
      if (!state.graph) return map;
      state.graph.lanes.forEach(function (lane) { map[lane.id] = isExpanded(lane.id); });
      return map;
    }

    /** One interaction state → what is hidden / dimmed. Never a re-layout. */
    function currentVisibility() {
      return visibleState(state.graph || { nodes: [], edges: [], lanes: [], orphan: {}, tasks: [], byId: {}, laneById: {} }, {
        layers: state.filters.layers,
        relations: state.filters.relations,
        text: state.filters.text,
        expanded: resolvedExpanded(),
        focus: state.focusMode,
        focusId: state.selected.kind === "node" ? state.selected.id : "",
      });
    }

    function bandHidden(key, visibility) {
      if (state.filters.layers[BAND_LAYER[key]] === false) return true;
      var items = bandItems(key) || [];
      for (var index = 0; index < items.length; index += 1) {
        if (!visibility.hiddenNodes[items[index].id]) return false;
      }
      return true;
    }

    function applyVisibilityToCy(visibility) {
      if (!state.graph) return;
      state.graph.nodes.forEach(function (node) {
        setClass(node.id, "is-hidden", !!visibility.hiddenNodes[node.id]);
        setClass(node.id, "is-dimmed", !!visibility.dimNodes[node.id]);
      });
      state.graph.edges.forEach(function (edge) {
        setClass(edge.id, "is-hidden", !!visibility.hiddenEdges[edge.id]);
        setClass(edge.id, "is-dimmed", !!visibility.dimEdges[edge.id]);
      });
      ((state.graphLayout && state.graphLayout.lanes) || []).forEach(function (box) {
        var hidden = !!visibility.hiddenNodes[box.id] || state.filters.layers.species === false;
        setClass("lane:" + box.id, "is-hidden", hidden);
      });
      ((state.graphLayout && state.graphLayout.bands) || []).forEach(function (band) {
        var hidden = bandHidden(band.key, visibility);
        setClass("bandbox:" + band.key, "is-hidden", hidden);
        setClass("band:" + band.key, "is-hidden", hidden);
      });
    }

    function syncCollapsedClasses() {
      if (!state.graph) return;
      state.graph.lanes.forEach(function (lane) {
        setClass(lane.id, "is-collapsed", !isExpanded(lane.id));
      });
    }

    function refreshVisibility() {
      if (state.schema !== "graph_v1" || !state.graph) return;
      applyVisibilityToCy(currentVisibility());
    }

    function announce(message) {
      if (!state.ui.live) return;
      state.ui.live.textContent = message == null ? "" : String(message);
    }

    function bindCyHandlers(cy) {
      if (!cy || typeof cy.on !== "function") return;
      cy.on("tap", "node", function (event) {
        if (state.disposed || !event || !event.target) return;
        var data = typeof event.target.data === "function" ? event.target : null;
        if (!data) return;
        // A mark (corner/status) is decoration; the junction is a proxy to its
        // transition state, so clicking either lands on the real object.
        var proxy = event.target.data("proxyNodeId");
        if (proxy && state.graph && state.graph.byId[proxy]) { selectGraphNode(String(proxy)); return; }
        var id = event.target.data("nodeId");
        if (id && state.graph && state.graph.byId[id]) selectGraphNode(String(id));
      });
      cy.on("tap", "edge", function (event) {
        if (state.disposed || !event || !event.target) return;
        var id = event.target.data("edgeId");
        if (id && edgeById(id)) selectGraphEdge(String(id));
      });
      cy.on("dbltap", "node", function (event) {
        if (state.disposed || !event || !event.target) return;
        var id = event.target.data("proxyNodeId") || event.target.data("nodeId");
        var node = state.graph && state.graph.byId[id];
        if (!node) return;
        if (node.layer === "species") toggleLane(node.id);
        else openStructureForV1(node, false);
      });
      cy.on("tap", function (event) {
        if (state.disposed || !event) return;
        if (event.target !== cy) return;
        clearSelection();
      });
      // Hover is purely local: a timer over already-loaded data. Nothing here
      // can issue a request, publish WorkspaceContext, touch the viewer, run a
      // layout or move a node.
      cy.on("mouseover", "node", function (event) {
        if (state.disposed || !event || !event.target) return;
        if (event.target.data("kind") === "mark") return;
        var id = event.target.data("proxyNodeId") || event.target.data("nodeId");
        if (id && state.graph && state.graph.byId[id]) scheduleHover(String(id));
      });
      cy.on("mouseout", "node", function () {
        if (state.disposed) return;
        cancelHover();
      });
      cy.on("dragpan", function () {
        if (state.disposed) return;
        cancelHover();
      });
    }

    /** Geometry frozen for the current payload: existing ids keep their point so
     *  a patched update can never move an object the user is watching. */
    function freezePositions(fresh, keep) {
      var merged = Object.create(null);
      if (keep) {
        Object.keys(state.positions).forEach(function (id) { merged[id] = state.positions[id]; });
      }
      Object.keys(fresh || {}).forEach(function (id) {
        if (!merged[id]) merged[id] = fresh[id];
      });
      return merged;
    }

    /** Rebuild the canvas from scratch (first mount, renderer change, explicit
     *  re-layout). The ONLY path that also fits the camera. */
    function buildCanvas() {
      destroyGraph();
      if (typeof cytoscapeFn !== "function") return false;
      try {
        state.cy = cytoscapeFn({
          container: state.ui.canvas,
          elements: layeredElements(state.graph, state.graphLayout, {
            presentation: state.presentation,
            reactions: state.reactions,
          }),
          style: layeredStyle(),
          minZoom: 0.1,
          maxZoom: 3,
          wheelSensitivity: 0.2,
          boxSelectionEnabled: false,
          autounselectify: true,
        });
        state.renderer = "cytoscape";
        if (state.ui.root) state.ui.root.setAttribute("data-net-renderer", "cytoscape");
        bindCyHandlers(state.cy);
        return true;
      } catch (error) {
        state.cy = null;
        return false;
      }
    }

    /**
     * Patch the existing canvas: data, styles and only the elements that are
     * genuinely new. Existing nodes keep their frozen position and the camera is
     * untouched — a graph update is never a re-layout and never a fit.
     * @returns {boolean} false when there is no canvas to patch.
     */
    function patchCanvas() {
      var cy = state.cy;
      if (!cy || typeof cy.getElementById !== "function") return false;
      var elements = layeredElements(state.graph, state.graphLayout, {
        presentation: state.presentation,
        reactions: state.reactions,
      });
      var seen = Object.create(null);
      elements.forEach(function (raw) {
        var id = raw.data && raw.data.id;
        if (!id) return;
        seen[id] = true;
        var element = cy.getElementById(id);
        var empty = element && typeof element.empty === "function" ? element.empty() : !element;
        if (empty) {
          if (typeof cy.add === "function") cy.add([raw]);
          return;
        }
        if (typeof element.data === "function") element.data(raw.data);
        if (typeof element.classes === "function") {
          element.classes(String(raw.classes || "").split(/\s+/).filter(Boolean));
        }
        // An existing object is NEVER repositioned by a patch; a brand-new one
        // was added above with its frozen position already attached.
      });
      // Elements that left the payload are removed individually (no destroy).
      if (typeof cy.elements === "function" && typeof cy.remove === "function") {
        var stale = [];
        cy.elements().forEach(function (element) {
          var id = typeof element.id === "function" ? element.id() : "";
          if (id && !seen[id]) stale.push(element);
        });
        if (stale.length) cy.remove(stale);
      }
      return true;
    }

    /** Presentation is a class patch on the live canvas: no request, no layout. */
    function applyPresentationToCy() {
      var cy = state.cy;
      if (!cy || typeof cy.elements !== "function") return;
      var wantMain = state.presentation !== "expert";
      var add = wantMain ? "is-main" : "is-expert";
      var drop = wantMain ? "is-expert" : "is-main";
      cy.elements().forEach(function (element) {
        if (!element) return;
        if (typeof element.removeClass === "function") element.removeClass(drop);
        if (typeof element.addClass === "function") element.addClass(add);
      });
    }

    function renderLayeredGraph(options) {
      options = options || {};
      if (!state.graph) return;
      cancelHover();
      state.ui.stateNode.hidden = true;
      state.ui.controls.hidden = false;
      state.ui.partial.hidden = true;
      state.ui.skeleton.hidden = true;
      if (state.ui.viewToggle) {
        state.ui.viewToggle.textContent = state.view === "list"
          ? t("next.network.view.graph") : t("next.network.view.list");
      }
      var patched = options.full ? false : patchCanvas();
      if (!patched) {
        buildCanvas();
        if (state.ui.presentationToggle) {
          state.ui.presentationToggle.setAttribute("data-net-presentation", state.presentation);
        }
      }
      if (!state.cy) {
        // The canvas dependency is absent: the accessible list carries the same
        // data instead of a blank canvas (it is the keyboard view either way).
        state.renderer = "list";
        state.view = "list";
        state.notice = t("next.network.renderer.list_only");
        if (state.ui.root) state.ui.root.setAttribute("data-net-renderer", "list");
      } else {
        state.notice = "";
      }
      state.ui.viewport.hidden = state.view === "list";
      state.ui.list.hidden = state.view !== "list";
      // §13.16.6: 重新布局 / 适应视图 are the ONLY controls that recompute or fit.
      if (state.ui.fit) {
        state.ui.fit.textContent = t("next.network.fit_view");
        state.ui.fit.setAttribute("aria-label", t("next.network.fit_view"));
        state.ui.fit.setAttribute("title", t("next.network.fit_view"));
      }
      if (state.ui.relayout) {
        state.ui.relayout.hidden = false;
        state.ui.relayout.textContent = t("next.network.relayout");
        state.ui.relayout.setAttribute("aria-label", t("next.network.relayout"));
        state.ui.relayout.setAttribute("title", t("next.network.relayout"));
      }
      syncCollapsedClasses();
      refreshVisibility();
      buildList();
      syncSelectionV1();
      renderGraphInspector();
      updateCountsLine();
      renderPartial();
      // Fit runs on the FIRST render and on the explicit 适应视图 control only —
      // never as a side effect of a data update.
      if (state.cy && !patched) fitGraph();
      state.ui.hint.textContent = state.view === "list"
        ? (state.notice || t("next.network.hint.graph")) : t("next.network.hint.graph");
      state.ui.hint.hidden = false;
    }

    /** The explicit 重新布局 control: the only geometry recomputation. */
    function recomputeLayout() {
      if (!state.graph) return;
      state.positions = Object.create(null);
      state.graphLayout = layoutLayered(state.graph);
      state.positions = freezePositions(state.graphLayout.positions, false);
      renderLayeredGraph({ full: true });
    }

    function selectGraphNode(id, options) {
      options = options || {};
      var node = state.graph && state.graph.byId[id];
      if (!node) return;
      state.selected = { kind: "node", id: String(id) };
      state.selectedNodeId = String(id);
      state.selectedEdgeIndex = null;
      state.focusLost = null;
      syncSelectionV1();
      renderGraphInspector();
      announce(t("next.network.aria.selected_node_id", {
        layer: t("next.network.layer." + node.layer),
        label: displayName(node),
        identity: abbreviated(node.id),
      }));
      if (context && typeof context.setFocus === "function") {
        try { context.setFocus({ networkNodeId: String(id) }, MODULE_ID); } catch (error) { /* read-only host */ }
      }
      // UI-03: selecting only sets the object focus — the inspector is fixed in
      // place and NOTHING navigates. The explicit 查看 3D / 查看任务 controls do.
      // The pre-UI-03 behaviour (publish a preview so a mounted viewer follows
      // focus) stays available behind the compatibility switch.
      if (!options.silent && state.clickCompat === "legacy") {
        openStructureForV1(node, true);
      }
    }

    function selectGraphEdge(id, options) {
      options = options || {};
      var edge = edgeById(id);
      if (!edge) return;
      state.selected = { kind: "edge", id: String(id) };
      state.selectedNodeId = null;
      state.selectedEdgeIndex = null;
      state.focusLost = null;
      syncSelectionV1();
      renderGraphInspector();
      var from = state.graph.byId[edge.from];
      var to = state.graph.byId[edge.to];
      announce(t("next.network.aria.selected_edge", {
        relation: t("next.network.relation." + edge.relation),
        from: from ? displayName(from) : edge.from,
        to: to ? displayName(to) : edge.to,
      }));
      // Same rule as a node: the inspector is the selection; opening the task is
      // an explicit action (or the compatibility behaviour).
      if (!options.silent && state.clickCompat === "legacy") openTaskForV1(edge);
    }

    function clearSelection() {
      var hadSelection = !!state.selected.kind;
      state.selected = { kind: "", id: "" };
      state.selectedNodeId = null;
      state.selectedEdgeIndex = null;
      state.focusLost = null;
      syncSelectionV1();
      renderGraphInspector();
      if (state.schema === "graph_v1") refreshVisibility();
      if (hadSelection) announce(t("next.network.aria.cleared"));
    }

    function syncSelectionV1() {
      if (state.cy) {
        try {
          state.cy.elements().unselect();
          var id = state.selected.kind ? state.selected.id : "";
          if (id) {
            var element = state.cy.getElementById(id);
            if (element && typeof element.select === "function") element.select();
          }
        } catch (error) { /* selection is visual only */ }
      }
      markListSelection();
    }

    function markListSelection() {
      (state.listRows || []).forEach(function (row) {
        var nodeId = row.getAttribute ? row.getAttribute("data-node-id") : null;
        var isSelected = !!nodeId && state.selected.kind === "node" && state.selected.id === String(nodeId);
        if (row.setAttribute && row.getAttribute) {
          row.setAttribute("aria-selected", isSelected ? "true" : "false");
        }
        if (row.className && row.getAttribute) {
          var base = String(row.className).replace(/\s*is-selected/g, "");
          row.className = isSelected ? base + " is-selected" : base;
        }
      });
    }

    function toggleLane(laneId) {
      setLaneExpanded(laneId, !isExpanded(laneId));
    }

    function setLaneExpanded(laneId, expanded) {
      if (!state.graph || !state.graph.laneById[laneId]) return;
      state.expanded[laneId] = !!expanded;
      syncCollapsedClasses();
      refreshVisibility();
      buildList();
      renderGraphInspector();
    }

    function setAllExpanded(expanded) {
      if (!state.graph) return;
      state.graph.lanes.forEach(function (lane) { state.expanded[lane.id] = !!expanded; });
      syncCollapsedClasses();
      refreshVisibility();
      buildList();
      renderGraphInspector();
    }

    function toggleView() {
      setView(state.view === "list" ? "graph" : "list");
    }

    function setView(view) {
      var wantList = view === "list";
      if (!state.cy) wantList = true;
      state.view = wantList ? "list" : "graph";
      if (state.ui.viewToggle) {
        state.ui.viewToggle.textContent = state.view === "list"
          ? t("next.network.view.graph") : t("next.network.view.list");
        state.ui.viewToggle.setAttribute("aria-label", state.ui.viewToggle.textContent);
        state.ui.viewToggle.setAttribute("aria-pressed", state.view === "list" ? "true" : "false");
      }
      state.ui.viewport.hidden = state.view === "list";
      state.ui.list.hidden = state.view !== "list";
      if (state.view === "list") buildList();
      else if (state.cy) { try { state.cy.resize(); } catch (error) { /* detached */ } }
      state.ui.hint.textContent = state.view === "list"
        ? (state.notice || t("next.network.hint.graph")) : t("next.network.hint.graph");
    }

    function toggleFocusMode() {
      state.focusMode = !state.focusMode;
      if (state.ui.focusToggle) {
        state.ui.focusToggle.textContent = state.focusMode
          ? t("next.network.focus.off") : t("next.network.focus.on");
        state.ui.focusToggle.setAttribute("aria-label", state.ui.focusToggle.textContent);
        state.ui.focusToggle.setAttribute("aria-pressed", state.focusMode ? "true" : "false");
      }
      refreshVisibility();
      buildList();
    }

    function toggleFilter(group, key) {
      var bucket = state.filters[group];
      if (!bucket || !(key in bucket)) return;
      bucket[key] = !bucket[key];
      var chip = group === "layers"
        ? (state.ui.layerChips && state.ui.layerChips[key])
        : (state.ui.relationChips && state.ui.relationChips[key]);
      if (chip) chip.setAttribute("aria-pressed", bucket[key] ? "true" : "false");
      refreshVisibility();
      buildList();
    }

    /**
     * 更多层级 / 收起到主图 — the expert control of §13.16.6. This is a
     * PRESENTATION transform: it patches classes on the live canvas and re-labels
     * the inspector/list. It never issues a project-network request and never
     * runs a layout, so the camera and every node position survive the toggle.
     */
    function togglePresentation() {
      state.presentation = state.presentation === "expert" ? "main" : "expert";
      var toggle = state.ui.presentationToggle;
      if (toggle) {
        var label = state.presentation === "main"
          ? t("next.network.presentation.more") : t("next.network.presentation.fewer");
        toggle.textContent = label;
        toggle.setAttribute("aria-label", label);
        toggle.setAttribute("title", state.presentation === "main"
          ? t("next.network.presentation.main_note") : t("next.network.presentation.expert_note"));
        toggle.setAttribute("aria-pressed", state.presentation === "expert" ? "true" : "false");
        toggle.setAttribute("data-net-presentation", state.presentation);
      }
      if (state.ui.root) state.ui.root.setAttribute("data-net-presentation", state.presentation);
      if (state.cy) applyPresentationToCy();
      buildList();
      renderGraphInspector();
      announce(t("next.network.aria.presentation", {
        layer: state.presentation === "main"
          ? t("next.network.presentation.main") : t("next.network.presentation.expert"),
      }));
    }

    /* ── hover preview (read-only, cache-only) ─────────────────────────── */

    /**
     * Look for an ALREADY PREPARED 2D depiction. Sources, in order:
     *   1. an injected `deps.depictionSource` with a synchronous, cache-only
     *      `peek({digest, version, theme})` — a miss is a miss, never a prepare;
     *   2. `metadata.depiction` the graph read already carried.
     * There is no third source: §13.16.10 confirms no depiction endpoint exists,
     * so the panel shows the explicit unavailable state instead of a fake image.
     */
    function depictionFor(node) {
      if (!node) return null;
      var theme = state.theme || "dark";
      var key = depictionKey(node, theme);
      if (!key) return null;
      if (Object.prototype.hasOwnProperty.call(state.depictionCache, key)) {
        return state.depictionCache[key];
      }
      var found = null;
      if (depictionSource && typeof depictionSource.peek === "function") {
        try {
          found = depictionSource.peek({
            digest: text(node.structure_checksum) || text(node.molecule_key) || text(node.id),
            version: node.metadata && node.metadata.depiction ? text(node.metadata.depiction.version) : "0",
            theme: theme,
          }) || null;
        } catch (error) {
          found = null;
        }
      }
      if (!found) {
        var raw = node.metadata && node.metadata.depiction ? node.metadata.depiction : null;
        if (raw && typeof raw === "object") {
          var svg = safeDepictionSvg(raw.svg);
          if (svg) found = { svg: svg, version: text(raw.version), theme: theme };
        }
      }
      state.depictionCache[key] = found;
      state.depictionCacheOrder.push(key);
      while (state.depictionCacheOrder.length > HOVER_CACHE_MAX) {
        var oldest = state.depictionCacheOrder.shift();
        delete state.depictionCache[oldest];
      }
      return found;
    }

    function hoverCounts(node) {
      if (!node || !state.graph) return { structures: 0, tasks: 0 };
      var lane = node.layer === "species" ? state.graph.laneById[node.id] : null;
      var structures = lane ? lane.children.length : (node.layer === "structure" ? 1 : 0);
      var jobs = taskJobIds(node, lane ? lane.children : []);
      return { structures: structures, tasks: jobs.length };
    }

    /** 180 ms of stable hovering, then render — all from data already in hand. */
    function scheduleHover(nodeId) {
      var hover = state.hover;
      if (hover.nodeId === nodeId && hover.visible) return;
      cancelHover();
      hover.nodeId = String(nodeId);
      hover.token += 1;
      var token = hover.token;
      hover.generation = state.generation;
      hover.projectId = state.projectId;
      if (typeof setTimeout !== "function") { showHover(String(nodeId), token); return; }
      hover.timer = setTimeout(function () {
        hover.timer = null;
        if (state.disposed || !state.mounted) return;
        if (hover.token !== token || hover.nodeId !== nodeId) return;
        if (hover.generation !== state.generation || hover.projectId !== state.projectId) return;
        showHover(String(nodeId), token);
      }, HOVER_DELAY_MS);
    }

    function cancelHover(options) {
      options = options || {};
      var hover = state.hover;
      hover.token += 1;
      if (hover.timer != null && typeof clearTimeout === "function") {
        clearTimeout(hover.timer);
      }
      hover.timer = null;
      hover.nodeId = "";
      var wasVisible = hover.visible;
      hover.visible = false;
      if (state.ui.hover) {
        state.ui.hover.hidden = true;
        state.ui.hover.setAttribute("data-net-hover", "empty");
        state.ui.hover.replaceChildren();
      }
      if (options.restoreFocus && wasVisible && state.ui.canvas && typeof state.ui.canvas.focus === "function") {
        try { state.ui.canvas.focus(); } catch (error) { /* focus unsupported */ }
      }
    }

    function keepHover() { /* pointer moved into the preview: stay open */ }

    /**
     * Render the hover preview. Every value here already exists in the loaded
     * graph — the preview never prepares a depiction, runs QC, scans the graph,
     * publishes WorkspaceContext, touches the viewer, runs ELK or moves a node.
     */
    function showHover(nodeId, token) {
      var node = state.graph && state.graph.byId[nodeId];
      var box = state.ui.hover;
      if (!node || !box) return;
      if (token != null && token !== state.hover.token) return;
      var reaction = node.layer === "transition_state"
        ? reactionById(state.reactions || [], node.id) : null;
      var counts = hoverCounts(node);
      var missing = missingEvidence(node, {
        reaction: reaction,
        conformers: state.graph.orphans && state.graph.orphans.conformer
          ? state.graph.orphans.conformer.length : 0,
      });
      var depiction = depictionFor(node);

      box.replaceChildren();
      box.hidden = false;
      box.setAttribute("data-net-hover", depiction ? "ready" : "unavailable");
      box.setAttribute("data-net-hover-node", node.id);
      box.setAttribute("aria-label", t("next.network.hover.region", { label: displayName(node) }));

      var head = el(doc, "div", "acp-net-hover-head");
      head.appendChild(el(doc, "span", "acp-net-hover-name", displayName(node)));
      head.appendChild(el(doc, "span", "acp-net-hover-type", t("next.network.layer." + node.layer)));
      box.appendChild(head);

      var plate = el(doc, "div", "acp-net-hover-2d");
      if (depiction) {
        plate.setAttribute("data-net-depiction", "ready");
        plate.innerHTML = depiction.svg;
      } else {
        // Explicit缺省 state. The 3D view is never substituted.
        plate.setAttribute("data-net-depiction", "unavailable");
        plate.appendChild(el(doc, "p", "acp-net-hover-unavailable", t("next.network.hover.unavailable")));
        plate.appendChild(el(doc, "p", "acp-net-hover-note", t("next.network.hover.unavailable_note")));
      }
      box.appendChild(plate);

      var facts = el(doc, "ul", "acp-net-hover-facts");
      var claim = claimText(node.claim);
      if (claim) {
        facts.appendChild(el(doc, "li", "acp-net-hover-fact acp-net-hover-claim is-claim-" + node.claim.key,
          t("next.network.hover.claim", { claim: claim })));
      }
      facts.appendChild(el(doc, "li", "acp-net-hover-fact",
        t("next.network.hover.structures", { count: counts.structures })));
      facts.appendChild(el(doc, "li", "acp-net-hover-fact",
        t("next.network.hover.tasks", { count: counts.tasks })));
      if (missing.length) {
        facts.appendChild(el(doc, "li", "acp-net-hover-fact is-missing",
          t("next.network.hover.missing", { items: missing.join(" · ") })));
      }
      box.appendChild(facts);
      box.appendChild(el(doc, "p", "acp-net-hover-foot", t("next.network.hover.escape")));
      state.hover.visible = true;
      state.hover.nodeId = node.id;
    }

    /* ── inspector ─────────────────────────────────────────────────────── */

    function claimLabel(claim) {
      if (!claim || claim.key === "none") return t("next.network.claim.none");
      if (claim.key === "unknown") return t("next.network.claim.unknown", { value: claim.raw });
      return t("next.network.claim." + claim.key);
    }

    /** Never upgrades a claim: unknown/absent levels are shown as they are. */
    function identityLabel(kind) {
      if (!kind) return "—";
      if (kind === "molecule_v1" || kind === "structure_content_v1" || kind === "unidentified") {
        return t("next.network.identity." + kind);
      }
      return kind;
    }

    function detailLinkRow(container, label, valueText, onClick) {
      var row = el(doc, "div", "acp-net-detail-row");
      row.appendChild(el(doc, "span", "acp-net-detail-label", label));
      var button = el(doc, "button", "acp-net-detail-link", valueText);
      button.type = "button";
      bindOnce(button, "click", onClick);
      row.appendChild(button);
      container.appendChild(row);
      return row;
    }

    function inspectorAction(container, labelKey, onClick) {
      var button = el(doc, "button", "acp-btn acp-btn--ghost acp-net-inspector-action", t(labelKey));
      button.type = "button";
      button.setAttribute("data-net-inspector-action", labelKey);
      bindOnce(button, "click", onClick);
      container.appendChild(button);
      return button;
    }

    function canOpenStructure(node) {
      return !!(node && (node.molecule_key || node.structure_checksum || node.id));
    }

    function inspectorSection(container, titleKey) {
      var section = el(doc, "section", "acp-net-inspector-section");
      section.setAttribute("data-net-section", titleKey);
      section.appendChild(el(doc, "h5", "acp-net-inspector-section-title", t(titleKey)));
      container.appendChild(section);
      return section;
    }

    /**
     * Long ids live in a COLLAPSIBLE, COPYABLE area: the value stays selectable
     * (no `select-none` anywhere) and the copy button uses the clipboard when the
     * host exposes one — a missing clipboard is reported, never faked.
     */
    function idBlock(container, entries) {
      if (!entries.length) return;
      var block = el(doc, "div", "acp-net-idblock");
      var toggle = el(doc, "button", "acp-net-idblock-toggle", t("next.network.inspector.ids_show"));
      toggle.type = "button";
      toggle.setAttribute("aria-expanded", "false");
      toggle.setAttribute("data-net-action", "ids-toggle");
      var body = el(doc, "dl", "acp-net-idblock-body");
      body.hidden = true;
      bindOnce(toggle, "click", function () {
        var open = toggle.getAttribute("aria-expanded") === "true";
        toggle.setAttribute("aria-expanded", open ? "false" : "true");
        toggle.textContent = open
          ? t("next.network.inspector.ids_show") : t("next.network.inspector.ids_hide");
        body.hidden = open;
      });
      entries.forEach(function (entry) {
        var row = el(doc, "div", "acp-net-idblock-row");
        row.appendChild(el(doc, "dt", "acp-net-detail-label", entry.label));
        var value = el(doc, "dd", "acp-net-idblock-value", entry.value);
        value.setAttribute("data-net-id", entry.key);
        row.appendChild(value);
        var copy = el(doc, "button", "acp-net-idblock-copy", t("next.network.inspector.copy"));
        copy.type = "button";
        copy.setAttribute("data-net-copy", entry.value);
        copy.setAttribute("aria-label", t("next.network.inspector.copy") + " " + entry.label);
        bindOnce(copy, "click", function () { copyValue(entry.value, copy); });
        row.appendChild(copy);
        body.appendChild(row);
      });
      block.appendChild(toggle);
      block.appendChild(body);
      container.appendChild(block);
    }

    function copyValue(value, button) {
      var clipboard = typeof navigator !== "undefined" && navigator ? navigator.clipboard : null;
      if (!clipboard || typeof clipboard.writeText !== "function") {
        if (button) button.textContent = t("next.network.inspector.copy_failed");
        return;
      }
      try {
        Promise.resolve(clipboard.writeText(String(value))).then(function () {
          if (button) button.textContent = t("next.network.inspector.copied");
        }).catch(function () {
          if (button) button.textContent = t("next.network.inspector.copy_failed");
        });
      } catch (error) {
        if (button) button.textContent = t("next.network.inspector.copy_failed");
      }
    }

    /** 2D structure block of the fixed inspector — same cache-only rule as hover. */
    function depictionBlock(container, node) {
      var depiction = depictionFor(node);
      var plate = el(doc, "div", "acp-net-inspector-2d");
      if (depiction) {
        plate.setAttribute("data-net-depiction", "ready");
        plate.innerHTML = depiction.svg;
      } else {
        plate.setAttribute("data-net-depiction", "unavailable");
        plate.appendChild(el(doc, "p", "acp-net-hover-unavailable", t("next.network.hover.unavailable")));
        plate.appendChild(el(doc, "p", "acp-net-hover-note", t("next.network.hover.unavailable_note")));
      }
      container.appendChild(plate);
      return plate;
    }

    function taskPills(container, node, lane) {
      var group = inspectorSection(container, "next.network.inspector.section_tasks");
      var pills = el(doc, "div", "acp-net-pills");
      var jobs = taskJobIds(node, lane ? lane.children : []);
      var attemptOf = Object.create(null);
      function note(n) {
        if (n && n.task && n.task.jobId && n.task.attempt != null) attemptOf[n.task.jobId] = n.task.attempt;
      }
      note(node);
      if (lane) lane.children.forEach(note);
      jobs.forEach(function (jobId) {
        var pill = el(doc, "button", "acp-net-pill", jobId + (attemptOf[jobId] != null ? " · a" + attemptOf[jobId] : ""));
        pill.type = "button";
        pill.setAttribute("data-net-pill", jobId);
        pill.setAttribute("title", t("next.network.inspector.view_task"));
        bindOnce(pill, "click", function () {
          openTaskRef({ jobId: jobId, attempt: attemptOf[jobId] == null ? null : attemptOf[jobId] });
        });
        pills.appendChild(pill);
      });
      if (!jobs.length) group.appendChild(el(doc, "p", "acp-net-inspector-empty", t("next.network.inspector.no_tasks")));
      else group.appendChild(pills);
    }

    function structuresGroup(container, node, lane) {
      var group = inspectorSection(container, "next.network.inspector.section_structures");
      var children = lane ? lane.children : (node.layer === "structure" ? [node] : []);
      var conformers = state.graph.orphans && state.graph.orphans.conformer
        ? state.graph.orphans.conformer.length : 0;
      if (children.length) {
        var list = el(doc, "ul", "acp-net-structures");
        children.forEach(function (child, index) {
          var item = el(doc, "li", "acp-net-structures-item");
          var link = el(doc, "button", "acp-net-detail-link", child.label);
          link.type = "button";
          link.setAttribute("data-net-structure", child.id);
          bindOnce(link, "click", function () { selectGraphNode(child.id, { silent: true }); });
          item.appendChild(link);
          item.appendChild(el(doc, "span", "acp-net-detail-label",
            t("next.network.inspector.structure_of", { index: index + 1, total: children.length })));
          list.appendChild(item);
        });
        group.appendChild(list);
      }
      // No conformer nodes yet → say so. Each structure keeps its own name; it is
      // never renamed into a conformer it was not clustered into.
      group.appendChild(el(doc, "p", "acp-net-inspector-note",
        conformers ? t("next.network.count.conformers", { count: conformers }) : t("next.network.conformer.none")));
    }

    function renderGraphInspector() {
      var container = state.ui.detail;
      if (!container) return;
      container.replaceChildren();
      var selected = state.selected;
      if (!selected.kind) {
        container.hidden = true;
        container.setAttribute("data-net-inspector", "empty");
        renderFocusLost();
        return;
      }
      container.hidden = false;
      container.setAttribute("data-net-inspector", selected.kind);
      var close = el(doc, "button", "acp-net-inspector-close", "✕");
      close.type = "button";
      close.setAttribute("aria-label", t("next.network.inspector.clear"));
      bindOnce(close, "click", clearSelection);
      var header = el(doc, "div", "acp-net-inspector-head");
      header.appendChild(el(doc, "h4", "acp-net-inspector-title", ""));
      header.appendChild(close);
      container.appendChild(header);
      var title = header.children[0];
      // A fixed inspector: selecting changes WHAT is shown, never WHERE the panel
      // is and never the workspace.
      container.setAttribute("data-net-inspector-fixed", "true");

      if (selected.kind === "node") renderNodeInspector(container, title, state.graph.byId[selected.id]);
      else renderEdgeInspector(container, title, edgeById(selected.id));
      renderFocusLost();
    }

    /** Deleted/merged focus: an explanation plus the available alternatives —
     *  never a jump to a different object that merely shares the name. */
    function renderFocusLost() {
      var previous = state.ui.focusLostBox;
      if (previous && previous.parentNode && typeof previous.parentNode.removeChild === "function") {
        try { previous.parentNode.removeChild(previous); } catch (error) { /* already gone */ }
      }
      state.ui.focusLostBox = null;
      var lost = state.focusLost;
      if (!lost || !state.ui.detail || !state.ui.controls) return;
      var box = el(doc, "div", "acp-net-focus-lost");
      box.setAttribute("data-net-focus-lost", lost.id || "unknown");
      box.appendChild(el(doc, "p", "acp-net-focus-lost-title", t("next.network.focus.missing_title")));
      if (lost.label) box.appendChild(el(doc, "p", "acp-net-focus-lost-value", lost.label));
      box.appendChild(el(doc, "p", "acp-net-focus-lost-note", t("next.network.focus.missing_note")));
      var alternatives = lost.alternatives || [];
      if (alternatives.length) {
        box.appendChild(el(doc, "p", "acp-net-focus-lost-title", t("next.network.focus.alternatives")));
        var row = el(doc, "div", "acp-net-pills");
        alternatives.forEach(function (candidate) {
          var button = el(doc, "button", "acp-net-pill", displayName(candidate));
          button.type = "button";
          button.setAttribute("data-net-alternative", candidate.id);
          bindOnce(button, "click", function () { selectGraphNode(candidate.id, { silent: true }); });
          row.appendChild(button);
        });
        box.appendChild(row);
      } else {
        box.appendChild(el(doc, "p", "acp-net-inspector-note", t("next.network.focus.no_alternatives")));
      }
      state.ui.controls.appendChild(box);
      state.ui.focusLostBox = box;
    }

    function renderNodeInspector(container, title, node) {
      if (!node) { container.hidden = true; return; }
      title.textContent = displayName(node);
      title.setAttribute("title", t("next.network.identity_hint", { id: node.id }));
      var badges = el(doc, "p", "acp-net-inspector-badges");
      badges.appendChild(el(doc, "span", "acp-net-badge is-" + node.layer, t("next.network.layer." + node.layer)));
      badges.appendChild(el(doc, "span", "acp-net-badge is-claim-" + node.claim.key, claimLabel(node.claim)));
      container.appendChild(badges);

      depictionBlock(container, node);

      detailRow(container, t("next.network.inspector.node_id"), node.id);
      detailRow(container, t("next.network.inspector.identity"), identityLabel(node.identity_kind));
      if (node.molecule_key) detailRow(container, t("next.network.inspector.molecule_key"), node.molecule_key);
      if (node.structure_checksum) detailRow(container, t("next.network.inspector.checksum"), node.structure_checksum);
      detailRow(container, t("next.network.inspector.revision"), node.revision == null ? "—" : String(node.revision));
      detailRow(container, t("next.network.inspector.claim"), claimLabel(node.claim));
      if (node.task && node.task.jobId) {
        detailRow(container, t("next.network.inspector.task"),
          node.task.jobId + (node.task.attempt != null
            ? " · " + t("next.network.inspector.attempt") + " " + node.task.attempt : ""));
        if (node.task.taskId) detailRow(container, t("next.network.inspector.task_id"), node.task.taskId);
      } else {
        detailRow(container, t("next.network.inspector.task"), "—");
      }
      var evidence = node.metadata && node.metadata.evidence_ref ? String(node.metadata.evidence_ref) : "";
      detailRow(container, t("next.network.inspector.evidence"),
        evidence || t("next.network.inspector.no_evidence"));

      var lane = node.layer === "species" ? state.graph.laneById[node.id] : null;
      if (lane) {
        detailRow(container, t("next.network.layer.species"),
          t("next.network.inspector.children", { count: lane.children.length }));
      } else if (node.parent) {
        var parentLane = state.graph.laneById[node.parent];
        detailLinkRow(container, t("next.network.layer.species"), parentLane ? displayName(parentLane.node) : node.parent,
          function () { selectGraphNode(node.parent, { silent: true }); });
      }

      var reaction = node.layer === "transition_state"
        ? reactionById(state.reactions || [], node.id) : null;
      if (reaction) {
        var reactionGroup = inspectorSection(container, "next.network.ts.capsule");
        reactionGroup.appendChild(el(doc, "p", "acp-net-inspector-note",
          reaction.junction ? t("next.network.ts.junction_note") : t("next.network.ts.multiple_note")));
        if (reaction.barrier) {
          detailRow(reactionGroup, t("next.network.barrier.kind", { kind: reaction.barrier.kind }),
            numberText(reaction.barrier.value, 1) + " " + reaction.barrier.unit);
          reactionGroup.appendChild(el(doc, "p", "acp-net-inspector-note",
            t("next.network.barrier.reference", { reference: reaction.barrier.reference_state })));
          reactionGroup.appendChild(el(doc, "p", "acp-net-inspector-note",
            t("next.network.barrier.method", { method: reaction.barrier.method_ref })));
        }
      }

      // Missing evidence is a list of named gaps, not an empty green state.
      var missingGroup = inspectorSection(container, "next.network.inspector.section_missing");
      var missing = missingEvidence(node, {
        reaction: reaction,
        conformers: state.graph.orphans && state.graph.orphans.conformer
          ? state.graph.orphans.conformer.length : 0,
      });
      if (missing.length) {
        var missingList = el(doc, "ul", "acp-net-missing");
        missing.forEach(function (item) { missingList.appendChild(el(doc, "li", "acp-net-missing-item", item)); });
        missingGroup.appendChild(missingList);
      } else {
        missingGroup.appendChild(el(doc, "p", "acp-net-inspector-empty", t("next.network.inspector.no_missing")));
      }

      structuresGroup(container, node, lane);
      taskPills(container, node, lane);

      var sourceGroup = inspectorSection(container, "next.network.inspector.section_source");
      sourceGroup.appendChild(el(doc, "p", "acp-net-inspector-note", t("next.network.inspector.focus_only")));
      if (state.projectId) detailRow(sourceGroup, t("next.network.inspector.identity"), state.projectId);

      idBlock(container, [
        { key: "node_id", label: t("next.network.inspector.node_id"), value: node.id },
      ].concat(node.molecule_key
        ? [{ key: "molecule_key", label: t("next.network.inspector.molecule_key"), value: node.molecule_key }]
        : []).concat(node.structure_checksum
        ? [{ key: "checksum", label: t("next.network.inspector.checksum"), value: node.structure_checksum }]
        : []));

      var actions = el(doc, "div", "acp-net-inspector-actions");
      container.appendChild(actions);
      if (lane) {
        inspectorAction(actions, isExpanded(lane.id) ? "next.network.collapse" : "next.network.expand",
          function () { toggleLane(lane.id); });
      }
      // Explicit navigation only: these are the controls that leave the network.
      if (canOpenStructure(node)) {
        inspectorAction(actions, "next.network.inspector.view_3d",
          function () { openStructureForV1(node, false); });
      }
      if (node.task && node.task.jobId) {
        inspectorAction(actions, "next.network.inspector.view_task", function () {
          openTaskRef({ jobId: node.task.jobId, attempt: node.task.attempt });
        });
      }
      inspectorAction(actions, "next.network.inspector.clear", clearSelection);
    }

    function renderEdgeInspector(container, title, edge) {
      if (!edge) { container.hidden = true; return; }
      title.textContent = t("next.network.relation." + edge.relation);
      var badges = el(doc, "p", "acp-net-inspector-badges");
      badges.appendChild(el(doc, "span", "acp-net-badge is-relation-" + edge.relation,
        t("next.network.relation." + edge.relation)));
      container.appendChild(badges);
      detailRow(container, t("next.network.inspector.relation"),
        t("next.network.relation." + edge.relation) + " · " + t("next.network.relation." + edge.relation + ".note"));
      // A junction reaction is named as such: the edge does NOT assert a binary
      // stoichiometry, the junction does.
      var junction = (state.reactions || []).some(function (reaction) {
        return reaction.junction && (reaction.id === edge.from || reaction.id === edge.to);
      });
      if (junction) {
        detailRow(container, t("next.network.ts.junction"), t("next.network.ts.junction_note"));
      }
      var from = state.graph.byId[edge.from];
      var to = state.graph.byId[edge.to];
      detailLinkRow(container, t("next.network.inspector.from"), from ? displayName(from) : edge.from, function () {
        if (from) selectGraphNode(from.id, { silent: true });
      });
      detailLinkRow(container, t("next.network.inspector.to"), to ? displayName(to) : edge.to, function () {
        if (to) selectGraphNode(to.id, { silent: true });
      });
      if (edge.label) detailRow(container, t("next.network.step"), edge.label);
      var evidence = edge.evidence_ref;
      if (evidence) {
        // A reference is rendered as a link only when it IS a URL; an opaque ref
        // stays text (no invented href).
        var row = el(doc, "div", "acp-net-detail-row");
        row.appendChild(el(doc, "span", "acp-net-detail-label", t("next.network.inspector.evidence")));
        if (/^https?:\/\//i.test(evidence)) {
          var link = el(doc, "a", "acp-net-detail-link", evidence);
          link.setAttribute("href", evidence);
          link.setAttribute("rel", "noreferrer noopener");
          link.setAttribute("target", "_blank");
          row.appendChild(link);
        } else {
          row.appendChild(el(doc, "strong", "acp-net-detail-value", evidence));
        }
        container.appendChild(row);
      } else {
        detailRow(container, t("next.network.inspector.evidence"), t("next.network.inspector.no_evidence"));
      }
      var actions = el(doc, "div", "acp-net-inspector-actions");
      container.appendChild(actions);
      // Only `lineage` carries a task: a hypothesis / verified / shared-structure
      // relation has no task to open and must not pretend to have one.
      if (edge.relation === "lineage" && to && to.task && to.task.jobId) {
        inspectorAction(actions, "next.network.inspector.view_task", function () {
          openTaskRef({ jobId: to.task.jobId, attempt: to.task.attempt });
        });
      }
      inspectorAction(actions, "next.network.inspector.clear", clearSelection);
    }

    /* ── accessible list / tree view ───────────────────────────────────── */

    function bandKeyOf(layer) {
      if (layer === "transition_state") return "ts";
      if (layer === "conformer") return "conformers";
      return "structures";
    }

    function listRow(node, level, lane) {
      var isSelected = state.selected.kind === "node" && state.selected.id === node.id;
      var row = el(doc, "div", "acp-net-row is-" + node.layer + " is-claim-" + node.claim.key +
        (isSelected ? " is-selected" : ""));
      row.setAttribute("role", "treeitem");
      row.setAttribute("data-node-id", node.id);
      row.setAttribute("data-net-layer", node.layer);
      row.setAttribute("aria-level", String(level));
      row.setAttribute("aria-selected", isSelected ? "true" : "false");
      // The accessible name carries the READ-ONLY identity, so two objects with
      // the same user name stay distinguishable. A name is never an identity.
      row.setAttribute("aria-label", accessibleName(node));
      if (node.layer === "species") row.setAttribute("aria-expanded", isExpanded(node.id) ? "true" : "false");
      row.setAttribute("tabindex", "-1");
      row.appendChild(el(doc, "span", "acp-net-row-layer", t("next.network.layer." + node.layer)));
      var main = el(doc, "span", "acp-net-row-main");
      main.appendChild(el(doc, "span", "acp-net-row-label", displayName(node)));
      var meta = [];
      if (node.claim.key !== "none") meta.push(claimLabel(node.claim));
      if (lane) meta.push(t("next.network.inspector.children", { count: lane.children.length }));
      if (node.task && node.task.jobId) meta.push(node.task.jobId);
      if (meta.length) main.appendChild(el(doc, "span", "acp-net-row-meta", meta.join(" · ")));
      row.appendChild(main);
      bindOnce(row, "click", function () { selectGraphNode(node.id); });
      return row;
    }

    function bandRow(label, level) {
      var row = el(doc, "p", "acp-net-row-band", label);
      row.setAttribute("role", "presentation");
      row.setAttribute("aria-level", String(level));
      return row;
    }

    function buildList() {
      var list = state.ui.list;
      if (!list || state.schema !== "graph_v1" || !state.graph) return;
      var visibility = currentVisibility();
      list.replaceChildren();
      var tree = el(doc, "div", "acp-net-tree");
      tree.setAttribute("role", "tree");
      tree.setAttribute("aria-label", t("next.network.aria.list"));
      var rows = [];

      state.graph.lanes.forEach(function (lane) {
        if (visibility.hiddenNodes[lane.id]) return;
        rows.push(listRow(lane.node, 1, lane));
        if (!isExpanded(lane.id)) return;
        lane.children.forEach(function (child) {
          if (visibility.hiddenNodes[child.id]) return;
          rows.push(listRow(child, 2, null));
        });
      });

      ["structure", "conformer", "transition_state"].forEach(function (layer) {
        var items = (state.graph.orphans[layer] || []).filter(function (node) {
          return !visibility.hiddenNodes[node.id];
        });
        if (!items.length) return;
        rows.push(bandRow(t("next.network.band." + bandKeyOf(layer)), 1));
        items.forEach(function (node) { rows.push(listRow(node, 2, null)); });
      });

      var tasks = state.graph.tasks.filter(function (node) { return !visibility.hiddenNodes[node.id]; });
      if (tasks.length) {
        rows.push(bandRow(t("next.network.band.tasks"), 1));
        tasks.forEach(function (node) { rows.push(listRow(node, 2, null)); });
      }

      rows.forEach(function (row) { tree.appendChild(row); });
      // The tree is the equivalent accessible view and keeps EVERY layer even
      // while the canvas shows the minimal main graph (§13.16.6: "原数据与可访问
      // 树仍在"). It is the place where a keyboard user reaches hidden layers.
      var conformers = state.graph.orphans && state.graph.orphans.conformer
        ? state.graph.orphans.conformer.length : 0;
      if (!conformers) {
        var note = el(doc, "p", "acp-net-row-note", t("next.network.conformer.none"));
        note.setAttribute("role", "presentation");
        note.setAttribute("data-net-conformer-note", "1");
        tree.appendChild(note);
      }
      list.appendChild(tree);
      state.listRows = rows.filter(function (row) { return row.getAttribute("role") === "treeitem"; });
      if (!state.listRows.length) {
        list.appendChild(el(doc, "p", "acp-net-list-empty", t("next.network.filter.empty")));
        state.listCursor = 0;
      } else if (state.listCursor >= state.listRows.length) {
        state.listCursor = state.listRows.length - 1;
      }
      applyRowTabIndex();
    }

    function applyRowTabIndex() {
      if (!state.listRows.length) return;
      var cursor = Math.min(Math.max(state.listCursor, 0), state.listRows.length - 1);
      state.listCursor = cursor;
      state.listRows.forEach(function (row, index) {
        if (row.setAttribute) row.setAttribute("tabindex", index === cursor ? "0" : "-1");
      });
    }

    function focusRow(index) {
      state.listCursor = index;
      applyRowTabIndex();
      var row = state.listRows[index];
      if (row && typeof row.focus === "function") {
        try { row.focus(); } catch (error) { /* focus unsupported */ }
      }
    }

    /** Arrow traversal of the same data the canvas shows (tree semantics). */
    function onListKeydown(event) {
      if (!event || !state.listRows.length) return;
      var key = event.key;
      var index = state.listCursor;
      var handled = true;
      if (key === "ArrowDown") focusRow(Math.min(state.listRows.length - 1, index + 1));
      else if (key === "ArrowUp") focusRow(Math.max(0, index - 1));
      else if (key === "Home") focusRow(0);
      else if (key === "End") focusRow(state.listRows.length - 1);
      else if (key === "ArrowRight" || key === "ArrowLeft") {
        var row = state.listRows[index];
        var nodeId = row && row.getAttribute ? row.getAttribute("data-node-id") : "";
        var lane = nodeId && state.graph ? state.graph.laneById[nodeId] : null;
        if (lane) {
          var expand = key === "ArrowRight";
          if (expand !== isExpanded(nodeId)) setLaneExpanded(nodeId, expand);
        }
      } else if (key === "Enter" || key === " " || key === "Spacebar") {
        var current = state.listRows[index];
        var id = current && current.getAttribute ? current.getAttribute("data-node-id") : "";
        if (id) selectGraphNode(id);
      } else if (key === "Escape") {
        clearSelection();
      } else {
        handled = false;
      }
      if (handled && typeof event.preventDefault === "function") event.preventDefault();
    }

    /* ── counts / partial results / load more ─────────────────────────── */

    function updateCountsLine() {
      var ui = state.ui;
      if (!ui.counts) return;
      var parts = [];
      if (state.schema === "graph_v1" && state.graph) {
        var counts = countsText(state.graph.counts);
        if (counts) parts.push(counts);
      } else {
        var meta = metaText();
        if (meta) parts.push(meta);
      }
      ui.counts.textContent = parts.join(" · ");
      ui.counts.hidden = !parts.length;
      var dropped = state.schema === "graph_v1" && state.graph && state.graph.dropped
        ? state.graph.dropped : null;
      var droppedText = dropped && (dropped.nodes || dropped.edges)
        ? t("next.network.dropped", { nodes: dropped.nodes, edges: dropped.edges }) : "";
      if (ui.dropped) {
        ui.dropped.textContent = droppedText;
        ui.dropped.hidden = !droppedText;
      }
      var sub = metaText();
      if (state.schema === "graph_v1") sub = droppedText || "";
      state.ui.sub.textContent = sub;
      state.ui.head.hidden = !sub;
    }

    function renderPartial() {
      var box = state.ui.partial;
      if (!box) return;
      box.replaceChildren();
      if (state.schema !== "graph_v1" || !state.graph) { box.hidden = true; return; }
      var hasMore = !!state.graph.next_cursor;
      if ((!hasMore && !state.graph.truncated) || state.truncationDismissed) {
        box.hidden = true;
        return;
      }
      box.hidden = false;
      box.appendChild(el(doc, "p", "acp-net-partial-title", t("next.network.partial.title")));
      box.appendChild(el(doc, "span", "acp-net-partial-msg",
        t("next.network.partial.message", { shown: state.graph.nodes.length })));
      if (hasMore) {
        var more = el(doc, "button", "acp-btn acp-btn--ghost", state.loadingMore
          ? t("next.network.partial.loading") : t("next.network.partial.load_more"));
        more.type = "button";
        more.setAttribute("data-net-action", "load-more");
        more.disabled = !!state.loadingMore;
        bindOnce(more, "click", loadMore);
        box.appendChild(more);
      } else {
        box.appendChild(el(doc, "span", "acp-net-partial-msg", t("next.network.partial.exhausted")));
      }
      var dismiss = el(doc, "button", "acp-net-partial-dismiss", "✕");
      dismiss.type = "button";
      dismiss.setAttribute("aria-label", t("next.network.partial.dismiss"));
      bindOnce(dismiss, "click", function () {
        state.truncationDismissed = true;
        renderPartial();
      });
      box.appendChild(dismiss);
    }

    function mergeGraphPage(payload) {
      var wire = state.graphWire;
      if (!wire || !payload) return;
      wire.nodes = Array.isArray(wire.nodes) ? wire.nodes : [];
      wire.edges = Array.isArray(wire.edges) ? wire.edges : [];
      var seenNodes = Object.create(null);
      wire.nodes.forEach(function (node) { seenNodes[text(node && node.node_id)] = true; });
      (Array.isArray(payload.nodes) ? payload.nodes : []).forEach(function (node) {
        var id = text(node && node.node_id);
        if (!id || seenNodes[id]) return;
        seenNodes[id] = true;
        wire.nodes.push(node);
      });
      var seenEdges = Object.create(null);
      var edgeKey = function (edge) {
        return text(edge && edge.edge_id) || (text(edge && edge.relation) + "|" +
          text(edge && edge.from) + "|" + text(edge && edge.to));
      };
      wire.edges.forEach(function (edge) { seenEdges[edgeKey(edge)] = true; });
      (Array.isArray(payload.edges) ? payload.edges : []).forEach(function (edge) {
        var key = edgeKey(edge);
        if (!key || seenEdges[key]) return;
        seenEdges[key] = true;
        wire.edges.push(edge);
      });
      wire.truncated = payload.truncated === true;
      wire.next_cursor = payload.next_cursor == null ? null : payload.next_cursor;
      // PATCH, not rebuild: the same canvas instance gains the new nodes, keeps
      // its camera and never runs a layout or a fit.
      applyGraphV1(wire, { keepSelection: true, keepExpansion: true, keepPositions: true, patch: true });
    }

    function loadMore() {
      if (state.loadingMore || state.schema !== "graph_v1" || !state.graph) return;
      var cursor = state.graph.next_cursor;
      if (!cursor || !state.projectId) return;
      state.loadingMore = true;
      renderPartial();
      var token = state.token + 1;
      state.token = token;
      var gen = state.generation;
      readProjectGraph({ projectId: state.projectId, cursor: cursor })
        .then(function (result) {
          if (!current(gen, token)) return null;
          state.loadingMore = false;
          if (!result || result.schema !== GRAPH_SCHEMA) { renderPartial(); return null; }
          mergeGraphPage(result.payload);
          return null;
        })
        .catch(function (error) {
          if (!current(gen, token)) return;
          state.loadingMore = false;
          renderPartial();
          announce(t("next.network.load_more_error", { message: describeError(error) }));
        });
    }

    /* ── responsive width (ResizeObserver, never window.innerWidth) ───── */

    function measureWidth() {
      var host = state.hostEl;
      if (!host) return 1440;
      var width = 0;
      if (typeof host.getBoundingClientRect === "function") {
        try { width = Number(host.getBoundingClientRect().width) || 0; } catch (error) { width = 0; }
      }
      if (!width && typeof host.clientWidth === "number") width = host.clientWidth;
      if (!width && host.parentNode && typeof host.parentNode.clientWidth === "number") {
        width = host.parentNode.clientWidth;
      }
      return width || 1440;
    }

    function widthBucketFor(width) {
      for (var index = 0; index < WIDTH_BUCKETS.length; index += 1) {
        if (width >= WIDTH_BUCKETS[index].min) return WIDTH_BUCKETS[index].name;
      }
      return "compact";
    }

    function applyWidth() {
      var bucket = widthBucketFor(measureWidth());
      if (bucket === state.widthBucket) { syncLegendToggle(); return; }
      state.widthBucket = bucket;
      if (state.ui.root) state.ui.root.setAttribute("data-net-width", bucket);
      // Below 1024 px the legend becomes a menu instead of a second column of
      // copy: the panel width is the CONTAINER's width, never the window's.
      if (bucket === "narrow" || bucket === "compact") collapseLegend();
      syncLegendToggle();
    }

    function observeWidth() {
      applyWidth();
      if (typeof ResizeObserver === "function" && state.hostEl) {
        try {
          state.resizeObserver = new ResizeObserver(function () { applyWidth(); });
          state.resizeObserver.observe(state.hostEl);
        } catch (error) {
          state.resizeObserver = null;
        }
        return;
      }
      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        var handler = function () { applyWidth(); };
        window.addEventListener("resize", handler);
        cleanup.push(function () {
          if (typeof window.removeEventListener === "function") window.removeEventListener("resize", handler);
        });
      }
    }

    function setModuleState(name) {
      if (state.ui.root) state.ui.root.setAttribute("data-acp-module-state", name);
    }

    /** Fine-grained state, so 未连接 is never conflated with 错误 (or 空态). */
    function setNetState(name) {
      if (state.ui.root) state.ui.root.setAttribute("data-acp-net-state", name);
    }

    /** Banner copy: known identity kinds are translated, an unknown one is
     *  shown raw — the module never upgrades the claim. */
    function sourceLabel() {
      var kind = state.identityKind;
      if (!kind) return "";
      if (IDENTITY_KINDS[kind]) return t("next.network.source." + kind);
      return kind;
    }

    /**
     * `mixed` must NEVER be rendered as a plain molecule network: the banner
     * appends the two response counts (identified / unidentified), so the
     * unmerged remainder stays visible.
     */
    function identityCountsText() {
      var counts = state.counts || {};
      var parts = [];
      if (counts.identified != null) parts.push(t("next.network.identified", { count: counts.identified }));
      if (counts.unidentified != null) parts.push(t("next.network.unidentified", { count: counts.unidentified }));
      return parts.join(" · ");
    }

    function renderSourceBanner() {
      var source = state.ui.source;
      if (!source) return;
      var label = sourceLabel();
      var structural = state.identityKind === "structure_content_v1";
      var mixed = state.identityKind === "mixed";
      if (mixed) {
        var countsText = identityCountsText();
        if (countsText) label = label + " · " + countsText;
      }
      source.hidden = !label;
      source.textContent = label;
      source.className = "acp-net-source" + (structural ? " is-structure-version" : "") + (mixed ? " is-mixed" : "");
      // Amber is a scientific warning, not chrome: inline so it survives any
      // host stylesheet that does not know this panel.
      source.setAttribute("style", structural ? "color:var(--amber);" : "");
      if (state.identityKind) source.setAttribute("data-identity-kind", state.identityKind);
      else source.removeAttribute("data-identity-kind");
      if (mixed) {
        if (state.counts && state.counts.identified != null) source.setAttribute("data-identified-nodes", String(state.counts.identified));
        else source.removeAttribute("data-identified-nodes");
        if (state.counts && state.counts.unidentified != null) source.setAttribute("data-unidentified-nodes", String(state.counts.unidentified));
        else source.removeAttribute("data-unidentified-nodes");
      } else {
        source.removeAttribute("data-identified-nodes");
        source.removeAttribute("data-unidentified-nodes");
      }
    }

    /** Task/truncation bookkeeping, rendered in the header sub line. */
    function metaText() {
      var parts = [];
      if (state.studyId) parts.push("study " + state.studyId);
      if (state.meta && state.meta.truncated) parts.push(t("next.network.truncated"));
      if (state.meta && state.meta.skipped) parts.push(t("next.network.skipped", { count: state.meta.skipped }));
      return parts.join(" · ");
    }

    /** Every non-rendering state hides all the rendering surfaces in one place. */
    function hideAllViews() {
      var ui = state.ui;
      if (ui.viewport) ui.viewport.hidden = true;
      if (ui.list) { ui.list.hidden = true; ui.list.replaceChildren(); }
      if (ui.detail) { ui.detail.hidden = true; ui.detail.replaceChildren(); }
      if (ui.controls) ui.controls.hidden = true;
      if (ui.partial) { ui.partial.hidden = true; ui.partial.replaceChildren(); }
      if (ui.skeleton) ui.skeleton.hidden = true;
      if (ui.emptyActions) { ui.emptyActions.hidden = true; ui.emptyActions.replaceChildren(); }
      if (ui.hint) ui.hint.hidden = true;
      state.listRows = [];
    }

    /**
     * Empty state = a next action, not a dead canvas. Every action maps to a
     * command that actually exists (re-read the project, open the current task);
     * the hint states the real pre-condition instead of pretending to route.
     */
    function renderEmptyActions(options) {
      var box = state.ui.emptyActions;
      if (!box) return;
      box.replaceChildren();
      if (options && options.nextKey) {
        box.appendChild(el(doc, "p", "acp-net-empty-next", t(options.nextKey)));
      }
      var actions = el(doc, "div", "acp-net-state-actions");
      if (state.projectId) {
        var refresh = el(doc, "button", "acp-btn acp-btn--ghost", t("next.network.empty.refresh"));
        refresh.type = "button";
        refresh.setAttribute("data-net-action", "refresh");
        bindOnce(refresh, "click", function () {
          if (state.projectId) loadProject(state.projectId);
        });
        actions.appendChild(refresh);
      }
      if (state.taskRef && state.taskRef.jobId) {
        var openTask = el(doc, "button", "acp-btn acp-btn--ghost", t("next.network.empty.task"));
        openTask.type = "button";
        openTask.setAttribute("data-net-action", "empty-task");
        bindOnce(openTask, "click", function () { openTaskRef(state.taskRef); });
        actions.appendChild(openTask);
      }
      if (actions.children.length) box.appendChild(actions);
      box.hidden = !box.children.length;
    }

    function showEmpty(message, hint, options) {
      state.network = null;
      state.graph = null;
      state.schema = "";
      state.selectedNodeId = null;
      state.selectedEdgeIndex = null;
      state.selected = { kind: "", id: "" };
      destroyGraph();
      hideAllViews();
      state.ui.head.hidden = true;
      state.ui.stateNode.hidden = false;
      state.ui.stateNode.textContent = message;
      if (hint) {
        var extra = el(doc, "span", "acp-net-state-hint", " " + hint);
        state.ui.stateNode.appendChild(extra);
      }
      renderEmptyActions(options || { nextKey: "next.network.empty.next" });
      renderSourceBanner();
      setModuleState("empty");
      setNetState("empty");
    }

    function showLoading() {
      destroyGraph();
      hideAllViews();
      state.ui.head.hidden = true;
      state.ui.source.hidden = true;
      // Skeleton, not a spinner on a blank canvas: the shape of the panel is
      // already visible while the read is in flight.
      state.ui.stateNode.hidden = true;
      state.ui.skeleton.hidden = false;
      setModuleState("loading");
      setNetState("loading");
    }

    function appendRetry(textKey) {
      var retry = el(doc, "button", "acp-btn acp-btn--ghost", t(textKey));
      retry.type = "button";
      on(retry, "click", function () { retryLast(); });
      state.ui.stateNode.appendChild(retry);
    }

    function showError(error) {
      state.schema = "";
      destroyGraph();
      hideAllViews();
      state.ui.head.hidden = true;
      state.ui.source.hidden = true;
      state.ui.stateNode.hidden = false;
      state.ui.stateNode.textContent = t("next.network.error", { message: describeError(error) });
      appendRetry("next.network.retry");
      setModuleState("error");
      setNetState("error");
      // The graph is unknown after a failed read: never serve the previous one.
      clearCache("error");
    }

    /** 未连接: the Controller/endpoint is unreachable — never an empty success. */
    function showDisconnected(error) {
      state.schema = "";
      destroyGraph();
      hideAllViews();
      state.ui.head.hidden = true;
      state.ui.source.hidden = true;
      state.ui.stateNode.hidden = false;
      state.ui.stateNode.textContent = t("next.network.disconnected", { message: describeError(error) });
      appendRetry("next.network.retry");
      setModuleState("error");
      setNetState("disconnected");
      clearCache("disconnected");
    }

    function renderNetwork() {
      if (!state.network) return;
      destroyGraph();
      hideAllViews();
      state.schema = "legacy";
      state.ui.stateNode.hidden = true;
      state.ui.viewport.hidden = false;
      var text = metaText();
      state.ui.sub.textContent = text;
      state.ui.head.hidden = !text;
      state.ui.hint.textContent = t("next.network.hint");
      // The layered layout is deterministic, so a legacy B0/B1 graph keeps its
      // ELK re-layout control; the graph.v1 view relabels both controls
      // (适应视图 / 重新布局) in renderLayeredGraph.
      state.ui.relayout.hidden = false;
      state.ui.zoomOut.setAttribute("aria-label", t("next.network.zoom_out"));
      state.ui.zoomOut.setAttribute("title", t("next.network.zoom_out"));
      state.ui.zoomIn.setAttribute("aria-label", t("next.network.zoom_in"));
      state.ui.zoomIn.setAttribute("title", t("next.network.zoom_in"));
      state.ui.fit.textContent = t("next.network.fit");
      state.ui.fit.setAttribute("aria-label", t("next.network.fit"));
      state.ui.fit.setAttribute("title", t("next.network.fit"));
      state.ui.relayout.textContent = t("next.network.relayout");
      state.ui.relayout.setAttribute("aria-label", t("next.network.relayout"));
      state.ui.relayout.setAttribute("title", t("next.network.relayout"));
      renderSourceBanner();
      if (typeof cytoscapeFn === "function") {
        try {
          renderCytoscape();
        } catch (e) {
          destroyGraph();
          state.renderer = "svg";
          state.ui.tools.hidden = true;
          if (state.ui.root) state.ui.root.setAttribute("data-net-renderer", "svg");
          syncGraphSelection();
        }
      } else {
        state.renderer = "svg";
        state.ui.tools.hidden = true;
        if (state.ui.root) state.ui.root.setAttribute("data-net-renderer", "svg");
        syncGraphSelection();
      }
      state.ui.hint.hidden = false;
      setModuleState("ready");
      setNetState("ready");
    }

    function onCanvasClick(event) {
      var target = event && event.target;
      if (!target) return;
      var nodeEl = typeof target.closest === "function" ? target.closest("[data-node]") : target;
      if (nodeEl && nodeEl.getAttribute && nodeEl.getAttribute("data-node") != null) {
        selectNode(nodeEl.getAttribute("data-node"));
        return;
      }
      var edgeEl = typeof target.closest === "function" ? target.closest("[data-edge]") : target;
      if (edgeEl && edgeEl.getAttribute && edgeEl.getAttribute("data-edge") != null) {
        selectEdge(Number(edgeEl.getAttribute("data-edge")));
      }
    }

    /** Objects the canvas currently shows, in payload order (keyboard cursor). */
    function canvasNodeOrder() {
      if (!state.graph) return [];
      var visibility = currentVisibility();
      return state.graph.nodes.filter(function (node) {
        if (visibility.hiddenNodes[node.id]) return false;
        if (state.presentation !== "expert" && EXPERT_ONLY_LAYERS[node.layer]) return false;
        return true;
      }).map(function (node) { return node.id; });
    }

    /**
     * Arrow-key traversal of the graph itself (the tree view stays the complete
     * keyboard surface). Focus moves only — no navigation; Enter re-opens the
     * fixed inspector for the current object.
     */
    function onCanvasKeydown(event) {
      if (!event) return;
      if (state.schema !== "graph_v1" || !state.graph) return;
      var order = canvasNodeOrder();
      if (!order.length) return;
      var key = event.key;
      var index = state.selected.kind === "node" ? order.indexOf(state.selected.id) : -1;
      var handled = true;
      if (key === "ArrowDown" || key === "ArrowRight") {
        selectGraphNode(order[Math.min(order.length - 1, index + 1 < 0 ? 0 : index + 1)], { silent: true });
      } else if (key === "ArrowUp" || key === "ArrowLeft") {
        selectGraphNode(order[index <= 0 ? 0 : index - 1], { silent: true });
      } else if (key === "Home") {
        selectGraphNode(order[0], { silent: true });
      } else if (key === "End") {
        selectGraphNode(order[order.length - 1], { silent: true });
      } else if (key === "Enter" || key === " ") {
        if (state.selected.kind) renderGraphInspector();
        else selectGraphNode(order[0], { silent: true });
      } else {
        handled = false;
      }
      if (handled && typeof event.preventDefault === "function") event.preventDefault();
    }

    function nodeById(id) {
      var nodes = (state.network && state.network.nodes) || [];
      for (var i = 0; i < nodes.length; i++) {
        if (String(nodes[i].state_id) === String(id)) return nodes[i];
      }
      return null;
    }

    function selectNode(id) {
      var node = nodeById(id);
      state.selectedNodeId = String(id);
      state.selectedEdgeIndex = null;
      syncGraphSelection();
      renderNodeDetail(node);
      if (context && typeof context.setFocus === "function") {
        try { context.setFocus({ networkNodeId: String(id) }, MODULE_ID); } catch (e) { /* read-only host */ }
      }
      openStructureFor(node);
    }

    function selectEdge(index) {
      var edges = (state.network && state.network.edges) || [];
      state.selectedEdgeIndex = index;
      state.selectedNodeId = null;
      syncGraphSelection();
      renderEdgeDetail(edges[index]);
      openTaskFor(edges[index]);
    }

    /** Navigation only — every call is guarded; a click never throws. */
    function commandsRef() {
      if (commandsApi && typeof commandsApi === "object") return commandsApi;
      return typeof window !== "undefined" && window.ACPShell ? window.ACPShell.commands || null : null;
    }

    /**
     * Layered-graph node → 分子工作区. The identity is passed only when the wire
     * actually carries one: `molecule_identity_key` for a molecule identity,
     * `structure_checksum` for a structure version, and NOTHING when neither is
     * present (an unresolved structure must stay unresolved, never guessed).
     * `preview` keeps the workspace where it is (commands.openStructure:86).
     */
    function openStructureForV1(node, preview) {
      if (!node) return;
      var commands = commandsRef();
      if (!commands || typeof commands.openStructure !== "function") return;
      var ref = { nodeId: String(node.id), source: MODULE_ID };
      if (preview) ref.preview = true;
      if (node.molecule_key) ref.moleculeIdentityKey = node.molecule_key;
      else if (node.structure_checksum) ref.contentChecksum = node.structure_checksum;
      if (node.task && node.task.jobId) ref.jobId = node.task.jobId;
      if (state.projectId) ref.projectId = state.projectId;
      try { commands.openStructure(ref); } catch (error) { /* navigation is best-effort */ }
    }

    /** Only `lineage` opens a task: it is task genealogy. A hypothesis or a
     *  shared-structure edge has no task to open and must not pretend to. */
    function openTaskForV1(edge) {
      if (!edge || edge.relation !== "lineage") return;
      var to = state.graph && state.graph.byId[edge.to];
      if (!to || !to.task || !to.task.jobId) return;
      openTaskRef({ jobId: to.task.jobId, attempt: to.task.attempt });
    }

    function openTaskRef(ref) {
      var commands = commandsRef();
      if (!commands || typeof commands.openTask !== "function" || !ref || !ref.jobId) return;
      var payload = { jobId: String(ref.jobId), source: MODULE_ID };
      if (typeof ref.attempt === "number") payload.attempt = ref.attempt;
      try { commands.openTask(payload); } catch (error) { /* best-effort */ }
    }

    /**
     * Node → 分子工作区. The ref carries the node identity plus the first
     * referencing task (a persisted reference); no entry id is invented, so an
     * unresolvable structure stays visible as the viewer's own error state.
     */
    /**
     * Node → 分子工作区. `commands.openStructure` wraps the whole argument as
     * `structureRef` (shell/commands.js:81-87), so these are FLAT fields — a
     * nested `structureRef` would be read by nobody. The ref carries the node
     * identity plus the first referencing task (a persisted reference); no
     * entry id is invented, so an unresolvable structure stays visible as the
     * viewer's own error state.
     *
     * Identity passthrough: a `molecule_v1` node is keyed by the molecule
     * identity (`moleculeIdentityKey`), every other node by its content
     * checksum (`contentChecksum`) — never both, never a substituted id.
     */
    function openStructureFor(node) {
      if (!node) return;
      var commands = commandsRef();
      if (!commands || typeof commands.openStructure !== "function") return;
      var taskIds = node.task_ids || [];
      var nodeId = String(node.node_id || node.state_id);
      var ref = { nodeId: nodeId, source: MODULE_ID };
      if (node.identity_kind === "molecule_v1") ref.moleculeIdentityKey = nodeId;
      else ref.contentChecksum = nodeId;
      if (taskIds.length) ref.jobId = String(taskIds[0]);
      if (state.projectId) ref.projectId = state.projectId;
      try { commands.openStructure(ref); } catch (e) { /* navigation is best-effort */ }
    }

    /** Lineage edge → 任务工作区 (`to_task` is the downstream task).
     *  `commands.openTask` requires `jobId` and only copies the camelCase
     *  `taskId` into the delivered taskRef (shell/commands.js:92-96). */
    function openTaskFor(edge) {
      if (!edge) return;
      var commands = commandsRef();
      if (!commands || typeof commands.openTask !== "function") return;
      var taskId = edge.to_task == null ? "" : String(edge.to_task);
      if (!taskId) return;
      try { commands.openTask({ taskId: taskId, jobId: taskId, source: MODULE_ID }); } catch (e) { /* best-effort */ }
    }

    function detailRow(container, label, value) {
      var row = el(doc, "div", "acp-net-detail-row");
      row.appendChild(el(doc, "span", "acp-net-detail-label", label));
      row.appendChild(el(doc, "strong", "acp-net-detail-value", value == null || value === "" ? "—" : String(value)));
      container.appendChild(row);
    }

    function openDetail(title) {
      var container = state.ui.detail;
      container.hidden = false;
      container.replaceChildren();
      container.appendChild(el(doc, "h4", "acp-net-detail-title", title));
      return container;
    }

    function renderNodeDetail(node) {
      if (!node) return;
      var container = openDetail(t("next.network.node") + " " + String(node.state_id));
      detailRow(container, t("next.network.role"), node.role);
      detailRow(container, t("next.network.energy"), node.energy_hartree != null ? numberText(node.energy_hartree, 6) + " Ha" : "");
      if (node.formula) detailRow(container, t("next.network.formula"), node.formula);
      // With a molecule identity the canonical SMILES is the readable key;
      // it is metadata only and never re-derives the node identity.
      if (node.canonical_smiles) detailRow(container, t("next.network.smiles"), node.canonical_smiles);
      if (node.atom_count != null) detailRow(container, t("next.network.atoms"), String(node.atom_count));
      if (node.task_ids && node.task_ids.length) detailRow(container, t("next.network.tasks"), node.task_ids.join(", "));
    }

    function renderEdgeDetail(edge) {
      if (!edge) return;
      var container = openDetail(t("next.network.step") + " " + String(edge.step_id || edge.ts_id || edge.relation || ""));
      detailRow(container, t("next.network.barrier"), edge.barrier_forward_kcal != null ? numberText(edge.barrier_forward_kcal, 2) + " kcal/mol" : "");
      detailRow(container, t("next.network.fidelity"), edge.fidelity);
      detailRow(container, t("next.network.status"), edge.status);
      if (edge.from_task) detailRow(container, t("next.network.edge_from"), edge.from_task);
      if (edge.to_task) detailRow(container, t("next.network.edge_to"), edge.to_task);
    }

    /* ---- mini-network cache publisher ---------------------------------- */

    /**
     * The project scope a rendered payload may be published under. `""` means
     * "do not publish": no project at all (the legacy mechanism-study
     * projection is not a project network), a non-project source kind, or a
     * payload whose own `project_id` names another project. That last case is
     * the guarantee that project A's graph is never re-keyed as project B's.
     */
    function publishScope(payloadProjectId) {
      var current = state.projectId ? String(state.projectId) : "";
      if (!current) return "";
      if (state.sourceKind !== "project") return "";
      var wire = payloadProjectId == null ? "" : String(payloadProjectId);
      if (wire && wire !== current) return "";
      return current;
    }

    function publishCache(nodes, edges, payloadProjectId) {
      var projectId = publishScope(payloadProjectId);
      if (!projectId) return;
      networkCache.put({ projectId: projectId, nodes: nodes, edges: edges });
    }

    function clearCache(reason) {
      networkCache.clear(reason);
    }

    function applyNetwork(network) {
      var nodes = (network && Array.isArray(network.nodes)) ? network.nodes : [];
      if (!nodes.length) {
        if (state.sourceKind === "project") showEmpty(t("next.network.empty.project"), metaText());
        else showEmpty(t("next.network.no_network"), t("next.network.empty_hint"));
        // The empty answer IS the rendered state: publish it (never a stale
        // graph from an earlier read of the same project).
        publishCache(cacheNodesFromLegacy([]), cacheEdgesFromLegacy([]), "");
        return;
      }
      state.network = network;
      // Leaving the layered view must not leave a stale graph behind: focus
      // following and openNetwork both key off `state.graph`.
      state.graph = null;
      state.graphWire = null;
      state.selected = { kind: "", id: "" };
      state.selectedNodeId = null;
      state.selectedEdgeIndex = null;
      renderNetwork();
      // Producer (legacy B0/B1 fallback): the payload that is on screen now is
      // the one the Validation mini map may reuse. No second read is issued.
      publishCache(cacheNodesFromLegacy(nodes), cacheEdgesFromLegacy(network.edges), network.project_id);
      state.ui.detail.hidden = true;
    }

    function requestProjectNetwork(query) {
      var path = "/api/v2/projects/" + encodeURIComponent(query.projectId) +
        "/chemistry-network?limit=" + String(query.limit);
      if (query.cursor) path += "&cursor=" + encodeURIComponent(query.cursor);
      return requestFn(path, { method: "GET" });
    }

    /** The optional graph reader: injected adapter, else the client query module. */
    function graphSourceRef() {
      if (graphSource && typeof graphSource.fetchGraph === "function") return graphSource;
      if (typeof window !== "undefined" && window.ACPClient && window.ACPClient.chemistryGraph &&
        typeof window.ACPClient.chemistryGraph.fetchGraph === "function") {
        return window.ACPClient.chemistryGraph;
      }
      return null;
    }

    /**
     * One read, resolved to `{ schema, payload }` for BOTH endpoint generations.
     * The 404/405 probe and the fallback live in the client query module; when no
     * client module was wired (unit tests, a host with only the transport) this
     * degrades to the legacy B0/B1 read, which is exactly the documented
     * fallback surface.
     */
    function readProjectGraph(query) {
      var source = graphSourceRef();
      if (source) {
        return Promise.resolve(source.fetchGraph({
          projectId: String(query.projectId),
          projectName: state.projectName,
          cursor: query.cursor || null,
          limit: LIMIT,
        })).then(function (result) {
          if (result && typeof result === "object" && result.payload !== undefined && result.schema) {
            return result;
          }
          return { schema: isGraphPayload(result) ? GRAPH_SCHEMA : "legacy", payload: result };
        });
      }
      if (networkSource && typeof networkSource.fetchNetwork === "function") {
        return Promise.resolve(networkSource.fetchNetwork({
          projectId: String(query.projectId),
          projectName: state.projectName,
          cursor: query.cursor || null,
          limit: LIMIT,
        })).then(function (payload) {
          return { schema: isGraphPayload(payload) ? GRAPH_SCHEMA : "legacy", payload: payload };
        });
      }
      return Promise.resolve(requestProjectNetwork({
        projectId: String(query.projectId),
        cursor: query.cursor,
        limit: LIMIT,
      })).then(function (payload) {
        return { schema: isGraphPayload(payload) ? GRAPH_SCHEMA : "legacy", payload: payload };
      });
    }

    /**
     * `mixed` must expose BOTH counts (contract §6). The layered payload has no
     * aggregate counters, so they are derived from each node's own
     * `identity_kind` — real data, never a heuristic.
     */
    function derivedIdentityCounts(mapped) {
      if (!mapped || mapped.identity_kind !== "mixed") return { identified: null, unidentified: null };
      var identified = 0;
      var unidentified = 0;
      mapped.nodes.forEach(function (node) {
        if (node.identity_kind === "molecule_v1") identified += 1;
        else if (node.identity_kind || node.molecule_key) unidentified += 1;
      });
      return { identified: identified, unidentified: unidentified };
    }

    /**
     * Apply one layered-graph payload. Re-grouping + re-layout happen only when
     * the DATA changes (first load, a merged page, a re-fetch) — never on
     * selection, filter or expansion, which keep their own state here.
     */
    function applyGraphV1(payload, options) {
      options = options || {};
      var mapped = mapGraphPayload(payload);
      if (!mapped.ok) return false;
      state.schema = "graph_v1";
      // Keep our OWN page cursor state: the paged merge below appends to these
      // arrays, and the caller's payload object must not be mutated.
      state.graphWire = {
        schema: payload.schema,
        project_id: payload.project_id,
        identity_kind: payload.identity_kind,
        nodes: (Array.isArray(payload.nodes) ? payload.nodes : []).slice(),
        edges: (Array.isArray(payload.edges) ? payload.edges : []).slice(),
        counts: payload.counts,
        truncated: payload.truncated === true,
        next_cursor: payload.next_cursor == null ? null : payload.next_cursor,
      };
      state.identityKind = mapped.identity_kind;
      state.counts = derivedIdentityCounts(mapped);
      state.meta = {
        truncated: mapped.truncated,
        skipped: 0,
        next_cursor: mapped.next_cursor,
        dropped: mapped.dropped,
      };
      if (!mapped.nodes.length) {
        state.graph = null;
        if (state.sourceKind === "project") {
          showEmpty(t("next.network.empty.project"), t("next.network.empty.next"));
        } else {
          showEmpty(t("next.network.no_network"), t("next.network.empty_hint"));
        }
        // An empty project graph is a rendered answer, not "unknown": publish it
        // so the mini map states "空" instead of reusing an earlier read.
        publishCache([], [], mapped.project_id);
        return false;
      }
      // Remember what the user had focused BEFORE the model is replaced, so a
      // deleted/merged object can be explained by its own name and identity.
      var previousSelection = {
        kind: state.selected.kind,
        id: state.selected.id,
        node: state.selected.kind === "node" && state.graph ? state.graph.byId[state.selected.id] : null,
        edge: state.selected.kind === "edge" ? edgeById(state.selected.id) : null,
      };
      state.graph = groupGraph(mapped);
      state.reactions = tsReactions(state.graph);
      // Geometry is computed once from the model and then FROZEN per object id: a
      // PATCHED update keeps every existing point and only adds new ones; a full
      // reload starts from a clean geometry.
      state.graphLayout = layoutLayered(state.graph);
      state.positions = freezePositions(state.graphLayout.positions, options.patch === true);
      state.graphLayout.positions = state.positions;
      if (!options.keepExpansion) state.expanded = Object.create(null);
      state.graph.lanes.forEach(function (lane) {
        if (state.expanded[lane.id] === undefined) {
          state.expanded[lane.id] = lane.children.length <= COLLAPSE_THRESHOLD;
        }
      });
      if (previousSelection.kind) {
        var present = previousSelection.kind === "node"
          ? !!state.graph.byId[previousSelection.id]
          : !!edgeById(previousSelection.id);
        if (!present) {
          var lostLabel = previousSelection.kind === "node"
            ? (previousSelection.node ? displayName(previousSelection.node) : String(previousSelection.id))
            : t("next.network.relation." + (previousSelection.edge ? previousSelection.edge.relation : ""));
          state.focusLost = {
            id: String(previousSelection.id || ""),
            label: lostLabel,
            alternatives: focusAlternatives(previousSelection.node),
          };
          state.selected = { kind: "", id: "" };
          state.selectedNodeId = null;
          announce(t("next.network.aria.focus_missing", { label: lostLabel }));
        }
      }
      renderLayeredGraph({ full: !options.patch });
      // Producer (graph.v1): publish the payload that was just rendered. A patch
      // publishes the merged model, so the cache always matches the canvas.
      publishCache(cacheNodesFromMapped(mapped.nodes), cacheEdgesFromMapped(mapped.edges), mapped.project_id);
      state.ui.relayout.hidden = false;
      if (state.ui.root) state.ui.root.setAttribute("data-net-presentation", state.presentation);
      renderSourceBanner();
      setModuleState("ready");
      setNetState("ready");
      return true;
    }

    /**
     * Available alternatives after a deleted/merged focus. Candidates come from
     * the SAME persisted identity family first (molecule identity key / structure
     * checksum), then from the remaining species. A display-name match is never a
     * reason to offer — or select — an object.
     */
    function focusAlternatives(lostNode) {
      if (!state.graph) return [];
      var family = lostNode ? (lostNode.molecule_key || lostNode.structure_checksum) : "";
      var same = [];
      var others = [];
      state.graph.nodes.forEach(function (node) {
        if (node.layer !== "species") return;
        if (lostNode && node.id === lostNode.id) return;
        var key = node.molecule_key || node.structure_checksum;
        if (family && key && key === family) same.push(node);
        else others.push(node);
      });
      return same.concat(others).slice(0, 6);
    }

    /** Retry replays the EXACT query that failed (same project/limit/cursor). */
    function retryLast() {
      if (state.lastQuery && state.lastQuery.projectId) {
        loadProject(state.lastQuery.projectId, { cursor: state.lastQuery.cursor });
        return;
      }
      if (state.taskRef) loadLegacyTask(state.taskRef);
      else resetToIdle();
    }

    function resetToIdle() {
      state.studyId = "";
      state.network = null;
      state.graph = null;
      state.graphWire = null;
      state.schema = "";
      state.identityKind = "";
      state.counts = { identified: null, unidentified: null };
      state.sourceKind = "";
      state.meta = null;
      state.lastQuery = null;
      // Nothing is rendered any more: the mini map must not reuse an old graph.
      clearCache("idle");
      showEmpty(t("next.network.empty"), "", {});
    }

    /**
     * Project network (primary). A rejected read is an error / 未连接 state —
     * never an empty success. Both endpoint generations are accepted here.
     */
    function loadProject(projectId, options) {
      options = options || {};
      var token = state.token + 1;
      state.token = token;
      var gen = state.generation;
      var cursor = options.cursor ? String(options.cursor) : "";
      state.studyId = "";
      state.lastQuery = { projectId: String(projectId), cursor: cursor };
      showLoading();
      return readProjectGraph({ projectId: String(projectId), cursor: cursor }).then(function (result) {
        if (!current(gen, token)) return null;
        if (!result) return null;
        state.sourceKind = "project";
        state.truncationDismissed = false;
        state.loadingMore = false;
        if (result.schema === GRAPH_SCHEMA) {
          applyGraphV1(result.payload);
          return null;
        }
        var graph = mapWireNetwork(result.payload);
        // The mapping keeps no project id of its own; carry the payload's so the
        // mini-network cache can refuse a misrouted answer (see publishScope).
        graph.project_id = result.payload && result.payload.project_id != null
          ? String(result.payload.project_id) : "";
        state.schema = "legacy";
        state.identityKind = graph.identity_kind;
        state.counts = { identified: graph.identified_nodes, unidentified: graph.unidentified_nodes };
        state.meta = { truncated: graph.truncated, skipped: graph.skipped.length, next_cursor: graph.next_cursor };
        applyNetwork(graph);
        return null;
      }).catch(function (error) {
        if (!current(gen, token)) return;
        if (isDisconnected(error)) showDisconnected(error);
        else showError(error);
      });
    }

    /** Legacy mechanism-study projection — only reachable without a projectId. */
    function loadLegacyTask(ref) {
      var jobId = ref && ref.jobId ? String(ref.jobId) : "";
      if (!jobId) {
        resetToIdle();
        return Promise.resolve();
      }
      var token = state.token + 1;
      state.token = token;
      var gen = state.generation;
      state.lastQuery = null;
      state.meta = null;
      state.identityKind = "legacy_mechanism";
      state.counts = { identified: null, unidentified: null };
      state.sourceKind = "legacy_mechanism";
      showLoading();
      return requestFn("/api/v1/mechanism-studies?job_id=" + encodeURIComponent(jobId), { method: "GET" })
        .then(function (studies) {
          if (!current(gen, token)) return null;
          var list = Array.isArray(studies) ? studies : (studies && studies.studies) || [];
          if (!list.length) {
            showEmpty(t("next.network.no_study"), t("next.network.empty_hint"));
            return null;
          }
          var study = list[0] || {};
          var studyId = String(study.study_id || study.id || "");
          state.studyId = studyId;
          if (!studyId) {
            showEmpty(t("next.network.no_study"), t("next.network.empty_hint"));
            return null;
          }
          return requestFn("/api/v1/mechanism-studies/" + encodeURIComponent(studyId) + "/report", { method: "GET" })
            .then(function (report) {
              if (!current(gen, token)) return;
              applyNetwork(report && report.reaction_network);
            });
        })
        .catch(function (error) {
          if (!current(gen, token)) return;
          if (isDisconnected(error)) showDisconnected(error);
          else showError(error);
        });
    }

    /** Primary source decision: project network, else the labelled legacy path. */
    function loadCurrent() {
      if (state.projectId) { loadProject(state.projectId); return Promise.resolve(); }
      if (state.taskRef) return loadLegacyTask(state.taskRef);
      resetToIdle();
      return Promise.resolve();
    }

    function current(gen, token) {
      return !state.disposed && state.mounted && state.generation === gen && state.token === token;
    }

    function applySnapshot(snapshot) {
      var ref = snapshot && snapshot.taskRef ? snapshot.taskRef : null;
      var projectId = snapshot && snapshot.projectId ? String(snapshot.projectId) : "";
      var projectName = snapshot && snapshot.projectName ? String(snapshot.projectName) : "";
      var nextJob = ref && ref.jobId ? String(ref.jobId) : "";
      var previousJob = state.taskRef && state.taskRef.jobId ? String(state.taskRef.jobId) : "";
      var previousProject = state.projectId;
      var projectChanged = projectId !== state.projectId;
      state.projectId = projectId;
      if (projectName) state.projectName = projectName;
      state.taskRef = nextJob ? { jobId: nextJob, attempt: ref.attempt == null ? null : Number(ref.attempt) } : null;
      // Follow focus from another panel (e.g. a search result opening a node) —
      // our own setFocus echoes back as a no-op because the ids already match.
      var focusNode = snapshot && snapshot.networkNodeId ? String(snapshot.networkNodeId) : "";
      if (projectChanged) {
        state.studyId = "";
        state.network = null;
        state.graph = null;
        state.selected = { kind: "", id: "" };
        // §13.16.9: a project switch clears the cross-project state. The cache
        // is dropped HERE, before the new read, so the mini map can never show
        // project A's neighbourhood while project B is open. The FIRST snapshot
        // of an instance is not a switch — it must not throw away a graph the
        // previous surface already rendered.
        if (previousProject) clearCache("project-switch");
        loadCurrent();
        return;
      }
      if (focusNode && state.graph && state.graph.byId[focusNode] && state.selected.id !== focusNode) {
        selectGraphNode(focusNode, { silent: true });
        return;
      }
      // The focus object is NOT in this graph (deleted / merged since it was
      // focused). Say so and offer the alternatives — never select a different
      // object that merely shares the name.
      if (focusNode && state.graph && !state.graph.byId[focusNode] && !(state.focusLost && state.focusLost.id === focusNode)) {
        state.focusLost = {
          id: focusNode,
          label: focusNode,
          alternatives: focusAlternatives(null),
        };
        state.selected = { kind: "", id: "" };
        state.selectedNodeId = null;
        syncSelectionV1();
        renderGraphInspector();
        announce(t("next.network.aria.focus_missing", { label: focusNode }));
        return;
      }
      // With a project the graph is project-scoped: a task switch does not
      // change it. Without one, the task IS the query (legacy projection).
      if (!projectId && nextJob !== previousJob) {
        state.studyId = "";
        state.network = null;
        state.graph = null;
        loadCurrent();
      }
    }

    function mount(hostEl, api) {
      api = api || {};
      hostEl = hostEl || (api.panel && api.panel.bodyEl);
      if (!hostEl) throw new Error("reaction-network: mount host missing");
      if (!doc) throw new Error("reaction-network: document missing");
      if (!requestFn) throw new Error("reaction-network: ACPClient.transport missing");
      state.host = hostEl;
      state.hostEl = hostEl;
      state.generation += 1;
      state.mounted = true;
      state.disposed = false;
      var ctx = api.context || context;
      if (api.commands) commandsApi = api.commands;
      buildDom();
      observeWidth();
      showEmpty(t("next.network.empty"), "", {});
      if (ctx && typeof ctx.getSnapshot === "function") applySnapshot(ctx.getSnapshot());
      if (ctx && typeof ctx.subscribe === "function") {
        var unsubscribe = ctx.subscribe(function (snapshot) {
          if (state.disposed) return;
          applySnapshot(snapshot);
        });
        cleanup.push(unsubscribe);
      }
      // A language change re-labels every control (the legend copy, the chips)
      // and then re-renders — dictionary-driven, no hardcoded language branch.
      var langHandler = function () {
        if (state.disposed) return;
        buildControls();
        if (state.schema === "graph_v1" && state.graph) renderLayeredGraph();
        else if (state.network) renderNetwork();
        else if (state.taskRef) loadLegacyTask(state.taskRef);
        else if (state.projectId) loadProject(state.projectId);
        else showEmpty(t("next.network.empty"), "", {});
      };
      if (doc.addEventListener) {
        doc.addEventListener("acp:langchange", langHandler);
        cleanup.push(function () { doc.removeEventListener("acp:langchange", langHandler); });
      }
      return Promise.resolve();
    }

    function updateContext(snapshot) {
      if (state.disposed || !state.mounted) return;
      applySnapshot(snapshot);
    }

    function openNetwork(ref) {
      if (!ref) return;
      if (!ref.nodeId) return;
      var nodeId = String(ref.nodeId);
      if (state.schema === "graph_v1" && state.graph && state.graph.byId[nodeId]) {
        selectGraphNode(nodeId, { silent: true });
        return;
      }
      if (state.network) selectNode(nodeId);
    }
    /**
     * Leaving the network: capture the recoverable view state (centre, zoom,
     * filters, expansion, focus, presentation, view). Nothing scientific is
     * stored — the focus object comes back from WorkspaceContext on return.
     */
    function suspend() {
      state.suspended = true;
      cancelHover();
      if (state.cy && typeof state.cy.zoom === "function") {
        try {
          state.viewSnapshot = {
            zoom: state.cy.zoom(),
            pan: typeof state.cy.pan === "function" ? state.cy.pan() : null,
            filters: {
              layers: Object.assign({}, state.filters.layers),
              relations: Object.assign({}, state.filters.relations),
              text: state.filters.text,
            },
            expanded: Object.assign({}, state.expanded),
            focus: state.focusMode,
            selected: { kind: state.selected.kind, id: state.selected.id },
            presentation: state.presentation,
            view: state.view,
          };
        } catch (error) {
          state.viewSnapshot = null;
        }
      }
    }

    /**
     * Returning to the network: restore centre/zoom/filter/expansion/focus. No
     * request, no layout, no fit — the canvas is only resized to the container
     * and the camera is put back exactly where the user left it.
     */
    function resume() {
      state.suspended = false;
      if (state.cy) {
        try { state.cy.resize(); } catch (e) { /* viewport detached */ }
      }
      var snapshot = state.viewSnapshot;
      if (!snapshot) return;
      state.filters.layers = Object.assign(Object.create(null), snapshot.filters.layers);
      state.filters.relations = Object.assign(Object.create(null), snapshot.filters.relations);
      state.filters.text = snapshot.filters.text;
      state.expanded = Object.assign(Object.create(null), snapshot.expanded);
      state.focusMode = !!snapshot.focus;
      state.presentation = snapshot.presentation === "expert" ? "expert" : "main";
      state.view = snapshot.view === "list" ? "list" : "graph";
      if (state.ui.root) state.ui.root.setAttribute("data-net-presentation", state.presentation);
      if (state.cy) {
        applyPresentationToCy();
        try {
          if (snapshot.zoom != null && typeof state.cy.zoom === "function") state.cy.zoom(snapshot.zoom);
          if (snapshot.pan && typeof state.cy.pan === "function") state.cy.pan(snapshot.pan);
        } catch (error) { /* camera unavailable */ }
      }
      if (state.ui.list && state.ui.viewport) {
        state.ui.viewport.hidden = state.view === "list";
        state.ui.list.hidden = state.view !== "list";
      }
      syncCollapsedClasses();
      refreshVisibility();
      buildList();
      renderGraphInspector();
      if (state.ui.focusToggle) {
        state.ui.focusToggle.setAttribute("aria-pressed", state.focusMode ? "true" : "false");
      }
      if (snapshot.selected && snapshot.selected.kind && state.graph) {
        if (snapshot.selected.kind === "node" && state.graph.byId[snapshot.selected.id]) {
          selectGraphNode(snapshot.selected.id, { silent: true });
        } else if (snapshot.selected.kind === "node") {
          // The focused object left the graph while we were away: explain it and
          // offer alternatives instead of silently focusing something else.
          state.focusLost = {
            id: String(snapshot.selected.id),
            label: String(snapshot.selected.id),
            alternatives: focusAlternatives(null),
          };
          renderGraphInspector();
        }
      }
    }

    function dispose() {
      if (state.disposed) return;
      state.disposed = true;
      state.mounted = false;
      state.token += 1;
      cancelHover();
      if (state.resizeObserver) {
        try { state.resizeObserver.disconnect(); } catch (e) { /* observer already gone */ }
        state.resizeObserver = null;
      }
      destroyGraph();
      cleanup.splice(0).forEach(function (fn) {
        try { fn(); } catch (e) { /* listener already gone */ }
      });
      if (state.host && typeof state.host.replaceChildren === "function") {
        try { state.host.replaceChildren(); } catch (e) { /* host gone */ }
      }
      state.host = null;
      state.hostEl = null;
      state.ui = {};
      state.network = null;
      state.graph = null;
      state.graphWire = null;
      state.graphLayout = null;
      state.listRows = [];
      // Unmount: nothing is rendered any more. A suspended surface (a workspace
      // switch) is NOT an unmount — it keeps the cache, that is the whole point
      // of the Validation mini map.
      clearCache("unmount");
    }

    return {
      mount: mount,
      updateContext: updateContext,
      openNetwork: openNetwork,
      suspend: suspend,
      resume: resume,
      dispose: dispose,
    };
  }

  window.ACPNextReactionNetwork = {
    layout: layout,
    isolatedGrid: isolatedGrid,
    elkOptions: elkOptions,
    cytoscapeElements: cytoscapeElements,
    buildSvg: buildSvg,
    roleKind: roleKind,
    mapWireNetwork: mapWireNetwork,
    isDisconnected: isDisconnected,
    // layered graph (acp3.chemistry.graph.v1) surface — pure and testable
    GRAPH_SCHEMA: GRAPH_SCHEMA,
    LAYER_KEYS: LAYER_KEYS,
    RELATION_KEYS: RELATION_KEYS,
    CLAIM_KEYS: CLAIM_KEYS,
    isGraphPayload: isGraphPayload,
    claimInfo: claimInfo,
    mapGraphPayload: mapGraphPayload,
    groupGraph: groupGraph,
    layoutLayered: layoutLayered,
    layeredElements: layeredElements,
    visibleState: visibleState,
    countsText: countsText,
    laneHeight: laneHeight,
    // UI-03 (A-PR8) — minimal main graph + two-level detail, pure surface
    SPECIES_W: SPECIES_W,
    SPECIES_MIN_W: SPECIES_MIN_W,
    SPECIES_H: SPECIES_H,
    HOVER_DELAY_MS: HOVER_DELAY_MS,
    HOVER_W: HOVER_W,
    DEPICTION_W: DEPICTION_W,
    DEPICTION_H: DEPICTION_H,
    PRESENTATIONS: PRESENTATIONS,
    EXPERT_ONLY_LAYERS: EXPERT_ONLY_LAYERS,
    EXPERT_ONLY_RELATIONS: EXPERT_ONLY_RELATIONS,
    CLICK_COMPAT_MODES: CLICK_COMPAT_MODES,
    displayName: displayName,
    accessibleName: accessibleName,
    cornerMark: cornerMark,
    statusMark: statusMark,
    comparableBarrier: comparableBarrier,
    capsuleLabel: capsuleLabel,
    missingEvidence: missingEvidence,
    tsReactions: tsReactions,
    depictionKey: depictionKey,
    safeDepictionSvg: safeDepictionSvg,
    // mini-network cache (plan §13.16.7): one publisher, cache-only readers
    networkCache: networkCache,
    cacheFocus: cacheFocus,
    cacheNodesFromMapped: cacheNodesFromMapped,
    cacheEdgesFromMapped: cacheEdgesFromMapped,
    cacheNodesFromLegacy: cacheNodesFromLegacy,
    cacheEdgesFromLegacy: cacheEdgesFromLegacy,
    CACHE_MAX_NODES: CACHE_MAX_NODES,
    CACHE_MAX_EDGES: CACHE_MAX_EDGES,
  };

  window.ACPNextModules = window.ACPNextModules || {};
  window.ACPNextModules[MODULE_ID] = {
    descriptor: DESCRIPTOR,
    factory: createReactionNetwork,
  };
})();

