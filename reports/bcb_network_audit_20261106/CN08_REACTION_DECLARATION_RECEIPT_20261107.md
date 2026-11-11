# CN-08 反应声明与图投影回执

反应声明增加方向、比较条件、多个 TS 结构引用和竞争步骤引用。科学语义复用 CCCP `NetworkStep`、`ComparisonConditions` 与显式 Unknown。TS 和竞争引用在当前项目内校验。现有 CAS 持久化保留来源和版本，旧客户端 PATCH 省略新增字段时沿用原值。Graph v2 保留外部参与者、计量、方向和引用，逆向交换反应物和产物连接的端点。步骤保持 `not_evaluated`，未加载的 TS 或竞争步骤有诊断。

32 项回归通过，覆盖开放体系正样本、显式未知及已知条件、逆向、可逆、两个 TS、跨项目或错误角色拒绝、同请求重放、旧客户端 PATCH、共享契约与既有图投影。首次测试发现机器契约未与模型同步，重新生成后通过。执行命令为 `PYTHONPATH=src` 下的 `python -m pytest -q tests/test_acp_unified_network.py tests/test_acp3_chemistry_contract_corpus.py tests/test_acp_chemistry_graph_projection.py tests/test_acp_conformer_analysis_artifact.py --basetemp <独立临时目录> -p no:cacheprovider`。Ruff 与文档链接检查通过。

实际 IRC 端点与验证产物、冲突 claim 投影、前端方向与证据展示、双人接口评审及真实资料验收仍待完成。

## 并存结论与 attempt

Graph v2 新增版本化 `claim_records`，每条保留声明、结论及完整证据引用。节点的摘要将当前、历史与未核验声明分列。支持与反驳同时出现时，摘要为 `mixed`，节点无单一结论。当前边带 `claim_ref` 和 `claim_conclusion`，历史或未知 attempt 的声明仅保留可追溯记录。当前 attempt 使用 JobStore 批量读取并核对项目；没有作业记录的任务仍显示历史记录。Graph v1 保持原有行为。

相同回归命令新增一条真实 CAS 存储与 Graph v2 的测试，共 33 项通过。样本同时保留两种相反结论、两条不同类型的证据引用，并排除过时 attempt 和未知 attempt 对当前结论的影响。机器契约已重新生成。验证产物到声明的绑定、实际 IRC 端点和前端展示仍待完成。

## IRC 端点观察

显式登记入口从已成功准备的正式 IRC 产物读取单帧 XYZ，核对项目、访问权限、作业、attempt、代次、摘要和产物路径。观察绑定反应 revision 与已声明的 TS，重复登记返回相同观察 ID。Graph v2 展示产物引用、原生方向、未提供的一侧和未知物种。重跑 IRC 或修改反应后，原观察转为历史。该证据支持追溯原始端点几何，科学匹配和 IRC 验证结论仍由验证器给出。

隔离 HTTP 回归使用真实准备操作数据库、发布器和 ArtifactStore，来源字节与项目权限由 fixture 提供。测试含未预期端点几何、单侧未知、错摘要、旧版本、旧 attempt、幂等重放及 Graph v2 历史投影。该项未运行真实 IRC 或变更 BCB 资料。验证器接入、频率证据和真实宿主验收仍待完成。

## 频率证据接入（2026-11-10）

频率证据接成一条只读、可解释的链，而不是让前端解析日志：

- 新模块 `acp/api/chemistry_frequency_evidence.py` 只读任务**已发布**的 `RESULT/result_manifest.json` 与其 `frequency_modes`/`frequency_report` 产物（最多 8 个、单个 2 MB、路径必须留在 `RESULT/` 内），返回模式数、虚频数、虚频值（最多 8 个）、最低模式与 `normal_modes_available`。它不解析 QC 日志、不取远端文件、不做 TS/极小值判定。
- 新路由 `GET /projects/{id}/chemistry/frequency-evidence/{job}/{attempt}`：项目与 attempt 精确匹配，任务目录不在本机时返回 `state: "unavailable"` 且 `reasons: ["task_directory_missing"]`（**不会**自动取回）；没有产物返回 `absent` 并给出原因，绝不把"没有证据"写成 0 个虚频。能力发现新增 `frequency_evidence_read`。
- 前端任务详情新增"频率证据"面板：默认折叠，展开才读取（选中任务不产生请求）；显示产物引用、模式/虚频计数、原始虚频值与"这是已登记产物中的事实，不是 TS / 极小值判定"。DSH 只读客户端的 `chemistryGraph` 白名单同步放行该方法。

验证：Python 9 项（缺失/畸形清单、产物含虚频、最小值、路径穿越拒绝、无频率产物、路由 attempt/跨项目拒绝、目录缺失、能力发现）；网络定向 109 项、全量前端模块 1,454 项；双宿主 `--report` 回放两端 `frequencyState = unavailable`、`frequencyReason = task_directory_missing`，且面板文案包含"不是 TS / 极小值判定"。截图与回执见 `artifacts/cn08-frequency-browser-07ed7bcf/`。

仍为 NOT_VERIFIED：真实 ORCA 频率产物上的读取（本机无真实 freq 任务）、频率判据与 claim 结论（属 B 验证器）、远程任务按需取回。
