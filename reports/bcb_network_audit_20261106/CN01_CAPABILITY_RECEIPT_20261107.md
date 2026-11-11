# CN-01 能力与版本切片回执

日期：2026-11-07（Asia/Shanghai）。主写：A。基线 `499b096b` 加已有广泛工作区修改。接口双评：NOT_VERIFIED。本回执承接 CN01_SCHEMA_RECEIPT_20261107.md；不另建总进度台账，不宣布整包完成。

## 实现与来源

- `src/acp/api/chemistry_discovery.py`：typed `NetworkCapabilities` → 生成 OpenAPI；新 GET 由挂载 schema 的精确 method/path 投影网络扩展接口支持，附后端包版本与已有 health。没有数据库、项目、QC、远端或依赖探测。`server.py` 同批挂载。
- `frontend/js/client/chemistry-graph-query.js`：发现严格验证响应；缺路由保持 unknown，损坏 schema/5xx 拒绝；无能力持久缓存。支持动态 Controller key，并拒绝旧连接迟到发现结果。既有 v1/旧图回退保留。
- 网络模块：独立版本/能力提示，不改身份提示；反应与分析入口必须同时具备宿主操作方法和后端可用能力。缺项停用并直接展示原因。schema 错误不再误标断连。打开网络的新增流量仅 GET。
- DSH restricted client：仅暴露网络初始化、发现及图读取；声明和分析继续受宿主只读门控制。生成资源同步，不绕过原有安全边界。

## 验证与范围

| 层 | 命令 / 证据 | 结果 |
|---|---|---|
| 相关 API | `PYTHONPATH=src python -m pytest tests/test_acp_network_discovery.py tests/test_acp_unified_network.py tests/test_acp_network_space_preview.py -q` | PASS：12 passed |
| 全前端模块 | `node frontend/js/module_tests/run_all.js` | PASS：1393 passed / 0 failed |
| 网络模块最终子集 | `node frontend/js/module_tests/run_all.js reaction_network` | PASS：74 passed / 0 failed |
| DSH adapter | `node frontend/js/module_tests/run_all.js dsh_adapter` | PASS：19 passed / 0 failed |
| DSH 服务/资源回归 | `node --test frontend/dsh-plugin/test/*.test.mjs` | PASS：142 passed / 0 failed |
| 网络真实 Chromium / fixture API | `node frontend/js/module_tests/acp3_network_discovery.browser.mjs`；[机器回执](cn01-browser/receipt.json)及同目录截图 | PASS：新、旧、schema损坏、500四场景；390px无横向溢出，打开网络无POST，无未捕获异常 |
| DSH 原有浏览器套件 | `node frontend/dsh-plugin/test/browser-smoke.mjs` | PASS：生成资源、宿主边界/恢复，1480/1100/850/575/390px，无未捕获异常；不是网络双宿主真实BCB验收 |
| 资源一致性 | `node frontend/dsh-plugin/scripts/build.mjs --check` | PASS：38文件，digest `2aa283cc637b7c53…` |
| Python 新增文件检查 | `python -m ruff check ...` / `ruff format --check ...` | PASS（chemistry_discovery.py、test_acp_network_discovery.py） |

受限运行曾因临时目录权限产生5个API setup errors，因子进程创建限制产生全前端1个失败及DSH启动失败。允许测试使用正常临时目录和自身子进程后，原命令复验通过；没有改 marker、跳过、垫片或放松断言。浏览器最初发现 schema 错误被误标 disconnected，修复后新增无HTTP状态码负例并复验。agent-browser不在PATH，项目内二进制亦无法运行；使用仓库既有 Chromium/CDP 测试辅助器，不安装外部依赖。

全前端1393项通过后，补充同schema但nodes/edges缺失或非数组的拒绝守卫；最终查询子集10/10通过，资源再次生成，四场景Chromium再次通过。未以标签正确替代基本集合结构检查。

## 源码、资源与运行后端对账

[机器对账](CN01_VERSION_COMPARISON_20261107.json)记录关键源文件SHA-256、生成资源digest及对当前 `127.0.0.1:8765` 的只读观察：health=200、后端OpenAPI版本0.3.0；发现路由404，已挂载网络扩展路径仅graph.v1。当前运行服务尚未加载graph-v2、反应声明、相似性预览和本轮发现路由。没有重启服务。

包版本0.3.0相同不能证明源码相同；health的bb309…是冻结契约候选，不是当前进程源码证明。当前工作树未提交，生成包包含其他既有修改，因此不是已固定的可部署发行版本。

## 发布候选与回滚清单（未执行）

1. 先完成接口双评，固定完整候选commit和完整工作区归属；按上面的源文件hash、资源manifest重新核对，不能只选本轮文件却沿用包含其他修改的静态包。
2. 使用既有四发行构建/安装流程生成候选，在隔离安装环境复验发现与旧图、schema/5xx、只读DSH、项目隔离和资源一致性；每个安装/宿主独立留证，不拿fixture代替BCB。
3. 发布前记录现行服务配置、安装制品与静态资源manifest/摘要；本轮无DB migration或研究数据改写。部署和生产重启是独立最后操作，未获得具体授权前不执行。
4. 回滚以既有发行流程恢复上一份后端制品及匹配静态资源/配置；不得删除或改写研究记录、claim或attempt。重新GET health/OpenAPI并核对旧图可读，保留本次失败证据。

## 剩余门

CN-01仍为IN_PROGRESS/NOT_VERIFIED：接口双评、独立安装和固定发行候选、NEXT/DSH真实BCB网络整体验收未完成。当前四场景网络截图仅独立模块fixture；DSH宿主测试仅证明既有宿主隔离。科学依赖运行可用性、写授权、严格物种等价、真实QC均不由发现响应证明。其余CN-02—14保持原任务范围，未由本回执关闭。

## 接口评审材料（2026-11-10）

接口双评所需材料已集中到 CN-02 冻结候选包：`docs/reference/next-change/acp3-contracts/review/CN02_CONTRACT_FREEZE_CANDIDATE.json`（由 `scripts/acceptance/acp3_network_contract_packet.py` 生成，`--check` 可复跑）。包内"接口面"一节列出 14 个网络操作的方法与路径，直接取自能力发现路由的唯一常量 `chemistry_discovery.NETWORK_OPERATIONS`，因此评审看到的接口表与运行时返回的 `capabilities` 键集合必然一致。

这仍是材料：`review_status` 保持 `NOT_VERIFIED`，A/B 签名位为空，签署与冻结不由本机代做。
