# 统一化学网络：两块方案与修改交接

日期：2026-11-06。待实施设计索引，不是并行开发进度台账。上位顺序仍为架构总纲§10的C0—C5/P0—P6。

- 科学侧：[CCCP化学语义与规范化方案](CCCP_SEMANTICS_CHANGE_PLAN.md)。
- 展示侧：[前端统一网络方案](FRONTEND_NETWORK_CHANGE_PLAN.md)。
- 产品总设计：[一个主画布](UNIFIED_NETWORK_DESIGN.md)。

## 1. 两块之间必须有的平台适配

“语义在CCCP、可视化在前端”不意味着前端直接读CCCP内存。复用acp/acp_services完成身份关联、授权、版本、持久化和API投影；它只装配规范结果，不再次判定化学身份。三类图分别持久化/引用，前端统一呈现。

平台对象引用包裹科学对象；project_id/job_id/attempt等不能塞进Chemical IR。CCCP使用科学对象和来源证据的中性引用，适配层维护与平台记录的对应关系。

## 2. 交接合同（拟议字段，非已发布wire）

分开定义：科学对象快照、相似分析产物、前端图快照、界面布局偏好。科学快照含规范引用/版本/适用域/Unknown/诊断；分析含对象清单、算法版本、分组、原距离定义、参考坐标及质量；图快照含project范围、科学引用、typed关系、task/attempt/Artifact可用性与分页状态；布局偏好只含display坐标/固定位置/展开/相机。

typed关系至少区分反应参与者/TS关联、结构归属、相似关系、计算来源、扫描顺序、claim证据。新名/枚举由C0 schema冻结；旧B0/B1 relation不扩枚举，新图版本显式协商。旧unsupported/Unknown与not_evaluated状态经适配保留，不能前端自行升级。

分页必须保持快照一致：返回对象引用及相关关系端点，无法解析端点给显式partial引用和原因，不静默丢边；前端代理节点不得冒充科学对象。规范化读取错误与实际无证据分开；兼容旧图时标明能力限制，不把旧路径包装成完整新图。

## 3. 平台文件修改清单

| 驻点 | 修改 |
|---|---|
| acp/api/chemistry_import.py | 原始文档读取/来源到CCCP端口的适配；Unknown、原子映射和规范化结果不丢 |
| acp/api/chemistry_preview.py、v2_chemistry.py | 显式规范化/诊断/编译结果；继承现有无提交语义 |
| acp/api/chemistry_graph_projection.py | 替代“只取claim前两个引用”的有限边投影；按冻结多参与者/步骤模型生成typed关系；独立task/history记录不消失；不重算身份 |
| acp/api/v2_chemistry_network.py、v2_schemas.py | 协商版本、快照与分页、计数/诊断/能力限制、分析Artifact引用 |
| scheduler/structure_sources.py、structure_source_indexer.py、results/structure_policy.py | 浏览与复用资格分开、集合成员和候选来源；不能放宽原执行复用护栏 |
| acp_services/store/chemistry_claims.py及现有身份/研究资源端口 | claim与reaction对象的CAS/幂等持久关联；冲突claim不压扁成supported优先；按实际需求新增schema，不预占migration号 |
| 现有Data/Artifact与研究运行时装配 | 分析产物准备/读取、资源边界、revision/摘要和恢复；GET不训练不下载不扫描 |

## 4. 建议提交批次

| 批次 | 具体交付 | 依赖与退出门 |
|---|---|---|
| N0 当前缺陷基线 | 重新验证preset/运行静态版本；BCB资料对账清单，不回退并发修改 | 真实renderer与API分别留证；不改变科学身份 |
| N1 C0接口fixture | 两块共同的对象/关系/Unknown/多参与者/TS/分页/错误正反样本，兼容矩阵 | A主写B评审；未冻结不固定新wire |
| N2 化学契约切片 | 复用IR规范化/检查、结构/TS/反应引用，旧身份映射 | CCCP隔离、codec/drift/Unknown、安装语料通过 |
| N3 只读全链投影 | 既有Services记录→完整图快照；来源、独立任务与缺失记录 | cache-only/授权/CAS/恢复/分页；无真QC |
| N4 前端单画布 | fixture和真实图同入口，物种/构象/任务原位展开、步骤/端口/边束 | 真实renderer及浏览器验证，语义映射不二次推导 |
| N5 相似分析 | B主写特征/聚类/降维能力，A消费/布局；无结果有真实降级 | 原距离/稳定性/适用域与性能，非好看即通过 |
| N6 BCB安装态验收 | 原资料恢复关联、科学状态审阅、NEXT/DSH交互及发行一致性 | 数据/算法/API/视觉/科学五类回执分开；真计算另经具体授权 |

N4可在N1冻结后用明确标识的fixture开发，不把fixture截图宣称BCB live。N5不是N4原位展开和关系呈现的阻塞项。每批只触及必要文件，先读取当前diff，已有修改不覆盖不提交。代码完成不自动关正式发布OPEN门。

## 5. 一批最小验收fixture

两个不同Species在同一相似组；一个Species有两结构/构象；一个结构关联三任务且attempt身份真实；A+B→C+D步骤含计量、两个TS候选和未知端点分支；一条supported与一条refuted的不同claim；一条扫描顺序与一条优化派生；一个缺结构历史标签；原子顺序重排/电荷未知/自旋不同/弱身份/跨项目/旧revision负例。该fixture同时被CCCP检查、平台投影、前端显示消费。

自动归组只写可重建分析结果，不能借任务对账重写科学身份；文档与fixture工作不授权服务重启、真实模型/QC/LSF提交。没有本轮应用测试回执：本轮只新增设计文件。
