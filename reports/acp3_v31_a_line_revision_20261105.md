# ACP V3.1 · A 线修订决策记录（2026-11-05）

**性质**：把用户 2026-11-05 提供的《ACP V3.1：A 线职责范围与 PR 级实施修订（建议稿）》中**与本仓库已落地实现存在差异或新增约束**的部分落成可追踪记录，供后续 PR 与 C0 评审引用。本文不是权威计划，不取代架构总纲 §10、3.0 前端计划 §11、DSH 插件计划 §13.13—15 与网络 HTTP 契约；进度仍只登记 §10.7 表。

**基线**：`feat/acp3-a-chemsem-network`（自 `main`=`268a2f13`）。修订稿说"未重新检查工作树"——实际工作树已含 A-PR0/1/2/3 的四个提交（见 `reports/acp3_a_impl_receipt_20261104.md`、`reports/acp3_a_impl_receipt2_20261104.md`）。

---

## 1. 已落地项与修订稿的对照

| 修订要求 | 当前状态 | 处理 |
|---|---|---|
| A-PR0 CI 门（dsh-plugin job + `getStatusClass` 守护） | **已落地**（commit `c2db739b`） | 无需改；Node 版本按包 `engines.node>=24` 跑 24 而非 22.19.0，见回执 |
| A-PR1 中性 IR（无 RDKit 类型、无画布/相机/布局） | **已落地**（`d4ebd02e`） | 补强：新增 ANTI-CORE-01 断言（见 §3） |
| A-PR1 `Unknown` 编码 | 实现用 `{"unknown_reason": code}`，修订稿写 "null + unknown_reason" | **保留现约定**：`null` 无法表达"为什么不知道"，而裸 `null` 与"字段缺失"不可区分；语义等价（绝不填 0/单重态）且已在 schema + `unknown-states.md` 固定。**列为 C0 评审确认项**，不擅自改已合入的 schema/65 项测试 |
| A-PR2 语义检查（21 码 / 21 检查） | **已落地**（`6fbcc898`） | 需**扩充** Foundation Port + RDKit Provider（本批进行中） |
| A-PR3 Chemical Compiler | **已落地**（`1a95f4b4`） | 无需改；`plan_id`/确定性/refusal 已满足 |
| A-PR4 lowering | **进行中**（能力端口四态 + 快照摘要 + 复用 `validate_recipe`） | 已追加 V3.1 约束：快照 `retrieved_at/source/freshness` 留平台侧、不得进 `Recipe`；不得 import B 私有实现或 `recipes.compile`；拒绝须返回缺口列表 |
| A-PR5/6/7/8/9 | 未开始（A-PR6 的网络图/claim API 已在第一批落地） | 见 §4 待办顺序 |

## 2. 新增/收紧的边界（影响后续 PR 的验收）

1. **A-PR2 扩为 "Foundation + Diagnostics"**（本次唯一新增实质范围）：
   - `src/cccp/chemistry/foundation/`：`ChemistryFoundationPort`（`parse_structure` / `validate_structure` / `normalize_structure` / `identify_molecule` / `compare_structures`，`map_atoms` 可选且必须 typed unsupported）。
   - RDKit 仅出现在 `rdkit_provider.py`，**惰性导入**；`import cccp.chemistry[.ir|.semantic]` 在无 RDKit 环境必须可用。
   - 无 Provider 时：**typed refusal**（`FoundationUnavailable` / `FoundationUnsupported`），语义层降级为一条闭集 warning，绝不假装检查通过。
   - `identify_molecule` 只能返回既有 `mol_identity_v1` 结果，不得新造 scheme 或原地重算。
   - ANTI-CORE-01：RDKit `Mol`、DOM、画布坐标不得进入跨进程 IR。
2. **A-PR4 收紧**：四态不可合并；目录快照的 `retrieved_at/source/freshness` 属平台侧，禁止进 `Recipe`/`ResearchPlan`；真实 `compile_recipe` 与 MethodSpec 绑定属 AB-01。
3. **A-PR5 收紧**：响应必带 `preview_only:true`、`ir_digest`/`revision`、`rulepack`/`compiler_version`、能力缺口、`preview_fingerprint`；请求内不得安装软件、抓远端目录、建任务或写 store；**科学计划/Recipe 内禁止价格/账号/队列字段**，资源与预算只能由 ACP Services 的执行预检投影提供。
4. **前端边界（ANTI-UI-01/02）**：Ketcher/2D 编辑、3Dmol.js、网络布局、图表、终端 DOM 全是前端模块，**不进 `cccp.capability_registry`**，不建第二套 UI Plugin Runtime；前端只展示服务端 Diagnostic，不在 JS 复算 `scientific-supported`/`reaction-verified`。
5. **ANTI-PREVIEW-01**：fixture 编译成功 ≠ 真实 Recipe 编译，≠ QC 可运行，≠ 科学问题解决。

## 3. 待补的守护（本轮/下轮落地）

| 守护 | 落点 | 说明 |
|---|---|---|
| ANTI-CORE-01 | `tests/test_cccp_chemistry_ir.py` 或 foundation 测试 | IR/Plan JSON 不得出现 `rdkit`/`Mol`/`canvas`/`camera`/`layout`/坐标键 |
| ANTI-COMPILER-01 | lowering 测试 | 序列化 `Recipe` 任意深度不得含 `job|queue|account|price|status|ssh|host_path|argv|executable|retrieved_at|freshness` |
| ANTI-UI-01 | `tests/test_frontend_sync_*.py` | `frontend/**` 不得出现 `cccp_science_plugin` / capability registry 注册；不得新增第二套模块注册表 |
| ANTI-UI-02 | 同上 | 前端不得计算/派生 `scientific_supported`/`reaction_verified` 等结论（只读后端字段） |
| ANTI-PREVIEW-01 | A-PR5 路由测试 | `preview_only` 必为 true；preview 前后 `store.counts()` 不变；响应不含 execution 事实 |

## 4. 后续 PR 顺序（V3.1 关键路径）

`A-PR1 → A-PR2(含 Foundation) → A-PR3 → A-PR4 → A-PR5 → A-PR7 → A-PR9`；`A-PR6 → A-PR8` 可并行；A-PR0 与 A-PR1 可不同 worktree 并行。

- A-PR6 的 graph/claim API 已在第一批落地（旧 `relation` 枚举零变更、claim CAS + 幂等、`claim_status` 仅来自已存 claim）。V3.1 追加要求：Species/Structure/Conformer/TS/TaskAttempt 分层已具备，但 **Conformer 层尚未产出节点**（IR 尚无构象身份），需在 A-PR6 后续或 A-PR8 前确认口径。
- A-PR8 的 3D 关联复用既有 `molecule-viewer` 单一实例与 `acp.view.v1` 视图契约，不新建渲染栈。

## 5. 由 C0 评审决定的开放项（本文只登记，不裁决）

1. Foundation 最小 Port 的最终字段 + RDKit 安装/打包方式；A-PR2 若过大是否获批拆独立 Foundation PR。
2. `Unknown` 编码最终形态（`{"unknown_reason": code}` vs `null + 兄弟字段`）。
3. `ChemicalDocument`（CDXML/绘图语义）与 IR 的保存边界与可追溯要求。
4. Claim 持久化：新表（已实现 migration 030）vs 复用 `ResearchResourceStore`。
5. 两级预览中预算/资源字段由哪个平台 API 产生。
6. B 的 `CapabilityCatalogSnapshot` 冻结时间与 AB-01 真实任务例证。


## 6. 后续修订（2026-11-05 晚）：§13.16 UI 规格已同步并对齐

用户的《V3.1 化学家原生 UI 详细规格》已作为 DSH 计划 **§13.16** 提交（`36e9def1`），前端计划新增 **§12** 任务映射表。本记录的 §4 顺序据此细化：**UI-03 渲染层 + import→IR 与 UI-01 并行推进，导航语义（setFocus 不跳页 / returnContext）等 UI-01**；完整切片状态、阻塞与 UJ-01…UJ-14 归属见 [A 线计划 §10](acp3_a_line_plan_20261104.md)。

与 §13.16.10 一致的两条硬约束继续有效：（1）「结构 parse → 权威 IR」是 A 的交付，不在浏览器拼假 IR；（2）执行预检/预算/授权属平台侧（UI-06b），科学预览响应内不得出现。
