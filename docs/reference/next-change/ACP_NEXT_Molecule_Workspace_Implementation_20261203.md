# ACP-NEXT 分子工作区重构与 RPH-P 兼容 — 实施契约（2026-12-03）

本文件是设计方案的**实施契约**。设计正文由同一天的 Kimi 设计会话给出，原文已抓取到：

- `E:\Calculations\AI4S_ML_Studys\Phobol\_scratch\design_plan_capture.md`（最后一节，10:13:55 的完整方案）
- 本文件只补充：对象契约、RPH-P 快照格式、前后端接缝、文件所有权和验收命令。

## 0. 不可协商的边界

1. 只做一个 ACP-NEXT 前端；RPH-P 不再有独立 HTML/CSS/JS 预览页。
2. 分子 / 构象 / 路径 / 任务 / 观测是不同对象；构象不进入主图，不合并成分子。
3. 2D 编辑（Ketcher/绘图工作区）与 2D 只读展示分离；网络中的 2D 来自服务端 depiction。
4. 全站只有一个 3D Viewer 实例（`shared-viewer` / `ACPViewerSlot`）；hover 与构象小窗都不创建 WebGL。
5. RPH-P 不导出 SVG/PNG；二维结构由 ACP 从 canonical isomeric SMILES 生成。
6. RPH-P 的 `initial_guess` 是初猜几何，**不是构象**；没有构象时显示“未登记构象”。
7. 前端不解析 RPH 原始 SMILES、不计算身份/能量；科学兼容在 ACP 后端 projector。
8. 未真实接入的 DFT 显示“DFT 结果尚未接入”，不给 0 值、不给假按钮。
9. 不改 `frontend/js/vendor/` 既有资产；新增 vendor 只放 `frontend/js/vendor/ketcher/`。
10. 不提交 git commit；不修改别人所有权内的文件；不删除未跟踪的无关目录。

## 1. 数据契约 A — species.metadata（graph.v2 的分子节点）

`graph.v2` / `acp3.chemistry.graph.*` 的 species 节点 `metadata` 增加以下字段（全部可选，缺失即空态）：

```json
{
  "identity_kind": "molecule_identity|unidentified",
  "formula": "C7H9NO2",
  "charge": 0,
  "multiplicity": null,
  "conformer_status": "not_registered|available|not_connected",
  "key_conformers": [
    {
      "conformer_id": "conf_0001",
      "label": "C01",
      "rank": 1,
      "relative_energy_kj": 0.0,
      "boltzmann_weight": 0.62,
      "geometry_ref": "structures/conf_0001.xyz",
      "source_task_id": "20261201_001_Confsearch",
      "source_label": "Confsearch",
      "method_label": "GFN2-xTB // B97-3c",
      "status": "available|pending|unreadable",
      "selection_reason": "Confsearch rank 1"
    }
  ],
  "dft": { "status": "not_connected", "label": "DFT 结果尚未接入" },
  "initial_guess_geometries": [
    { "geometry_ref": "geometries/ig_001.xyz", "label": "初猜几何", "source": "RPH-P initial_guess", "status": "available" }
  ]
}
```

规则：

- `key_conformers` 最多 3 条；按 (source_task_id, rank, conformer_id) 确定性排序；没有 rank 的不称“最低能量”。
- `dft.status` 枚举：`not_connected | not_planned | not_computed | failed | partial | synthetic | available`。
- `conformer_status=not_registered` 时 UI 显示“未登记构象”，绝不把 initial_guess 填进 key_conformers。
- 前端只消费该 metadata，不自行推断。

## 2. 数据契约 B — RPH-P 快照 `rphp.acp-snapshot.v1`

导出方：RPH `rph-p export-acp`；消费方：ACP 后端 projector。快照只含数据与几何指针，不含 HTML/SVG/PNG。

```json
{
  "schema": "rphp.acp-snapshot.v1",
  "generated_at": "2026-12-03T...Z",
  "generator": { "name": "rph-p", "version": "...", "revision": "..." },
  "source": {
    "batch_dir": "...", "predict_batch_dir": "...", "mode": "explain|predict",
    "digests": { "<file>": "<sha256>" }
  },
  "batch": { "records": 31, "systems": 30, "families": { "nitrone": 7, "oxyallyl_4_3": 12 } },
  "systems": [
    {
      "system_id": "real_nitrone_001",
      "records": ["real_nitrone_001"],
      "family": "nitrone",
      "status": "READY|REVIEW_REQUIRED|UNSUPPORTED",
      "reference_state": { "hash": "...", "label": "..." },
      "species": [
        {
          "id": "sp_reactant_1",
          "role": "reactant|product|intermediate|observed_product",
          "name": "...",
          "smiles": "...",
          "canonical_isomeric_smiles": "...",
          "formula": "C7H9NO2",
          "charge": 0,
          "multiplicity": null,
          "identity_kind": "molecule_identity|unidentified",
          "metadata": { "conformer_status": "not_registered", "key_conformers": [], "dft": { "status": "not_connected", "label": "DFT 结果尚未接入" }, "initial_guess_geometries": [] }
        }
      ],
      "steps": [
        { "id": "step_1", "label": "[3+2]", "species_refs": ["sp_reactant_1", "sp_product_1"], "claim_status": "not_evaluated" }
      ],
      "paths": [
        { "id": "path_site_a", "label": "Site a", "status": "READY|REVIEW_REQUIRED|UNSUPPORTED", "notes": [] }
      ],
      "observations": [
        { "id": "obs_1", "label": "实验观测", "product_species_refs": ["sp_obs_product_1"], "comparison": "match|connectivity|mismatch|unknown" }
      ],
      "geometries": [
        {
          "owner": "sp_reactant_1",
          "kind": "initial_guess|conformer|ts|int|irc",
          "asset_id": "asset_...",
          "conformer_id": null,
          "xyz_file": "geometries/ig_001.xyz",
          "geometry_sha256": "...",
          "method": "...",
          "status": "available|pending|unavailable",
          "evidence_kind": "real|synthetic|unavailable",
          "provenance": { "record": "...", "pointer": "..." }
        }
      ],
      "dft": { "status": "not_connected", "label": "DFT 结果尚未接入" },
      "diagnostics": [
        { "code": "PRODUCT_MISMATCH", "severity": "error|warning|info", "message": "...", "record": "...", "pointer": "/systems/0/..." }
      ],
      "denominators": [
        { "id": "den_7ebe89af7bc0", "members": ["..."], "conflict": true }
      ]
    }
  ]
}
```

导出必须从真实 `.v5_local` 批次读取（31 条记录 → 30 体系）；无法读取的字段写 `null`/空数组，不猜。几何文件相对快照目录保存。

## 3. 数据契约 C — ACP RPH-P 投影接口

只读外部快照，不写 ACP 项目数据库/网络缓存。

```text
GET  /api/v2/rph-p/snapshots?root=<dir>        -> {snapshots:[{id,path,generated_at,batch}]}
POST /api/v2/rph-p/project  {path}             -> {
  schema: "acp3.rph-p.projection.v1",
  snapshot: {id, path, digests, batch},
  graph: <acp3.chemistry.graph.v2 兼容>,
  depictions: { "<species_id>": "<svg string>" },
  diagnostics: [...],
  systems: [...]
}
```

- 图必须是现有 `graphSource` 可渲染的 v2 形状；species 使用 contract A 的 metadata。
- 身份：按 canonical isomeric SMILES + charge + multiplicity 分组；不合并不同立体/质子化态；`observed_product` 与生成产物只通过 comparison 关联，不合球。
- 没有 steps/pathways 的体系（如 `oxyallyl_001`）只投影输入/观测/诊断，不伪造反应边。
- 快照路径必须做路径穿越检查；只读模式；失败返回结构化错误，不 500 吞掉。

## 4. 前端接缝

| 接缝 | 位置 | 要求 |
|---|---|---|
| 主图球节点 | `frontend/js/modules/reaction-network/module.js` | `layeredElements/layeredStyle` 中主图 species 用固定直径圆球；专家图保留卡片；切换只 patch，不重布局 |
| hover 卡 | 同模块 | 180–250 ms 延迟；白色 2D + `metadata.key_conformers` 最多 3 条；移入不消失；点击固定；Esc 关闭；不预取 XYZ/不建 WebGL |
| 构象小窗 | 同模块 | 展示来源/rank/状态/几何 digest；DFT 未接入明示；“在 3D VIEW 中打开”走 `commands.openStructure` |
| 空态 | 同模块 | 主按钮“绘制分子”，次按钮“导入结构 / RPH-P 结果”；技术信息收进详情 |
| 2D 工作区 | `research-canvas` + `structure-editor` | Ketcher 或等价真实编辑器；白色画布；撤销/重做/清空/环/电荷/立体；SMILES/MOL 进出；提交 `POST /api/v2/chemistry/import` |
| 导入模态 | `structure-import` | 文件/文本/任务/RPH-P 来源都在模态里；先预览后确认；不覆盖草稿 |
| 3D 主界面 | `molecule-viewer` | 唯一 Viewer；导入按钮打开模态；无 WebGL/几何缺失/加载失败三态 |
| 弹层 | shell | 统一 overlay owner；碰撞检测；窄屏 Sheet/Dialog；焦点陷阱与恢复；单层叠加 |
| RPH 前端适配 | 新增 `frontend/js/client/rph-p-snapshot-source.js` | 只做 DTO 绑定；调用契约 C；外部快照横幅；不写 `ACPNetworkCache` |

## 5. 文件所有权（并行轮）

| 任务 | 所有者 | 允许写 |
|---|---|---|
| P0 shell 弹层/诊断 | shell-overlay | `frontend/js/shell/{overlay-manager,diagnostics,topbar,global-regions,layout-editor,platform-panels,bootstrap}.js`、`frontend/css/shell/{next-layout,platform-panels}.css`、`frontend/js/module_tests/acp2_topbar.test.js`、新增 overlay 测试 |
| P3 网络球/hover/构象 | network-balls | `frontend/js/modules/reaction-network/**`、`frontend/css/modules/reaction-network.css`、`frontend/js/module_tests/acp2_module_reaction_network*.test.js` |
| P2 2D/3D 工作区 | editor-3d | `frontend/js/modules/{research-canvas,structure-import,molecule-viewer,structure-editor}/**`、`frontend/css/modules/{research-canvas,structure-import,molecule-viewer,structure-editor}.css`、`frontend/js/vendor/ketcher/**`、`frontend/next/index.html`、`frontend/js/shell/recipes.js`、对应 module_tests |
| P4 RPH 导出/删除旧 UI | rph-export | `E:\Calculations\AI4S_ML_Studys\Phobol\RPH` 内的方案清单文件、`rph_core/v5/mechanism/minimal/acp_snapshot.py`、`tests/test_rph_p_acp_snapshot.py` |
| P1/P4 ACP 投影 | acp-projection | `src/acp/api/{rph_p_projection,rph_p_routes}.py`、`src/acp/api/{chemistry_graph_projection,chemistry_projection}.py`、`src/acp/api/server.py`、`src/acp/results/structure_viewer.py`、`tests/test_acp3_*`、`tests/test_acp_rph_p_*` |

禁止：`frontend/js/shell/i18n.js`（第二轮统一加 key）；`frontend/js/vendor/` 里除 ketcher 以外；`.git`；其它任务所有权文件。

## 6. 测试命令

```powershell
# 前端模块（零依赖，用随 DSH 附带的 node）
$node = 'C:\Users\彭扬超\AppData\Local\Programs\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
& $node frontend/js/module_tests/run_all.js            # 全量；过滤器只跑匹配文件名
# 后端（ACP 可编辑安装的 venv）
$py = 'C:\Users\彭扬超\AppData\Local\Programs\ACP\venv\Scripts\python.exe'
& $py -m pytest tests/test_acp_chemistry_graph_projection.py tests/test_acp_api_structure_viewer.py -q
# RPH
E:\Calculations\AI4S_ML_Studys\Phobol\RPH\.venv\Scripts\python.exe -m pytest tests/test_rph_p_acp_snapshot.py -q
```

基线（2026-12-03 10:15）：前端 1457 passed / 0 failed；后端 graph projection + structure viewer 126 passed。

## 7. 完成定义

每个任务：代码 + 针对性测试通过 + README/文档同步 + 不改无关文件 + 报告变更文件与测试输出。
整体：P0–P4 落地；`/next/` 与 DSH 插件资源重建后无 drift；真实 RPH-P 31 条记录/30 体系可浏览；窄屏/键盘/触屏可用；唯一 3D Viewer 不黑屏不串结构；未接入的 DFT 如实显示。
