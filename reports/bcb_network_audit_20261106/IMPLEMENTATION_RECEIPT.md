# 首个实现切片回执

## 反应声明与统一图 v2 切片

2026-11-06继续实现：

- 新增独立版本的反应声明POST/PATCH、graph-v2读端点和Pydantic响应模型。复用ReactionIR/CCCP检查与Services原有CAS、幂等与修订归档；无新表/新迁移/第二writer。
- 完整保留多参与者、角色、计量；ReactionStep与TS分开。声明仅not_evaluated；没有声明方向就不绘制确定反应箭头。source由调用方明确给出且更新时不可改写。
- 项目内引用校验、已知电荷冲突、参与者预算/形状、旧revision、幂等复用、跨项目均有拒绝语义。旧claim写入不能覆盖版本化反应记录。strict读取失败显式503。
- 新图保留独立历史任务，缺attempt不补1；缺结构参与者为reference，不伪造Species或丢边。当前是各源500条的有界快照，预算截断可见，尚无大项目快照续页。
- 前端消费v2，旧路径仅在端点不存在时回退；同图绘制步骤/参与者/历史记录。新增角色/计量表单及草稿导航保护，显式保存假设不提交计算。默认图例收起；结构容器仅显式展开才显示。
- 新增前后端共享fixture、生成schema与漂移守护。相关后端50 PASS；完整前端1386 PASS，后续专项68 PASS；DSH build --check PASS。修改文件ruff通过；Services文件原有两个N818公开异常命名规则未改名，单独忽略该历史规则检查其余项通过。
- 真实浏览器隔离fixture显示4物种、1独立步骤、4条参与者连接和1历史任务；完成声明表单填写/提交/回到同画布，修复了本地fallback计数字典缺失与默认空lane框显示。截图unified-network-fixture.png。保存为mock fixture回执，实际SQLite/CAS另由API测试验证；不是BCB科学、真实生产接口或安装态验收。

当前仍待完成：真实BCB全资料关联/缺失材料恢复；完整构象集合与微观分析接入Data和前端；TS/科学证据与反应步骤的版本化关联；相似分析Artifact持久化/缓存；大项目完整快照分页；生产版本装配与安装态/真科学验收。没有重启生产服务或向BCB写入本次fixture假设。

## 后续实现记录

2026-11-06继续实现：

- CCCP新增network_space科学分析：宏观Morgan/Tanimoto/Butina，微观映射坐标的proper-rotation RMSD/complete-linkage/classical MDS；旋转平移不变、禁止镜像反射；预算500，未知/不兼容对象拒绝或排除；UMAP可选降级。数值分析不能判定身份或自由能盆地。
- CCCP新增reaction_step纯语义预览：复用ReactionIR与既有检查器，完整保留参与者和计量，Unknown方向与未评估结论。
- API显式space-preview项目权限门+只读登记拓扑，缺登记库不伪装空数据；前端新增显式分析按钮和组/排除数量，过期响应隔离，在单画布应用参考坐标并避碰；普通GET不分析。
- 主图显式展开Species时显示本地结构容器/成员，仍用同一个Cytoscape实例。
- 新增科学、API、同画布展开与显式分析测试；后端109 PASS，完整前端1380 PASS（在最新增加一个显式分析测试之前）；最终网络专项65 PASS。ruff与构建检查通过。受限环境临时目录PermissionError的6项ERROR保留在network-backend-tests.txt，可写环境原样复验109 PASS。
- 本地BCB只读真实登记数据得到2对象/2相似组、classical MDS；见bcb-space-analysis.json。没有新QC或重启服务。

仍不能宣布N0—N6全部完成：ReactionStep持久化/版本化读写与前端多参与者junction尚未贯通；新相似分析仍为显式预览，未Artifact持久化；完整构象/候选/历史资料索引与分页未闭合；微观分析尚未经Data端口接入前端；实际浏览器像素/安装态未验收。现有展开的仍是结构记录，不能标称已经完成构象聚类。

2026-11-06。本轮已开始N0及兼容投影补充，不能视作N0—N6全部完成。

实际改动：

- reaction-network创建真实Cytoscape画布时显式preset、关闭隐式fit，保持输入坐标；不改变显式fit/重排入口。
- 新增真实库集成测试：通过模块factory挂载两个物种，首次显示及重排均验证位置不同；不是仅检验传入position或mock。
- graph.v1物种metadata透传已有身份登记的SMILES、分子式、电荷、多重度、任务引用与scheme，不重算身份、不升级claim；现行网络契约同批记录兼容补充。
- 重建DSH静态资源，保留工作区其他已有修改；未启动/重启服务、改研究库、运行模型/QC或提交代码。

验证：网络模块63 PASS；纯投影8 PASS；ruff与本次涉及文件diff检查PASS；DSH build --check PASS。全前端1378 PASS / 1 FAIL，见frontend-regression.txt；失败为wizard_submit runner子进程守卫，stdout为undefined，仍保留FAIL，不跳过不放宽。

后续复验：单独复现为Node子进程spawnSync EPERM。经受控提升执行权限并指定PYTHONPATH=src/ACP_PYTHON后，全前端 **1379 PASS / 0 FAIL**，见frontend-regression-unrestricted.txt；未改测试守卫或skip。先前环境失败回执保留，不与复验混写。浏览器像素与安装态仍NOT_VERIFIED。

待完成：完整BCB数据归属对账、N1新对象/关系fixture与版本评审、N2化学语义扩展、N3完整历史/分页/多参与者投影、N4单画布构象/步骤展开、N5相似分析、N6真实浏览器与安装/科学各层验收。当前接口透传SMILES不等于2D描绘生产者已接通。未将这些待办标为DONE。
