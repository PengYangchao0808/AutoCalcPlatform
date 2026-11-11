# chemistry/ — Chemical IR "Research Object" Layer (ACP3 C0, 2026-11)

## ACP3 双人协作（2026-11-04）

读[架构总纲 §10](../../../docs/reference/next-change/ACP_3.0_Architecture_20261031.md)。本包是 A 线主写的 Chemical IR 研究对象层，B 线只读消费；这里只放纯语义与 frozen 契约，不放执行路径、不持有 DB、不接平台字段。`semantic/`（语义检查）与 `foundation/`（结构感知接缝 + 默认 RDKit provider）已落地；Chemical Compiler 与唯一的 `ResearchPlan→WorkflowRecipe` lowering 落在**独立包** `src/cccp/compiler/chemical/`（见 `compiler/AGENTS.md`），本包只管 IR、语义检查与结构感知，不代替 `calculation/` 与 `analysis/research/`。

本节是开发目标边界，不声明新增能力已交付；现行依赖/执行/安全护栏继续约束实现。

CN-02 DRAFT：`network.py` 定义纯科学的结构归属、步骤与证据引用；复用既有 ReactionIR、ComparisonConditions、Unknown 和 claim 状态，禁止加入平台 task/attempt、项目或显示代理。`contracts/network-science.candidate.schema.json` 由 `scripts/generate_network_candidate_contracts.py` 生成并同步文档，已纳入独立安装语料。候选只保留声明及证据引用，不建立物种等价或验真，不开放执行路径；跨线接口待双评。


## OVERVIEW
The Chemical IR family: an import-time **research object** layer, not an execution layer. Four rules define it: a value the importer could not derive stays **explicitly unknown** (never `null`, never `0` charge, never a singlet multiplicity); an `atom_uid` is a **stable opaque import-time id** and never a software atom index; a reaction keeps its **open system** open (external participants are not reactants); and research IR **reuses** the ACP2 science question contracts instead of redeclaring them.

`src/cccp/**` must never import `acp`/`acp_services` (guard `tests/test_cccp_isolation.py`), and no IR payload may carry platform fields (`job` / `queue` / `account` / `price` / `status`).

## STRUCTURE
```
chemistry/
├── __init__.py      # pure re-export of the frozen IR types + `ir` submodule (no implementation, no side effects)
├── ir/
│   ├── unknown.py    # `Unknown` sentinel + closed `UNKNOWN_REASONS`; serialises as {"unknown_reason": "<code>"} — never `null`/`0`/单重态; `read_value()` raises `UnknownStateError` instead of coercing
│   ├── molecular.py  # MolecularIR / AtomIR / BondIR / SourceRef / IndexMapEntry / StereoSpec; `atom_uid` is a stable import-time id and NEVER a software atom index (index map preserved separately in `SourceRef.index_map`)
│   ├── reaction.py   # ReactionIR / Participant / ExternalParticipant / AtomMappingEntry / BondChange; open systems via `external_participants`; bond changes reference mapped uids so "missing mapping" is a real check, not a silent pass
│   ├── research.py   # ResearchIR; imports `Question`/`ComparisonConditions`/`ElectronicStateRef` from `cccp.analysis.research.question` (no second definition); adds `Hypothesis`/`StoppingRule` (new types)
│   ├── codec.py      # canonical JSON↔dataclass; reuses `reject_unknown_keys`/`reject_forbidden_keys`/`read_schema_version`/`canonical_json` from `cccp.analysis.research._common`
│   └── __init__.py   # pure re-export
├── semantic/        # 语义检查层（A-PR2）：把「输入作为研究对象是否自洽」变成统一诊断流
│   ├── diagnostics.py  # `DiagnosticSeverity`(info|warning|error)、闭集 `DIAGNOSTIC_CODES`、frozen `Diagnostic`/`DiagnosticReport` + `combine_reports`（severity desc → code → object_uid → field_path，按 (code,object_uid,field_path) 去重）
│   ├── elements.py     # 唯一周期表来源 `cccp.utils.constants.ATOMIC_NUMBER`；电子数 / 奇偶判定 / 同位素合法性
│   ├── conservation.py # `charge_ledger` / `reaction_ledger` / `element_deltas` / `missing_species_refs`；整数台账，开放体系按 `ExternalParticipant.side` 折叠（`neither` 进 spectators，不参与平衡）
│   ├── checks.py       # `validate_molecular` / `validate_reaction` / `validate_research` / `validate_all`
│   └── registry.py     # 声明式 `SEMANTIC_CHECKS`；import 期强制「诊断码 ↔ 检查」一一对应（无孤儿码、无重复）
├── foundation/      # 结构感知接缝（A-PR2/A3）：port + 中性 DTO + 默认 RDKit provider
│   ├── port.py        # `ChemistryFoundationPort`（runtime_checkable，6 成员；`map_atoms` 默认返回 typed unsupported）
│   ├── types.py       # ParsedStructure / NormalizedStructure / FoundationBond / StructureValidation / FoundationIssue / StructureComparison / AtomMapping（frozen、JSON-encodable；无 uid、无坐标、无画布字段）
│   ├── errors.py      # `FoundationUnavailable`(provider_not_configured|backend_not_importable) / `FoundationUnsupported`（闭集 reason，不点名任何库）
│   └── rdkit_provider.py # 唯一命名第三方工具链的模块；所有 import 都在方法内 → 无工具链时 import 照常、调用时 typed refusal
└── contracts/       # contract corpus: molecular-ir / reaction-ir / research-ir / diagnostics / foundation `*.schema.json` + `unknown-states.md`
```

**Severity 与错误分布**：`error` = 对象内部不可能/按其字面不可执行（台账不平、uid 重复或悬空、映射到不存在的原子）；`warning` = 可能成立但不可检视（显式 `Unknown`、缺 species IR、类型本身可表达的欠声明）。**`Unknown` 永远只产生 warning，不产生任何 parity/平衡断言**——这是本层最重要的不变量（每个数值断言都先经 `_known()`）。

**Contract corpus**: `contracts/{molecular-ir,reaction-ir,research-ir,diagnostics,foundation}.schema.json` + `contracts/unknown-states.md`, byte-identical copy at `docs/reference/next-change/acp3-contracts/chemistry/`; drift guard `tests/test_acp3_chemistry_contract_corpus.py` (its `EXPECTED_FILES` enumerates the names explicitly — add a file to both trees **and** to that list in one commit). That guard is independent of the frozen `acp2-contracts/science` guard — **never add chemistry files to `acp2-contracts/`**.

**Packaging**: `"cccp.chemistry" = ["contracts/*.json", "contracts/*.md"]` in the root `pyproject.toml` **and** `packaging/roles/cccp/pyproject.toml` package-data. Without it the installed wheel loses the corpus (the source tree still looks fine — this is the failure mode to check on a wheel audit).

**Fixtures**: `tests/fixtures/acp3/chemistry/{positive,negative}` — 4 positive / 8 negative. The **codec** negatives (stale revision, unknown multiplicity filled as singlet, charge imbalance, missing atom mapping, unknown field) are rejected on decode; the **semantic** negatives (`unknown-charge`, `unmapped-atom`, `underdeclared-research`) decode *on purpose* and are rejected by the check layer instead. `_build_fixtures.py` is a read-only integrity helper (round-trips the positive set, asserts the codec negatives fail).

## WHERE TO LOOK
| Concern | Location |
|---|---|
| Unknown states (single sentinel + closed reasons) | `ir/unknown.py` (`Unknown`, `UNKNOWN_REASONS`, `UnknownStateError`, `read_value`, `is_unknown`) + `contracts/unknown-states.md` |
| Molecule IR and the atom-id contract | `ir/molecular.py` (`MolecularIR`, `AtomIR`, `BondIR`, `SourceRef`, `IndexMapEntry`, `StereoSpec`) |
| Reaction IR, open systems, mapping checks | `ir/reaction.py` (`ReactionIR`, `Participant`, `ExternalParticipant`, `AtomMappingEntry`, `BondChange`) |
| Research IR (question/hypotheses/stopping rules) | `ir/research.py` — reuses `cccp.analysis.research.question`; adds `Hypothesis`/`StoppingRule` |
| JSON ↔ dataclass | `ir/codec.py` (`molecular_ir_*` / `reaction_ir_*` / `research_ir_*` `to/from_json`, `*_KEYS`) |
| Semantic findings (one diagnostic vocabulary) | `semantic/diagnostics.py` (closed `DIAGNOSTIC_CODES`, `DiagnosticReport`) + `semantic/checks.py`; wire contract `contracts/diagnostics.schema.json` (`acp3.chemistry.diagnostics.v1`) |
| Element / charge ledger incl. open systems | `semantic/conservation.py`（权威实现；`tests/test_acp2_science_reaction_contract.py` 仍自带同名测试内实现，合并属 C0 评审后续，**不要**在测试侧再扩写新规则） |
| "code ↔ check" registry | `semantic/registry.py::SEMANTIC_CHECKS` — import 期即校验，新增诊断码必须同时登记检查 |
| 结构感知接缝 / 默认 provider | `foundation/port.py`（`ChemistryFoundationPort`）+ `foundation/rdkit_provider.py`（`RDKitFoundation`；唯一命名工具链的模块） |
| 无 provider 时的降级 | `semantic/checks.py` 的 `foundation=` 关键字；每个研究对象**一条** `chem.ir.perception_unavailable` warning（`detail.foundation_reason` 为闭集），且**不做**任何价态/芳香性断言；有 provider 且拒绝时为 `chem.ir.perception_conflict` |
| 身份复用 | `foundation.identify_molecule` → `cccp.analysis.structure.identity.compute_molecule_identity`（只回既有 `mol_identity_v1` 结果，禁止第二 scheme） |
| Contract drift / corpus copy | `tests/test_acp3_chemistry_contract_corpus.py`; docs copy `docs/reference/next-change/acp3-contracts/chemistry/` |
| Wheel corpus presence | root `pyproject.toml` + `packaging/roles/cccp/pyproject.toml` `[tool.setuptools.package-data]` |

## CONVENTIONS
- **One unknown convention**: an unknown is an explicit object `{"unknown_reason": "<closed code>"}`; add a reason by editing `UNKNOWN_REASONS` **and** `unknown-states.md` **and** the schemas in the same commit
- **Opaque identifiers**: `atom_uid` never encodes an index or a position; the source index lives in `SourceRef.index_map`, preserved and never recomputed
- **No second scientific definition**: `ComparisonConditions` / `ElectronicStateRef` / `Question` have exactly one definition (`cccp.analysis.research.question`) — import it, never fork it
- **Closed payload shapes**: decode through `reject_unknown_keys` / `reject_forbidden_keys`; unknown keys and platform/model fields are rejections, not tolerated extras
- **Frozen contracts**: IR dataclasses are `@dataclass(frozen=True)`; extend additively, bump the schema version explicitly
- **Severity vocabulary is NOT `LimitationSeverity`**: `semantic/diagnostics.py` owns `info|warning|error` for *input findings*; `cccp.calculation.capabilities.contracts.LimitationSeverity` (`info|warning|hard_limit`) describes a capability's declared limitation. Different domain — do not merge them, and keep the rationale in the module docstring
- **Reports, not exceptions**: the semantic layer returns a `DiagnosticReport`; do not raise on the first finding, and do not let an `Unknown` become a numeric claim
- **Determinism of a report**: order is severity desc → code → object_uid → field_path, dedupe on `(code, object_uid, field_path)`, integers only in `detail` (no floats, no timestamps, no paths)

## ANTI-PATTERNS
- **Filling an unknown with a plausible value** — `0` charge, singlet multiplicity, `0` radical electrons or `null` all destroy the "why is this hole here" evidence; serialize the sentinel instead
- **Treating `atom_uid` as an index** — digits-only uids are rejected on purpose; never index atoms, coordinates or bonds by `atom_uid`
- **Dropping `SourceRef.index_map`** — losing it makes the IR unusable for any round-trip and hides a mapping failure
- **Flattening an open system into reactants** — external participants exist so a half-reaction is not silently sold as a balanced closed one
- **Deriving bond changes from unmapped uids** — bond changes must reference mapped uids; otherwise "missing mapping" passes as valid
- **Platform state inside an IR payload** — no `job`/`queue`/`account`/`price`/`status` fields; this layer is a research object, not a task
- **Importing `acp`/`acp_services` from `cccp`** — hard isolation failure, including lazy/`TYPE_CHECKING` imports

## GUARD TESTS
`tests/test_acp3_chemistry_contract_corpus.py` (contract corpus byte-identity + version marker) · `tests/test_cccp_chemistry_ir.py` (IR round-trip / unknown preservation / closed shapes) · `tests/test_cccp_chemistry_semantic.py`（65 项：23 码 ↔ 23 检查、Unknown 不被当 0/1、开放体系守恒、报告确定性）· `tests/test_cccp_chemistry_foundation.py`（44 项：无工具链的子解释器导入 + typed refusal、provider 双向降级、身份借用、ANTI-CORE-01 无 RDKit/画布泄漏）· `tests/test_cccp_isolation.py` (no `acp` import from `cccp`) · fixtures `tests/fixtures/acp3/chemistry/{positive,negative}`. Scientific acceptance of any downstream chain stays `NOT_VERIFIED` — the IR contract is not a verified chemistry result.

## FOUNDATION
The foundation seam (A-PR2/A3) answers a different question than the IR and the check layer do: *what does a source document actually contain, and is the declared graph chemically consistent?* That needs real structural perception (a chemistry toolkit), so it is **injected**, never imported by the neutral layers.

- **One port, one provider.** `foundation/port.py::ChemistryFoundationPort` is a `runtime_checkable` Protocol with exactly six members: `parse_structure(source, *, format_hint=None) -> ParsedStructure`, `validate_structure(structure) -> StructureValidation`, `normalize_structure(structure) -> NormalizedStructure`, `identify_molecule(normalized) -> MoleculeIdentity`, `compare_structures(a, b) -> StructureComparison`, `map_atoms(a, b) -> AtomMapping | FoundationUnsupported`. `foundation/rdkit_provider.py::RDKitFoundation` is the default provider; it is the **only** module that names a third-party toolkit, and every import of it is inside a method, so `import cccp.chemistry`, `import cccp.chemistry.ir`, `import cccp.chemistry.semantic` and even `import cccp.chemistry.foundation.rdkit_provider` work without the toolkit installed. A missing toolkit is a typed refusal when a method is called, never an import-time crash.
- **Neutral DTOs only** (`foundation/types.py`, wire contract `contracts/foundation.schema.json`, `acp3.chemistry.foundation.v1`): `ParsedStructure` (source-order `atom_symbols`, **no** `atom_uid` — uids are the IR's job), `NormalizedStructure` (graph = `FoundationBond` source-order endpoints + `formal_charges` + `canonical_smiles`), `StructureValidation`, `FoundationIssue`, `StructureComparison`, `AtomMapping`. No third-party class, no coordinate, no canvas/camera/layout field may enter any of them (ANTI-CORE-01). `ParsedStructure.source_text` exists only so the provider can re-derive the graph without a hidden cache, and it is deliberately excluded from `to_dict()`: the wire shape identifies the document by `source_digest`.
- **Typed refusals, never a crash** (`foundation/errors.py`): `FoundationUnavailable` (`provider_not_configured`, `backend_not_importable`) and `FoundationUnsupported` (parse/format/sanitisation/bond-order/identity/comparison/mapping reasons). Both carry a closed-set `reason` and are serialisable; neither names a library. `map_atoms` *returns* a refusal by default — a chemistry-graph mapping is not a validated electron-flow mapping and must never be presented as one.
- **Identity is borrowed, never rebuilt**: `identify_molecule` calls `cccp.analysis.structure.identity.compute_molecule_identity` and returns its `MoleculeIdentity` (`mol_identity_v1`) unchanged, or refuses. No second scheme, key format or hash rule may exist here.
- **Reused ACP code** (no second toolkit wrapper was written): `compute_molecule_identity` (B1 identity), `parsers.detect_format` (content format detection), `parsers.normalize_molblock` (V2000/V3000 counts-line restoration).
- **How the check layer degrades**: `validate_molecular` / `validate_reaction` / `validate_all` take `foundation=` (keyword-only, default `None`). Only the perception-dependent claim — the validity of a declared `"aromatic"` bond order, hence valence — needs the port; the IR is projected into neutral source-order DTOs (never a source document, never a coordinate). With no provider (or a refusal) the report carries exactly **one** `chem.ir.perception_unavailable` warning per research object (`field_path` `bonds[].order`, `detail.foundation_reason` = the closed reason) and makes **no** claim; when a provider answers and rejects the graph the finding is `chem.ir.perception_conflict`. `chem.ir.unknown_state` keeps its own meaning (the *input* value is unknown); the perception codes are about the *checker*. The closed vocabulary is therefore **23 codes ↔ 23 registered checks** (the older "21 码 ↔ 21 检查" note above predates this seam).
- **A missing provider is never a silent skip**: a report that never carried the port says so, so "no finding" stays distinguishable from "not inspected", and injecting a provider changes nothing except by adding the perception claim it actually computed.

