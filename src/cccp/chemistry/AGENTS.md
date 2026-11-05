# chemistry/ — Chemical IR "Research Object" Layer (ACP3 C0, 2026-11)

## ACP3 双人协作（2026-11-04）

读[架构总纲 §10](../../../docs/reference/next-change/ACP_3.0_Architecture_20261031.md)。本包是 A 线主写的 Chemical IR 研究对象层，B 线只读消费；这里只放纯语义与 frozen 契约，不放执行路径、不持有 DB、不接平台字段。`compiler/`（Chemical Compiler）与 ResearchPlan→WorkflowRecipe 适配**尚不存在**，本包也不代替 `calculation/` 与 `analysis/research/`。

本节是开发目标边界，不声明新增能力已交付；现行依赖/执行/安全护栏继续约束实现。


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
└── contracts/       # contract corpus: molecular-ir / reaction-ir / research-ir `*.schema.json` + `unknown-states.md`
```

**Contract corpus**: `contracts/{molecular-ir,reaction-ir,research-ir}.schema.json` + `contracts/unknown-states.md`, byte-identical copy at `docs/reference/next-change/acp3-contracts/chemistry/`; drift guard `tests/test_acp3_chemistry_contract_corpus.py`. That guard is independent of the frozen `acp2-contracts/science` guard — **never add chemistry files to `acp2-contracts/`**.

**Packaging**: `"cccp.chemistry" = ["contracts/*.json", "contracts/*.md"]` in the root `pyproject.toml` **and** `packaging/roles/cccp/pyproject.toml` package-data. Without it the installed wheel loses the corpus (the source tree still looks fine — this is the failure mode to check on a wheel audit).

**Fixtures**: `tests/fixtures/acp3/chemistry/{positive,negative}` — 3 positive / 5 negative; the negative set covers stale revision, unknown multiplicity filled as singlet, charge imbalance, missing atom mapping and an unknown field.

## WHERE TO LOOK
| Concern | Location |
|---|---|
| Unknown states (single sentinel + closed reasons) | `ir/unknown.py` (`Unknown`, `UNKNOWN_REASONS`, `UnknownStateError`, `read_value`, `is_unknown`) + `contracts/unknown-states.md` |
| Molecule IR and the atom-id contract | `ir/molecular.py` (`MolecularIR`, `AtomIR`, `BondIR`, `SourceRef`, `IndexMapEntry`, `StereoSpec`) |
| Reaction IR, open systems, mapping checks | `ir/reaction.py` (`ReactionIR`, `Participant`, `ExternalParticipant`, `AtomMappingEntry`, `BondChange`) |
| Research IR (question/hypotheses/stopping rules) | `ir/research.py` — reuses `cccp.analysis.research.question`; adds `Hypothesis`/`StoppingRule` |
| JSON ↔ dataclass | `ir/codec.py` (`molecular_ir_*` / `reaction_ir_*` / `research_ir_*` `to/from_json`, `*_KEYS`) |
| Contract drift / corpus copy | `tests/test_acp3_chemistry_contract_corpus.py`; docs copy `docs/reference/next-change/acp3-contracts/chemistry/` |
| Wheel corpus presence | root `pyproject.toml` + `packaging/roles/cccp/pyproject.toml` `[tool.setuptools.package-data]` |

## CONVENTIONS
- **One unknown convention**: an unknown is an explicit object `{"unknown_reason": "<closed code>"}`; add a reason by editing `UNKNOWN_REASONS` **and** `unknown-states.md` **and** the schemas in the same commit
- **Opaque identifiers**: `atom_uid` never encodes an index or a position; the source index lives in `SourceRef.index_map`, preserved and never recomputed
- **No second scientific definition**: `ComparisonConditions` / `ElectronicStateRef` / `Question` have exactly one definition (`cccp.analysis.research.question`) — import it, never fork it
- **Closed payload shapes**: decode through `reject_unknown_keys` / `reject_forbidden_keys`; unknown keys and platform/model fields are rejections, not tolerated extras
- **Frozen contracts**: IR dataclasses are `@dataclass(frozen=True)`; extend additively, bump the schema version explicitly

## ANTI-PATTERNS
- **Filling an unknown with a plausible value** — `0` charge, singlet multiplicity, `0` radical electrons or `null` all destroy the "why is this hole here" evidence; serialize the sentinel instead
- **Treating `atom_uid` as an index** — digits-only uids are rejected on purpose; never index atoms, coordinates or bonds by `atom_uid`
- **Dropping `SourceRef.index_map`** — losing it makes the IR unusable for any round-trip and hides a mapping failure
- **Flattening an open system into reactants** — external participants exist so a half-reaction is not silently sold as a balanced closed one
- **Deriving bond changes from unmapped uids** — bond changes must reference mapped uids; otherwise "missing mapping" passes as valid
- **Platform state inside an IR payload** — no `job`/`queue`/`account`/`price`/`status` fields; this layer is a research object, not a task
- **Importing `acp`/`acp_services` from `cccp`** — hard isolation failure, including lazy/`TYPE_CHECKING` imports

## GUARD TESTS
`tests/test_acp3_chemistry_contract_corpus.py` (contract corpus byte-identity + version marker) · `tests/test_cccp_isolation.py` (no `acp` import from `cccp`) · fixtures `tests/fixtures/acp3/chemistry/{positive,negative}`. Scientific acceptance of any downstream chain stays `NOT_VERIFIED` — the IR contract is not a verified chemistry result.
