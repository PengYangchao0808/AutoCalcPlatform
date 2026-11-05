# compiler/ — Chemical Compiler: Chemical IR → ResearchPlan (ACP3 C0/C3, 2026-11)

## ACP3 双人协作（2026-11-04）

读[架构总纲 §10](../../../docs/reference/next-change/ACP_3.0_Architecture_20261031.md)。本包是 A 线主写的**化学编译器**：把 `cccp.chemistry` 的研究对象（Chemical IR）编译成 `ResearchPlan`，回答"这个研究问题需要哪些步骤、哪些证据、哪些能力"。它**不**决定用哪个软件/Provider，**不**产出 WorkflowRecipe，也**不**生成任何可执行输入——那是 B 线的 Workflow Compiler 与本包后续的 lowering 适配（见下文 `## LOWERING`）。

本节是开发目标边界，不声明新增能力已交付；现行依赖/执行/安全护栏继续约束实现。

## OVERVIEW
`ResearchPlan` 是"所需研究步骤"的冻结表达：计划局部 `step_id`、能力需求（advisory 提示，不是绑定）、科学约束、输入/输出角色、依赖与质量门、所需证据类型、停止规则、诊断。四条不变量：

1. **不发明能力**：`capability_requirement.preferred_capability_ids` 只是提示，且每条都必须存在于 `cccp.calculation.capabilities` 的 `BUILTIN_CAPABILITY_IDS ∪ DOMAIN_CAPABILITY_IDS`；空元组表示"今天的目录里没有对应能力"，留待 capability catalog port 解析。
2. **确定性**：相同 IR + 相同 rulepack → 逐字节相同的计划；`plan_id` 是计划正文（不含自身）的 `v2:` 指纹，解码时重算校验。
3. **显式拒绝优于降级计划**：`CompilationRefused` 携带闭集 `REFUSAL_CODES`，绝不返回"看起来能跑"的残缺计划。
4. **无执行语义**：计划里没有软件名、原生关键词、TaskKind、队列/账号/路径/脚本字段。

`src/cccp/**` 不得 import `acp`/`acp_services`；本包不依赖 `cccp.chemistry.semantic`（两者可独立演进而互不 import）。

## STRUCTURE
```
compiler/
├── __init__.py          # re-export shell only
└── chemical/
    ├── plan.py          # ResearchPlan / PlanStep / ScientificConstraints（frozen）+ plan body 与 plan_id
    ├── rulepack.py      # 版本化规则包（rule_id/version + 冻结规则表）
    ├── rules.py         # 规则表：(question_type, evidence_type) → 步骤模板；`requires_evidence` 决定拓扑顺序
    ├── compiler.py      # `compile_research_plan(ir, *, rulepack, compiler_version)`
    ├── refusal.py       # `CompilationRefused` + 闭集 `REFUSAL_CODES`
    ├── diagnostics.py   # 计划级诊断（warning：未知电子态、欠声明等）
    ├── codec.py         # 规范 JSON ↔ dataclass（闭形状 + plan_id 重算）
    └── contracts/research-plan.schema.json
```

**Contract corpus**：`contracts/research-plan.schema.json` 与 `docs/reference/next-change/acp3-contracts/research-plan/` 字节一致；漂移守护 `tests/test_acp3_research_plan_corpus.py`（目录集合比较，增删文件必须同 commit 更新两侧）。

**Packaging**：`"cccp.compiler.chemical" = ["contracts/*.json"]` 登记在根 `pyproject.toml` 与 `packaging/roles/cccp/pyproject.toml`；未登记时源码树看起来正常，但安装后的 wheel 会缺 schema。

## WHERE TO LOOK
| Concern | Location |
|---|---|
| 计划结构与身份 | `chemical/plan.py`（`ResearchPlan`、`PlanStep`、`plan_id` = `identity_fingerprint` of body） |
| 规则表 / 版本化 | `chemical/rulepack.py` + `chemical/rules.py`（10 条规则：6 通用 + 4 问题专属） |
| 编译入口 | `chemical/compiler.py::compile_research_plan` |
| 拒绝语义 | `chemical/refusal.py`（5 个闭集码：`unsupported_question_type` / `missing_required_evidence` / `competition_unresolved` / `unknown_electronic_state` / `no_rule_for_evidence`） |
| 未知电子态 | 需要声明态的证据（`energy_difference` / `thermochemistry`）→ 拒绝；其余 → 计划照常生成，但 `electronic_state=None` + `unknown_state_reason=<闭集码>` + 相关步骤 `diagnostic_only=True` |
| JSON ↔ dataclass | `chemical/codec.py`；解码即校验 `plan_id` |
| 指纹 | `cccp.analysis.identity.identity_fingerprint`（`v2:`+sha256[:32]）——禁止自造 hash |

## CONVENTIONS
- **Plan-local ids**：`step_id` 形如 `sp_1…sp_N`，连续且稳定；`depends_on` 只允许引用已声明的更早步骤
- **Advisory ≠ binding**：`preferred_capability_ids` 不得被当作已解析的 Provider；真正的能力解析属 lowering/Workflow Compiler
- **No execution fields**：递归键扫描禁止 `FORBIDDEN_PLATFORM_FIELDS` 与执行字段（script/argv/scheduler 类）
- **No software names**：序列化结果不得出现 `orca|xtb|crest|gaussian`（大小写不敏感）
- **Refusal, not exception soup**：调用方拿 `CompilationRefused` 而不是泛化异常

## ANTI-PATTERNS
- **把 ResearchPlan 当 WorkflowRecipe**：计划只说需要什么，不说怎么跑；lowering 是独立适配器
- **静默丢弃无法表达的证据类型**：必须 `no_rule_for_evidence` 拒绝
- **在计划里写能力已解析/已锁定**：Provider 锁定属 B 线的 `CompiledSciencePlan`
- **用 dict 顺序或 `frozenset` 迭代顺序决定输出**：破坏逐字节确定性（已有跨 `PYTHONHASHSEED` 测试）
- **从 `ReactionIR` 直接编译**：`ReactionIR` 没有 question/hypotheses/所需证据，硬编译等于替用户发明研究问题（故 `compile_from_reaction` 故意不存在）

## GUARD TESTS
`tests/test_acp3_research_plan_compiler.py`（48 项：确定性、plan_id 语义、拒绝路径、无平台/软件泄漏、未知态不落成 0/1）· `tests/test_acp3_research_plan_corpus.py`（14 项：语料字节一致 + schema/枚举与 dataclass 一致）· `tests/test_cccp_isolation.py`（`cccp` 不 import `acp`）· `tests/test_acp2_science_recipe.py`（证明未触碰 recipe 层）。

**NOT_VERIFIED**：安装后的 `cccp` wheel 是否随包携带 `research-plan.schema.json` 未做真实 namelist 校验（仅 package-data 声明受测试守护，见 `tests/test_packaging_assets.py`）。真实科学执行、Provider 锁定与 lowering 一律未验证。

## LOWERING

`chemical/lowering.py` 是 ACP3 A 线**唯一**的 `ResearchPlan → WorkflowRecipe` 适配器（A-PR4）；`chemical/capability_port.py` 是它唯一的能力目录端口。二者只消费 B 线**公开**契约（`cccp.calculation.recipes.{contracts,validation}` 的公开名），不重定义类型、不做第二个 recipe compiler。设计目标，不声明真实执行或 scientific supported 已交付。

### 语义边界
- **入口**：`lower_plan(plan, *, catalog) -> LoweredRecipe{recipe, validation, catalog_snapshot_digest, plan_id, step_map, diagnostics}`。`recipe` 返回前必经 `cccp.calculation.recipes.validation.validate_recipe`；校验失败是 `recipe_validation_failed` 拒绝，绝不返回"看起来能跑"的配方。
- **不发明**：每个 recipe step 只带 `capability_ref`，且必须由端口报告为可用；端口不认识的 id 一律拒绝。计划 step 的 `preferred_capability_ids` 按声明顺序解析，第一条四态全真的胜出。
- **四态独立**：`installed` / `enabled` / `runtime_available` / `scientifically_supported` 永不互相推导；仅 installed 的能力不可选。`CapabilityView.selectable` 是四者的合取，`blocking_state()` 给出第一个阻塞态（`not_installed` / `not_enabled` / `runtime_unavailable` / `scientifically_unsupported`）。
- **映射规则**：一个计划 step → 一个 recipe step（`step_id` 沿用 `sp_N`，`step_map` 为恒等映射但仍是权威追溯表）；`required = not diagnostic_only`；`consumes`/`produces` 由 `input_roles`/`output_roles` 生成，selector 一律用最不臆断的 `whole_product`；`depends_on` → `Edge` 且保持声明顺序；`limits` 按计划规模精确封顶（`max_steps`/`max_edges`/`max_alternatives=0`）。
- **质量门**：仅当门已在 `GATE_VALIDATOR_IDS` 中映射到真实 `check.` validator id 才生成 `ValidatorRef`（版本取 `analysis.research.validators.VALIDATOR_VERSION`）；其余门**丢弃并记诊断** `quality_gate_dropped`，不编造 validator id。lowering 诊断是独立闭集（`LOWERING_DIAGNOSTIC_CODES`），不改 A-PR3 的 `DIAGNOSTIC_CODES`。
- **平台元数据不落进配方（V3.1）**：快照级元数据是平台侧事实——`snapshot_digest` + `retrieved_at` / `source`（`fixture`|`controller`）/ `freshness`（`fresh`|`stale`|`unknown`），由 `CapabilitySnapshotMetadata` 承载；`Recipe` 保持 100% 科学内容，任一层都**不得**出现 `retrieved_at`/`source`/`freshness`/`snapshot_digest`。内容摘要只覆盖 `schema_version + capabilities`，重新拉取同一目录摘要不变。
- **§10.4 追溯**：`LoweredRecipe` 记录 `plan_id` + `catalog_snapshot_digest`；`recipe.science_identity` 是"配方正文 + 这两项"的 `identity_fingerprint`。同计划 + 同快照 → 逐字节相同配方。
- **只消费 B 线公开契约**：只用 `cccp.calculation.recipes.{contracts,validation}` 的公开名（`Recipe`/`Step`/`Edge`/`OutputRef`/`Selector`/`Limits`/`ValidatorRef`/`Applicability`/`validate_recipe`/`existing_task_kinds`）；禁止 import `cccp.calculation.*` 的私有下划线符号，禁止 import `recipes.compile`（真实 `compile_recipe` + MethodSpec 绑定属 AB-01，不属本 PR）。
- **快照**：`FixtureCapabilityCatalog` 严格闭形状加载，声明 `snapshot_digest` 必须等于用 `identity_fingerprint` 重算的摘要（数组顺序不计入身份），否则 `CatalogDigestMismatchError`；能力 id 必须是 `cccp.calculation.capabilities` 已注册 id，`task_kind` 必须在 15 项清单内。

### 拒绝码（闭集 `LOWERING_REFUSAL_CODES`）
| 码 | 触发 |
|---|---|
| `no_capability_for_step` | 计划 step 无任何 hint；hint 不在目录；或候选仅 not_installed / scientifically_unsupported |
| `capability_not_enabled` | 唯一候选 installed 但未 enabled |
| `capability_runtime_unavailable` | 唯一候选 enabled 但 runtime 不可用 |
| `recipe_validation_failed` | 生成的配方未通过 `validate_recipe`（cycle/dangling/diagnostic 依赖/未知能力/超限等） |
| `catalog_digest_mismatch` | 端口快照自身校验失败 |

拒绝对象携带 `where=plan.steps[sp_N]`、`context{step_ids, gap_count, capability_requirement, preferred_capability_ids}`，并返回**缺口清单** `gaps[]`：每个不满足的计划 step 一条（`step_id` / `capability_requirement` / `preferred_capability_ids` / 该条 `code` / `blocked_capability_ids` / `blocked_reasons`），拒绝码取第一条 gap 的码——不是单个字符串。

### WHERE TO LOOK
| Concern | Location |
|---|---|
| 端口协议 / 快照加载 / 四态 / 快照元数据 | `chemical/capability_port.py`（`CapabilityCatalogPort` / `FixtureCapabilityCatalog` / `CapabilityView` / `CapabilitySnapshotMetadata` / `compute_snapshot_digest`） |
| 降级入口 / 映射 / 拒绝 / 缺口清单 | `chemical/lowering.py`（`lower_plan`、`LoweredRecipe`、`LoweringRefused`、`CapabilityGap`、`GATE_VALIDATOR_IDS`） |
| 能力目录快照 fixture | `tests/fixtures/acp3/catalog/capability_catalog_snapshot.fixture.json` |
| 期望配方与拒绝语料 | `tests/fixtures/acp3/lowering/`（`_build_fixtures.py` 只读完整性检查） |

### ANTI-PATTERNS
- **在 lowering 里写 `task_kind` 或另起一个 recipe compiler**：task 绑定与 Provider 属 B 线；此层只输出 `capability_ref` + 经 B 线校验的 DAG。
- **为了让计划跑起来而降级/软化需求**：无法解析即拒绝，绝不丢步骤、改 `required` 或补默认参数（快照不声明参数 schema，故 step `parameters=None`）。
- **把 `preferred_capability_ids` 当已绑定**：它只是候选；解析结果由端口四态决定。
- **编造 validator id 或复用不相关 validator**：未映射的门必须丢弃并记诊断。
- **手工改快照 JSON 绕过 digest**：装载即重算校验。
- **把平台元数据（检索时间/来源/freshness/调度/价格/资源）写进配方，或新增 SCHEDULER/定价/资源模型模块**：资源与预算预览是平台投影（A-PR9 展示，不在此计算），A 线只做科学编译；ANTI-COMPILER-01 守护序列化配方不含 `job|queue|account|price|status|ssh|host_path|argv|executable|retrieved_at|freshness|snapshot|source`。

### GUARD TESTS
`tests/test_acp3_recipe_lowering.py`（59 项：两类问题类型可降级且 `validate_recipe` 干净、跨两次运行/两次解码/不同 `PYTHONHASHSEED` 逐字节一致、与提交语料一致、无发明 task_kind/capability、四态各自负例（installed-only / not-enabled / runtime-unavailable / scientifically-unsupported）、空目录/无能力/摘要篡改/校验失败四类拒绝 + 缺口清单、**ANTI-COMPILER-01** 全深度大小写不敏感扫描与软件名不泄漏、快照元数据与摘要语义、`step_map` 全覆盖）· `tests/fixtures/acp3/lowering/_build_fixtures.py`（语料字节一致 + 每个负例拒绝记录）· `tests/test_cccp_isolation.py` + `scripts/check_grep_gates.py --suite architecture-remediation`。

**NOT_VERIFIED**：本层只证明"计划 → 经校验的配方 DAG"这一契约步骤；快照 `freshness` 仅作平台元数据，未据此做任何选择或拒绝。真实 Provider 执行、scientific supported 判定、参数默认值、非 `builtin_registry()` 注册的能力（`nmr.shielding` / `nmr.compare` / `thermochemistry.ensemble` 等在默认校验 registry 中未注册，带此类 `capability_ref` 的配方会走 `recipe_validation_failed`）均未验证；安装后 wheel 是否携带新增 fixture/语料亦未做 namelist 校验。
