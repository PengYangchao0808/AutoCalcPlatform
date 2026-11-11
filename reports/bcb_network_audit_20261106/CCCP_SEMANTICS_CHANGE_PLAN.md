# CCCP 化学语义与规范化详细修改方案

日期：2026-11-06。性质：待实施设计；不是已有能力或验收回执。作为 UNIFIED_NETWORK_DESIGN.md 的化学侧细化，不新增平行进度台账；实施状态仍登记架构总纲 §10。

## 1. 职责与现状

化学语义唯一权威在 CCCP 化学编译体系：chemistry/ir 表达对象，foundation 提供结构感知，semantic 做自洽检查，compiler/chemical 把明确研究意图编译为 ResearchPlan。数值特征/聚类/降维复用或补充 analysis 能力，不塞入 IR，不让纯编译函数启动分析或读文件。

现有以上目录及 ResearchPlan→WorkflowRecipe lowering 均存在，禁止另建第二编译入口。现有 MolecularIR/ReactionIR/ResearchIR 不等于已完整交付网络对象生命周期；当前图 Species 主要借用 mol_identity_v1 分组，conformer、ReactionStep、精确 Task/Attempt 关联仍须补齐。现有 Foundation DTO 不带坐标和画布字段，应保持。

## 2. 语义对象修改

| 修改 | 具体内容 | 拟落点 |
|---|---|---|
| 物种身份结果 | 已知/弱身份/无法识别及适用域、规则版本、证据引用；保留立体/同位素/电荷/自旋/质子化差别 | chemistry/ir/molecular.py、foundation/types.py、现有 analysis/structure/identity.py 接缝 |
| 结构与构象引用 | 区分几何版本、构象归属与稳定驻点判定；几何读取经输入端口，不把坐标塞入现有 Foundation DTO | chemistry/ir 下按 C0 冻结新增 geometry/reference 契约（拟） |
| 独立 TS | TS candidate 与已评估驻点独立引用；保存结构、模式、反应坐标与判定依据；不可由显示名 TS1 确认 | 新增驻点/TS 引用契约（拟），复用 analysis/research 验证器 |
| ReactionStep | 优先复用/扩展 ReactionIR 与 Participant；多参与者、计量、可逆/未知方向、条件、外部参与者、映射、bond_changes、独立 TS 关联 | ir/reaction.py、codec.py 与 schema；禁止复制第二个 Participant |
| 相似分组 | 分析版本内对象集合，代表成员、原始距离、算法及阈值；不声明身份等价 | analysis 结果契约（拟） |
| 来源/结论 | 复用既有 hypothesis/claim/evidence 类型；输入确定性、执行事实、科学结论各自表达 | ir/research.py 与 analysis/research；不将 job status 引入 IR |

新契约名称与文件均为拟议，先检查现有类型能否复用，再冻结 schema。Species身份不是文件哈希，结构哈希不是构象簇，构象簇不是自由能盆地。ReactionStep允许化学循环，执行依赖依旧必须有界无环。

## 3. 规范化流水线与修改规则

1. 原输入→来源记录：保留原始Artifact引用、字节摘要、解析版本和对象定位；原始文件不覆盖。
2. 结构感知：调用既有 Foundation port/provider；未知键级、电子态、立体保留显式Unknown，不默认中性单重态。核对DTO默认值至IR转换的实际来源，补证明未知未被吞掉的负例，不凭类型默认值断言当前路径必错。
3. 规则规范化：确定芳香性、碎片、立体与命名元数据政策；不自动去盐、中和、互变异构合并；每次规则输出保留输入映射和变更原因。
4. 原子映射：atom_uid 为稳定身份；软件index经SourceRef.index_map转换，缺映射不能猜；几何比较保持手性，禁止反射合并。
5. 身份关联：复用既有 mol_identity_v1，不原地重算旧key。若严格身份适用性不足，返回弱身份/待判定并保留旧键映射；需要新scheme时独立版本评审。
6. 语义检查：复用 checks/conservation/diagnostics/registry；多组分守恒支持外部质子/电子等开放参与者；Unknown不参与数值断言。
7. 输出：规范对象、引用映射、诊断、规则版本和适用性。相同源对象与规则产生确定性语义结果；无DB/HTTP/queue/作业执行字段。

XYZ 当前导入的 atoms-only/bonds=[] 不得当作“无键分子”。是否补XYZ感知为单独受控切片；未交付时显示未感知，不在前端补猜。缺provider为typed unavailable，不丢原对象。

## 4. 分类与空间分析

化学编译层定义可比较对象、目标、所需能力和约束，analysis 实现数值方法，Services 装配调用并持久化分析Artifact。

宏观基线候选：带手性Morgan→1−Tanimoto→Butina；UMAP生成参考坐标。微观基线：兼容物种/电子态/原子映射→按明确对称性与原子集计算RMSD→complete-linkage；MDS生成参考坐标。复用现有结构身份算法；特征/聚类/embedding可在 analysis/structure 下新增模块，名称待代码评审。不在前端再实现Morgan或RMSD，也不在foundation中加入UMAP坐标。

分析结果分开记录成员资格、分组标签、代表/medoid、原始度量、参考embedding、排除原因、质量诊断及参数。原始空间分组不依赖二维坐标；没有样本多样性不强行聚类；不同任务不能重复计数成构象。扫描/优化密度不换算概率。任务状态不参与结构距离。

UMAP/MDS数值结果的重现性按依赖/seed/运行配置另验，不把纯语义编译的逐字节确定性承诺扩展到任意运行环境。全距阵设预算，大集合采取有明确误差/抽样记录的方案。

## 5. 研究编译与证据回写

compile_research_plan 只接明确ResearchIR；不因画出反应箭头就替用户发明问题。扩展所需证据/质量门时，同批更新 plan/rules/rulepack/codec/refusal 与 schema；lowering 仍唯一，消费真实能力目录，不虚构能力/validator。现有quality_gate_dropped要在预览中显著可见；本轮不凭网络需求扩大执行能力。

结论来自既有科学验证器；Chemical Compiler声明证据要求，不重新实现OPT/FREQ/IRC验证。计划关联语义对象；实际Task/Attempt/Artifact由平台保存，结果发布以版本化对象引用交回科学语义验证与平台证据记录。COMPLETED不生成supported。

## 6. 文件级修改清单

| 文件/范围 | 修改要求 |
|---|---|
| chemistry/ir/{molecular,reaction,research,codec,unknown}.py | 引用/对象兼容扩展；Unknown与闭形状；明确reaction/step复用方式 |
| chemistry/foundation/{port,types,rdkit_provider}.py | 只加必要的感知/标准化政策与typed结果；接口成员变更按新契约，不擅改固定六成员 |
| chemistry/semantic/{checks,conservation,diagnostics,registry}.py | 新对象引用、计量、映射、自洽检查；闭集诊断同步注册；诊断detail继续遵守现有确定性约束，数值分析质量另放结果契约 |
| analysis/structure 与 analysis/research | 身份适用域复用、几何/相似分析、科学验证接缝；新模块拟议，算法主写归B、A声明需求并审阅 |
| compiler/chemical/{plan,rules,rulepack,compiler,codec,diagnostics,refusal,lowering}.py | 仅修改真实新增研究语义的必要映射；不为展示强迫触碰所有文件，不新增编译链 |
| chemistry/contracts 与 compiler/chemical/contracts | schema按协商版本扩展；docs语料镜像、drift guard、根和cccp发行package-data同批 |
| tests/fixtures/acp3/chemistry 与相关test_cccp_chemistry/test_acp3_research_plan* | 正反fixture、codec、provider缺失、编译确定性、lowering兼容、依赖隔离、安装语料 |

## 7. 退出门

必须覆盖：电荷/自旋未知、异构/同位素差异、原子重排、无键感知、弱身份、同分子多构象多任务、多反应物产物、外部参与者、循环反应、未知端点、多个TS候选、IRC实际连到意外物种、矛盾claim、不完整验证、跨规则版本恢复。可浏览不等于可执行、可聚类不等于可确认身份。

隔离检查保持 cccp 不导入 acp/acp_services；编译/诊断无副作用；旧IR/身份/配方和人工来源可读。算法通过、fixture通过、真科学验证分别记账，不能互相替代。
