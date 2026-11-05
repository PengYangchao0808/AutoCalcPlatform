# ACP V3.1 · A 线验收汇总（2026-11-05，round 3）

**性质**：可复跑验证汇总与缺口清单。**不是**发布门，不升级 §10.7 阶段状态，也不把任何 `NOT_VERIFIED` 写成 PASS。
**分支**：`feat/acp3-a-chemsem-network`（自 `main`=`268a2f13`），提交见文末。
**目标来源**：用户 2026-11-05《ACP V3.1》修订稿 ①—⑥；计划表 `reports/acp3_a_line_plan_20261104.md`。

---

## 1. 目标逐项对照

| 目标项 | 状态 | 落点 | 证据（本次实测） |
|---|---|---|---|
| ① Chemical IR（中性/版本化/Unknown 不填 0 或单重态）+ 语义检查 + Foundation/RDKit Provider（RDKit 只在 provider 内惰性导入，Mol/画布/相机不进 IR/JSON/Plan/API） | **完成** | `src/cccp/chemistry/{ir,semantic,foundation}` | 19 + 65 + 48 + 8 = **140 passed**；子解释器阻断 `rdkit` 仍可导入全部中性层并得到 typed refusal |
| ② Chemical Compiler（IR→ResearchPlan，确定性 golden、typed refusal、不选软件不写 inp 不含队列/预算） | **完成** | `src/cccp/compiler/chemical` | 48 + 14 = **62 passed**；两次编译/两次解码/双 `PYTHONHASHSEED` 逐字节一致，且与提交语料一致 |
| ③ 唯一 lowering + CapabilityCatalogPort（四态不合并、快照 freshness 留平台侧、复用 B 的 `validate_recipe`） | **完成（对 fixture 目录）** | `compiler/chemical/{lowering,capability_port}.py` | **59 passed** + ANTI-PLUGIN-01 **5 passed**（未定义 B 的 `compile_recipe/validate_recipe`、只用公开名、无执行 token） |
| ④ 零副作用预览 API（diagnostics / compile-preview，preview_only、ir_digest/revision、能力缺口、typed refusal、preview_fingerprint） | **完成** | `src/acp/api/{chemistry_preview,v2_chemistry,v2_chemistry_network,chemistry_import}.py` | **32 + 8 + 35 + 7 + 26 = 108 passed**；每个用例断言 `store.counts()` 与 `list_by_project` 不变 |
| ⑤ Network/Claim API（Species/Structure/TS/TaskAttempt 分层、claim CAS+幂等+evidence_refs，旧 relation 枚举与 B0/B1 响应零变更） | **完成（Conformer 层按设计缺省）** | 同上 + `acp_services/store/chemistry_claims.py`（migration 030） | 26 项旧网络回归全绿；`identity_kind`/`claim_status`/`truncated` 有专门用例 |
| ⑥ ACP-NEXT/DSH 原生前端（导入/诊断/计划预览、网络分层与 3D viewer 关联；不建第二套 UI 插件体系、不把 Ketcher/3Dmol 注册为 CCCP Capability、JS 不复算科学结论） | **完成（像素未验）** | `frontend/js/{modules,client,shell}` | module **1366 passed**、dsh **139 passed**、build `--check` 干净、ANTI-UI 守护 **14 passed** |

## 2. 本次实测命令与结果

### 后端（`$env:PYTHONPATH="src;<临时 fcntl stub>"`；stub 在仓库外）

| 套件 | 结果 |
|---|---|
| `test_cccp_chemistry_{ir,semantic,foundation}.py` + `test_acp3_{chemistry_contract_corpus,research_plan_compiler,research_plan_corpus,recipe_lowering,anti_plugin_guard}.py` | **266 passed** |
| `test_acp_api_chemistry_{preview,claims,import}.py` + `test_acp_chemistry_graph_projection.py` + `test_acp2_chemistry_network.py` | **108 passed** |
| `test_cccp_isolation.py` + `test_acp_services_isolation.py` + `test_architecture_invariants.py` | 52 passed / **3 failed（预存在，见 §4）** |
| `python scripts/verify_cccp_isolation.py --no-acp` | **PASS**（15/15 任务结构化、零 acp 泄漏） |
| `python scripts/check_grep_gates.py --suite architecture-remediation` | 10 门，**0 blocking**，0 stale |
| `test_acp2_windows_{launcher,app}.py`（外部 launcher） | 33 passed / 1 skipped |

### 前端

| 命令 | 结果 |
|---|---|
| `node frontend/js/module_tests/run_all.js` | **1366 passed / 0 failed**（两种环境一致，见 §6） |
| `node --test "frontend/dsh-plugin/test/*.test.mjs"` | **139 passed / 0 failed** |
| `node frontend/dsh-plugin/scripts/build.mjs --check` | 干净（39 files, digest `6c19ca3eb7dfae88`） |
| M501 三清单用例 + `test_frontend_integration.py` + `test_frontend_sync_chemistry_ui.py` | **19 passed / 1 skipped** |
| static-assets | 268 files / digest `8f9ac353…`，release-manifest 已同步 |

## 3. ANTI 规则守护现状

| 规则 | 守护 |
|---|---|
| ANTI-UI-01（前端不注册 CCCP Capability/插件、不建第二套模块注册表） | `tests/test_frontend_sync_chemistry_ui.py`（14 项） |
| ANTI-UI-02（JS 内不复算 scientific-supported / reaction-verified） | 同上（面板源码扫描 + 四态顺序固定） |
| ANTI-CORE-01（RDKit Mol/画布/相机不进 IR/JSON/Plan/API） | `test_cccp_chemistry_foundation.py` + IR 测试 |
| ANTI-COMPILER-01（配方不含 job/queue/account/price/status/ssh/host_path/argv/executable/retrieved_at/freshness/snapshot/source） | `test_acp3_recipe_lowering.py` 全深度扫描 |
| ANTI-PLUGIN-01（不复制 recipe compiler、不 import B 私有实现、A 层无执行/安装语义） | **新增** `tests/test_acp3_anti_plugin_guard.py`（5 项） |
| ANTI-PREVIEW-01（预览不产生 job/draft/prepare、响应不含执行字段） | `test_acp_api_chemistry_preview.py` |

## 4. 预存在失败（不属于本线，逐条留证）

| 失败 | 原因 |
|---|---|
| `test_architecture_invariants.py::{test_unique_primitive_definitions, test_no_second_primitive_implementation_in_acp, test_current_station_ledger_matches_implementation_sites}` | 断言把 Windows 反斜杠相对路径与正斜杠常量比较；另列出 `src/acp/workflows/simple.py` 的 `run_*` 体。三个文件均不在本线 diff 内 |
| `test_acp2_m501_release_artifacts.py::{test_sftp_module_imports_without_paramiko, test_install_guard_refuses_a_mixed_root_and_roles_install}` | Windows 无 `fcntl`/`paramiko`，POSIX-only 导入 |

## 5. NOT_VERIFIED（不得由本文上升为 PASS）

1. **浏览器像素与真实 DSH 宿主**：本机无 Chromium/Playwright，UJ-03/05/06/12/13 的渲染、多尺寸、深浅主题、200% 缩放、键盘/触屏均未验；未产出截图。
2. **真实 Controller 往返**：`/chemistry/{import,diagnostics,compile-preview,catalog,claims,graph}` 全部由 `TestClient` + 冻结 fixture 驱动，未在真实 8765 Controller + 真实 DB 上跑过。
3. **执行侧交接（UI-06b / AB-01）**：`/chemistry/*` 不提供执行预检，提交在执行接口到位前恒 disabled；「提交计算」未被验证过。
4. **B 线两个能力缺口**：IRC capability id 未声明（4 步 path 计划会真实拒绝，gaps 落在 `sp_3`+`sp_4`）；`nmr.shielding`/`nmr.compare`/`thermochemistry.ensemble` 不在 `builtin_registry()`，引用它们的配方走 `recipe_validation_failed`。
5. **安装后 wheel 携带新 schema/fixture**：`cccp.chemistry` / `cccp.compiler.chemical` 的 package-data 只有声明级守护（`test_packaging_assets.py`），未做真实 wheel namelist 审计。
6. **Conformer 层**：IR 尚无构象身份，分层图**不产出** Conformer 节点；UI 明确显示"结构记录，尚未构象聚类"，未伪造。
7. **2D depiction**：§13.16.10 明确当前无该端点，Hover/Inspector 显示"二维结构暂不可用"，不以 3D 替代。
8. **Windows launcher 的 C# 应用**：未在本机构建/运行（非 A 线）。

## 6. 已知待修（不阻塞）

| 项 | 说明 |
|---|---|
| module 套件用例数抖动 | **已定位并修复**：真因不是并发写，而是 `wizard_submit_payload.test.js::register()` 在找不到可 `import acp` 的解释器时**提前 return**，5 个用例根本没注册（即 1361↔1366 的差值）。现改为模块加载时探测一次存入值、5 个用例无条件注册：可用时断言真实 catalog，不可用时断言文档化的 `NOT_VERIFIED` 状态并打印一行 SKIP 诊断。两种环境下均为 **1366 / 0 failed**，且 `ACP_PYTHON` 指向缺失/有效解释器都是 5/0 |
| `--next-footer-h` 32px（目标 24px） | 底栏承载 32px 交互控件，24px 会裁切；已在 CSS 注释与计划中记录 |
| 紧高度档位用 media query 而非容器查询 | `.acp-shell` 是 inline-size 容器，提升为 size containment 会裁切抽屉/浮层 |

## 7. 本线提交范围

自 `268a2f13` 起本分支共 **36 个 commit**，其中：

- A-PR0/1/2/3/4/5/6 与 UI-01/02/03/04/05a/05b/06a：见 `reports/acp3_a_line_plan_20261104.md` §10.1 的逐行 commit 引用。
- 外部 Windows launcher 功能：`67dd7423`、`d1203969`、`bafc7b2c`、`65a37dcd`（**非 A-PR0—9**）。
- 生成物与清单：`cfb2f9ce`（首次 chore）、`15cf3bff`（迷你网络缓存后的重建）。
- 本汇总：本文件 + 计划 §10.9 修正。
