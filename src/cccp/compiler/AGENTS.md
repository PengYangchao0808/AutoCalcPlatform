# compiler/ — Chemical Compiler: Chemical IR → ResearchPlan (ACP3 C0/C3, 2026-11)

## ACP3 双人协作（2026-11-04）

读[架构总纲 §10](../../../docs/reference/next-change/ACP_3.0_Architecture_20261031.md)。本包是 A 线主写的**化学编译器**：把 `cccp.chemistry` 的研究对象（Chemical IR）编译成 `ResearchPlan`，回答"这个研究问题需要哪些步骤、哪些证据、哪些能力"。它**不**决定用哪个软件/Provider，**不**产出 WorkflowRecipe，也**不**生成任何可执行输入——那是 B 线的 Workflow Compiler 与本包后续的 lowering 适配（尚不存在）。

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
