# ACP3 A 线实现回执（第二批：A-PR0 / A-PR2 / A-PR3）

**日期**：2026-11-04
**性质**：实现回执 + 可复跑验证。**不是**发布门，不升级阶段状态
**计划来源**：[A 线 PR 级实施分解](acp3_a_line_plan_20261104.md)；第一批回执：[impl receipt](acp3_a_impl_receipt_20261104.md)
**分支**：`feat/acp3-a-chemsem-network`
**本轮覆盖**：A-PR0（CI 门）、A-PR2（语义检查层）、A-PR3（Chemical Compiler）
**仍未覆盖**：A-PR4（lowering）、A-PR5（化学预览 API）、A-PR7/A-PR9（前端导入与两级编译预览）

---

## 1. A-PR0 · CI 把 DSH 插件纳入门禁

| 改动 | 内容 |
|---|---|
| `.github/workflows/ci.yml` | 新增 `dsh-plugin` job：非空守卫（`*.test.mjs` 计数）→ `node frontend/dsh-plugin/scripts/build.mjs --check` → `node --test "frontend/dsh-plugin/test/*.test.mjs"`；记录 wall-clock；**无 `if:`**，不可条件跳过 |
| `tests/test_ci_workflow_contract.py` | 期望 job 集合 5 → 6；新增断言钉住：非空守卫、命令与 `package.json` 的 `check`/`test` 脚本一致、顺序（守卫 < 漂移检查 < 测试）、Node 版本、wall-clock |
| `tests/test_frontend_sync_jobs.py` | 新增 `test_get_status_class_covers_every_backend_job_status`：`ast` 解析 `JobStatus`（跟随 forwarder 到真实定义根），逐个要求在 `getStatusClass` 有字面分支；集合比较、顺序无关、容忍额外前端标签 |

**一处需要裁决的冲突（已修）**：`frontend/dsh-plugin/package.json` 声明 `engines.node >= 24`，而其它 JS job 钉的是 `22.19.0`。若让该 job 跑 22.19.0，等于在包自己不支持的版本上验证。**决定**：`dsh-plugin` job 跑 `24`，并在 CI contract 测试里把「CI 版本」和「package engines」钉成一对，任一边漂移即红。**NOT_VERIFIED**：本机只有 bundled node v24.21.0，未能真实执行 22.19.0。

**负向验证**：删掉 `getStatusClass` 里 `waiting_review` 分支后，新守护报 `JobStatus members with no getStatusClass() case ...: ['waiting_review'] (they would silently render as 'idle')`。

## 2. A-PR2 · 语义检查层（C0→C1）

新增 `src/cccp/chemistry/semantic/`（纯函数、无依赖、无 `acp` 导入）：

| 模块 | 职责 |
|---|---|
| `diagnostics.py` | `DiagnosticSeverity`(info\|warning\|error)、闭集 `DIAGNOSTIC_CODES`、frozen `Diagnostic`/`DiagnosticReport`、`combine_reports`；顺序 severity desc → code → object_uid → field_path，按 `(code,object_uid,field_path)` 去重 |
| `elements.py` | 唯一周期表来源 `cccp.utils.constants.ATOMIC_NUMBER`；电子数、奇偶判定、同位素合法性 |
| `conservation.py` | `charge_ledger` / `reaction_ledger` / `element_deltas` / `missing_species_refs`；整数台账；开放体系按 `ExternalParticipant.side` 折叠，`neither` 进 spectators 不参与平衡 |
| `checks.py` | `validate_molecular` / `validate_reaction` / `validate_research` / `validate_all` |
| `registry.py` | 声明式 `SEMANTIC_CHECKS`；import 期强制「诊断码 ↔ 检查」一一对应 |

**21 个闭集码 / 21 个检查**：13 个 error（台账不平、uid 重复/悬空、自键、重复键、映射到不存在原子、立体引用不存在原子、双键立体挂在非双键、未知元素、非法同位素、charge/mult 奇偶不符）+ 8 个 warning（显式 `Unknown`、缺 species IR、`unresolved` 指向未知 uid、研究 IR 欠声明类）。

**核心不变量（已测）**：所有数值断言先经 `_known()`；`Unknown` 只产生 `chem.ir.unknown_state` warning，**不产生任何 parity/平衡断言**，绝不当 0/1。`conservation.py` 是权威实现，`tests/test_acp2_science_reaction_contract.py` 里的同名测试内实现**未动**（合并属 C0 双人评审后续，已在模块 docstring 与本回执登记）。

契约：`contracts/diagnostics.schema.json`（`acp3.chemistry.diagnostics.v1`）+ docs 字节一致副本；`test_acp3_chemistry_contract_corpus.py::EXPECTED_FILES` 由 4 → 5。

## 3. A-PR3 · Chemical Compiler（IR→ResearchPlan）

新增 `src/cccp/compiler/chemical/`：`plan.py` / `rulepack.py` / `rules.py` / `compiler.py` / `refusal.py` / `diagnostics.py` / `codec.py`。

- **入口**：`compile_research_plan(ir, *, rulepack=CORE_RULEPACK, compiler_version=...)`。
- **规则包** `rulepack.cccp.research_plan.core` v1，10 条规则（6 通用 + 4 问题专属），按 `requires_evidence` 前置关系做稳定拓扑发射。
- **能力提示不发明**：每条非空 `preferred_capability_ids` 都必须存在于 `BUILTIN_CAPABILITY_IDS ∪ DOMAIN_CAPABILITY_IDS`（有测试）；空元组表示"今天的目录没有对应能力"，留待 capability catalog port。
- **拒绝是一等结果**：闭集 5 码 `unsupported_question_type` / `missing_required_evidence` / `competition_unresolved` / `unknown_electronic_state` / `no_rule_for_evidence`；绝不返回降级计划。
- **未知电子态**：需要声明态的证据（`energy_difference`/`thermochemistry`）→ 拒绝；其余照常生成但 `electronic_state=None` + `unknown_state_reason` + 相关步骤 `diagnostic_only=True`。
- **无执行语义**：无软件名/原生关键词/TaskKind/队列/账号/路径/脚本字段（递归键扫描 + `orca|xtb|crest|gaussian` 正则扫描）。
- **确定性**：两次编译字节相同；两次独立 decode 字节相同；两个不同 `PYTHONHASHSEED` 的解释器 sha256 相同；且与提交的 fixture plan **逐字节一致**（由数据钉死，不是自比较）；`plan_id` = 计划正文 `v2:` 指纹，解码时重算校验。
- **故意不提供** `compile_from_reaction`：`ReactionIR` 没有 question/hypotheses/所需证据，硬编译等于替用户发明研究问题（有测试断言该符号不存在）。

契约：`compiler/chemical/contracts/research-plan.schema.json` + `docs/reference/next-change/acp3-contracts/research-plan/` 字节一致；package-data 追加 `"cccp.compiler.chemical" = ["contracts/*.json"]`（根 + 角色两处）。

## 4. 验证（真实输出，本机 2026-11-04）

| 命令 | 结果 |
|---|---|
| 新套件合并跑（semantic 65 / IR 19 / corpus 8 / compiler 48 / plan corpus 14 / graph projection 7 / claims 8 / recipe 34） | **203 passed** |
| `test_ci_workflow_contract` + `test_frontend_sync_jobs` + `test_acp2_decision_freeze_integration` + `test_packaging_assets` + `test_docs_links` | **72 passed, 2 skipped**（2 skip 为预存在 "node not available"） |
| `python scripts/verify_cccp_isolation.py --no-acp` | **PASS**（15/15，零 acp 泄漏） |
| `python scripts/check_grep_gates.py --suite architecture-remediation` | 10 门，0 blocking，0 stale |
| `node frontend/dsh-plugin/scripts/build.mjs --check` | 干净（35 files） |
| `node --test "frontend/dsh-plugin/test/*.test.mjs"` | 100 pass / 0 fail |
| 子代理附加：`python -m mypy src/cccp/compiler`（strict） | Success（仅 compiler 包） |
| 子代理附加：`ruff check` / `ruff format --check` | 干净 |

## 5. NOT_VERIFIED（不得上升为 PASS）

1. **CI 真实运行**：新增 job 未在 GitHub Actions 上跑过；Node 24 的 CI 实际行为未验。
2. **安装后 wheel 携带新 schema**：`cccp.chemistry` / `cccp.compiler.chemical` 的 package-data 只有声明级守护（`test_packaging_assets.py`），未做真实 wheel namelist 审计。
3. **mypy(strict) 全量**：只对 `src/cccp/compiler` 跑过。
4. **科学有效性**：语义检查与计划编译都是纯契约层，不产生任何 QC/科学判定。
5. **前端**：本轮未改前端；第一批的可视化仍未做真实浏览器/DSH 验证。

## 6. 下一批

| 任务 | 依赖 | 说明 |
|---|---|---|
| A-PR4 lowering（ResearchPlan→Recipe） | 本批 A-PR3 + capability catalog port | 唯一接入适配器；B 需评审 port 字段 |
| A-PR5 化学预览 API | A-PR2/3/4 | 零副作用 `POST /api/v2/chemistry/{diagnostics,compile-preview}` |
| A-PR7 / A-PR9 前端面板 | A-PR5 | 导入/诊断/预览；接第一批的诚实四态 |
| C0 评审项 | — | ①守恒实现与测试内实现的合并；②原子映射/未知态的 IR 契约补充（外部参与者组成）；③新契约树"唯一源码 + 生成链"确认 |
