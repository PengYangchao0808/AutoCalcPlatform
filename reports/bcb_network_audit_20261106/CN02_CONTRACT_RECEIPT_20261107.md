# CN-02 候选契约差异与验收回执

日期：2026-11-07（Asia/Shanghai）。基线 `499b096b` 加既有工作区修改；A 主写，B 科学语义和接口评审待完成。三层候选消费已实现；未冻结、未挂载、未部署。进度只登记架构总纲 §10.7。

## 契约差异

| 对象 | 当前可用 | CN-02 候选增量 | 权威与边界 |
|---|---|---|---|
| 结构/构象归属 | graph.v1/v2 的 layer、身份键与 metadata；同 key 不等于同构象 | `StructureMembership` 保留 species/structure/conformer 各自引用，未知原因、弱身份范围和证据引用；不由任务数推导构象数 | CCCP 只解码声明；B 验证科学适用性，Services 保留任务事实 |
| 步骤、条件、独立 TS、结论 | ReactionIR v1、声明 v1；graph.v2 反应参与者和 `unspecified` | `NetworkStep` 保存方向、既有比较条件或显式 Unknown、多 TS、实际端点引用；多个 `ClaimReference` 各带 revision、验证引用与原结论 | ReactionIR 仍持有计量与开放体系语义；科学引用不是新的验证结果；支持/反驳不合并成赢家 |
| 任务和分析产物 | 历史 task_record、graph task_ref、相似性预览 | `TaskBinding` 保留结构输入/输出/观察角色、真实 attempt 或缺失原因；`AnalysisReference` 带输入快照/摘要、算法与版本、成员/排除/代表、原距离 Artifact 引用和失效原因 | 引用既有 Data/Task 权威，无第二库；不运行分析或根据执行状态赋科学结论 |
| 显示代理 | v2 图连接直接指向参与者/步骤 | `DisplayProxy` 只保留组身份、成员与原边引用；真实边端点仍在图中，代理不能占用对象身份 | 前端视图数据，不参与身份判定或证据写回 |
| 快照与部分数据 | graph.v2 `snapshot_id` 为有界结果摘要，不能跨页保证同一时点 | `NetworkSnapshotPage` 固定项目、快照、revision、页、输入/后续 cursor、过期时间；分离项目量、已加载量与排除；未加载端点须有明确边界引用，部分来源须有游标或诊断 | 目前只校验候选 envelope 和读取上下文；实际快照、cursor 签发、合并、重连留 CN-13 |

科学 profile 使用既有 `supported/refuted/inconclusive/not_evaluated`。界面可把 `not_evaluated` 呈现为“未评估”，不会把 `COMPLETED` 映射到 `supported`。已知条件继续由 `ComparisonConditions` 验证；未知沿用 `Unknown`，不填电荷、自旋或端点。条件和独立 TS 的实际关联及 validator/attempt/generation 绑定还需 B 复核和 CN-08 对接；本候选不会验证仅有的引用字符串是否对应真 QC 证据。

## 版本兼容矩阵

| 数据 | 当前读取 | 候选消费 |
|---|---|---|
| B0/B1 `chemistry-network` | 旧读路径保留 | 不升级为严格物种、构象、claim 或一致快照 |
| `acp3.chemistry.graph.v1` | 旧闭枚举与版本保留 | 不在原 wire 新增关系或字段 |
| `acp3.chemistry.graph.v2` / declaration v1 | 已有读取和 CAS 保留 | 复用图形状，不把旧 v2 结果摘要当新分页快照；历史未知 attempt 仍为 task_record |
| `acp3.chemistry.network-science.v1` / `acp3.chemistry.snapshot-page.v1` | 无公开 HTTP 路由；不参与发现和降级 | 仅明确版本的候选 codec/validator；项目/快照/过期/revision 不匹配拒绝，旧客户端不自动消费 |

候选 schema 由 `scripts/generate_network_candidate_contracts.py` 生成，嵌入既有科学形状以离线解析引用。科学语料在 CCCP 包内和 docs 字节一致；快照模型由 Pydantic 生成。形状通过不替代跨对象校验；科学引用不等于科学证据。开发回归不新增默认或发行依赖；显式 Draft 2020-12 评审检查使用本机已有 `jsonschema`。

## 共享样本与证据

[共享 corpus](../../tests/fixtures/acp3/network/candidate-corpus.json) 包含一个可审阅基页和 26 个明示变更/上下文/预期案例。包含四参与者、循环/竞争步骤、两构象三任务、多 TS、未知与意外端点、开放体系、已知/未知条件、冲突 claim、弱身份、分析失效、跨页边界、部分来源、过期快照、陈旧版本、跨项目、代理损坏、缺失 attempt 和科学字段污染。CCCP/平台读取完全相同的文件；前端也使用同一文件检查项目、引用、边、计数与版本，并保持科学负例的结论判断为 `producer_required`，不自行运行化学判定。

| 层 | 命令 / 证据 | 结果 |
|---|---|---|
| Python 新候选与旧契约、隔离 | `PYTHONPATH=src python -m pytest tests/test_acp3_network_candidate_contracts.py tests/test_acp3_chemistry_contract_corpus.py tests/test_cccp_network_reaction_step.py tests/test_acp_unified_network.py tests/test_acp_network_discovery.py tests/test_cccp_isolation.py -q` | PASS：81 项；包含原 v2 模型/schema 对账和 CCCP 隔离 |
| 前端共享消费 | `node frontend/js/module_tests/run_all.js acp3_network_candidate` | PASS：26 项 |
| 旧网络前端 | `node frontend/js/module_tests/run_all.js reaction_network` | PASS：74 项 |
| 生成与标准形状 | `PYTHONPATH=src python scripts/generate_network_candidate_contracts.py --check --validate-fixtures` | PASS：3份生成文件，26份科学形状及快照基页 |
| DSH 源码/产物同步 | `node frontend/dsh-plugin/scripts/build.mjs --check` | PASS：38文件，digest `7ee20841c8a0af9e…`；无新产品 UI |
| CCCP 独立 wheel 安装 | [机器回执](CN02_CCCP_INSTALL_20261107.json) | PASS：离线目标目录安装；禁止导入 ACP/Services，模块/语料与源码一致，全部26样本可按预期读取或拒绝 |
| 类型检查 | `python -m mypy --follow-imports=silent src/cccp/chemistry/network.py src/acp/api/chemistry_network_contracts.py` | NOT_VERIFIED：本机 `rdkit-stubs/Chem/rdMolDescriptors.pyi:10` 语法错误使检查提前终止；未修改依赖或放宽检查 |

安装复跑使用 `scripts/build_release.py --role cccp --allow-dirty --out <empty-dir>`，`python -m pip install --no-deps --no-index --no-compile --target <isolated-dir> <wheel>`，再运行 `python -I scripts/acceptance/acp3_network_candidate_install.py --target <isolated-dir> --wheel <wheel> --receipt <receipt.json>`。候选 wheel 是带未提交改动的证据制品，非固定发布版本。首次 schema 检查发现共享样本沿用简写 ReactionIR，缺少必需 charge；改为 codec 输出的显式 Unknown，未放宽 schema。安装后受限进程读 wheel 文件权限失败，授权本地读后原验证通过。

## 剩余门

CN-02 仍为 IN_PROGRESS/NOT_VERIFIED：B/A 接口双评与正式冻结未完成；产品消费者接线、真实分析工件解析、后续 cursor 签发/组合/恢复、独立 Web/DSH 安装及 BCB 真数据均未由候选回执验证。没有修改研究数据、启动生产后端、调用真实 QC、模型或 LSF。CN-03—14 原范围保持。

## 冻结评审材料包（2026-11-10）

新增 `scripts/acceptance/acp3_network_contract_packet.py`，生成可直接签署的评审包 [CN02_CONTRACT_FREEZE_CANDIDATE.json](../../../docs/reference/next-change/acp3-contracts/review/CN02_CONTRACT_FREEZE_CANDIDATE.json)。它只准备材料，不作出结论：

- **文件与摘要**：三份候选 schema 的路径、字节数与 SHA-256；CCCP 侧 `network-science.candidate.schema.json` 与 docs 镜像逐字节相等（包内 `mirrored_to_docs: true`）。
- **契约清单**：`network-science`（CANDIDATE）、`snapshot-page`（CANDIDATE）、`graph_v1`（FROZEN）、`graph_v2`（IN_USE_ADDITIVE）、`claims`（IN_USE_CAS），每项带证据测试文件。
- **接口面**：14 个网络操作（方法与路径），直接取自 `chemistry_discovery.NETWORK_OPERATIONS` —— 该常量现在是能力发现路由的唯一来源，评审包与运行时读同一份表。
- **共享样本**：26 组，按层统计接受/拒绝：science 22/4、platform 8/18、frontend 12/14。平台层比科学层严格（拒绝 18 组）是评审要解释的差异，不是可抹平的噪声。
- **兼容矩阵**：graph v1 不变、graph v2 只做加法、分页为候选、claims CAS 不变、只读 GET 为新增。
- **评审清单**：6 条问题（A×2、B×2、AB×2）全部 `open`；`review_status` 固定 `NOT_VERIFIED`，`signatures` 的 A/B 均为空。

验证：`python scripts/acceptance/acp3_network_contract_packet.py --check` 与新建包逐字节一致；`tests/test_acp3_network_contract_packet.py` 5 项断言包完整性、确定性、未签状态、语料计数与运行时操作表同源；本轮契约/频率/清单/文档链接相关 115 项通过。

签署与冻结仍需 A、B 两位评审人填写签名并把状态改为 `PASS`；本机不代签，也不把候选包当作已冻结 wire。
