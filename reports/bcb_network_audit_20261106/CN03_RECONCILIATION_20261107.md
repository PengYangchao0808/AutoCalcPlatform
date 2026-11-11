# CN-03 BCB 本地资料对账

2026-11-07。两份 SQLite 数据库各有 11 条 Task 和 4 条 Job。对账纳入 BCB 项目的 6 条 Task 及旧清单指定的 4 条未分类扫描 Task。另一个项目的 smoke Task 排除。脚本以 SQLite 只读事务读取各库，随后核对各自本地文件。文件读取与数据库事务分属不同阶段，证据范围为本次本地清点。[原库清单](CN03_ORIGINAL_INVENTORY.json) · [恢复库清单](CN03_RESTORED_INVENTORY.json)

| 记录 | 原库及原目录观察 | 恢复副本观察 |
|---|---|---|
| SUB、INT1 | 任务存在，目录缺失 | 同样缺失 |
| INT_S、INT_P | 完成的 Job 各有最终构象集合，分别保留 2 帧和 1 帧。成员带源文件 SHA-256、帧序号和起始行 | Job 和索引存在，Task 指向的目录缺失 |
| 三条早期失败扫描 | 两条缺目录。一条与成功扫描共用目录，缺独立 Job 目录绑定 | 三条均缺目录 |
| 后续成功扫描 | Job 绑定共用目录。21 个声明的扫描帧均有文件。两条候选保留其候选文件和原扫描帧引用 | Job 存在，目录缺失 |
| TS1 | 孤立 Task 记录 running，checkpoint 的 item_001 为 failed，保留两项状态与错误文本 | 同样存在该冲突 |
| 后续失败扫描 | Job 为 failed，job.json 为 running。存在 40 个扫描帧文件及两个局部候选 | 状态冲突仍在，原扫描帧与候选未在对应目录发现 |

已完成扫描的输入和 INT_P 最低能结构文件摘要不同，严格单帧解析后得到相同的元素顺序和数值坐标。预览记录这项证据以及原、拟关联项目。三条早期失败扫描只有历史任务范围可供审阅，其中一条的共用目录不能提供独立输入证据。四条均列为待审阅，材料只在对应本地目录绑定成立时列出。预览的潜在影响包括 Task、对应 Job 和索引引用。正式操作前还须冻结完整关联 diff 和回滚所需的旧绑定。

集合成员和候选的清单将几何来源与计算准入分开。独立 Task 缺少 Job 时保留空 attempt。失败扫描的 40 个文件按观测结果列出，执行状态继续取 Job 记录。恢复库 BCB 项目当前有 2 条结构源索引、2 条结构身份和 0 条 claim。

本轮验证了真实两库清单及 3 项回归。测试覆盖共享目录归属、集合后续帧与截断尾部、历史路径越界拒绝。Ruff 检查通过。可用 `PYTHONPATH=src` 执行 `python scripts/acceptance/acp3_bcb_reconcile.py <run-root> [--historical-root <旧路径前缀>]`，将标准输出保存到独立报告文件。原库的历史前缀为 `/mnt/e/Calculations/Common_Script/Auto_Calc_Platform/ACP_V1_20260811/ACP_runs`。

## 浏览索引与图投影

对账器新增 `--browse-project`，从相同本地证据生成单项目 JSON。预览按现有归属分开保存。BCB 的 6 条记录带 3 个集合成员、40 个扫描帧、2 个候选和 TS1 checkpoint。未分类的 4 条记录带 21 个扫描帧及 2 个候选，均来自有 Job 目录绑定的成功扫描。[BCB 浏览预览](CN03_BCB_BROWSE_PREVIEW.json) · [未分类浏览预览](CN03_UNCATEGORIZED_BROWSE_PREVIEW.json)

Graph v2 的 `include_browse=true` 读取已准备的项目文件 `network-browse-index.v1.json`。该文件是本地浏览观察的可重建投影。它经过现有项目文件授权，并以 TaskIndex 当前项目、任务、Job、工作流、状态、路径和更新时间匹配记录。恢复副本改变了 Task 绑定，原库预览中的 10 条记录均被拒绝。恢复库应从自己的材料重新生成预览。

68 项网络、契约及对账回归通过。接口测试覆盖缓存读取、快照摘要变化、过期 Task 拒绝、跨项目缓存拒绝以及缓存文件保持原样。真实预览也已用两库的 Task 绑定复验。浏览索引发布到运行目录、界面消费以及跨项目关联审阅仍待完成。

## 浏览索引发布（2026-11-10）

对账与发布现在是两步。新增 `scripts/acceptance/acp3_publish_network_index.py`：重新校验 `acp3.chemistry.browse-index.v1`（含每条 `BrowseRecord` 的处置、材料引用与 500 条上限），核对索引项目与请求项目一致，从活动库读取该项目 `run_root`，默认 dry run；`--write` 才原子写入 `<run_root>/network-browse-index.v1.json`，已存在不同版本必须 `--replace` 且先备份，`--verify` 逐字节核对已发布副本。拒绝一律不写盘并返回退出码 2。

真实 BCB 浏览预览 dry run 为 `would_write`：6 条记录、16,233 字节、摘要 `sha256:c751544a1cae6e273eab0666b36c0e6f6ede216632fab1ed946a2c69a732dde8`，目标为恢复库项目目录。随后在一次性回放副本上写入同一索引：再次发布返回 `unchanged`，`--verify` 返回 `verified`（[写入回执](cn03-publish-write.json) · [复核回执](cn03-publish-verify.json)）。3 项发布器测试通过，覆盖 dry run、幂等、复核与四类拒绝。

真实原库的正式写入与跨项目归属审阅仍需人工数据变更评审；本轮未改动原库或生产运行目录。
