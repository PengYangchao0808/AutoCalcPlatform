# CN-07 结构与计算关联回执

Graph v2 按已有结构内容摘要关联项目内的任务与索引来源。一项结构可附有多个任务和角色，同一任务角色下的文件别名归入一组。输入关联要求当前 JobStore 的输入引用与来源作业、路径和内容摘要全匹配。输出和观察索引的历史 attempt 保持未知，另行显示关联作业当前的真实 attempt。读路径使用现有项目查询，不读取几何文件。

31 项网络图、共享契约和投影回归通过。隔离 HTTP 样本保留一个结构节点、优化输出及其别名、频率输入和候选观察，拒绝将摘要变化的单点输入归到该结构。该测试覆盖不同任务和角色的归属及历史 attempt 与当前 attempt 的区别。

复验命令为 `PYTHONPATH=src` 下的 `python -m pytest -q tests/test_acp_unified_network.py tests/test_acp_chemistry_graph_projection.py tests/test_acp3_chemistry_contract_corpus.py --basetemp <独立临时目录> -p no:cacheprovider`。Ruff 检查通过。原位任务卡、构象报告联动、可比能量和真实 BCB/NEXT/DSH 验收仍待完成。

## 主画布任务摘要

物种显式展开后，关联任务的结构下方显示计算摘要，按真实任务去重。点击摘要打开原有检查器，逐条查看工作流、输入/输出/观察角色、来源 attempt 和可导航的当前 attempt。主画布为每个结构行预留固定高度，展开和折叠切换可见性，测试核对结构坐标不动。恢复保存坐标时保留结构尺寸，布局版本已递增。

`node frontend/js/module_tests/run_all.js reaction_network` 共 81 项通过。直接写 DSH 生成目录时遇到一个无关生成文件写入失败；随后在隔离目录构建，只同步实际有差异的网络模块和清单，38 个文件逐字节一致，摘要 `5e17b164c2d6ed9b`。Web 静态清单一致性测试通过。逐任务画布卡、构象分析与可比能量联动、真实宿主验收仍待完成。

## 逐任务画布卡（2026-11-10）

结构下方的单一"计算 N 项"摘要换成**逐任务卡**：

- 一张卡 = 一个 task（`task_id`），同一任务的多份文件别名只算一张，角色合并；卡按 task id 排序，标签是 `#序号 工作流 · a<真实 attempt>`，来源 attempt 未核验时显示 `未知`，不由结构或作业状态猜。
- 上限 4 张，超出显示一张"另有 N 项任务"的溢出卡（虚线边框），避免一个结构把泳道撑开。
- 点卡选中该任务节点（`proxyNodeId`）；当前图里没有这个任务节点时回退到所属结构，**不伪造**任务节点。
- 泳道预留高度按该泳道内最深的任务栈计算（`slots × (22 + 4)`），因此展开只是切换可见性，结构坐标不动；拖动结构时整叠卡片一起平移。
- 卡片隐藏与 `task_attempt` 层级筛选、泳道折叠共用同一套可见性规则。

验证：网络定向 110 项、全量前端模块 1,455 项通过。新增用例覆盖"一任务一张卡、别名不重复、上限与溢出文案、卡序与偏移确定性、代理指向真实任务/回退结构、展开后结构坐标不变"，并更新了原"单一摘要"用例。DSH 38 资源重建一致（摘要 `149dc3e572804dbf`），Web 静态清单 270 资源摘要 `7a4368d920afe5ed93a494c2cfbe58f1cca1a2bb9fc44106cfe6283f0b23362d`。

仍为 NOT_VERIFIED：构象分析面板与逐任务卡的联动、可比能量显示（需要可比的能量产物）、真实 BCB/NEXT/DSH 宿主上的逐任务卡验收（真实快照只有一个任务节点）。

## 能量证据接入（2026-11-10）

"可比能量联动"补成一条**只读、拒绝比较**的链：面板显示已登记的值与登记条件，比较判定留给验证器。

- `acp/api/chemistry_energy_evidence.py` 只读 `RESULT/result_manifest.json` 的 `energy_report` 产物与其 `acp_energy_product_v1` 文档（≤16 个、单产物 ≤1 MB、路径必须留在 `RESULT/`），校验 `unit == "hartree"` 且值为有限数；非有限值、旧 schema、越界路径、缺产物分别给原因，绝不补 0 或猜方法。
- 每个来源带 **条件摘要**（`{method, basis, solvent, charge, multiplicity}` 的规范 JSON 的 SHA-256）与能量种类；摘要只随登记条件变化，换一个能量值不会改变它——这正是"同一能级"的机制，但它是**声明相等**，不是科学判定。
- 新路由 `GET /projects/{id}/chemistry/energy-evidence/{job}/{attempt}`（项目与 attempt 精确匹配，任务目录不在本机返回 `unavailable` + `task_directory_missing`，不自动取回），能力发现新增 `energy_evidence_read`；只读 DSH 客户端的 `chemistryGraph` 白名单同步放行。
- 任务详情新增"能量证据"面板：展开才读取；显示 `step_id · step_kind`、8 位小数的 hartree 值、登记方法、登记条件与条件摘要，并明写"只有条件摘要与能量种类都一致才可比较；是否可比由验证器判定，本面板不做减法"。

验证：Python 7 项（缺清单、值+条件、条件摘要稳定性、非有限值/旧 schema 拒绝、路径穿越拒绝、路由 attempt/跨项目/目录缺失、能力发现）；网络定向 112 项、全量前端 1,457 项通过；双宿主 `--report` 两端 `energyState = unavailable` / `energyReason = task_directory_missing`，面板文案包含"本面板不做减法"，报告布局 12 行 / 0 重叠 / 0 溢出。DSH 38 资源摘要 `e7d4d125eaa9a0aa`，Web 清单 270 资源摘要 `63d809368d90fea84fc4fbd2882ce5773477dde92287c8c1f9b27e45d692e44b`。

仍为 NOT_VERIFIED：真实 `energy_report` 产物上的读取（本机无真实能量任务）、真正的跨任务可比性判定（属 B 的验证器）、以及在逐任务卡上直接显示可比能量。
