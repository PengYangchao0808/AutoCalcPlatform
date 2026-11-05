# ACP3 A 线实现回执（化学语义层 + 化学网络 API + 网络可视化）

**日期**：2026-11-04
**性质**：实现回执 + 可复跑验证记录。**不是**发布门，不升级任何阶段状态
**计划来源**：[A 线 PR 级实施分解](acp3_a_line_plan_20261104.md)
**分支**：`feat/acp3-a-chemsem-network`（从 `main`=`268a2f13` 拉出）
**提交**：`d4ebd02e`（实现 + 测试 + 生成物 + 计划/本回执）、`0149d5cf`（嵌套 AGENTS 与文档索引）
**本轮覆盖**：A-PR1（Chemical IR）、A-PR6（网络分层图 + claim API）、A-PR8（化学网络可视化）
**未覆盖**：A-PR0/2/3/4/5/7/9（见 §7）

---

## 1. 交付物

### 1.1 Chemical IR（A-PR1）

| 路径 | 内容 |
|---|---|
| `src/cccp/chemistry/__init__.py` | 纯 re-export 壳（54 names），无实现（ANTI #5） |
| `src/cccp/chemistry/ir/unknown.py` | `Unknown` 哨兵 + 闭集 `UNKNOWN_REASONS`(5)、`read_value()` 拒绝强转 |
| `src/cccp/chemistry/ir/molecular.py` | `MolecularIR/AtomIR/BondIR/SourceRef/IndexMapEntry/StereoSpec`；`atom_uid` 明确不是软件 atom index，索引映射单独保存 |
| `src/cccp/chemistry/ir/reaction.py` | `ReactionIR/Participant/ExternalParticipant/AtomMappingEntry/BondChange`；开放体系走 `external_participants`；bond change 必须引用已映射 uid，使"缺映射"成为真检查 |
| `src/cccp/chemistry/ir/research.py` | `ResearchIR` **复用** `Question`/`ComparisonConditions`/`ElectronicStateRef`（不另立第二份）；新增 `Hypothesis`/`StoppingRule` |
| `src/cccp/chemistry/ir/codec.py` | 规范 JSON↔dataclass；复用 `_common.reject_unknown_keys/reject_forbidden_keys/read_schema_version/canonical_json` |
| `src/cccp/chemistry/contracts/*.schema.json` + `unknown-states.md` | 3 个 schema + 未知态约定；与 `docs/reference/next-change/acp3-contracts/chemistry/` 字节一致（4/4 sha256 相同） |
| `tests/fixtures/acp3/chemistry/` | 3 正 + 5 负（陈旧 revision / 未知多重度填单重态 / 电荷不平衡 / 缺原子映射 / 未知字段） |
| `tests/test_cccp_chemistry_ir.py`、`tests/test_acp3_chemistry_contract_corpus.py` | 27 项；round-trip 字节稳定、未知态不被 `0`/单重态吞掉、闭形状拒未知键、语料双份一致 |

**关键决定**：未知值统一编码为 `{"unknown_reason": "<code>"}`，**永不**用 `null`/`0`/单重态兜底；`ResearchIR` 不复制问题/比较条件/电子态类型。

### 1.2 化学网络分层 + claim API（A-PR6）

| 路径 | 内容 |
|---|---|
| `src/acp/api/chemistry_graph_projection.py` | 纯投影，`schema: acp3.chemistry.graph.v1`；层 `species/structure/conformer/transition_state/task_attempt`；边**只来自持久化事实**——`lineage` 加上已存 claim 的 `verified_relation`/`hypothesis`（`CLOSED_CLAIM_RELATIONS`）；`shared_structure` 本轮**不产出**（契约 §3 由 `task_ids[]` 表达，宁少边不造边；旧 `/chemistry-network` 仍照常返回它）；每节点 `claim_status`；`truncated`+`next_cursor`；**结构节点带 indexer 的 `molecule_identity_key`**（不按名称/SMILES/路径重推身份） |
| `src/acp/api/v2_chemistry_network.py` | `GET /api/v2/projects/{id}/chemistry/graph`；`POST /api/v2/chemistry/claims`(201)；`PATCH /api/v2/chemistry/claims/{id}`(200, `expected_revision` CAS)。复用既有网络路由的 `_scoped_project_or_404` 与 source/identity 助手 → 门序与 404 detail 与旧路由一致 |
| `src/acp_services/store/chemistry_claims.py` | `ChemistryClaimStore`：create/update_cas/get/list_for_project/find_by_idempotency_key；读路径只 SELECT、无 DDL；typed not-found/revision-conflict/idempotency-reuse |
| `src/acp_services/store/migrations.py` | 迁移 **030**：`chemistry_claims`（PK `(project_id,claim_id)`，唯一 `(project_id,idempotency_key)`）+ append-only `chemistry_claim_revisions` |
| `src/acp/api/server.py` / `v2_schemas.py` | 一行挂载 + 响应/请求模型与 `__all__` 追加 |
| `tests/test_acp_api_chemistry_claims.py` | 8 项：读零副作用、404 等价、创建/幂等重放、CAS 409、跨项目 404、claim→边、越限 truncated、未知字段 422 |
| `tests/test_acp_chemistry_graph_projection.py` | 7 项（本轮新增）：结构节点携带 indexer 的 `molecule_identity_key`；物种与结构按 key 相等可嵌套；同 checksum 冲突键全量上报且主键确定性取排序首；TS role 独立分层；无 checksum 不猜身份；node budget 截断带 cursor |

**旧响应不变**：`tests/test_acp2_chemistry_network.py` 26 项全绿；旧 `relation` 枚举未改（契约 §11）。

### 1.3 化学网络可视化（A-PR8，重点）

| 路径 | 内容 |
|---|---|
| `frontend/js/modules/reaction-network/module.js` | 1471→3630 行；在**未改动**的 B0/B1 渲染器之上新增分层视图路径；模块 id/契约不变（descriptor 0.2.0→0.3.0） |
| `frontend/js/client/chemistry-graph-query.js` | 新查询面：`GET /projects/{id}/chemistry/graph`，404/405/501 特性探测 + 记忆化，回退旧 `/chemistry-network` 并打标 |
| `frontend/js/shell/bootstrap.js` | 一行 `chemistryGraph.init({v1,v2})` |
| `frontend/js/shell/i18n.js` | +85 键 ×2（zh/en 各 1996 键，零重复零单边） |
| `frontend/css/modules/reaction-network.css` | 287→831 行；仅 ACP token（零十六进制字面量、零 `--dsh-*`）；4 档容器宽度模式 |
| `frontend/js/module_tests/acp2_module_reaction_network*.test.js` | 原 18 项不动 + 新增 19 项 |

**信息层级**：物种泳道（锚点芯片，带「N 结构 · M 任务/尝试 · claim」）→ 嵌套结构/构象 → 未归属结构带 → 过渡态带（六边形+琥珀）→ 任务/尝试带。几何**每次载荷只算一次**（不吃视口/选中/展开输入），所以展开/筛选/选中从不触发布局（`cy.layouts.length === 0` 断言）。

**编码（从不只靠颜色）**：`lineage` 细灰实线 + 终止横杠「谱系/任务上下游，不是反应路径」；`shared_structure` 点线青、无箭头；`verified_relation` 2px 强调色 + 三角；`hypothesis` 6/4 虚线琥珀 + vee，点击不开任务。claim 用环色+环宽 **且** 标签里带状态词、inspector 徽章、图例、列表行；`refuted` 节点不删除不淡化；未登记的 claim_status 原样显示，不折叠成 `not_evaluated`。

**降级**：新端点缺失（404/405/501 或 schema 不匹配）→ 自动回退旧 `/chemistry-network` 并保留原有诚实横幅，不出现错误态或空画布；缺 cytoscape → 新视图降级为可访问列表/树，而非空白画布。

**跨线修复（我本轮补的）**：投影原先给结构节点发 `molecule_identity_key: null`，导致所有结构落入"未归属"带、物种→结构嵌套不生效。已修（`_structure_nodes` 现在透传 indexer 的键；同 checksum 出现多个键时 `metadata.molecule_identity_keys` 全量上报，不静默挑一个）。

---

## 2. 验证矩阵（真实输出，本机 2026-11-04）

| 命令 | 结果 |
|---|---|
| `pytest tests/test_acp_api_chemistry_claims.py -q` | **8 passed** |
| `pytest tests/test_acp_chemistry_graph_projection.py -q` | **7 passed** |
| `pytest tests/test_acp2_chemistry_network.py -q` | **26 passed**（旧响应零回归） |
| `pytest tests/test_acp3_chemistry_contract_corpus.py tests/test_cccp_chemistry_ir.py -q` | **27 passed** |
| `pytest tests/test_acp2_m501_release_artifacts.py tests/test_acp3_chemistry_contract_corpus.py tests/test_cccp_chemistry_ir.py -q` | 43 passed / 2 failed（**预存在**，见 §3）/ 5 skipped |
| `pytest` 两个静态/发布清单用例 + claims + network + `test_ci_workflow_contract.py` | **38 passed**, 18 skipped |
| `pytest tests/test_acp_api_v2.py -q`（含 fcntl 垫片） | **44 passed**, 1 skipped |
| `pytest` 守卫批（services isolation / doc sync / packaging assets / frontend integration / frontend sync jobs / chemistry network / claims） | **117 passed**, 3 failed（**预存在**，见 §3）, 3 skipped |
| `pytest tests/test_acp2_v2_science_routes.py -q`（单独） | **14 passed** |
| `pytest tests/test_cccp_isolation.py tests/test_acp2_science_installed_package.py -q` | 14 passed / 12 errors（wheel/干净解释器用例，环境受限） |
| `python scripts/verify_cccp_isolation.py --no-acp` | **PASS**：15 个 cccp 任务全部结构化返回，零 acp 泄漏 |
| `python scripts/check_grep_gates.py --suite architecture-remediation` | 10 门，blocking 0，stale allowlist 0 |
| `node frontend/js/module_tests/run_all.js` | **1208 passed, 0 failed**（基线 1189；+14 面板 +5 查询面） |
| `node --test "frontend/dsh-plugin/test/*.test.mjs"` | **100 pass / 0 fail** |
| `node frontend/dsh-plugin/scripts/build.mjs` | built 35 files，digest `2835f7e9028d1fa1`，mount present |
| `node frontend/dsh-plugin/scripts/build.mjs --check` | **assets are up to date** |
| 静态清单重生成 | 244 files（基线 243），digest `8fb85c10…`；`release-manifest.json::static_assets` 同步 digest/bytes/files |
| `test_committed_static_manifest_equals_a_fresh_frontend_build` + `test_experience_manifest_inventories_rph_and_web_assets` | **PASS**（在 38 passed 内） |

---

## 3. 预存在失败（不属于本轮改动，已定位证据）

| 失败 | 证据 |
|---|---|
| `test_acp2_m501_release_artifacts.py::{test_install_guard_refuses_a_mixed_root_and_roles_install, test_sftp_module_imports_without_paramiko}` | Windows 无 `fcntl`、无 `paramiko`；报错为 `ModuleNotFoundError: No module named 'fcntl'`，与本轮改动无关 |
| `test_architecture_invariants.py::{test_unique_primitive_definitions, test_no_second_primitive_implementation_in_acp, test_current_station_ledger_matches_implementation_sites}` | 断言把 Windows 反斜杠相对路径与正斜杠常量比较（`src\cccp\calculation\tasks\nmr_shielding.py` vs `src/cccp/calculation/tasks`），并列出 `src/acp/workflows/simple.py` 的 `run_*` 体——这三个文件均**不在**本 diff 内 |
| `test_acp2_science_installed_package.py` 12 项 error | wheel 构建/干净解释器用例需要 pip/网络与独立 venv，本机环境不满足 |

**复跑方式**：上述 3 类在 CI（Linux，py3.10/3.11/3.12）应各自给出权威结果；本机 Windows 结果不作 PASS。

---

## 4. NOT_VERIFIED（不得由本文上升为 PASS）

1. **真实渲染**：本机 Chromium 无法启动（`mojo platform_channel.cc: 拒绝访问`），Playwright 未安装 → 网络面板的布局/配色/文案**未做视觉验证**，只有单元级（元素类、标签、`data-*`）与静态 CSS 检查。
2. **真实 DSH 宿主**：面板在真实 DSH 会话内的槽位渲染、跨对话固定（插件计划 §13.15 S3）仍 `NOT_VERIFIED`。
3. **真实 Controller**：`/chemistry/graph` 与 claims 的路由测试是 `TestClient` 进程内（并在 Windows 上借临时 fcntl 垫片完成导入，垫片不在仓库内），未在真实 8765 Controller + 真实 DB 上跑过一次。
4. **证据链**：`claim_status` 目前只来自已存 claim；默认无 claim 行 → 全为 `null`。真实 evidence chain 回写未验。
5. **科学结论**：本轮回执不涉及任何 QC/LSF/真模型运行，不产生科学判定。

---

## 5. 迁移与台账

- 迁移 id **030**（注册序列 `…027,028,029,030`；`026` 仍为空且未复用）。
- `tests/baseline/services-evidence/migration_ledger.md` 追加 1 行，6 列格式，退出条件列写 `[OPEN]`（本机平台垫片执行；POSIX/CI 首次运行为权威）。

## 6. 遗留整洁项（非阻塞）

- 本机残留临时目录（`.acp_tmp`、`.pytest_tmp_*`、`pytest-of-*`、`.test-tmp-*` 等）由沙箱创建，删除需提权，未纳入提交。
- `tests/fixtures/acp3/chemistry/_build_fixtures.py` 为 fixture 完整性自检脚本（只读校验 3 正 5 负），保留。

## 7. 下一批（按计划顺序）

| 任务 | 分支 | 依赖 |
|---|---|---|
| A-PR0 CI 门（dsh-plugin 接线 + `getStatusClass` 守护） | `feat/acp3-a00-ci-dsh-plugin-gate` | 无 |
| A-PR2 语义检查 | `feat/acp3-a02-semantic-checks` | A-PR1（已落） |
| A-PR3 Chemical Compiler / ResearchPlan | `feat/acp3-a03-chemical-compiler` | A-PR1/2 |
| A-PR4 lowering | `feat/acp3-a04-recipe-lowering` | A-PR3 + B 目录快照（或 fixture） |
| A-PR5 化学预览 API | `feat/acp3-a05-chemistry-preview-api` | A-PR2/3/4 |
| A-PR7 前端导入/诊断面板 | `feat/acp3-a07-frontend-import-preview` | A-PR2/5 |
| A-PR9 两级编译预览 | `feat/acp3-a09-frontend-compile-preview` | A-PR8 + A-PR5 |
