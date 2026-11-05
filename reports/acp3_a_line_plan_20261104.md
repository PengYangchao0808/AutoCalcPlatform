# ACP3 A 线（前端 + CCCP 化学语义层）PR 级实施分解

> **2026-11-05 UI 对照引用**：原PR编号/历史基线保留；用户最新导航与附件样式已在[DSH/UI 计划 §13.16](../docs/reference/next-change/ACP_Frontend_DSH_Pluginization_Plan_20261102.md#chemistry-native-ui-20261105)拆为A-PR7/8/9下的增量工作项。本文的旧“全部缺失”观察不代表11-05代码现状；本次只制定UI方案，不重写历史实现回执。

**日期**：2026-11-04
**性质**：开发工作分解与执行回执。**不是**功能验收，**不新建**权威计划
**基线**：`feat/acp-v3` = `main` = `268a2f13`（`main..HEAD` 与 `HEAD..origin/main` 均为空 → ACP3 kickoff 已并入 `main`）
**权威链**：责任/阶段/交接 = [架构总纲 §10](../../docs/reference/next-change/ACP_3.0_Architecture_20261031.md)；前端功能范围 = [3.0 前端计划 §11](../../docs/reference/next-change/ACP_3.0_Frontend_Plan_20261031.md)；布局/宿主 = [DSH 插件计划 §13.13—15](../../docs/reference/next-change/ACP_Frontend_DSH_Pluginization_Plan_20261102.md)；网络 HTTP = [网络契约](../../docs/reference/next-change/ACP_Chemistry_Network_Contract_20261103.md)
**纪律**：本文只把 §10.2/§10.4/§10.6 与 §11 拆成可执行 PR；进度仍只登记 §10.7 下表，本文是 `reports/` 侧回执；所有新增门初始 `NOT_VERIFIED`。

---

## 0. 一页结论

**A 线要建的东西，代码里一件都还没有。** 四个全新载体，都在你（A）的写域里，与 B 线物理隔离：

| 交付 | 现状（已核实） | 落点 |
|---|---|---|
| Chemical IR | `src/cccp/chemistry/` **不存在**；`ChemicalIR`/`MoleculeSpec`/`SpeciesSpec` 全树零命中 | 新建 `src/cccp/chemistry/ir/` |
| 语义检查 | **无统一 diagnostic 类型**；只有 `LimitationSeverity(info\|warning\|hard_limit)`（能力限制专用）、`errors.schema.json` 6 码信封、`ClaimStatus` 4 值 | 新建 `src/cccp/chemistry/semantic/` |
| Chemical Compiler / ResearchPlan | `ResearchPlan` 零命中；`src/cccp/compiler/` 不存在 | 新建 `src/cccp/compiler/chemical/` |
| ResearchPlan→WorkflowRecipe 适配 | 零命中；现有最近的是 `science_binding.build_task_request`（P2 最小形态→TaskRequest）与 `step_definition.compile_step_dag_definition` | 新建适配器，**复用** B 的 `recipes/{contracts,validation,compile}.py` |
| 化学网络分层 / claim | 现有 `GET /api/v2/projects/{id}/chemistry-network` 已冻结（B0/B1，节点=`content_checksum`/`molecule_identity_key`，边仅 `lineage`/`shared_structure`） | 新增独立端点，**不改**旧枚举 |
| 前端化学 UI | Chemical IR / 语义检查 / 编译预览**前端零存在**；`structure-import` 仅导入、`reaction-network` 仅只读网络 | NEXT 模块层新增 3 个模块 + 扩 2 个 |

**执行顺序**：A-PR0（CI 门）→ A-PR1（IR 契约）→ A-PR2（语义检查）→ A-PR3（编译器）→ A-PR4（lowering）→ A-PR5（HTTP 预览面）→ A-PR6（网络/claim）+ A-PR7/8/9（前端）。A-PR0 与 A-PR1 可当天并行。

---

## 1. 基线事实（本轮亲自核对 / 侦察已核实）

### 1.1 仓库与流水线

| 事实 | 证据 |
|---|---|
| kickoff 已在 `main`，新工作必须从 `main` 开分支 | `git log --oneline HEAD..origin/main` 与 `origin/main..HEAD` 均空；HEAD=`268a2f13`（PR #60） |
| CI 仅 5 个 job，且被测试钉死 | `.github/workflows/ci.yml`；`tests/test_ci_workflow_contract.py:190` |
| `frontend/dsh-plugin` 的 7 个 `.test.mjs` + `build.mjs --check` **完全未接线 CI** | 全 workflow 无命中；`frontend/dsh-plugin/package.json:38-39` 仅本地可用 |
| 前端模块测试 88 个文件，空集 exit 2 | `frontend/js/module_tests/run_all.js:69,73-77` |
| 后端 14 router / 209 路由，唯一挂载点 | `src/acp/api/server.py:564-577` |
| 迁移注册 28 条，最大 id **029**，仅缺 026（不复用） | `src/acp_services/store/migrations.py`（`023,024,025,027,028,029`） |
| 契约语料漂移守护锁定 **14 文件且 `len==14`** | `tests/test_acp2_science_installed_package.py:107-117` |
| 新 JSON 契约必须登记 package-data，否则安装即缺文件 | `packaging/roles/cccp/pyproject.toml:27-30`；根 `pyproject.toml:27-29` 与 `:90-107` 两处 `[tool.setuptools.package-data]` |

**两条由此得出的硬约束**：

1. **新 IR 契约不能放 `src/cccp/analysis/research/contracts/`**：该目录被 14 文件集合硬断言，新增即破 ANTI #35。→ 另起 `src/cccp/chemistry/contracts/` + `docs/reference/next-change/acp3-contracts/chemistry/` 独立漂移守护。
2. **不能改 `chemistry-network` 的 `relation` 枚举**：契约 §11 明确 IR/claim 不得夹带进旧关系枚举。→ 新端点、新枚举、旧响应零变更（用回归测试证明）。

### 1.2 前端三入口（决定 A 线落点）

| 入口 | 组成 | 路径 | A 线本轮 |
|---|---|---|---|
| 经典工作台 | `ACP_Workbench_v2.html` + `js/{client(15),workbench(33),visualization(6)}` + 顶层 8 个 feature js | `/`（`server.py:589`） | **不改**，只读复用控制器/纯渲染器 |
| ACP-NEXT shell | `next/index.html` + `js/shell`（16）+ `js/modules`（23 模块目录） | `/next/`（`server.py:613-638`） | **新界面唯一落点** |
| DSH 插件 | `dsh-plugin/**`（build.mjs 从 `next/index.html` + `js/adapters/dsh` 生成） | DSH 宿主 | **不手改**，build 派生 |

依据：插件计划 §13.13.1「NEXT 就是 DSH 化学工作台插件本体，`/next/` 只是同层测试/迁移宿主」。只做 NEXT 可避免经典页二次实现，也彻底避开与 B 的文件冲突（B 无前端写权）。

### 1.3 CCCP 侧可复用件（不要重造）

| 需要的东西 | 已有实现 | 位置 |
|---|---|---|
| 单分子身份（B1） | `compute_molecule_identity`，键 `mol_`+sha256(canonical JSON)[:24]，payload 仅 scheme/SMILES/charge/multiplicity | `src/cccp/analysis/structure/identity.py:218`（`mol_identity_v1`） |
| 问题/假设/比较条件/电子态 | `Question`（question_type 2 值、8 类 required_evidence_types）、`ComparisonConditions`、`ElectronicStateRef` | `src/cccp/analysis/research/question.py:438,283,210` |
| 反应映射与立体 | `Reaction`、`AtomMapping`、`StereoCenter/DoubleBond`、`InventedStereoError` | `src/cccp/analysis/research/reaction.py:99,579,289,325,203` |
| 元素/电荷守恒 | **只在测试里**：`validate_reaction`、`ElementConservationError`、`ChargeConservationError`、`_side_totals` | `tests/test_acp2_science_reaction_contract.py:551,181,185,512` |
| 判定/证据 | `ClaimStatus` 4 值、`ClaimAssessment`、`MissingCheck`、`assemble_claim`、`EvidenceReport`、`reject_model_conclusion_as_evidence` | `src/cccp/analysis/research/validators.py:179,255,229`；`evidence.py:1227,1029,1373` |
| Recipe 合同与编译 | `Recipe`/`Step`/`Edge`/`OutputRef`/`Selector`/`Limits`/`ValidatorRef`；`validate_recipe`、`compile_recipe`、`materialize_step_identity`、`blocked_steps`、`read_historical_recipe` | `cccp/calculation/recipes/contracts.py:933,612,431,361,299,880,558`；`validation.py:516,591`；`compile.py:1066,1281,1415` |
| Recipe 禁止字段 | 字段名禁含 `job\|queue\|account\|price\|status`；`FORBIDDEN_PLATFORM_FIELDS = role/model_role/cost/price/job_status/queue/account` | `recipes/contracts.py:86`；`analysis/research/_common.py:40` |
| 摘要（唯一实现） | `identity_fingerprint`（`v2:`+sha256[:32]）、`content_sha256`、`canonical_json`；平台侧唯一 `canonical_digest` | `analysis/identity.py:118,64`；`_common.py:67`；`acp_services/runtime/canonical_digest.py:571` |
| 闭形状助手 | `reject_unknown_keys`、`reject_forbidden_keys`、`read_schema_version` | `_common.py:125,134,148` |

---

## 2. 分支与 PR 协议

### 2.1 分支

| 项 | 规则 |
|---|---|
| 基线 | 一律 `git switch main && git pull --ff-only && git switch -c <branch>` |
| A 线命名 | `feat/acp3-a0N-<slug>`（N=0..9） |
| B 线命名 | `feat/acp3-b0N-<slug>`（约定，避免撞名） |
| PR 标题 | `[A-0N] <中文标题>`；正文首行 `Task: A-0N（§10.6 Cy）` |
| 生命周期 | 短命分支，合一个删一个；**不设长期集成分支**（§10.7 禁并行总计划，也避免互相 rebase） |
| 合并前 | rebase 到最新 `main`，重跑本 PR 的验收矩阵（§7） |

### 2.2 互不影响的三条机制

| 耦合点 | 拆法 |
|---|---|
| A 的 lowering 依赖 B 的目录/能力 | A 定义 `CapabilityCatalogPort`，生产实现读 B 的 `CapabilityCatalogSnapshot` 文件；**A 的 PR 只测 fixture 实现**，B 冻结目录后换实现，不动 A 的编译逻辑 |
| B 的 Parser/Renderer 需要 A 的 IR | A 先合 IR schema + 正反 fixture；B 只读（§10.4 行 1「A→A、B 只读」） |
| 共享物理文件（router 挂载、迁移号、清单、AGENTS） | 见 §5 单写者规则；全部用"追加一行/一段"最小 hunk |

### 2.3 PR 描述模板（§10.7 强制）

```markdown
Task: A-0N（§10.6 Cy）
主写/评审: A / B(<具体评审点>)
基线: main@<sha>；工作区改动: <无 / 列路径>
契约版本/摘要: <schema id + sha256>
上游/下游: <依赖谁；供谁消费>
兼容方式: <新增 / 版本化 / 旧响应不变的断言名>
验证命令/环境: <§7 实际执行结果，逐条>
证据位置: reports/acp3_a0N_<date>.md
剩余阻塞: <NOT_VERIFIED 项，不写"无">
```

---

## 3. PR 图谱与总表

```text
A-PR0 CI 门 ─────────────────────────────────────────────┐(独立，第一天)
A-PR1 IR 契约(C0/A-01) ─┬─> A-PR2 语义检查 ─> A-PR3 编译器 ─> A-PR4 lowering
                        │                                        │
                        └────────────> A-PR7 前端导入/诊断/预览 <──┘
                                            (经 A-PR5 HTTP 预览面)
A-PR3/A-PR4 ─> A-PR5 化学预览 API ─> A-PR7 ─> A-PR9 编译预览(预算/缺口)
A-PR1 ─> A-PR6 网络/claim API ─> A-PR8 前端网络分层/TS
```

| PR | 阶段 | §10.6 任务 | 主要写域 | 阻塞谁 | 可独立合并 |
|---|---|---|---|---|---|
| A-PR0 | — | — | `.github/` + 测试 | 全部 | ✅ |
| A-PR1 | C0 | A-01 | `src/cccp/chemistry/ir/**` | B 的 Parser/Renderer、A-PR2/3/6 | ✅ |
| A-PR2 | C0/C1 | A-01 | `src/cccp/chemistry/semantic/**` | A-PR3、A-PR7 | ✅ |
| A-PR3 | C0/C3 | A-01 | `src/cccp/compiler/chemical/**` | A-PR4/5/9 | ✅ |
| A-PR4 | C0/C3 | A-01/A-02 | 同上（lowering 子模块） | B 的 Workflow Compiler 对接、A-PR5 | ✅（对 fixture 目录） |
| A-PR5 | C1 | A-02 | `src/acp/api/v2_chemistry.py` + 纯投影 | A-PR7 | ✅ |
| A-PR6 | C2 | A-02 | `src/acp/api/v2_chemistry_network.py` + `store/chemistry_claims.py` + 迁移 | A-PR8 | ✅ |
| A-PR7 | C1 | A-02 | `frontend/js/modules/{structural,chemistry-diagnostics,plan-preview}` | A-PR8/9 | ✅ |
| A-PR8 | C2 | A-02 | `frontend/js/modules/{reaction-network,molecule-viewer}` | — | ✅ |
| A-PR9 | C3 | AB-01 前置 | `frontend/js/modules/plan-preview` | AB-01 | ✅ |

---

## 4. 逐 PR 规格

> 约定：**新增文件**写全路径；**修改文件**给出精确锚点；每个 PR 的"禁止项"是评审硬门。

### A-PR0 · CI：把已有的插件测试接进门

- **分支**：`feat/acp3-a00-ci-dsh-plugin-gate`
- **目标**：A 线后续所有前端改动有真门。当前 99 条插件测试与 `build.mjs --check` 只在本机有回执。
- **修改**：
  - `.github/workflows/ci.yml`：新增 job `dsh-plugin`（Node 22.19.0）三步：`node frontend/dsh-plugin/scripts/build.mjs --check`（漂移 exit 1）→ `node --test "frontend/dsh-plugin/test/*.test.mjs"` → 非空守卫（0 测试=失败）。
  - `tests/test_ci_workflow_contract.py:190`：期望 job 集合加 `dsh-plugin`，并钉住该 job 的两条 `run` 命令。
  - 补 ANTI #12 缺口：新增断言 `frontend/js/workbench/compat/api.js:103-113` 的 `getStatusClass` 覆盖 `JobStatus` 全部成员（现状零测试引用）。
- **验收**：`pytest tests/test_ci_workflow_contract.py -q`；`node frontend/dsh-plugin/scripts/build.mjs --check`；`node --test "frontend/dsh-plugin/test/*.test.mjs"`；`node frontend/js/module_tests/run_all.js`
- **禁止**：手改 `frontend/dsh-plugin/assets/**`；放宽非空守卫；改动 `rph`/`mcp-conformance` 两个 job。

### A-PR1 · Chemical IR 契约 + 正反 fixture（C0 / A-01）

- **分支**：`feat/acp3-a01-chemical-ir`
- **目标**：把"研究对象"变成有版本、可回溯、未知态不被填充的类型化对象——§10.4 第一行交接物。
- **新增**：
  - `src/cccp/chemistry/__init__.py`（仅 re-export，ANTI #5）
  - `src/cccp/chemistry/ir/{__init__.py,unknown.py,molecular.py,reaction.py,research.py,codec.py}`
  - `src/cccp/chemistry/contracts/{molecular-ir.schema.json,reaction-ir.schema.json,research-ir.schema.json,unknown-states.md}`
  - `docs/reference/next-change/acp3-contracts/chemistry/`（与上四文件字节一致的评审副本）
  - `tests/fixtures/acp3/chemistry/{positive/,negative/}`（**fixture 单一来源放这里**，B 直接按路径读）
  - `docs/reference/next-change/acp3-contracts/requests/A-req-01.md`（给 B 的消费请求，照 `acp2-contracts/experience/requests/A-req-01..04.md` 体例）
  - `tests/test_cccp_chemistry_ir.py`、`tests/test_acp3_chemistry_contract_corpus.py`（新漂移守护，独立于 ANTI #35 的 14 文件集合）
- **类型要点**：
  - `MolecularIR`：`source{artifact_id,digest,relative_path}`、`revision`、`charge`、`multiplicity`、`atoms[{atom_uid, element, isotope, formal_charge, radical_electrons}]`、`bonds[{a_uid,b_uid,order}]`、`stereo{centers[], double_bonds[]}`。`atom_uid` 是导入期稳定不透明 id，**永不等于软件 atom index**，索引映射另存（§10.4 身份规则）。
  - `ReactionIR`：`participants[{species_ref, role∈reactant|product|catalyst|solvent|spectator, stoichiometry}]`、`atom_mapping[{from_uid,to_uid,mapping_status}]`、`bond_changes[{a_uid,b_uid,change∈formed|broken|order_change}]`、`external_participants[]`（开放体系：H⁺/e⁻/溶剂）、`unresolved[]`。
  - `ResearchIR`：**复用** `Question`（`question.py:438`）+ 竞争假设 + `required_evidence_types` + 停止规则 + `ComparisonConditions` + `ElectronicStateRef`；不另立问题/比较条件类型。
  - 未知态：`Unknown{reason: <闭集码>}`，JSON 编码为 `null` + `unknown_reason`；**禁止**用 `0`/单重态兜底。
- **复用**：`_common.reject_unknown_keys/reject_forbidden_keys/read_schema_version`（`:125,134,148`）；摘要用 `identity_fingerprint`/`content_sha256`（`analysis/identity.py:118,64`），**不自造 hash**。
- **必改的打包登记**：`pyproject.toml` 两个 `[tool.setuptools.package-data]` 块（`:27-29` 与 `:90-107`）+ `packaging/roles/cccp/pyproject.toml:27-30` 加 `"cccp.chemistry" = ["contracts/*.json", "contracts/*.md"]`；否则安装后语料缺失。
- **fixture 最小集**（A-01 完成条件）：两个端点 + 一条竞争假设 + 未知原子映射 + 错误电子态；每项配负例：映射缺失 / 未知多重度写成单重态 / 电荷不平衡 / 陈旧 `revision`。
- **验收**：`pytest tests/test_cccp_chemistry_ir.py tests/test_acp3_chemistry_contract_corpus.py -q`；`pytest tests/test_cccp_isolation.py -q`；`python scripts/verify_cccp_isolation.py --no-acp`；`python scripts/check_grep_gates.py`
- **禁止**：`src/cccp` import `acp`/`acp_services`；把新 schema 放进 `analysis/research/contracts/`；平台字段（`job/queue/account/price/status`）进 IR。
- **交付动作**：合并前把 fixture 路径发给 B（A-01 的交付物，不是等 B 写代码）。

### A-PR2 · 语义检查层（C0→C1）

- **分支**：`feat/acp3-a02-semantic-checks`
- **目标**：把"这坨输入作为化学研究对象是否自洽/缺什么"变成统一 `Diagnostic` 流，供 A-PR5（HTTP）与 A-PR7（UI）共用同一权威。
- **新增**：`src/cccp/chemistry/semantic/{__init__.py,diagnostics.py,checks.py,registry.py,elements.py}`；`tests/test_cccp_chemistry_semantic.py`
- **Diagnostic 契约**：`code`、`severity ∈ {info,warning,error}`、`object_kind`、`object_uid`、`field_path`、`cause`、`action`、`retryable`、`detail`。稳定排序（severity desc → code → object_uid），按 `(code,object_uid,field_path)` 去重。
  - 新 `DiagnosticSeverity` 与既有 `LimitationSeverity`（`capabilities/contracts.py:220`，能力限制专用）**不同域**，需在模块 docstring 写明理由（常量单点铁律的解释义务）。
- **首批检查**：电荷/多重度自洽（电子数奇偶 vs 多重度）；同位素合法性；价态/成键合理性；立体标注与键级冲突；反应原子映射覆盖；**元素与电荷守恒（含外部参与者）**；未知态存在 → `warning`。
- **一个需要评审的动作**：元素/电荷守恒目前**只在测试里**（`tests/test_acp2_science_reaction_contract.py:551` 的 `validate_reaction`/`_side_totals`）。本 PR 把权威实现搬进 `src`，并把该测试改为 import `src` 实现（保持断言不变）。**这是跨线文件改动 → 需要 B 评审签字**。
- **复用**：`compute_molecule_identity` 只读调用；更严格规则另起 `scheme`，**不得原地重算 `mol_identity_v1`**（契约 §11）。
- **验收**：`pytest tests/test_cccp_chemistry_semantic.py -q`；`pytest tests/test_acp2_science_reaction_contract.py -q`（守恒断言仍全绿）；`pytest tests/test_cccp_structure_identity.py -q`；`python scripts/check_grep_gates.py`
- **禁止**：在 JS 里另写科学验证器；把 `connectivity_only`/`stereo_ignored` 这类弱身份告警升级为严格物种等价；用 `error` 拒绝未知态（未知≠矛盾）。

### A-PR3 · Chemical Compiler：IR → ResearchPlan（C0/C3）

- **分支**：`feat/acp3-a03-chemical-compiler`
- **目标**：产出"所需研究步骤"与"所需证据/竞争假设/能力要求"；**不写原生关键词、不选软件、不生成执行脚本**。
- **新增**：`src/cccp/compiler/__init__.py`、`src/cccp/compiler/chemical/{__init__.py,plan.py,rules.py,rulepack.py,diagnostics.py}`、`src/cccp/compiler/chemical/contracts/research-plan.schema.json`（+ docs 副本，同 A-PR1 的双份+漂移）、`tests/test_cccp_chemical_compiler.py`
- **ResearchPlan 契约要点**（§10.4 行 2）：`ir_ref{ir_digest,revision}`、`compiler_version`、`rulepack{id,version}`、`steps[{step_id(计划局部), capability_requirement{语义描述 + preferred_capability_ids[]}, scientific_constraints, input_roles[], output_roles[], depends_on[], quality_gates[], diagnostic_only}]`、`required_evidence_types[]`、`diagnostics[]`、`plan_id`。
- **入口**：`compile_research_plan(ir, *, rulepack) -> ResearchPlan`（不能编译 → 抛/返回 typed refusal，不静默降级）
- **确定性硬门**：相同输入 + 相同 rulepack → **逐字节相同**（测试两次编译比 bytes）；无时间戳、无机器路径、无平台字段。
- **能力表达边界**：只写"能力需求 + 科学参数约束"，**不绑定 Python 软件类、不新增静态 TaskKind**（§10.2）。`preferred_capability_ids` 来自 A 自己的 rulepack（文档投影），真实 capability id 由 A-PR4 通过 port 解析。
- **验收**：`pytest tests/test_cccp_chemical_compiler.py -q`；`pytest tests/test_acp2_science_recipe.py -q`（证明未改 B 的 recipe 语义）；`pytest tests/test_cccp_isolation.py -q`
- **禁止**：复制第二套 recipe compiler；计划里出现主机路径/SSH/队列/预算字段。

### A-PR4 · ResearchPlan → WorkflowRecipe 唯一 lowering（C0/C3）

- **分支**：`feat/acp3-a04-recipe-lowering`
- **目标**：§10.2 的"唯一接入适配器"；A 侧唯一消费 B 目录的位置；产物是 B 的冻结 `Recipe`，不是自造格式。
- **新增**：`src/cccp/compiler/chemical/{lowering.py,capability_port.py}`；`tests/fixtures/acp3/catalog/capability_catalog_snapshot.fixture.json`；`tests/test_cccp_recipe_lowering.py`
- **端口**：`CapabilityCatalogPort` 协议（`snapshot_digest()`、`capabilities()`、`supports(id)`、`parameter_schema(id)`），fixture 实现读上面 JSON。**四态分开**：`installed / enabled / runtime_available / scientifically_supported`（§10.4 行 4，"空目录可处理"）。
- **流程**：`ResearchPlan → Recipe`（用 `cccp.calculation.recipes.contracts.Recipe/Step/Edge/OutputRef`）→ `validate_recipe(recipe)`（`validation.py:516`）→ 通过才返回；不通过返回 typed refusal + 诊断。
- **必须遵守的 Recipe 约束**：`required` 步不能用 `diagnostic_only` 步作必需证据（`DiagnosticDependencyError`）；步只能引用 15 种 `TASK_KINDS` 内能力（`EXISTING_TASK_KINDS`）；字段名禁含 `job|queue|account|price|status`；`science_identity` 用 `identity_fingerprint`（`v2:<32hex>`）。
- **不做**：本 PR 不跑 `compile_recipe`（需要真实 `RecipeInputs`/MethodSpec），留到 AB-01；本 PR 用 golden `Recipe` 字节比对证明映射稳定。
- **验收**：`pytest tests/test_cccp_recipe_lowering.py -q`；`pytest tests/test_acp2_science_recipe.py -q`；`python scripts/check_grep_gates.py`
- **评审**：B 必须评审 port 字段是否够用 + 是否出现"半套 recipe 编译器"——这是双人接口评审的重点 PR。
- **禁止**：改 `cccp/calculation/recipes/**`（B 的域）；自造 capability id / TaskKind；缺能力时假定存在。

### A-PR5 · 化学预览 API（零副作用；C1 的 HTTP 面）

- **分支**：`feat/acp3-a05-chemistry-preview-api`
- **目标**：给前端一条"输入→诊断→计划预览"的只读通道，照 `batch_preview.py` 的"预览与执行同 builder"范式。
- **新增**：
  - `src/acp/api/v2_chemistry.py`（router，`prefix="/api/v2/chemistry"`）
  - `src/acp/api/chemistry_preview.py`（**纯投影**，只吃内存输入；禁止 import DB/server）
  - `tests/test_acp_api_chemistry_preview.py`
- **修改**：`src/acp/api/server.py:564-577` 追加一行挂载；`src/acp/api/v2_schemas.py` 末尾追加模型 + `__all__` 一行
- **端点**：
  - `POST /api/v2/chemistry/diagnostics` → `{schema:"acp3.chemistry.diagnostics.v1", ir_digest, revision, diagnostics[], counts{error,warning,info}}`
  - `POST /api/v2/chemistry/compile-preview` → `{schema:"acp3.chemistry.plan-preview.v1", plan, plan_id, compiler_version, rulepack, required_capabilities[], missing_capabilities[], refusals[], diagnostics[], preview_fingerprint}`；`plan_id` 与 `preview_fingerprint` **同时输出同一摘要**（照 `science_preflight:1178-1181` 防两值漂移）
- **门链**：照 `v1_science.py:1-20` 自持门链（`_manager` → 项目作用域 → 记录项目匹配），不挂 `v1_router`（避免继承 job 路径授权）；未知与越权同 404。
- **零副作用**：不写 store、不 `_job_read_root`、不 prepare、不 `fetch_catalog`；测试用 `manager.store.counts()` 前后一致封装（照 `tests/test_acp2_v2_science_routes.py:107-118`）。
- **验收**：`pytest tests/test_acp_api_chemistry_preview.py -q`；`pytest tests/test_acp2_v2_science_routes.py tests/test_acp_api_v2.py -q`；`pytest tests/test_acp_services_isolation.py -q`
- **禁止**：`unknown_field` 必须 422（`server.py:72-89` 现有策略）；不得在此创建 job/草稿；不得返回"看起来可执行"的 fixture DAG 而不标 `preview_only:true`。

### A-PR6 · 网络分层 + claim 写作 + 证据关联（C2）

- **分支**：`feat/acp3-a06-network-claim-api`
- **目标**：Species/Structure/TS 分层与 claim 读写，**旧 B0/B1 响应零变更**。
- **新增**：
  - `src/acp/api/v2_chemistry_network.py`（独立 router 模块，避免与 A-PR5 抢同一文件）
  - `src/acp/api/chemistry_graph_projection.py`（纯投影，照 `chemistry_projection.py` 纯度契约）
  - `src/acp_services/store/chemistry_claims.py` + 迁移（**合并时取实际最大 id +1**）
  - `tests/test_acp_api_chemistry_claims.py`
- **修改**：`server.py:564-577` 追加一行；`v2_schemas.py` 末尾追加；`tests/baseline/services-evidence/migration_ledger.md` 追加 6 列行
- **端点（草案，C0 评审前不作 wire 承诺）**：
  - `GET /api/v2/projects/{id}/chemistry/graph` → `schema:"acp3.chemistry.graph.v1"`，节点分层 `species|structure|conformer|transition_state|task_attempt`，边闭集 `verified_relation|hypothesis|lineage`（**与旧 `relation` 枚举分离**）
  - `POST /api/v2/chemistry/claims`、`PATCH /api/v2/chemistry/claims/{claim_id}`：`expected_revision` CAS + `idempotency_key` + `evidence_refs[]`（字段照 §10.4 行 8 `NetworkEvidenceLink`）
- **硬约束**：GET 单 SELECT + cache-only；越限 `truncated=true`+`next_cursor`；跨项目/不存在同 404 同 detail；写入复用 Services 授权/CAS/outbox。
- **验收**：`pytest tests/test_acp_api_chemistry_claims.py tests/test_acp2_chemistry_network.py -q`（后者全绿=旧响应未变）；`pytest tests/test_acp_services_isolation.py -q`；`pytest tests/test_acp2_v2_science_routes.py -q`；`pytest tests/test_services_doc_sync.py -q`（台账格式）
- **禁止**：改旧 `relation` 枚举；按名称/SMILES/InChIKey 前缀合并节点；GET 触发远端抓取；新建第二套 Artifact/证据库。

### A-PR7 · 前端：导入 → 诊断 → 计划预览（C1）

- **分支**：`feat/acp3-a07-frontend-import-preview`
- **目标**：无 LLM 手动完成"输入→计划预览"，四态 + 真实来源标签；缺能力给原因不给空按钮。
- **新增模块**（各含 `model.js`+`module.js`+`README.md`）：
  - `frontend/js/modules/structural-intake/`（B 视图的化学扩展：分子/反应参与者、来源追溯、未识别清单）
  - `frontend/js/modules/chemistry-diagnostics/`（诊断分组：对象/字段定位 + 原因 + 可采取动作）
  - `frontend/js/modules/plan-preview/`（步骤、依赖、所需能力、缺失能力、拒绝原因；`preview_only` 标识）
- **新增客户端**：`frontend/js/client/chemistry-query.js`（读诊断/预览）；在 `frontend/js/shell/bootstrap.js:62-92` 的 adapter init 链加 `C.chemistry.init({v1: api, v2: apiV2})`
- **修改**：`frontend/next/index.html`（`:15-35` CSS link、`:318-346` script 标签，model 在 module 前）；`frontend/js/shell/recipes.js` 与 `layout-preferences.js` 的 `EXTRA_MODULES`；`frontend/js/shell/i18n.js` zh+en；`frontend/css/modules/<id>.css`
- **落点理由**：不新建顶层视图（§13.13.1/§13.13.9-L1 要求先骨架后视图）；诊断与预览挂在既有 E（`config` recipe）/研究区。
- **验收**：`node frontend/js/module_tests/run_all.js`；`node frontend/dsh-plugin/scripts/build.mjs --check`；`pytest tests/test_frontend_sync_jobs.py -q`（i18n 对等）；重生成 static-assets 清单 + 同步 `release-manifest.json` 的 `static_assets.digest`；`pytest tests/test_acp2_m501_release_artifacts.py -q`；`pytest tests/test_frontend_integration.py -q`（脚本顺序）
- **禁止**：改经典页 `ACP_Workbench_v2.html`；直接 `fetch`（必须注入 transport）；另建超时表（ANTI #28）；绕过 `acp.results.frames` 发视图投影（ANTI #21）；把 fixture 数据当真实结果展示。

### A-PR8 · 前端：网络分层 + 独立 TS + claim 草稿（C2）

- **分支**：`feat/acp3-a08-frontend-network-layers`
- **目标**：A 视图升级为分层网络，保留 B0/B1 诚实横幅（`结构版本网络 · 未做分子归集` 等文案是契约的一部分）。
- **修改**（**扩展而非新建**）：`frontend/js/modules/reaction-network/`（分层画布、关系图例、节点来源解析、`identity_kind` 三态横幅）、`frontend/js/modules/molecule-viewer/`（按 `moleculeIdentityKey` 解析；多候选先给选择器）、`frontend/js/client/chemistry-commands.js`（claim 草稿写入 + `idempotency_key`）；i18n；module tests
- **要点**：`lineage` 不得呈现为已验证反应关系；未识别结构单列并写原因；`mixed` 显示两类计数；TS 独立对象、按普通键感知不得合并；颜色之外必须有文字/图例。
- **验收**：同 A-PR7 清单 + `pytest tests/test_acp2_chemistry_network.py -q`
- **禁止**：UI 里伪造科学评分；复制第二个网络渲染器；复现前端提交入口（ANTI #22）。

### A-PR9 · 前端：两级编译预览 + 能力/预算缺口（C3）

- **分支**：`feat/acp3-a09-frontend-compile-preview`
- **目标**：§11 C3 行——预览能力需求、依赖、所缺证据/能力、方法约束、预算与确认版本；输入变更后旧预览失效。
- **修改**：`frontend/js/modules/plan-preview/`（加预算行、方法约束、`stale` 态与失效原因）、`frontend/js/modules/task-config/`（复用来源选择与纯模型，**不写第二套预检/提交**）；i18n；module tests
- **要点**：预算/能力缺口来自 A-PR5 响应，不得前端估算；用户显式指定的方法/理论水平必须原样显示，不得静默替换；`preview_only` 与"可执行"视觉区分。
- **验收**：同 A-PR7 清单
- **禁止**：把 fixture DAG 说成"真实可执行计划"；前端自行判断能力可用性。

---

## 5. 双人写域与共享文件规则

### 5.1 写域矩阵

| 域 | A 写 | B 写 |
|---|---|---|
| 化学语义 | `src/cccp/chemistry/**`、`src/cccp/compiler/**` | — |
| 科学执行 | — | `src/cccp/{plugin,calculation,qc,backends}/**` |
| 身份层 | `cccp/analysis/structure/identity.py`（**冻结只读**） | — |
| Recipe 合同 | 只**调用** `validate_recipe`/`compile_recipe` | 拥有并演进 `cccp/calculation/recipes/**` |
| API | `v2_chemistry.py`、`v2_chemistry_network.py`、`chemistry_preview.py`、`chemistry_graph_projection.py` | `v2_science.py` 等科学路由 |
| Services | `store/chemistry_claims.py`、网络适配 | `runtime/**`、执行侧 store |
| 前端 | `frontend/**` 全部 | 无写权 |
| 执行/远程 | — | `src/acp/scheduler/remote/**`、`src/acp/workflows/**` |
| 契约语料 | `docs/.../acp3-contracts/**`（新树） | `acp2-contracts/{runtime,science}/**` |

### 5.2 共享文件单写者规则

| 共享文件 | 规则 |
|---|---|
| `src/acp/api/server.py` | 只在 `564-577` **追加一行**；不重排该区块 |
| `src/acp/api/v2_schemas.py` | 新模型追加文件末尾 + `__all__` 末尾；不插入中途 |
| `tests/test_ci_workflow_contract.py` | 仅 A-PR0 改；B 加 job 需先与 A 对齐 |
| `acp2-contracts/experience/{static-assets,release-manifest}.json` | **生成物**；谁改前端谁重生成并同 PR 提交（A 必做，B 不碰） |
| `pyproject.toml` package-data | A-PR1 加 `cccp.chemistry` 一行；B 若加包另起一行，追加不改序 |
| `src/acp_services/store/migrations.py` | 见 5.3 |
| 各层 `AGENTS.md` | 谁改目录谁改；计数类文字与实测不符时标"本次未重计"（现有 AGENTS 计数已明显过时：test_*.py 实测 631、module tests 88、`v1_routes` 106、`v2_research` 17） |

### 5.3 迁移号协议（最易打架处）

1. 写 PR 前先取实际最大：`Select-String -Path src/acp_services/store/migrations.py -Pattern '"id": "(\d+)"'` → 当前 **029**（026 空缺，**不得复用**）。
2. 本地用 `max+1`；**合并前 rebase 再取一次**，被占则顺延并改 PR 描述。
3. 同 PR 更新 `tests/baseline/services-evidence/migration_ledger.md`（6 列，状态写在退出条件单元）。
4. A 的 claim 表与 B 的 `environment_snapshots`/`artifact_locations` 同期合并时，**后合并者顺延**，不预留不跳号。

---

## 6. 前端 NEXT 模块落地十步清单

新增一个 A 线面板，按序做（缺一步 CI 或真实宿主就会露）：

1. `frontend/js/modules/<id>/model.js`（纯逻辑，先加载）+ `module.js`（DOM/生命周期）+ `README.md`（照 `job-edit/README.md` 体例）
2. 注册：`window.ACPNextModules[<id>] = {descriptor, factory}`
3. descriptor：`id` 符合 `module-registry.js:5-24` 的正则、`interfaceVersion ≤ 1`、semver `version`、`provides/binds/deps/singleton`
4. `factory(host, api)` 返回 `{mount, updateContext, suspend, resume, dispose}`；所有失败返回 `{ok:false, code, message}`，**不 throw**
5. `frontend/next/index.html`：script 标签（`:318-346`，model 在 module 前）+ CSS link（`:15-35`）
6. `frontend/css/modules/<id>.css`：**禁用 `:root/html/body` 选择器**（DSH build 会重写为 `@scope(.acp-dsh-host)`，`build.mjs:233-246`）
7. `frontend/js/shell/recipes.js` 与 `layout-preferences.js::EXTRA_MODULES` 登记，否则面板永不出现
8. i18n：`frontend/js/shell/i18n.js` zh+en 同批（必要时 `workbench/i18n.js`）；有对等测试
9. 客户端命名空间：`frontend/js/client/chemistry-*.js` + 在 `shell/bootstrap.js:62-92` init 链注入；只读 facade 下写命名空间会被 `restricted-client.js` 摘除 → **写 UI 必须特性检测后隐藏**
10. 测试与生成物：`frontend/js/module_tests/<name>.test.js`（`register` 模式，`loadScript` 路径相对 `frontend/`）→ `node frontend/dsh-plugin/scripts/build.mjs`（**不手改 `assets/**`**）→ 重生成 static-assets 清单 → `pytest tests/test_acp2_m501_release_artifacts.py`

---

## 7. 验收命令矩阵（按 PR 裁剪，不跑全量）

```bash
# 通用
python -m compileall src tests
pytest tests/ -m "not slow and not contract" -q

# 前端（A-PR0/7/8/9）
node frontend/js/module_tests/run_all.js
node frontend/dsh-plugin/scripts/build.mjs --check
node --test "frontend/dsh-plugin/test/*.test.mjs"

# cccp 纯科学代码（A-PR1/2/3/4）
pytest tests/test_cccp_isolation.py -q
python scripts/verify_cccp_isolation.py --no-acp
pytest tests/test_architecture_invariants.py -q
python scripts/check_grep_gates.py && pytest tests/test_grep_gates_script.py -q

# API / Services（A-PR5/6）
pytest tests/test_acp_services_isolation.py -q
pytest tests/test_acp2_v2_science_routes.py -q      # counts() 零副作用范式
pytest tests/test_acp2_chemistry_network.py -q      # 旧响应不回归

# 契约/清单（A-PR1/5/6/7/8/9）
pytest tests/test_acp3_chemistry_contract_corpus.py -q
pytest tests/test_acp2_science_installed_package.py -q   # ANTI #35：14 文件不得变动
pytest tests/test_acp2_m501_release_artifacts.py -q
pytest tests/test_acp_job_edit.py::test_coverage_audit_complete -q
pytest tests/test_ci_workflow_contract.py -q
python scripts/check_docs_links.py
```

**静态清单重生成**（A-PR7/8/9 必做）：

```bash
python -c "import json,sys;sys.path.insert(0,'src');from pathlib import Path;from acp.api import static_assets as sa;p=Path('docs/reference/next-change/acp2-contracts/experience/static-assets.manifest.json');c=json.loads(p.read_text());m=sa.build_manifest(Path('frontend'),release_id=c['release_id'],package_version=c['package_version']);p.write_text(sa.manifest_text(m))"
```
随后 `release-manifest.json` 的 `static_assets.digest` 必须由 `scripts/release/build_release_bom.py` 同步（手改不算）。

**本轮不纳入**（须单独排期、原样复跑、不得用 skip/垫片关闭）：真实 Controller + 真实 DSH 面板（§13.15 S3）、浏览器套件、真实 QC/LSF、真模型链、独立安装。

---

## 8. 里程碑映射与状态纪律

| 阶段 | PR | 状态 | 证据 |
|---|---|---|---|
| C0 化学契约 | A-PR1/2/3/4 | TODO | `NOT_VERIFIED`（待 B 用同一 fixture 返回稳定诊断后评审冻结） |
| C1 导入与预览 | A-PR5/7 | TODO | `NOT_VERIFIED` |
| C2 分层与 claim | A-PR6/8 | TODO | `NOT_VERIFIED` |
| C3 两级编译 | A-PR9 + AB-01 | TODO | `NOT_VERIFIED` |

纪律：`NOT_VERIFIED` 不得改写成 PASS；fixture 通过 ≠ 真实可执行；COMPLETED ≠ 科学 supported；单 PR 技术门通过只在 `reports/acp3_a0N_*.md` 记录该 PR 范围，**不回填 §10.7 阶段状态**（阶段状态需退出门全满足）。

---

## 9. 立即执行清单

```bash
# 0) 干净起点：未跟踪残留不得混入 PR
git switch main && git pull --ff-only
git status --porcelain     # .agents/  full_suite_out.txt  reports/next_ui_runtime_20261104.png  docs/agents-slim-v2 → 另行处理

# 1) A-PR0（今天）
git switch -c feat/acp3-a00-ci-dsh-plugin-gate
node frontend/dsh-plugin/scripts/build.mjs --check
node --test "frontend/dsh-plugin/test/*.test.mjs"
# 改 .github/workflows/ci.yml + tests/test_ci_workflow_contract.py
pytest tests/test_ci_workflow_contract.py -q

# 2) A-PR1（同期并行，建议独立 worktree）
git switch main && git switch -c feat/acp3-a01-chemical-ir
# 建 src/cccp/chemistry/{__init__,ir/*}.py + contracts/ + fixtures/
# 同步改 pyproject.toml 两处 + packaging/roles/cccp/pyproject.toml 的 package-data
pytest tests/test_cccp_chemistry_ir.py tests/test_acp3_chemistry_contract_corpus.py -q
pytest tests/test_cccp_isolation.py -q && python scripts/verify_cccp_isolation.py --no-acp
```

**建议并行方式**：A-PR0 与 A-PR1 无文件交集，两个 worktree 同时做；A-PR1 合并后立即开 A-PR2/A-PR3（同域不同文件）；前端 A-PR7 可在 A-PR5 合并后立刻起，不必等 A-PR6。

---

## 10. 待评审决策与风险

| 项 | 说明 / 建议 |
|---|---|
| 新契约树位置 | 建议 `src/cccp/chemistry/contracts/`（in-package，安装需要）+ `docs/.../acp3-contracts/chemistry/`（评审副本，字节一致）+ 新漂移测试。**不能**复用 `acp2-contracts/science/`（14 文件硬断言） |
| claim 持久化形态 | 方案 A：新表（GET 单 SELECT、可查询、CAS）；方案 B：复用 `ResearchResourceStore`（版本化 JSON CAS，零迁移）。倾向 A，需 B 评审 |
| `/api/v2/chemistry/**` vs `/api/v3` | 倾向 v2 路径 + body `schema: acp3.*.v1`；避免新前缀带来授权/豁免/文档清单改造 |
| 元素/电荷守恒搬到 src | 需要改 `tests/test_acp2_science_reaction_contract.py`（跨线文件）→ **B 评审签字**，断言不得放宽 |
| B 的目录快照冻结时间 | A-PR4 之前只需 fixture；真实对接需 B 的 `CapabilityCatalogSnapshot` 冻结（含 `snapshot_digest`） |
| 前端真实宿主 | §13.15 S3 `NOT_VERIFIED`；A-PR7/8/9 只能给"模块测试 + build --check + 静态清单"，真实 DSH 旅程另立任务 |
| AGENTS 计数过时 | 实测 631 个 `test_*.py`、88 个 module tests、`v1_routes` 106、`v2_research` 17、router 14；改动相关目录时顺便加注"本次未重计"，不整篇重算 |
| 本文未覆盖 | B 线 PR 拆分（B 自写）、C4-L 案例选择、真实 QC 授权、迁移后运行环境验收 |

**本文所有"拟/建议"路径均为提案；C0 双人评审确认后才算冻结。**


---

## 10. §13.16（V3.1 化学家原生 UI）对齐与任务重排（2026-11-05）

**权威**：[DSH/UI 计划 §13.16](../../docs/reference/next-change/ACP_Frontend_DSH_Pluginization_Plan_20261102.md) 持有导航、呈现、交互与文件级细节；本节只做**任务映射与排序**，不复制规格，也不改 A-PR0—A-PR9 编号（UI-01…UI-08 是 A-PR7/8/9 下的工作项）。前端计划 §12 已有同一映射的简表，此处补"当前状态 + 阻塞 + 验收归属"。

### 10.1 切片状态

| 切片 / 交付 | 父任务 | 关键文件 | 退出条件（摘要） | 状态 |
|---|---|---|---|---|
| A-PR1 IR + fixture | A-PR1 | `src/cccp/chemistry/{ir,contracts}` | 中性 IR、Unknown 不填 0/单重态 | **DONE** `d4ebd02e` |
| A-PR2 语义检查 | A-PR2 | `cccp/chemistry/semantic` | 23 码 ↔ 23 检查、开放体系守恒 | **DONE** `6fbcc898` |
| A-PR2 Foundation + RDKit Provider | A-PR2 | `cccp/chemistry/foundation` | 无工具链可导入、typed refusal、身份只借用 | **DONE** `310ff7fb`、`f8156bad` |
| A-PR3 Chemical Compiler | A-PR3 | `cccp/compiler/chemical` | 确定性 plan、5 个闭集 refusal | **DONE** `1a95f4b4` |
| A-PR4 唯一 lowering + CatalogPort | A-PR4 | `cccp/compiler/chemical/{lowering,capability_port}` | 四态不合并、缺口清单、复用 validate_recipe | **DONE** `1d455e7b` |
| A-PR5 预览 API | A-PR5 | `src/acp/api/{chemistry_preview,v2_chemistry}` | 零副作用、preview_only、两级返回 | **DONE** `b61f9cac` |
| A-PR6 网络/claim API | A-PR6 | `v2_chemistry_network`、`store/chemistry_claims` | 分层图、CAS、旧枚举零变更 | **DONE** `d4ebd02e` |
| A-PR7 诊断/预览面板基础 | A-PR7 | `modules/{chemistry-diagnostics,plan-preview}` | 诊断/预览/未就绪/refusal/gaps | **DONE** `65ce14be` |
| import → 权威 IR（§13.16.10 的 A 交付） | A-PR7 | `src/acp/api/chemistry_import.py` + `v2_chemistry` | IR bundle（digest/index map/bonds/unknown provenance），无键态可区分 | **DONE** `dfdefb5e`（XYZ 感知留后续 A 切片） |
| UI-03 极简网络 + Hover 2D + 固定 Inspector | A-PR8 | `modules/reaction-network`、`css/modules/reaction-network.css` | 名称主图/层折叠/缺失证据文案/360px Inspector/键盘等价 | **DONE** `8d444bc5`（像素与真实 depiction 未验） |
| UI-01 三导航 + Guide 判定 + returnContext | A-PR7+8 | `shell/{workspace-context,commands,recipes,topbar,layout-preferences,bootstrap}`、`research-navigation.js`、`next/index.html` | 旧路由兼容、三导航、Guide 判定、跨项目清理、返回恢复 | **DONE** `03f53286`（像素与真实 DSH 未验；顺带把 module 套件的 30s 超时改为 240s） |
| UI-02 tokens/字体/断点/深浅主题 | A-PR7+8 | `css/shell/{shell,next-layout}.css`、`adapters/dsh/theme.js`、模块 CSS | `--next-*` 别名到现有变量、容器断点、200% 缩放 | **DONE** `2be800b5`（69 角色、无字面量、四档断点、列几何翻转为 Viewer 左/科学右；生成物与清单待 chore） |
| UI-04 单 Viewer 验证台 | A-PR8 | `recipes.js`、`modules/{molecule-viewer,results-workspace,exec-detail}`、`shell/global-regions.js` | 一份 Viewer、取消重复常驻任务列表、返回网络上下文 | **DONE** `189054a0`：`ACPViewerSlot` 单所有权（detach-before-attach 有事件断言）、两维状态分离、迷你网络 cache-only、侧栏单一策略；1304/0。像素/真实 DSH 与列几何未决见 §10.6 |
| UI-05a Guide / Canvas 外壳 | A-PR7 | `modules/{research-guide,research-canvas}` | 引导、本地草稿、真实导入替代、未就绪原因 | **DONE** `64210fad`（保存进网络按 C0 恒 disabled；像素未验） |
| UI-05b 导入→IR → 语义确认 → 保存进网络 | A-PR7 | import→IR 接入、canvas 薄 adapter、两面板 | 权威 IR→语义确认→canonical refs/revision | **部分 DONE** `800c440a`：导入→IR→诊断/预览已通；**保存进网络**仍 BLOCKED（`ChemicalDocument`/对象保存协议未冻结） |
| UI-06a 问题驱动配置抽屉 | A-PR9 | `config-workspace`、`task-wizard`、两面板 | 唯一配置抽屉、问题横幅、provenance、只读预览 | **DONE** `aadf88a6`：六区域各有权威、10 态 reducer、provenance 优先级、提交按“执行预检未接入”恒 disabled |
| UI-06b 执行预检/提交接入 | A-PR9 + AB-01 | 执行 preflight 客户端（路径待接口定稿） | 科学/执行分离、过期拒绝、同意图对账 | BLOCKED：B/Services 实际 preflight |
| UI-07 Linux/文件/任务运维 | 后续 | `files-workspace`、`host-env` DSH adapter | 真终端或明确不可用 | DEFERRED（平台） |

### 10.2 排序与并行（相对 §9 的一句话修正）

- 关键路径：**import→IR / UI-03（并行收尾）→ UI-01 → UI-04 → UI-05b → UI-06a**；UI-02、UI-05a 可在不争用 Shell 文件时并行；UI-06b 等 B 的 preflight；UI-07 后置。
- 与前端计划 §12 的细微差异（记录理由）：§12 建议 UI-01→UI-03→UI-04，我实际把 **UI-03 的渲染层**与 import→IR 提前并行，因为二者模块内自洽、不依赖 shell 导航；但 UI-03 里"点击只 setFocus、不跳页 / 返回恢复上下文"这半条**必须**等 UI-01 的 `returnContext`，本轮只交付渲染、hover、Inspector 结构，导航语义保持现有兼容开关。
- 共享文件串行纪律（照 §13.16.11）：`shell/{workspace-context,commands,recipes,topbar,layout-preferences,bootstrap}.js` + `research-navigation.js` 单一写者串行；`i18n.js`、`next/index.html`、registry、DSH 生成资源与 `static-assets.manifest.json` 由集成提交一次性生成，各片不手改哈希。

### 10.3 验收归属（UJ-01…UJ-14 → 切片）

| 旅程 | 归属切片 | 本机可验 |
|---|---|---|
| UJ-01 无项目→Guide、草稿保留、无伪项目 | UI-01/05a | 单元；浏览器 NOT_VERIFIED（无 Chromium） |
| UJ-02 真实项目默认 Network、旧深链仍开任务 | UI-01/04 | 单元 |
| UJ-03 Hover/键盘 2D 或明确缺省、无自动 prepare | UI-03 | 单元 + 请求断言；像素 NOT_VERIFIED |
| UJ-04 同 Species 多结构保留、无 Conformer 不造、TS/lineage 分明 | UI-03 | 单元 + fixture 负例 |
| UJ-05 对象→task/attempt→帧→返回恢复 zoom/pan/filter | UI-04 | 未开始 |
| UJ-06 共享 Viewer 不重复创建、无旧回包覆盖 | UI-01/04 | 未开始 |
| UJ-07 parse 无 IR 显示未就绪、422/refusal/gap 保真 | UI-05b/06a | **已可验并有测试**（诊断/预览面板 + 未就绪分支） |
| UJ-08 未知电荷可存假设、方法改动旧预览 stale、预算不伪造 | UI-05/06 | 部分（stale 已实现；保存面未开始） |
| UJ-09 科学预览不产生 job/draft/prepare、accepted/unknown 分开 | UI-06b/AB | 前半已由 API 测试证明；提交未接 |
| UJ-10 修改结构生成新版本/派生、CAS 冲突保留 dirty | UI-05b/04 | 未开始 |
| UJ-11 PAUSED/WAITING_REVIEW/FAILED 与 refuted 分开、UI 不抢判 | UI-03/04 | 部分（claim 与执行状态已分列） |
| UJ-12 多尺寸/主题/200% 缩放/键盘可操作 | UI-02/08 | 未开始；**需真实浏览器** |
| UJ-13 P01—P24 每项都有入口、不删功能 | UI-08 | 未开始 |
| UJ-14 终端来源可识别、无权限明确不可用 | UI-07 | 未开始 |

### 10.4 状态纪律

- 本次新增 UI 与 import→IR 一律初始 **NOT_VERIFIED**；模块测试通过只证明模块层，不关闭 UJ-12（多尺寸/主题）、UJ-13（P01—P24 对等）或任何真实 DSH/QC 门。
- 本机无 Chromium/Playwright：**像素级与真实宿主旅程一律 NOT_VERIFIED**，不用截图占位、不把 fixture 当实算。
- §7 的里程碑状态表是 11-04 时点；**已实现单元以上表（§10.1）为准**，阶段退出门仍按 §10.6 判。


### 10.6 并发写入者与未决集成项（2026-11-05 14:3x）

**并发写入者**：`frontend/dsh-plugin/**` 在本轮被另一个非 A 线任务修改（新增
`src/launcher.js`、`cordis.patch.yml` 与 `client/client.js` 的 Windows launcher
宿主端点，伴随 `packaging/windows/src/Json.cs`）。因此 UI-04 的提交被暂缓，
避免把在飞代码与生成物、静态清单一起落盘。处理顺序：等该写入者静默 → 重新
`build.mjs` → 重新生成 static-assets 与 release-manifest → 一次性提交 UI-04。

**UI-04 遗留的三项集成决定（未静默接受）**：

| 项 | 现状 | 需要谁 |
|---|---|---|
| 列几何与 §13.16.7 不一致 | 规格是"Viewer 左 / 科学结论右"，但既有三个测试（`acp2_layout_preferences`、`acp2_shell_a11y`、`acp2_shell_bootstrap`）钉的是 `execution.main = results-workspace`、`side = molecule-viewer`，宽度由 shell CSS 持有 | 需一次 UI-02 + 测试改动的小切片；UI-04 保持既有契约绿 |
| `results-workspace.css` 未 `<link>` | 新样式表未被 `next/index.html` 引用 → DSH 构建不打包，rail 暂用已链接的 `.acp-result-*`/`.acp-ev-*` | 集成提交时加 link + 重建 + 重生成清单 |
| 迷你网络缓存生产者缺失 | `reaction-network` 不发布其缓存图（本轮对 UI-04 只读）→ 迷你网络只能显示"尚未缓存该项目网络"的诚实状态 | 需网络模块 owner 发布 `peek({projectId, focus})` 缓存接缝；未接前不伪造图 |

### 10.7 外部（非 A 线）并发落地记录

同工作树内完成的 Windows launcher 功能已由本会话按用户确认分成两个 commit
落盘，**不属于 A-PR0—9**，评审与验收按其自身范围进行：

- `67dd7423` feat(launcher)：DSH 宿主 `<apiPrefix>/launcher` 端点（可执行文件只
  由环境变量名提供，浏览器不传命令/路径/参数）+ `packaging/windows/` 的 C#
  launcher 与桌面应用源码。
- `d1203969` docs(launcher)：launcher 现行说明与验收探针。

该功能在本机的证据是 `node --test frontend/dsh-plugin/test/*.test.mjs` 130/130
与 `pytest tests/test_acp2_windows_{launcher,app}.py`；C# 侧未构建、未运行，
故"桌面应用能拉起 ACP 服务"仍为 NOT_VERIFIED。

### 10.8 待办的 chore 提交（外部 launcher 停工后）

`frontend/dsh-plugin/{client,src,test}`、`packaging/windows/**`、
`tests/test_acp2_windows_launcher.py` 在 UI-02 期间仍被外部 launcher 功能改动，
而 static-assets 清单会扫描这些路径。因此 UI-02 的源码/CSS/测试已单独提交
（`2be800b5`），**生成物 `frontend/dsh-plugin/assets/**` 与两份
`experience/*.json` 清单推迟**：等该功能停工后一次性
`build.mjs` → 重生成 static-assets → 同步 release-manifest → 跑
`build --check` 与 M501 两个清单用例，作为单独 chore 提交。

中间状态下 `build.mjs --check` 会显示漂移，这是**已知且已登记**的，不是回归。


**§10.8 更新（2026-11-05 16:4x）**：外部 launcher 停工后已执行一次性重建，作为
`cfb2f9ce` 落地——`build.mjs` 39 files / digest `eab9d48045ec23e1`、`--check`
干净；static-assets 重生成 267 files / 17887777 bytes / digest `c22069f7…`，
release-manifest 同步；M501 三个清单用例 + frontend integration + chemistry UI
守护 19 passed / 1 skipped。中间态的 `build --check` 漂移已消除。

### 10.9 待修：module 套件用例数不确定（本轮发现）

**已定位并修复（2026-11-05 晚，二次修正）**：真因既不是文件系统枚举，也不是
并发写，而是 `wizard_submit_payload.test.js::register()` 在没有可 `import acp`
的解释器时**提前 return**，导致 5 个用例根本没有注册——这正是 1361 与 1366
的差值（带 `PYTHONPATH=src` 时多 5 个）。修复：模块加载时探测一次存入
`CATALOG_PROBE`，5 个用例无条件注册；可用时断言真实 catalog，不可用时断言
文档化的 `NOT_VERIFIED` 状态、不伪造 catalog、并打印一行 SKIP 诊断。
`acp2_manual.test.js` 的同类依赖（ANTI #20 的 retired-id 交叉检查）一并改为
探测值分支。修复后两种环境均为 **1366 / 0 failed**，`ACP_PYTHON` 指向缺失或
有效解释器均为 5/0。
**教训**：条件注册会让"用例数"失去证据价值——用例可以走 NOT_VERIFIED 分支，
但不得因为环境而不存在。
