# acp/api/ — FastAPI Web API, research commands and science projections

2026-11-07 CN-01：`chemistry_discovery.py` 提供只读 `GET /api/v2/chemistry/network-capabilities`，由实际挂载 OpenAPI path/method 投影接口支持，复用既有 health 回执。不调用项目库、科学操作或依赖探测；接口存在不等于授权/科学适用。冻结契约 candidate_revision 不等于运行源码 revision。详见网络契约及 CN01_CAPABILITY_RECEIPT_20261107.md，未部署/未双评。

2026-11-07 CN-02 DRAFT：`chemistry_network_contracts.py` 是候选的无副作用快照页校验器，复用 graph.v2 形状和 CCCP 科学引用 codec，检查项目、快照、真实 attempt、引用版本和计数。它不是挂载路由，不改旧枚举或授权模型，不建第二套 Artifact/任务/证据事实。schema 通过 `scripts/generate_network_candidate_contracts.py` 生成；共享 fixture 和限制见 CN02_CONTRACT_RECEIPT_20261107.md。

2026-11-07 CN-06：`chemistry_reaction_routes.py` 提供 `GET .../chemistry/collection-frame`。通过当前 TaskIndex 绑定和浏览索引选择集合成员，分别授权索引和来源，复用 Data 的有界本地读取并校验完整摘要。`acp.results.structure_policy` 核对帧序号与起始行，与 `services_conformer_analysis.py` 的集合 Artifact 准备共用。GET 返回历史单帧 XYZ，科学映射与分析另有适用性门。

2026-11-06开发切片：`chemistry_reaction_routes.py`挂载显式`graph-v2`与反应声明POST/PATCH；`chemistry_network_v2.py`是纯投影。ReactionIR检查在CCCP；声明复用Services CAS，旧claim不能覆盖新kind。新增历史记录/反应步骤不扩旧wire枚举。参考网络契约§11；接口双评/生产安装与完整构象链未验收。

## ACP3 双人协作（2026-11-04）

读[架构总纲 §10](../../../docs/reference/next-change/ACP_3.0_Architecture_20261031.md)。A 主写化学/网络 API，B 提供科学目录/编译结果与验证端口；版本化 schema、fixture、错误/权限/恢复由对端评审。现行 chemistry-network 是 cache-only B0/B1，不把拟议 Chemical IR/claim API 当已存在。

本节是开发目标，不声明新增能力已交付；现行依赖/执行/安全护栏继续约束实现。


> **Current audit:** [full functional review](../../../reports/acp2_function_audit_20261028/REPORT.md). Read the separate results for fast/API tests, real-SDK transport, browser behavior and historical model/QC/LSF receipts. A working HTTP evidence route does not itself wire the RPH MCP reader. Preserve the source gates and record failed UI tests; do not widen origins or bypass CAS to make a test green.

## MCP 易用性与指南接口（2026-10-30 开发约定）

依据[统一计划](../../../docs/reference/next-change/ACP_MCP_Agent_Guidance_PES_Batch_Plan_20261030.md) §3/5/9；新接口名称与自动授权尚待实现，不能仅靠文档宣称开放。

- `submission_contract.py`/`workflow_contracts.py`/实际消费者保持同源语义；扩展四个首批工作流及必要操作，未知字段/冲突拒绝与合法 UI payload 兼容一起验收。UI schema 或 CLI flags 不能代替 submit 契约。
- U01—U09：发现、可修正错误、资源、生效配置、低噪音状态、prepare/read、可信摘要、跨会话找回、兼容与轻量。错误返回 field/rule 和有限建议；不能自动改变科学目标或授权。
- status/产物描述符保持有界、cache-only；显式 prepare 负责获取，读取绑定 attempt/generation/digest，缺失未知不补造；完整正文检查在截断前，不能为模型可读性绕过内容策略。
- 指南读取返回当前版本/覆盖/来源，参数从契约投影；响应大小与省略明确，关键限制不静默截断。新增字段穿过 DTO、MCP 投影和真实 SDK 验证，不只测试内部 handler。
- 新 selection/自动发布命令经 Controller 和现有写入服务；服务端验证身份/授权/预算/CAS，写入与 Batch 提交分开。旧客户端和 manual 记录保持兼容；不把 HTTP 路由存在当 MCP 已消费。

## OVERVIEW
FastAPI application providing REST endpoints for job submission, backend/workflow discovery, SSE event streaming, and static frontend hosting. Wires into `acp.scheduler` for job lifecycle; data reads and commands go through `acp_services` (Data prepare/read, Runtime commands, research runtime). 24 `.py`, 13 mounted routers including legacy `/api` (2026-10-29, `fd2087c7`). Services read surfaces (`GET /api/v1/jobs/{id}/availability`, `GET /api/v1/jobs/{id}/prepared/{resource}`) coexist with the legacy GET paths; control endpoints go through `acp_services.runtime.commands.RuntimeCommands`. Legacy GET behavior is retained for F0 compatibility (closure L2-02/L2-03). ACP 2.0 includes science discovery/forms, research writes/Saga/recovery/evidence, approvals, budgets and a Controller model gateway. Science GETs stay side-effect-free; research POSTs and approval/budget commands are state-changing and must keep their identity/CAS/budget gates.

## STRUCTURE
```
api/
├── __init__.py                    # 5 L — __all__ = ["server", "routes", "schemas"] (module names, not symbols)
├── server.py                      # 476 L — create_app() factory (SCHEDULER-LESS; JobManager/admission/research store on lifespan), deployment tier + OriginPolicy/identity middleware, mounts 13 routers including legacy /api, serves frontend at / and /legacy/
├── routes.py                      # 17 routes — /api status/health/capabilities/identity, backends/workflows/protocols, job create/list/get/cancel/logs/files, SSE (/events/stream)
├── v1_guidance.py                  # 指南只读路由（GET /api/v1/guidance[/{guide_id}]，plan 2026-10-30 §5；内容包 `guidance_pack.py` 纯数据、版本+digest+字节预算）
├── v1_routes.py                   # 8970 L / 104 routes — job submission, uploads, tasks, detail, recovery matrix, edit-recalculate, PES review/energy graph/IRC, availability/prepared/prepare/preflight/operations/analyze/events
├── v1_science.py                  # 171 L / 1 route — GET /api/v1/science/tasks/{job_id}/attempts/{attempt}/status (own gate chain; read-root resolver; 4 wire fields)
├── v1_schemas.py                  # 2075 L — V1 Pydantic models (incl. V1PreflightRequest, JobLiveStatus/JobLiveMetric)
├── drafts.py                      # 168 L / 5 routes — /drafts CRUD for Workbench create-task drafts (create_task_drafts table)
├── batch_preview.py               # 217 L / 1 route — POST /batch-optimize/config-preview (pure read-only projection)
├── job_status_view.py             # 279 L — pure live-status/display-method projections consumed by v1_routes
├── mechanism_readonly.py          # 120 L / 3 routes + mechanism_readonly_schemas.py 59 L — historical mechanism-project display only
├── v2_routes.py                   # 28 routes — task views, batch ops, molecule groups, lineage, project chemistry network, project file tree/read
├── v2_schemas.py                  # 450 L — V2 Pydantic models
├── v2_structure_sources.py        # 591 L / 12 routes — structure-source facets/organization/tags/trash
├── v2_science.py                  # 5 routes — science capabilities/forms, zero-side-effect preflight, attempt view, artifact read
├── v2_research.py                 # 12 routes — proposal/record create + CAS, rounds, wait/snapshot/resume, saga read/reconcile, record evidence and historical GETs
├── v2_approvals.py                # 445 L / 6 routes — research approval request/query/read + approve/reject/revoke
├── v2_budgets.py                  # 139 L / 3 routes — budget read, evidence export, receipt settlement
├── v2_model_gateway.py            # 3 routes — /model/plan, /model/usage, /model/statement; model planning and authoritative usage/credential statement
├── science_catalog.py            # read-only capability/domain/plugin catalog assembly
├── capability_forms.py           # ui-subset whitelist, field bindings, safe metadata-only form projection
├── static_assets.py              # packaged frontend manifest/digest verification
├── science_projection.py          # 1204 L — pure projection primitives (attempt_status, preflight reshape, artifact-id safety, prepare-state vocabulary); imports the MCP TOOL_ALLOWLIST
├── chemistry_projection.py        # 217 L — pure B0 chemistry-network projection (nodes = `content_checksum` structure versions, edges = persisted `lineage` only; contract ACP_Chemistry_Network_Contract_20261103.md); no DB/file/name-identity logic
├── chemistry_graph_projection.py  # NEW ACP3 纯分层图投影（`schema: acp3.chemistry.graph.v1`）：层 species/structure/conformer/transition_state/task_attempt；边 = persisted `lineage` + 已存 claim 的封闭关系（`verified_relation`/`hypothesis`）；每节点 `claim_status`；`truncated`+`next_cursor`；structure 节点原样携带 indexer 的 `molecule_identity_key`（巢状身份绝不由 name/SMILES/path 重推）；建在 `chemistry_projection.build_network` 之上
├── v2_chemistry_network.py        # NEW ACP3 3 routes — `GET /api/v2/projects/{id}/chemistry/graph`、`POST /api/v2/chemistry/claims`（201）、`PATCH /api/v2/chemistry/claims/{claim_id}`（200；CAS on `expected_revision`，409 `revision_conflict`）；`server.py` 挂载
└── schemas.py                     # 187 L — shared status/backends/jobs Pydantic models
```

## WHERE TO LOOK
| File | Key Contents |
|------|------------|
| `server.py` | `create_app()` factory — scheduler-less: lifespan builds `JobManager` + local admission + `ServerIdentity`/`MultiUserIdentity` + `ResearchResourceStore` (`<run_root>/acp_research.db`); deployment tier/capability gate + `OriginPolicy`/identity middleware; mounts 13 routers including the model gateway and legacy `/api`; source wiring is authoritative, not historical line numbers; serves `/` + `/legacy/` HTML and `/js` + `/css` via `_RevalidatingStaticFiles` (`Cache-Control: no-cache`) so a normal reload always picks up newly deployed workbench JS/CSS |
| `routes.py` | `/api` base router (16 routes): `/status`/`/health`/`/capabilities`/`/identity`, `/backends`, `/workflows`, `/protocols`, `/jobs` create/list/get/cancel/logs/files, SSE `/events/stream`. Workflow metadata is registry-derived (`list_workflow_entries`), not a static list |
| `v1_routes.py` | 104 routes: job submission, molecule upload/parse, task/recovery matrix, edit-recalculate, PES review/energy graph/IRC; control endpoints build `RuntimeCommands` (`acp_services.runtime.commands`) via `build_runtime_commands`; read-only `GET /jobs/{job_id}/availability` and `GET /jobs/{job_id}/prepared/{resource}` use Data `resource_read`; structure-viewer remote files go through the manager-owned `RemoteStructureCache` singleton (`JobManager.structure_cache`) — never build a second cache instance; PES/energy reads resolve remote jobs via `_job_read_root` (cache-first, terminal catalog fetch); remote PES review writes stage in the cache root and write back over SFTP (`_remote_review_setup` → `save_pes_review` → `_remote_review_write_back`). `POST /jobs/{id}/prepare`, `POST /preflight`, `GET /operations/{operation_id}` expose the prepare-operation service; `GET /jobs/{id}/events?after_seq=` is a cursor stream delegating to `legacy_stream_job_events`; `POST /jobs/{id}/analyze` is registry-gated (`acp_services.runtime.analysis_capabilities.ANALYSIS_CAPABILITY_IDS` + `DEFAULT_ANALYSIS_REGISTRY`). Legacy GET behavior (including `_job_read_root` terminal `fetch_catalog`) is deliberately retained for F0 (closure L2-03) |
| `v1_science.py` | `GET /api/v1/science/tasks/{job_id}/attempts/{attempt}/status` — deliberately **not** on the shared `v1_router`; owns its gate chain (attempt ≥ 1 → job scope 404 → verified project → controlled read root → projection), resolves via `build_read_root_resolver` and **never** `_job_read_root`; wire payload is exactly `schema_version`/`task_ref`/`status`/`revision` (no `work_dir`/`pid`/`host`/`remote_job_id`/`release`) |
| `drafts.py` | Workbench persistent create-task drafts: `/drafts` GET/POST/GET{id}/PUT/DELETE; table `create_task_drafts` in the jobs DB; body capped at 8 MB; `revision` bumped per save |
| `batch_preview.py` | `POST /api/v1/batch-optimize/config-preview` — normalized per-role effective options + source provenance + ORCA keyword summaries; **no job creation, no disk writes**; accepts legacy flat payloads and `batch_roles` |
| `job_status_view.py` | `build_live_status()` / `resolve_display_method()` — pure functions over `state.json` mappings; stage labels, metrics sanitation, PES/batch/IRC/simple method display. No I/O |
| `mechanism_readonly.py` | Historical mechanism-project list/create/detail (s1–s4 artifacts) for display only; extracted from v1 to isolate MechanismProject/Lowconfirm/Highconfirm terms (gate `final_stage_terms`) |
| `v2_routes.py` | 28 routes: project task trees/views/facets, orphans, batch ops, tags, molecule groups/merge, lineage, `GET /projects/{id}/chemistry-network` (B0 structure-version network, cache-only; projection in `chemistry_projection.py`), and read-only `GET /projects/{id}/tree` / `GET /projects/{id}/file` (project root from `ProjectManager`, strict relative POSIX path, reused v2 project/entry access, bounded listing/read; implementation `acp_services.data.project_files`) |
| `v2_structure_sources.py` | 12 routes: `structure-sources` facets/list/detail, candidate status/assessments, metadata patch, project structure tags, trash purge |
| `v2_science.py` | 4 routes under `/api/v2`: `GET /science/capabilities`, `POST /science/preflight` (zero-side-effect, same `_preflight_projection` + plan digest), `GET /science/tasks/{id}/attempts/{a}/view`, `GET .../artifacts/{artifact_id}/read`. Read-only; one read root via `build_read_root_resolver`. ⚠ Its module docstring still says "not mounted by `server.py`" — **stale**: `server.py` L438 mounts it |
| `v2_research.py` | Twelve routes: proposal/record writes and CAS via ResearchWriter; round append; bounded wait/snapshot/resume via ResearchOperations; saga read/reconcile; record evidence projection; historical proposal/record GETs. GETs stay read-only; command routes require verified project, access and CAS/plan binding. Never implement a second research store here |
| `v2_approvals.py` | Persistent proposal approvals via `acp_services.runtime.approvals.ApprovalService`: `POST/GET /research/approvals`, `GET /research/approvals/{ref}`, `POST .../{ref}/approve` / `reject` / `revoke`; principal comes from the authenticated Controller channel, never the payload; approval ≠ task state |
| `v2_budgets.py` | `GET /research/budgets/{id}`, `GET .../evidence`, `POST .../settle` → `acp_services.runtime.admission.ReservationLedger` (`research_budget_projection`/`research_budget_evidence`/`settle_research_budget`) with value objects from `acp_services.runtime.research_budget`; receipt id is deterministic (duplicate delivery is a no-op); budget scope derives from the B16 approval |
| `v2_model_gateway.py` | Controller-owned model transport, planning reservations and trusted receipts; credential absence is typed refusal with zero provider calls. Client input cannot select another principal/research budget |
| `v2_chemistry_network.py` | **ACP3 A 线，3 routes**：`GET /api/v2/projects/{id}/chemistry/graph`、`POST /api/v2/chemistry/claims`（201）、`PATCH /api/v2/chemistry/claims/{claim_id}`（200，CAS on `expected_revision`，冲突 409 `revision_conflict`）。由 `server.py` 挂载；复用既有 network 路由的 `_scoped_project_or_404` 与 source/identity 辅助函数，使门禁顺序与 404 detail 保持一致。GET 仍为 cache-only（不调 `_job_read_root`、不取 catalog、不排队 prepare、不写 store），旧 `GET .../chemistry-network` 响应不变。写入的语义权威是 `acp_services.store.chemistry_claims`，本模块只做 HTTP 适配 |
| `science_catalog.py` / `capability_forms.py` / `static_assets.py` | Capability + domain + enabled pure-analysis plugin discovery; whitelisted ui-subset bindings and read-only history; packaged-asset digest guard. Discovery never imports/executes plugin code |
| `chemistry_graph_projection.py` | **ACP3 A 线纯投影**（`schema: acp3.chemistry.graph.v1`）：层 `species`/`structure`/`conformer`/`transition_state`/`task_attempt`；边只来自持久化事实——`lineage` 加已存 claim 的封闭关系（`verified_relation`/`hypothesis`，`CLOSED_CLAIM_RELATIONS`），端点不在本次响应内的边被丢弃而不是替换（宁少边不造边）；每节点 `claim_status` 只来自已存 claim（无 claim 即 `null`）；`truncated`+`next_cursor` 显式表达有界扫描；structure 节点原样携带 indexer 的 `molecule_identity_key`，巢状身份绝不由 name/SMILES/path 重推；建在 `chemistry_projection.build_network` 之上，不读 DB/文件、不算 checksum、不改输入 |
| `science_projection.py` | Pure read-only projections: `attempt_status`, `attempt_view`, `artifact_read`, `science_capabilities`, `science_preflight`, `map_availability`, artifact-id safety (`SAFE_ARTIFACT_ID_RE`/`is_safe_artifact_id`), prepare-state vocabulary. Imports only metadata/read contracts (`acp.catalog`, `acp.storage.manifest`, `cccp.calculation.{capabilities,requests}`, `acp_services.data.operations`, `acp_services.entrypoints.{mcp,status_projection}`) — adding a DB or server import is a bug |
| `schemas.py` / `v1_schemas.py` / `v2_schemas.py` | Pydantic contracts: shared status/backends/jobs (`schemas.py`), V1 job/detail/preflight/live-status models (`v1_schemas.py`), V2 task-view/group/lineage models (`v2_schemas.py`) |
| MCP relationship | `acp mcp serve` is a thin stdio adapter over `acp_services.entrypoints.mcp_stdio.run_stdio` + `acp/services_mcp_bootstrap.build_mcp_runtime`; protocol/allowlist owner is `acp_services/entrypoints/mcp.py` (`TOOL_ALLOWLIST`, 8 tools: `acp_capabilities`, `acp_preflight`, `acp_submit`, `acp_status`, `acp_cancel`, `acp_prepare_artifact`, `acp_read_artifact`, `acp_analyze`), each 1:1 with a Controller HTTP command. Ten `RESEARCH_TOOL_NAMES` are additionally visible after `acp_capabilities` negotiates `acp.research.v1`, followed by tools/list; composed consumption operations from `research_consumption.py` are additionally visible. `science_projection.py` imports the same allowlist — there is no second list |
| Tests | `tests/test_acp2_v1_science_status.py` and `tests/test_acp2_v2_science_routes.py` pin zero side effects via `manager.store.counts()`; `tests/test_acp2_research_read_routes.py`, `tests/test_acp2_api_science_routes.py`, `tests/test_acp2_science_projection.py` cover the read surfaces |

## CONVENTIONS
- Same as parent `acp/`: PEP 604 annotations (`X | None`), `from __future__ import annotations`, compact docstrings
- `APIRouter`-based routing — `/api/v1`: `v1_router`, `drafts_router`, `mechanism_readonly_router`, `batch_preview_router`, `v1_science.router`; `/api/v2`: `v2_router`, `v2_approvals_router`, `v2_budgets_router`, `v2_struct_router`, `v2_science.router`, `v2_research.router`, `v2_model_gateway_router`; `/api`: `routes.router`
- Scheduler dependency injected via `request.app.state.job_manager` (lifespan-managed); admission/research store/identity live on the same `app.state`
- **Read-only surfaces stay side-effect-free**: science/research GETs never create a task, prepare/transfer a resource, take a reservation or trigger a GET-time catalog fetch. Use `build_read_root_resolver` for attempt reads, never `_job_read_root`. Guard tests assert `manager.store.counts()` is unchanged
- **Gate order**: required project scope → credential-scoped project → verified server identity → entry access (`_require_entry_access`) → server-side project claim → resource lookup. Unknown and cross-project ids share the same 404 (existence never leaks)
- **ACP3 chemistry claim writes**: `POST`/`PATCH /chemistry/claims` reuse the platform CAS + idempotency discipline (`(project_id, idempotency_key)` unique at the DB level, `expected_revision` CAS, typed `revision_conflict`); a claim is not an execution fact and never advances a task. The **old `relation` enum must NOT be extended** (network contract §11) — new chemistry relations live in the versioned graph response (`acp3.chemistry.graph.v1`), never silently inside `GET .../chemistry-network`. Live Controller wiring and real frontend consumption of the graph/claim surface are `NOT_VERIFIED`
- Frontend HTML read from `frontend/ACP_Workbench_v2.html` (preferred) or fallback `ACP_Workbench.html`; when the checkout `frontend/` is absent the packaged `acp_web_assets` module directory is used (`find_spec`)
- `__all__` in `__init__.py` lists module names (`["server", "routes", "schemas"]`) — NOT module symbols
- `[api]` extra owns `fastapi`/`uvicorn`/`python-multipart`/`zipstream-ng` — import guards are not a substitute for the declared extra

## ANTI-PATTERNS
- **Module-level side effect**: `server.py` L474 `app = create_app()` runs at import — it resolves run_root, creates directories and loads remote/retention config (the scheduler itself is built on lifespan, so re-init under uvicorn `--reload` is bounded, not absent). Keep `ACP_RUN_ROOT`/`ACP_HOST`/`ACP_PORT`/`ACP_MAX_RUNNING`/`ACP_POLL_INTERVAL` authoritative; a second concurrent startup for the same run_root is refused by the manager's ownership guard
- **GET with write/network side effects**: a read route must not call `_job_read_root` (terminal `fetch_catalog`), enqueue a prepare operation, or mutate `store`. `GET /jobs/{id}/availability` and the science routers are the contract; the legacy GET fallback is the only intentional exception (closure L2-03)
- **Bare `except Exception:`**: legacy broad catches remain in the API and can swallow errors — notably `_load_executables()` and protocol listing. Do not add new ones (root ANTI #8)
- **`__all__` lists module names, not symbols**: `__init__.py` re-exports `["server", "routes", "schemas"]` instead of actual symbols like `app`, `create_app`, `router` — `from acp.api import app` does not work
- **Pyright suppressions are present**: `v1_routes.py` carries a ~20-rule header and `job_status_view.py` 8 rules (pyright is not in the toolchain). Do not treat the package as suppression-free
- **Hardcoded workflow metadata**: `routes.py::_build_workflow_info()` must stay registry-derived (`acp.workflows.registry.list_workflow_entries` / `PUBLIC_WORKFLOWS`); do not reintroduce a static `_WORKFLOW_INFO` list (old drift bug)
- **Deleting legacy GET before F0 gate**: `/availability` and `/prepared/{resource}` are additive; old GET paths stay until the F0/F1×S0/S1 matrix and zero-consumer evidence close (closure L2-03/§7.4)
- **Trusting the stale `v2_science.py` docstring**: it claims the router is "not mounted by `server.py`" — `server.py` L438 mounts it. Server wiring is the authority; fix the docstring when touching that module


## ACP3 化学路由（2026-11-05 增补）

A 线本轮新增的五个 chemistry 路由，全部只读或显式 CAS 写，模块与守卫如下（本文件顶部的 `.py`/router 计数为 2026-10 快照，本次未重计）：

| 路由 | 模块 | 语义 |
|---|---|---|
| `GET /api/v2/projects/{id}/chemistry/graph` | `v2_chemistry_network.py` + `chemistry_graph_projection.py` | `acp3.chemistry.graph.v1`；五层节点；边只取持久化 `lineage` + 已存 claim 关系；cache-only |
| `POST/PATCH /api/v2/chemistry/claims` | 同上 + `acp_services/store/chemistry_claims.py` | `expected_revision` CAS + `(project_id, idempotency_key)` 唯一；claim 不是执行事实 |
| `POST /api/v2/chemistry/import` | `chemistry_import.py` | 导入 → 权威 `MolecularIR`；digest 为真实字节 sha256；bonds 只来自 Foundation provider |
| `POST /api/v2/chemistry/diagnostics` | `v2_chemistry.py` + `chemistry_preview.py` | `acp3.chemistry.diagnostics.v1`；零副作用 |
| `POST /api/v2/chemistry/compile-preview` | 同上 | `acp3.chemistry.plan-preview.v1`；两阶段：科学计划 + lowering 缺口；`preview_fingerprint` 即 `plan_id` |
| `GET /api/v2/chemistry/catalog` | 同上 | 能力四态 + 快照 `source`/`freshness`；默认 `builtin-default`/`unknown` 且 `runtime_available=false` |

不变量：这些路由不建 job/attempt/draft、不 prepare、不抓远端、不探测软件（测试用 `manager.store.counts()` 与 `list_by_project` 断言）；未知与越权同 404 同 detail；响应内不得出现执行侧字段。

**已知限制**：XYZ 不在 Foundation port 的闭集格式（`ir|mol|smiles`）内，故 XYZ 导入恒为 atoms-only + `bonds: []` + `bond_perception_skipped`；该空列表只能读作"未感知到键"。补 XYZ 感知是后续 A 切片，见 `chemistry_import.py` 模块 docstring。
