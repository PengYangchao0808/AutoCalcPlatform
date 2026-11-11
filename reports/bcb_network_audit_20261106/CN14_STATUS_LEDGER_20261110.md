# CN-01—CN-14 交付台账（2026-11-10 收口）

本台账把 14 个任务包的**工程状态**与**外部待办**分开，便于对端签署或继续推进。原则不变：工程项可以标 `DONE`；任何依赖外部方（B 的独立双评、真实 QC 科学结论、真实数据、生产发布、正式 BOM）的门一律保持 `NOT_VERIFIED`，不因工程完成而升级。

## 逐包状态

| 包 | 工程状态 | 本轮交付 | 证据 | 外部待办 |
|---|---|---|---|---|
| CN-01 能力透明 | DONE | 能力/版本投影、按钮门、DSH 只读发现；接口表与运行时同源 | [能力回执](CN01_CAPABILITY_RECEIPT_20261107.md) · [冻结包](../../docs/reference/next-change/acp3-contracts/review/CN02_CONTRACT_FREEZE_CANDIDATE.json) | A/B 接口双评签署 |
| CN-02 契约候选 | DONE | 候选 schema + 26 组共享样本 + 冻结评审包（`--check` 可复跑，`NOT_VERIFIED`、签名为空） | [契约回执](CN02_CONTRACT_RECEIPT_20261107.md) · 冻结包 | 双评签署与正式冻结 |
| CN-03 BCB 索引 | DONE | 对账器 + 浏览索引发布器（dry run / 原子写 / `--replace` 备份 / `--verify`） | [对账回执](CN03_RECONCILIATION_20261107.md) | 原库正式发布（数据变更审阅）与归属审阅 |
| CN-04 二维描绘 | DONE | 描绘产物 + 同一发布器 | [描绘回执](CN04_DEPICTION_RECEIPT_20261107.md) | 真实运行目录发布与界面验收 |
| CN-05 卡片与底栏 | DONE | 分子卡/工具栏；底栏改为壳层订阅并写回真实 `taskRef` | [卡片回执](CN05_CARD_RECEIPT_20261107.md) · [联动证据](cn05-linkage/) | DSH 桌面 GUI 会话验收 |
| CN-06 构象与映射 | DONE | 单帧读取、报告恢复、报告布局修复、可信映射解析器（置换拒绝）+ 真实 3 帧回执 | [几何回执](CN06_GEOMETRY_MAPPING_RECEIPT_20261107.md) · [布局回执](CN06_07_CONFORMER_REPORT_LAYOUT_20261110.md) · [映射回执](cn06-atom-mapping-real.json) | 登记逐原子 UID；B 复核置换/几何规则；分析能力 id 需改冻结契约（阻塞） |
| CN-07 同图展开 | DONE | 逐任务画布卡（有界/代理回退）+ 能量证据只读链（条件摘要、拒绝减法） | [结构任务回执](CN07_STRUCTURE_TASK_BINDINGS_RECEIPT_20261108.md) · [能量证据](cn07-energy-evidence/) | 真实 `energy_report` 产物；验证器判可比性 |
| CN-08 反应与证据 | DONE | 方向/条件/多 TS/竞争步骤/并存结论；IRC 观察；频率证据只读链 | [反应回执](CN08_REACTION_DECLARATION_RECEIPT_20261107.md) · [频率证据](cn08-frequency/) | 真实端点验证与频率科学门（QC） |
| CN-09 相似分析 | DONE | Artifact 保存/恢复/失效；fixture 分析驱动画布区域与相似边 | [相似回执](CN09_SPACE_ANALYSIS_RECEIPT_20261108.md) · [画布证据](cn09-11-edges-browser/) | 真实可写项目分析、UMAP/阈值敏感性、大样本性能 |
| CN-10 分组显示 | DONE | 区域/代表/折叠；含边图浏览器验收（关系/标签/分桶） | [分组回执](CN10_CLUSTER_DISPLAY_RECEIPT_20261108.md) · 同上 | 真实含边数据 |
| CN-11 联合布局 | DONE | 软锚+联合路由、并行扇出、标签避让、240 节点预算、容器变窄重设相机 | [布局回执](CN11_JOINT_LAYOUT_RECEIPT_20261108.md) · 同上 | 真实大项目帧率与三层以上绕线 |
| CN-12 关系交互 | DONE | 关系样式/详情/证据导航；画布显示关系（相似邻居、采样顺序，显示代理） | [关系回执](CN12_RELATION_EVIDENCE_RECEIPT_20261108.md) | 真实声明关系数据 |
| CN-13 分页恢复 | DONE | 快照分页、run-root 游标签名、可请求扫描预算、客户端一次性升级 | [分页回执](CN13_SNAPSHOT_PAGES_RECEIPT_20261107.md) | 真实 >2000 项目、多 worker 部署 |
| CN-14 产品与发行 | DONE | 两次重建 + 已安装 wheel 双宿主回放（含布局、底栏、频率、能量） | [验收回执](CN14_RELEASE_ACCEPTANCE_20261108.md) · [候选证据](cn14-candidate-installed-2/) | 清洁提交同源构建、正式 BOM/durable store、DSH 桌面 GUI、科学门 |

## 外部门（工程完成不改变其状态）

1. **双评签署**：CN-01/CN-02 的 A/B 签名位仍为空；冻结包 `review_status = NOT_VERIFIED`。
2. **真实科学证据**：CN-06/CN-07/CN-08 的频率、能量、端点结论需要真实 QC 运行与 B 的验证器；本机未运行真实模型/QC/LSF。
3. **真实数据**：CN-03/CN-04 的原库发布是数据变更（需审阅与回滚清单）；CN-10/CN-12 的"真实含边图"在 BCB 快照里不存在（0 条关系），当前用明确标注的合成样本。
4. **发行**：正式 BOM 与 durable store 发布、清洁提交同源构建未做；两次候选都是 dirty 候选。
5. **宿主**：DSH 桌面 GUI 会话未验收（只验了独立 DSH 浏览器宿主）。

## 复跑入口

```powershell
# 契约冻结包（确定性）
python scripts/acceptance/acp3_network_contract_packet.py --check

# 真实帧原子映射（只读）
python scripts/acceptance/acp3_atom_mapping_receipt.py `
  --browse reports/bcb_network_audit_20261106/CN03_BCB_BROWSE_PREVIEW.json `
  --project-root ACP_runs/f8022072-48bf-43c8-83e6-d4daac8106b0 --out <receipt.json>

# 含边图 + fixture 分析的浏览器事实（真实 Chromium）
node scripts/acceptance/acp3_network_edge_hosts.mjs <output-dir>

# 双宿主真实 BCB 回放（需先启动回放控制器）
python scripts/acceptance/acp3_network_bcb_replay.py --database artifacts/BCB-restored-runs/acp_jobs.db \
  --replay-root <fresh-dir> --conformer-report-fixture --port <port>
node scripts/acceptance/acp3_network_bcb_hosts.mjs http://127.0.0.1:<port> <fixture-project> <alt-project> <out> --report
```

## 状态口径

本台账的 `DONE` 只表示**该包的工程项与本轮证据已落地**，不表示对应科学门或产品发布门通过。架构总纲 §10.7 的每包状态仍是 `IN_PROGRESS` / `NOT_VERIFIED`，直到外部门真正关闭。
