# BCB 研究清点与 ACP-NEXT 化学网络完整修复方案

日期：2026-11-06。代码基线：499b096b + 当前未提交修改。性质：只读调查与待实施方案；不是修复完成回执。

## 1. 结论与调查范围

当前有三个叠加问题：画布没有正确使用节点坐标；研究资料仅部分进入结构索引和图投影；导航与展示把实现层级、筛选、图例同时堆给用户。仅调整 CSS 或补启动索引器不能完整修复。

已读原 ACP_runs/acp_jobs.db 与恢复副本 artifacts/BCB-restored-runs/acp_jobs.db；清点原运行目录五个研究目录、manifest、候选确认记录、checkpoint；重新 GET 当前 8765 项目图；核查网络模块、投影、索引与产品策略；读取前次界面修复聊天以承接首页流程要求。数据库以 mode=ro 打开。

本报告的“完整”指本地已找出的 ACP 研究记录必须逐项交代去向。未访问远程集群、旧 WSL 内独有文件、实验记录或云端 BCB 文档，不能声称覆盖用户所有科研资料。曾尝试扩大到本机计算目录的文件名检索，因范围过大中止；它不构成全盘检索完成证据。

证据：[inventory.json](inventory.json)、[live-graph.json](live-graph.json)、[真实渲染库复现](reproduce-layout.cjs)。前次报告中的 PASS 仅保留其原验收范围。

## 2. 找到的 BCB 研究

BCB_Allene 原项目 ID：f8022072-48bf-43c8-83e6-d4daac8106b0。两库各 4 条 jobs、11 条 tasks；BCB 项目有 6 条 task，未分类项目有 4 条疑似关联的 PES task，另有 1 条其它项目 smoke task，不纳入 BCB。

| 研究对象/分支 | 找到的证据 | 当前缺口与正确呈现 |
|---|---|---|
| SUB | BCB task，20260822_232631_001，failed | 当前原运行目录未找到对应目录；显示历史研究记录、资料缺失，不能造物种结构 |
| INT_S | 20260823_145032_002；energy 旧工作流，jobs=completed；Confsearch 目录 430 文件、17 XYZ；最终集合 2 帧 | 仅最低能结构被索引；应能展开最终构象、原始产物与方法，不能将两帧称为两个物种 |
| INT_P | 20260823_145032_003；jobs=completed；101 文件、15 XYZ；最终集合 1 帧 | 已有最低能结构，需恢复研究任务/证据/二维结构关联 |
| INT_P 扫描早期记录 | 未分类 task：20260824_194151_001、194807_002、201546_001，均 failed | 仅 task 投影留存；不能虚构当前 job/attempt 或自动恢复执行 |
| INT_P 21 点扫描 | 未分类 job/task 20260825_130522_001，completed；201 文件、49 XYZ；输入坐标 atoms=[6,5]，1.5→3.5 Å，21 点 | 归属在 uncategorized，BCB 图看不到；须以输入结构、源引用与摘要核对关联，不按文件名直接迁项目 |
| ts_guess_017 | 扫描 candidate manifest：frame_index=16，role=ts，selection_source=algorithm；review=confirmed，note=Stepwise1 | 是已选 TS 初猜，不是已验证 TS；旧 review 确认不等于当前自动执行授权 |
| int_guess_018 | 同 manifest：frame_index=17，role=intermediate，selection_source=algorithm | 是 INT 初猜，未见足够驻点验证；与物种/构象身份分开 |
| TS1 BatchOptimize | BCB task 20260829_182412_001，tasks=running；目录只有 checkpoint；candidate_id=ts_guess_017；item_001=failed，多种 TS 优化均失败 | 索引陈旧且缺 job；显示“历史状态冲突：任务索引 running / checkpoint item failed”，不是正在运行或已确认 TS；关联候选仍需源 task/摘要核验 |
| INT1 BatchOptimize | BCB task 20260829_182412_002，running；未找到对应任务目录或当前 job | 显示历史孤立任务、材料待恢复；不能凭名字认定为 int_guess_018 的成功优化结果 |
| INT_P StepwiseTS 扫描 | 20260830_125119_001，DB=failed；467 文件、87 XYZ；job.json=running；请求 40 点 | 显示数据库当前执行事实和历史文件冲突；40 点是请求量，不代表成功完成 40 点；保留可读局部结果 |

五目录共 1200 个文件、168 个 XYZ 文件。这不是 168 个分子：包含输入、重复结构、工作文件与多帧文件。本轮不重算身份、构象聚类或科学结论。

当前恢复库结构索引只有 2 条，structure_identities 只有 2 条，chemistry_claims 为空。live 图为 2 species + 2 structure，0 task_attempt、0 TS、0 edge。正确的结论是“当前索引/声明没有提供这些关系”，而不是“BCB 从未做过扫描和 TS 研究”。

## 3. 已确认根因

### 3.1 节点重叠

frontend/js/modules/reaction-network/module.js 的 buildCanvas 创建 Cytoscape 时传入元素 position，却未声明 layout: {name: 'preset'}。使用仓库 Cytoscape 3.34.4 和当前 BCB payload 的 headless 复现：现配置所有节点位于 (0,0)；显式 preset 后 INT_S=(122,33)，INT_P=(390,33)，两个结构分别在 (122,85)/(390,85)。这与截图中后绘制的 INT_P 遮住其它节点一致。浏览器像素级复现本轮未做。

“重新布局”仍走同一 buildCanvas，因此单击该按钮不能根治。修复首建与重建的布局配置；检查 patch/drag 的实际坐标与 state.positions 是否一致、增量插入是否碰撞；选择、筛选、后台更新仍不自动重排或 fit。

### 3.2 研究浏览范围被输入复用范围限制

structure_policy.py 明确将 all_conformers 当作集合排除，并拒绝缺少 manual/manual_frame 来源的 s2_candidate 产品作为 reusable input。当前候选来自 algorithm，旧 manifest 又未给产品附完整来源元数据。这些是执行复用护栏，不能删掉以凑齐图。应另有可浏览、可追溯的集合成员/候选投影，再按现有提交契约决定是否可执行。

### 3.3 孤立任务被投影主动省略

chemistry_graph_projection.py::_task_attempt_nodes 仅从 edges_raw 的 lineage 端点建节点。没有边的 task 不会显示，因此“0 任务”不等于项目无任务。没有结构源的历史对象也不会进入 species 层。修复需为独立任务/历史记录提供明确入口，不能把缺少 attempt 身份的 task 默认捏成 attempt 1。

### 3.4 结构图像供给未闭合

网络模块 depictionFor 仅查注入的同步缓存与 metadata.depiction；当前物种 metadata={}，结构仅 supports_transition_state=false，无图像信息。不能靠现有 hover 容器获得二维分子图。需接通真实 depiction 生产者与版本缓存，并补可定位的 source/artifact 引用。

### 3.5 分页与错误诊断不足

路由 tasks.list_by_project(limit=limit)、identities 取数受 limit 限制，之后再做图节点分页；sources、claims 又各有独立预算。大项目可能出现上游取数已截断而客户端无法继续的情况。_project_claims 的读取错误又退化成空声明，用户无法区分“没有证据”与“证据暂时读不到”。这是源码风险，尚未以大数据实测确认。方案须明确全项目/当前页/可见计数、各源截断原因、可继续游标和一致快照，不能只补“加载更多”按钮。

## 4. 目标界面与导航

沿用用户前次要求：首页只保留“你今天想研究什么化学问题？”以及“新建项目 / 继续项目”。新建进入项目创建→绘图与导入；继续进入项目管理→所选项目网络。首页不显示项目内部导航。

进入项目后：顶部仅一个项目入口，三个工作区“绘图与导入 / 化学网络 / 验证工作台”；点击标志回首页，点击项目名进项目管理。网络是项目主入口，任务与草稿默认收起；不再增加第二个“化学网络”视图选择器。

网络内部采用“左侧可折叠研究对象目录 + 中央画布 + 按选择打开的右侧详情”。全局任务栏继续默认收起。详情不与另一套常驻任务/科学计划面板争空间。窄容器中目录与详情用抽屉，同一时刻打开一个。

默认工具条：搜索、视图模式、筛选、适应视图、更多。显示“项目总计 / 当前显示”及未接入资料提示。层级、边类型、标签匹配、展开折叠、重排、图例收进相应菜单，图例默认收起且仅解释本图实际类型。现有筛选不可见时给“已隐藏 N 项 / 重置”入口。

三种模式共用模型：

- 研究概览：物种以名称+真实二维结构+简短证据标记显示；候选单独样式；无关系的物种保持独立分组，不画假箭头。
- 路径视图：只展示有来源的假设/反应关系；多反应物产物用 reaction junction；可回溯 TS、IRC 与判定依据。
- 任务与证据：显示独立任务、失败与部分产物、历史缺失记录、真实 task/attempt 链。高级结构层继续可展开，默认不堆满画布。

BCB 初始视图应同时看见 INT_S、INT_P，并提示“另有未分类关联资料与历史待恢复记录”。未分类材料在有权访问的导入/整理预览中核对，不因跨项目查询方便而绕过授权。用户审阅归属前，不把它们静默写入 BCB 权威网络。

二维缩略图由明确的结构版本/描绘版本产生，TS 几何优先 3D 与模式预览，不能按普通分子键感知自动归并。关系用线型、箭头、文本共同表达；执行状态与证据结论分别展示。E/H/G 与方法不相容时不输出混合能垒。

视觉规范：使用现有设计 token、统一 UI 字体，主文案 14–16px、辅助文本至少 12px；主操作 36–40px 高并满足触控目标/间距；低对比网格，清晰节点轮廓；2 节点不放大成巨型标签。初次可见且容器尺寸稳定时 fit 一次，返回恢复相机，刷新不跳动。键盘可搜索、选中、开详情、Esc 关闭；列表与画布对象一致。技能检索未获得匹配此图场景的专门规则，以上为结合现有项目的设计建议。

## 5. 实施批次、驻点与退出门

| 批次 | 工作 | 主要驻点 | 退出门 |
|---|---|---|---|
| R0 显示急修 | preset；首屏可见时 resize/fit；重建与增量行为；防碰撞 | reaction-network/module.js、真实 Cytoscape 集成测试 | 当前 BCB 两物种同时可见；重新布局、展开、筛选、返回后不重叠；浏览器截图 |
| R1 资料对账 | 以本次清单逐条核对 DB/文件/身份/归属；孤立历史记录只读；跨平台路径验证；整理预览与可撤销变更清单 | 既有迁移工具、TaskIndex、Data/结构源服务 | 10 条相关历史 task 都有明确去向，smoke 排除；无静默删除/重算/运行；旧数据可恢复 |
| R2 网络语义 | 浏览与复用分离；多帧成员引用；独立 task 与缺失身份语义；任务/结构引用；来源诊断；完整分页 | structure_policy、structure_sources/indexer、chemistry_graph_projection、v2_chemistry_network、v2_schemas | 构象、候选、局部结果可浏览且禁错误提交；缺 attempt 不捏造；跨项目拒绝；分页无漏边/重号 |
| R3 导航收敛 | 两按钮首页、项目管理、单工作区导航、目录/详情抽屉、统一焦点和返回、去重面板 | research-navigation、project-switcher、topbar、global-regions、research-guide、next-layout | 新建/继续/返回/浏览器历史及 DSH 宿主导航均可预期，草稿保护，状态按项目隔离 |
| R4 可视化 | 接通真实描绘生产者/缓存；2D 卡片、3D/模式详情、关系线样式、密度与主题 | graph metadata/只读数据端口、reaction-network、molecule-viewer、模块 CSS | INT_S/INT_P 真实结构可辨；无图有原因；无结构对象不绘制假图；深浅色及窄容器可用 |
| R5 真实验收 | 浏览器、安装态 DSH、数据核对、发行静态一致性和科学护栏 | 模块/浏览器/路由/隔离/恢复测试与 DSH 构建链 | API PASS、模块 PASS、真实像素和交互 PASS、科学语义 PASS 各自留证，不互相替代 |

R2 先更新当前唯一网络契约及 C0 正反 fixture，再实现 wire 变动。以总纲 §10 的 A/B 分工评审身份、构象和验证语义，不复制第二套 graph store、writer、摘要或执行链。读取采用既有 Data cache-only 边界；索引/历史导入在明确的受控流程完成，GET 不触发扫描、下载或写入。schema 变更按协商发布，不原地改旧分子 key。

数据整理先生成具体 diff：旧/新项目关联、对象引用、摘要、缺失清单、受影响数量与回滚步骤；发现权限、来源冲突、缺材料时保留待处理项。不得就地改原库或将任务名字当身份。旧 energy 记录只读适配，不复活 retired CLI；迁移不代表科学结论升级。

## 6. 必须通过的验收场景

1. 真实当前 payload 中两物种坐标不同、边界不交叠且都在首屏；fake renderer 不能代替真实库验证。
2. 对账 6 条 BCB task + 4 条未分类关联记录；缺材料、状态冲突清楚可查，不显示“0 任务”误导；smoke 不泄漏。
3. INT_S 的 2 帧与 INT_P 的 1 帧可逐帧查看并有源集合引用；集合不当单结构提交；去重不抹掉构象差别。
4. 21 点扫描可定位到真实帧；两个候选保留 selection_source=algorithm、frame_index、review；无当前授权不能自动入计算队列。
5. TS1 failed item、INT1 缺目录、StepwiseTS DB/file 冲突分别展示；无可验证运行者不宣称 running；不直接修改生产状态。
6. 无频率/IRC 验证不标 TS supported；执行成功不等于反应已验证；0 持久化关系时不画 INT_S→TS→INT_P。
7. 0/1/2/50/500+ 节点、孤立点、多组分反应、断连、分页、读取失败、旧接口回退；总量、显示量、加载状态可解释。
8. 桌面与 DSH 窄侧栏、390px、深浅主题、缩放、选择/搜索/展开/返回；无覆盖、重复导航与全局横向溢出；不靠 hover 才能操作。
9. 热更新/后台刷新不重排；切换项目清缓存且不串图；浏览器返回保留项目焦点/缩放，DSH 不争抢宿主历史。
10. 前端模块与真实库集成、后端纯投影/路由/授权/cache-only、相关恢复/隔离/发行检查；记录版本、执行范围、截图及 FAIL/NOT_VERIFIED。

本轮未修改应用源码、研究库、运行状态或服务配置；未重启、提交模型/QC/LSF；没有把本方案标为已实现。当前最小恢复目标是“已有两物种可同时看到”；完整目标是“找到的研究资料都有可解释去向且科学身份/证据不被误读”。
