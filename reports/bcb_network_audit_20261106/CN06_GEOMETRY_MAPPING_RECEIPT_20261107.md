# CN-06 显式原子映射回执

2026-11-07，基线 `499b096b` 加本地修改。CCCP 几何分析按调用者提供的 `atom_uids` 将各文件的坐标和元素对齐。每帧必须覆盖相同的 UID 和元素，物种、电荷和多重度必须一致。距离计算沿用只允许平移与正旋转的 RMSD，现有 500 对象上限仍在两两比较前生效。

| 证据 | 状态 | 观察 |
|---|---|---|
| 显式映射与空间算法 fixture | PASS | 重排后的旋转、平移副本与原结构距离小于 `1e-12 Å`。镜像样本在 `0.1 Å` 阈值下分组独立。缺失、重复或不匹配的 UID、元素冲突、电子态不同及 501 对象输入均被拒绝。 |
| API 预览回归 | PASS | 既有宏观相似性预览通过回归。 |
| BCB 构象成员索引 | PASS | 已留存的浏览预览含 INT_S 帧 0、1 和 INT_P 帧 0，分别记录集合路径、文件 SHA-256、帧序号与起始行。该预览未携带逐帧 UID 映射。[浏览预览](CN03_BCB_BROWSE_PREVIEW.json) |
| 真实几何分析、产物与恢复 | NOT_VERIFIED | 需要经核验的逐帧映射、物种与电子态绑定，以及 Data 受控准备和 Artifact 恢复。几何算法的科学适用性仍待 B 复核。 |

验证命令为 `PYTHONPATH=src` 下的 `python -m pytest -q tests/test_cccp_network_space.py tests/test_acp_network_space_preview.py -p no:cacheprovider`，8 项通过。两份改动的 Python 文件通过 Ruff 检查和格式验证。

## Data 集合帧读取

新增 `collection-frame` 只读接口，从 Graph v2 浏览引用读取单帧 XYZ。它复用项目文件权限和读取预算，并核对项目、任务绑定、完整来源摘要、帧序号和起始行。接口 fixture 覆盖第二帧的 CRLF 原文、跨项目、越界路径、文件权限拒绝、读取超限、来源替换、错误行号和过期 TaskIndex 绑定。网络能力接口通过挂载的 GET 报告支持。

对 `ACP_runs` 原 BCB 项目文件执行离线只读复核。读取使用同一个 Data 项目文件服务和帧提取器，预期 SHA-256 来自 CN-03 浏览预览。INT_S 帧 0、1 和 INT_P 帧 0 均与集合摘要及帧定位匹配，每帧 29 个原子。此项为真实资料的 Data 与解析回执。真实 HTTP 宿主、生产索引发布、逐帧科学映射和分析 Artifact 恢复仍为 NOT_VERIFIED。

相关回归 23 项通过。以 `PYTHONPATH=src` 运行 `python -m pytest -q tests/test_acp_unified_network.py tests/test_acp_network_discovery.py tests/test_cccp_network_space.py tests/test_acp_network_space_preview.py tests/test_acp3_bcb_reconcile.py --basetemp <独立临时目录> -p no:cacheprovider`。Ruff 和文档链接检查通过。

## 科学队列资格与报告

CCCP 新增内部 `analyze_conformer_cohort` 入口。可信解析器须提供严格物种归属及证据、逐帧摘要、稳定结构角色、已核验的立体化学结论、电子态和逐原子 UID。适配器以物种登记的 UID 与元素为基准，独立核对实际 XYZ。扫描帧、过渡态和未知输入均保留引用与排除原因。报告包含完整输入引用、映射摘要、依赖版本、RMSD 原始距离、代表与局部参考坐标。报告标识绑定输入来源及结果。对象数上限为 500，另有 100,000 个原子样本的预算。重复结构引用会报错，防止按任务次数增加结构点。

24 项科学队列、基础算法、预览及 IRC 单帧边界回归通过。以 `PYTHONPATH=src` 运行 `python -m pytest -q tests/test_cccp_irc_boundary_contract.py tests/test_cccp_conformer_cohort.py tests/test_cccp_network_space.py tests/test_acp_network_space_preview.py --basetemp <独立临时目录> -p no:cacheprovider`。样本覆盖不同文件顺序、错误摘要、无映射、错误 UID、不同电子态、未核验立体化学、扫描帧和畸形坐标。可信解析器装配、真实 BCB 映射与 Data Artifact 保存恢复仍待完成。本报告入口尚未对外发布。

## 分析产物保存与恢复

ACP 内部适配器通过现有 Data ArtifactStore 发布。每帧必须已有同一项目和权限作用域的已发布来源，分析前核验完整引用与逐帧原文。报告绑定一个来源的真实作业与 attempt，并保留各来源的作业、attempt、generation 和完整摘要。相同输入重试得到同一引用，阈值变化得到独立引用。恢复使用完整 ArtifactRef，校验存储摘要与报告作用域，并要求调用方复核各来源的当前读权限。

隔离存储回归覆盖重新打开后恢复、不同阈值版本并存、旧 attempt 拒绝、跨项目拒绝、来源权限撤销和报告损坏。首次执行发现 Windows 路径长度超限，缩短资源目录名后通过，完整 SHA-256 仍用于文件寻址和恢复校验。此路径尚未接入 HTTP、受控能力注册或真实 BCB 来源准备流程。

最终 19 项回归通过。以 `PYTHONPATH=src` 运行 `python -m pytest -q tests/test_acp_conformer_analysis_artifact.py tests/test_cccp_conformer_cohort.py tests/test_cccp_network_space.py tests/test_acp_unified_network.py --basetemp <独立临时目录> -p no:cacheprovider`。Ruff 与文档链接检查通过。

## 已发布集合到分析报告

显式准备操作从已发布集合 Artifact 核对项目、作用域、真实 attempt、generation 和完整摘要，再用与浏览 GET 相同的帧解析器核对序号与起始行。单帧 Artifact 保留原文和上游集合引用。隔离回归串联了集合、两个单帧、构象资格校验、报告发布和恢复，恢复时复核单帧与原集合权限。覆盖原文件不变、重复准备、错定位、错 attempt 及跨项目拒绝。此为内部适配器，产品的准备授权与能力装配仍待接入。

BCB 原资料只读复核按同一任务目录匹配本地 `WORK/03_OPT/ORCA/*/*_opt.xyz`。比较有序元素和按历史集合精度四舍五入到六位小数的坐标。INT_S 帧 0、1 分别唯一匹配 `conf_000_opt.xyz`、`conf_001_opt.xyz`，INT_P 帧 0 唯一匹配 `conf_000_opt.xyz`。两份 `job.json` 的 `spec.input` 均记录电荷 0、单重态。该核对记录输出关联及作业输入电子态，逐原子 UID、严格物种与立体化学结论仍待核验，真实 BCB 分析未执行。

## 集合准备 HTTP

`POST .../chemistry/prepare-collection-frame` 要求现有 Data 准备成功记录，按完整引用读取并核验项目归属、作业、attempt、generation、摘要及读写权限。单帧发布复用现有 ArtifactStore，原准备记录与任务数不增加，重复请求返回同一引用。操作通过挂载能力发现，历史未准备的浏览记录仍走只读 GET。

隔离 FastAPI TestClient 使用真实 PrepareOperationService、发布执行器和 ArtifactStore，项目及权限检查点由测试注入。冷缓存、错摘要、错代次、错定位、跨项目和权限拒绝均有断言。集合准备、发现、网络图与科学分析相关回归共 23 项通过，Ruff 和文档链接检查通过。当前 Python 缺少 `uvicorn`，独立服务进程验收仍为 NOT_VERIFIED。真实 BCB 可信映射、分析能力注册和产品恢复入口仍待接入。

## 分析报告恢复 HTTP

新增 `GET .../chemistry/conformer-analysis/{job_id}/{attempt}/{artifact_id}`。请求须指定 generation 与完整摘要。通过 Data ArtifactStore 恢复同一不可变版本，校验元数据与请求定位一致，并重新授权报告、各帧和原集合。恢复保留原始来源、算法报告和诊断，文件读取前后字节一致。该入口可恢复授权的历史分析版本。

隔离 HTTP 回归通过真实 Artifact 文件验证历史阈值版本、错误摘要与代次、元数据指向另一版本、跨项目及来源权限撤销。24 项相关回归通过。真实 BCB 科学证据解析、受控分析入口和独立宿主验收仍未完成。

## 历史集合单帧的浏览器验收

任务详情按能力发现提供单帧读取，客户端核对响应项目、任务、原始集合路径、集合摘要、帧序号和起始行。读取返回指定历史 XYZ。已安装 NEXT 与只读 DSH 浏览器宿主分别通过真实 INT_S 帧 0、1 和 INT_P 帧 0，显示内容与 API 单帧一致，其他项目返回 404。隔离回放的历史数据库与集合来源已记录。[双宿主验收](CN14_RELEASE_ACCEPTANCE_20261108.md)

网络定向回归 97 项、DSH 适配 19 项、单帧和静态清单 Python 回归 2 项通过。该验证范围为历史帧读取与来源追溯。真实 BCB 的可信原子映射、几何比较和分析报告的产品操作仍待验收。

## 已发布分析报告的任务详情入口

网络任务详情按能力发现提供报告恢复。作业来自当前任务，默认使用当前 attempt，允许用户输入历史 attempt。报告资源 ID、代次与完整 SHA-256 摘要构成显式读取引用。客户端核对返回的项目、作业、attempt、资源、代次和摘要。只读 DSH 保留同一入口。报告展示分组代表、成员、排除原因和完整的分析及来源字段。读取失败保留输入，移除上一份报告的显示。

网络定向回归 99 项、DSH 适配 19 项、中英词典 5 项、报告 Artifact 与 Web 清单 Python 回归 6 项通过。DSH 38 个资源重建一致，摘要 `97d9ae0debcb6bdf`。前端测试使用隔离报告样本，后端通过真实 Artifact 文件复核版本和来源权限。报告浏览器验收、自动发现报告、可信 BCB 映射及生产受控分析仍待完成。

## 自动发现可读报告

任务详情展开后按所选 attempt 查询已发布版本，历史 attempt 也可选择。选中版本会填入完整引用，随后使用精确读取。手动输入保留，支持旧连接和已知引用。列表复用 ArtifactStore 与报告读取的授权链，不产生工件或更新记录。超过目录或报告体核验预算时显式返回 413。验收覆盖跨项目、报告与原集合权限撤销、文件损坏、超预算和历史版本选择。

网络定向回归 100 项、DSH 适配 19 项、词典 5 项、Python 报告 Artifact、能力发现和静态清单 8 项通过。DSH 构建摘要 `afc75a04ad680c84`。真实双宿主报告交互、可信 BCB 映射和受控分析仍待验收。

## 可信原子映射的解析规则与真实帧回执（2026-11-10）

分析链要求的 `atom_mapping` 是**按帧原子顺序排列**的 `(atom_uid, element)` 元组；此前只有测试侧手工构造。本轮补上解析器与真实数据回执：

- `cccp/chemistry/semantic/atom_mapping.py`：纯函数 `resolve_atom_mapping`。物种登记必须是非空、UID 稳定的映射；帧必须同原子数、同元素组成，且**元素顺序与登记顺序一致**才解析为 `registered_order`。顺序不同（同组成但排列不同）一律拒绝 `element_order_differs` —— 从不猜一个置换；几何置换匹配需要经过评审的元素感知规则与可信参考，属 B 的科学评审范围。
- 拒绝原因是闭集：`unverified_species_mapping` / `atom_count_mismatch` / `element_composition_mismatch` / `element_order_differs`；`AtomMappingResolution` 是 frozen dataclass，可 `to_dict()`，由 `semantic` 包 re-export。
- `scripts/acceptance/acp3_atom_mapping_receipt.py`：离线只读回执，读浏览索引与真实集合文件，逐帧输出原子数、元素序列摘要、集合摘要比对与解析结果；<br>`--synthetic-uids` 用**明确标注的合成 UID** 在真实几何上跑通已解析路径。

真实 BCB 帧结果（[真实回执](cn06-atom-mapping-real.json) · [合成 UID 回执](cn06-atom-mapping-synthetic.json)）：

| 集合 | 帧 | 原子数 | 集合摘要 | 元素顺序 | 解析结果 |
|---|---|---|---|---|---|
| INT_S (`20260823_145032_002…`) | 帧 0、1 | 29 | 与索引一致 | 两帧相同 | `unverified_species_mapping`（未登记 UID） |
| INT_P (`20260823_145032_003…`) | 帧 0 | 29 | 与索引一致 | — | `unverified_species_mapping` |

即：**元素顺序证据成立**（同集合帧顺序一致、摘要逐帧匹配），缺的正是登记好的逐原子 UID；给出合成 UID 后 3/3 帧按 `registered_order` 解析成功。解析器与回执脚本共 9 项测试（含置换拒绝、组成/计数拒绝、解析结果可被 `analyze_conformer_cohort` 接受、篡改文件被报告为摘要不符）。

仍为 NOT_VERIFIED：真实登记 UID（需要 identity registry 侧提供逐原子映射）、由 B 复核的置换/几何匹配规则、受控分析入口的分析能力注册、以及真实报告的产品操作。
