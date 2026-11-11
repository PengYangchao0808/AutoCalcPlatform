# CN-09 相似性分析保存与恢复回执

显式 POST 保存项目 Data Artifact。报告冻结登记对象、可比较资格、排除项、阈值、版本、依赖、原始 Tanimoto 距离、分组和坐标。有效对象少于三个时保留原始距离与 MDS 坐标，分组为空。项目 Artifact 使用与作业 Artifact 相同的原子发布和摘要校验，无需构造作业或 attempt。GET 恢复精确版本并复核当前输入快照，不运行相似性算法。输入变化与输入不可核验分别表示，跨项目无法恢复同一工件。

隔离测试覆盖两个有效对象、TS 排除、不支持的身份方案、同阈值重复保存、不同阈值生成新版本、重开读取、快照失效、登记库不可读和文件损坏。网络结构来源读取改为显式只读连接，首次读缺库时保持文件系统原状。现有登记字段无法区分同方案下所有历史弱拓扑，尚需接入来源级判定证据。

完整浏览器使用、筛选保持分析、真实 BCB 数据、UMAP/种子与阈值敏感性以及大样本质量和性能仍待验证。试跑独立 Artifact 遮蔽测试时当前环境缺少 `uvicorn`，该套件未执行。

139 项相关回归通过。以 `PYTHONPATH=src` 运行 `python -m pytest -q tests/test_acp_network_space_preview.py tests/test_cccp_network_space.py tests/test_acp_conformer_analysis_artifact.py tests/test_acp_network_discovery.py tests/test_acp_unified_network.py tests/test_acp_structure_source_store.py --basetemp <独立临时目录> -p no:cacheprovider`。补充无效摘要大小元数据的错误转换后，项目与作业 Artifact 子集复验 10 项通过。Ruff 与文档链接检查通过。

## 前端保存与恢复

能力支持时，现有分析操作保存项目报告。兼容后端仍可运行预览。用户可用完整摘要恢复，也可复用当前项目和连接在本地保存的最近摘要。原始距离可通过两个结构选择器查询。过期与无法核验的报告保留原始距离及原因，画布只应用当前报告的参考坐标。只读 DSH 适配器开放 GET 恢复。

网络定向模块测试 83 项、DSH 适配测试 19 项通过。DSH 38 个文件逐字节一致，摘要 `008e65e47ddd5fe4`。Web 静态清单新鲜构建一致性通过。真实宿主交互、代表规模质量、阈值敏感性与 UMAP 验收仍待完成。

## 真实浏览器中的分析布局与相似边（2026-11-10）

合成明确标注的边图 fixture 之外，`scripts/acceptance/acp3_network_edge_hosts.mjs` 还给模块注入一份**明确标注为 fixture 的分析报告**（5 对象、2 组、4 对在 0.3 阈值内），点击画布上的"分析结构相似性"后核对：

- 区域框 2 个（"Species 1–3 · 3 成员"、"Species 4–5 · 2 成员"），半透明虚线，不是统计置信边界；
- 相似边 4 条，标签是报告里的原始 Tanimoto 距离（`0.1000` / `0.1500` / `0.1500` / `0.2000`）；
- 应用参考坐标后联合布局仍然可整体适应（主图节点全在画布内），390px 容器下同样无横向溢出；
- 未捕获异常 0。

截图：[相似分析后的画布](cn09-11-edges-browser/edges-similarity-1360.png) · [机器回执](cn09-11-edges-browser/edge.receipt.json)。

仍为 NOT_VERIFIED：真实可写项目上的分析（本轮分析报告是 fixture，不是 `molecular_space` 的真实运行）、UMAP/种子/阈值敏感性、代表规模质量与大样本性能。
