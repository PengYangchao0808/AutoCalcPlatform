# CN-14 BCB 与发行候选验收

候选以 `499b096b24c26970fcaa57c1d522e6a7fdb0485d` 上的当前工作树构建，版本为 `0.3.0`。本轮使用 `--allow-dirty` 生成验收候选。每个发行清单包含构建时工作树状态、各角色实际纳入的文件摘要及产物摘要。清洁提交与正式 BOM 仍需独立验证。

## 真实 BCB 只读资料

重新运行对账脚本读取原始库和恢复库。两份结果解码后分别与 CN-03 留存清单相同。每库 11 条 Task、4 条 Job，按原范围排除 1 条其他项目 Task。原目录仍可定位 INT_S 的 2 帧、INT_P 的 1 帧、成功扫描的 21 帧与 2 个初猜，以及失败扫描的 40 帧与 2 个局部候选。恢复库保留登记与状态冲突，缺失的运行材料仍标为缺失。资料与关联建议见 [BCB 对账回执](CN03_RECONCILIATION_20261107.md)。

- 原库复验清单 SHA-256 为 `11e3f741abb62dcc5a6945009535642fc72fdfa4f3d6cdc5eca992932fc79e4d`。
- 恢复库复验清单 SHA-256 为 `42fcbc97ed44853e395b0a028f2c69c48308f449043f0cad2256aec3d90ba687`。

## 各项验收范围

| 项目 | 结果 | 当前证据 |
|---|---|---|
| BCB 实际文件和历史任务 | PASS | 原库和恢复库逐项只读重放。两份清单内容与留存一致。 |
| 网络 API、共享契约与对账回归 | PASS | 36 项通过，使用隔离测试数据和本地临时目录。 |
| DSH 浏览器与宿主边界 | PASS | 真实 Chromium 中运行已生成 DSH 资源和 fixture API。五种宽度、挂起和恢复、会话隔离及零未捕获异常。 |
| NEXT 与 DSH 独立宿主的真实 BCB 全流程 | NOT_VERIFIED | 仍需使用固定候选对真实资料完成首屏、展开、关系、证据、刷新及项目隔离。 |
| 三角色安装及根发行 | PASS（首轮范围） | 离线安装到独立目录。CCCP 26 个科学契约样本通过，Worker 冻结和重放拒绝通过，Web 回环 HTTP、打包 HTML/JS 和 ETag 通过，根 CLI 帮助可用。安装使用本机现有依赖。 |
| 三角色 wheel 和 sdist | PASS（首轮范围） | sdist 离线重建后，各角色 wheel 内容与对应的原 wheel 文件映射一致。 |
| 静态清单字节复现 | PASS | 首轮 Windows 构建写出 CRLF。改用 UTF-8 LF 后，重建的 Web wheel 内清单与工作树逐字节一致，270 个静态资源均通过 SHA-256 复核。 |
| 实际科学结论与生产发布 | NOT_VERIFIED | 科学回归只覆盖已报告范围，正式 BOM 与发布准入继续独立验证。 |

agent-browser 命令和仓库内二进制在本机无法启动，浏览器回执使用现有 Chromium/CDP 测试。构建和完整回归使用隔离目录及所需的本地子进程权限。首轮构建输出保留供审阅。

## 已安装 Web 上的真实 BCB 浏览器回放

新增回放入口从恢复库以 SQLite 只读连接复制数据库，仅修改副本的项目文件根目录，装入该副本自己的浏览索引和已准备的真实描绘。用修复后重建的 Web wheel 提供 NEXT 静态文件与实际 API。回环服务没有装配调度器，写请求返回 405，未知项目返回 404。实际 BCB 快照有 2 物种、2 结构、3 个 attempt 和 3 条历史记录，6 条任务带浏览索引。两张描绘状态均为 `ready`。该快照有 0 条关系，反应步骤与科学结论仍需单独验收。

同一快照分别经已安装 NEXT 和独立的 DSH 浏览器宿主读取。DSH 使用实际插件的资源、代理、健康和会话路由。两端均通过画布首屏、展开后列表、结构详情、切到 PYC 后返回 BCB，浏览器未捕获异常均为 0。实际安装的 DSH Electron 另通过 Cordis 激活、注入和卸载探针。桌面 GUI 会话与官方布局容器组合仍需复验。

回放识别出两个产品缺口并复验修复。DSH 构建现在将 Cytoscape 装入私有运行环境，宿主全局保持隔离。卡片 SVG 现在带有匹配画布节点的固有尺寸。最终两端截图均可看到 INT_S、INT_P 的完整二维图、名称和摘要。DSH 构建摘要为 `fb88b520de6b3b0b`，网络回归 96 项通过。本轮改动前的全量前端复验为 1,441 PASS / 0 FAIL，已启用 Python 契约对照。

浏览器截图和机器回执保存在输出目录 `final-web-bcb-cdd3b0ec-7dc5-4706-be8d-dcab8474e901`。复验入口为 `scripts/acceptance/acp3_network_bcb_replay.py` 和 `scripts/acceptance/acp3_network_bcb_hosts.mjs`。反应与科学证据交互、科学门以及清洁候选 BOM 仍需独立验收。

## 真实历史扫描与刷新恢复

历史成功扫描保持在原有 `uncategorized` 项目。回放复制原数据库并初始化缺少的空结构来源索引。迁移更新了任务时间戳。回放先确认准备索引与原行匹配，再确认迁移后的绑定字段仅时间戳不同，才为副本重新生成绑定。21 个扫描帧和两个初猜的几何文件逐个通过原始 SHA-256 后复制到隔离目录。Windows 回放数据目录使用短路径以保留历史文件名。

已安装 NEXT 和 DSH 浏览器宿主均显示 21 / 21。两端分别点击初猜条目下的来源，读到以下几何文件。浏览器计算的 SHA-256 均匹配原始索引。同一文件路径在 BCB 项目返回 404。整页刷新后，两端均恢复列表和已选中的同一任务详情，未捕获异常均为 0。

| 初猜 | 原始采样帧 | SHA-256 |
|---|---|---|
| `ts_guess_017.xyz` | `frame_016.xyz` | `83fd266ffb2e6ee136443900a3b66b5acc40a34f9e50e524fbfac608b55e1857` |
| `int_guess_018.xyz` | `frame_017.xyz` | `d5ae26a6803d47e9a00cbe70fc32ded65cdfe433c33d240304df5ac8e6aaa323` |

双宿主机器回执与刷新前后截图保存在输出目录 `scan-browser-6217be39-e8a6-4481-a335-9a368bfa43ac`。验收使用浏览器脚本的 `--scan` 模式。该结果证明历史扫描和来源可读，TS、INT 科学判定仍取决于各自验证。

## 真实历史构象集合

任务详情现使用 `collection-frame` 读取集合中的指定几何。NEXT 和只读 DSH 浏览器宿主在重建的 Web 候选上分别读到 INT_S 的帧 0、1 和 INT_P 的帧 0。浏览器显示内容逐字匹配 API 返回的单个 XYZ，另一项目对相同请求返回 404。回放核对完整集合摘要，保留原任务和起始行。

浏览器回执与截图位于输出目录 `collection-browser-5550339f-c4fe-4d1b-8555-5fbd491173e5`，复验使用 `--collection` 模式。网络回归 97 项、DSH 适配 19 项、单帧 API 与静态清单 2 项通过。DSH 构建摘要 `d7baa41bb42eb2a9`。构象同一性与分析报告验收另计。

## 数据变更与回滚依据

本轮以只读方式比对资料。拟关联记录可从原库清单的 `association_preview` 审阅。后续发布前需逐条冻结旧项目、任务绑定及索引引用，单独核对成功扫描与 INT_P 的输入证据，并对缺少独立目录绑定的记录保留明确判定。回滚所需的旧绑定、数据库备份摘要和发布前后校验应随实际变更回执一起保存。

## 重新构建并安装的候选（2026-11-10）

CN-05—CN-13 本轮改动之后，重新构建三角色发行候选并**从已安装 wheel 提供静态资源**复验双宿主：

- 构建：`python scripts/build_release.py --allow-dirty --role all --out artifacts/cn14-candidate-fbc5fad8`（HEAD `499b096b` + 工作区改动；仍是 dirty 候选，不是清洁提交）。
- 安装：`pip install --no-deps --no-index --no-compile --target <clean-dir>` 三个 wheel 全部成功；`acp.__version__ == 0.3.0`；`acp.api.server._FRONTEND_DIR` 解析到 wheel 内的 `acp_web_assets`，即页面与 JS 来自候选自身而不是源码树。
- 回放：`acp3_network_bcb_replay.py`（以已安装包为 `acp`）+ `acp3_network_bcb_hosts.mjs --report`，NEXT 与只读 DSH 两端都通过：`bottomBarTask = cn14-conformer-report-fixture`、`frequencyState = unavailable` / `task_directory_missing`、报告布局 10 行 / 0 重叠 / 0 横向溢出、错误摘要被拒、跨项目 404。
- 证据：[双宿主截图与回执](cn14-candidate-installed/)（`browser.receipt.json`、`next-conformer-report.png`、`dsh-conformer-report.png`）。

| 制品 | 字节 | SHA-256 |
|---|---|---|
| `cccp-0.3.0-py3-none-any.whl` | 45,038,191 | `sha256:7386b164d852bab3f19a83846ffda596da4586f9cd7131f0335fc7aa5575a974` |
| `acp_worker-0.3.0-py3-none-any.whl` | 967,429 | `sha256:b03e0bb1a8bb6f94619f1d08f548bf613e3c39940c8e9ffbfd2bdb1eaded049a` |
| `acp_web-0.3.0-py3-none-any.whl` | 7,158,240 | `sha256:b90ac4bad9dd3be282c5a3cf8ec461c3262335cf8f87dacd2708fa277044cacb` |
| `cccp-0.3.0.tar.gz` | 44,864,851 | `sha256:247788628b53f8abd4050a4cd4df86ba50dc313384c61469b6f9f1de48f552f0` |
| `acp_worker-0.3.0.tar.gz` | 923,797 | `sha256:692f910a8c6b2618751cde9857dbc97ed1f86be36a31ddfa6b25df9feee92b44` |
| `acp_web-0.3.0.tar.gz` | 6,784,697 | `sha256:5f1ce3d0b2336def2e137352f8b7d5d108e9e14e921d533039840ac1f2b9e15d` |

仍为 NOT_VERIFIED：清洁提交上的同源构建、正式 BOM 与 durable store 发布（`check_release_artifacts.py` 的 BOM 模式未运行，本轮只做了离线安装与已安装包的浏览器验收）、DSH 桌面 GUI、真实反应证据与科学门。

## 第二次重建：包含 CN-07 能量证据与容器重设相机（2026-11-10）

CN-07 能量证据、逐任务卡与容器变窄重设相机落地后再次重建并安装，重复同一条已安装包双宿主回放：

- 构建 `artifacts/cn14-candidate-b334f526`（HEAD `499b096b` + 工作区改动，dirty 候选）。
- 安装后 `acp.__version__ == 0.3.0`，`_FRONTEND_DIR` 指向 wheel 内 `acp_web_assets`；`acp/api/chemistry_energy_evidence.py` 在包内，`module.js` 含逐任务卡样式。
- 回放两端通过：`bottomBarTask = cn14-conformer-report-fixture`、`frequencyState = unavailable`、`energyState = unavailable`（均为 `task_directory_missing`）、报告布局 12 行 / 0 重叠 / 0 横向溢出、错误摘要被拒、跨项目 404。
- 证据：[双宿主截图与回执](cn14-candidate-installed-2/)；能力发现同时报告 `frequency_evidence_read` 与 `energy_evidence_read` 可用。

| 制品 | 字节 | SHA-256 |
|---|---|---|
| `cccp-0.3.0-py3-none-any.whl` | 45,039,793 | `sha256:244c5828ab96e868ba762cba115eef72bc45497a61aaac7d7fad7cc9b94936c8` |
| `acp_worker-0.3.0-py3-none-any.whl` | 967,429 | `sha256:c96e98dacc85187cc4880c2f6c6583958d8e5a4627a1517d446c2089669a55fc` |
| `acp_web-0.3.0-py3-none-any.whl` | 7,163,790 | `sha256:680028bc83c7ce5e5ce42d625d55d880b6817324e9f0088382202f826ebebc27` |
| `cccp-0.3.0.tar.gz` | 44,866,271 | `sha256:31e10904f775462b4bf15cdc9e5b26080047d74131a860f5d9a13fb9e867ada3` |
| `acp_worker-0.3.0.tar.gz` | 923,771 | `sha256:ed7ec1140b9cb90cacd0d62fb46aa659e746eb50d3f9600b0f96983027f36544` |
| `acp_web-0.3.0.tar.gz` | 6,788,990 | `sha256:c330444921249f65b66c28b4a45cf116f6380aedc7df06082c2dd94e6edb1992` |

同一组未验证门保持：清洁提交同源构建、正式 BOM/durable store 发布、DSH 桌面 GUI、真实反应与科学证据。
