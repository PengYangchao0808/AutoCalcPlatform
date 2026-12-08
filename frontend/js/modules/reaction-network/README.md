# reaction-network — 化学网络（ACP3 A-PR8 / UI-03 + 迷你网络缓存，plan §13.16.6 / §13.16.7）

2026-11-06开发切片：默认客户端显式尝试graph-v2，旧服务不存在该路径才回退。v2增加独立ReactionStep、历史task_record与未解析reference；不伪造attempt或化学身份。用户可在同画布声明反应假设（角色/计量），编辑期间使用宿主dirty-provider。图例默认收起；显式构象展开与默认expert层分开，结构记录仍不等于构象聚类。浏览器隔离fixture通过不代表BCB真科学/DSH安装态通过。

- 文件：`frontend/js/modules/reaction-network/module.js`（classic script，无构建、无 ESM）
- 样式：`frontend/css/modules/reaction-network.css`（模块内作用域，只消费 shell 角色变量）
- 测试：`frontend/js/module_tests/acp2_module_reaction_network.test.js` +
  `acp2_module_reaction_network_query.test.js` + `acp2_module_reaction_network_ui03.test.js` +
  `acp2_module_reaction_network_p3.test.js`
- 注册名：`window.ACPNextModules["reaction-network"]`（descriptor `0.6.0`，`provides: ["network.read"]`）
- 纯函数面：`window.ACPNextReactionNetwork`
- 缓存面：`window.ACPNetworkCache`（**单一写者 = 本模块**）

## 1. 这个模块拥有什么

极简主图 + 两层详情（§13.16.6）：物种盒子只显示用户名称、类型/电荷-自旋角标和一个小状态标记；
结构/构象/任务层是**呈现变换**（`main` / `expert`），可访问树与数据不变；TS 是独立科学对象，
多反应物/产物用 reaction junction；hover 180 ms 显示 240 px 预览（2D 只在已准备好的缓存里取），
click/Enter/触屏进同一个固定 Inspector；图更新只 patch，显式“重新布局/适应视图”才动几何。

它自己读项目网络（`GET /api/v2/projects/{id}/chemistry/graph`，schema `acp3.chemistry.graph.v1`，
缺失时回退旧 B0/B1 `chemistry-network` 端点），并把**渲染成功的图**发布给验证台复用。

## 2. `window.ACPNetworkCache` — 迷你网络的唯一生产者

与 `window.ACPViewerSlot`（molecule-viewer）、`window.ACPGeometryStore` 同一模式：
本模块是唯一**写者**，消费者只读。发布时机是“渲染成功”，不是“请求发出”，所以缓存里永远是
用户当前能在网络界面看到的那张图。

```js
window.ACPNetworkCache = {
  peek({ projectId, focus })  // -> {projectId, version, updatedAt, focus, nodes, edges} | null
  put({ projectId, nodes, edges })   // -> {projectId, version} | null（无 project 作用域时不写）
  clear(reason)               // -> stats()；reason 仅用于诊断
  stats()                     // -> {reads, misses, puts, clears, version, projectId, nodes, edges, lastClear}
}
```

契约（都被测试钉住）：

| 规则 | 说明 |
|---|---|
| `peek` 同步且**只读缓存** | 这条路径上没有 transport、没有 Promise、没有重试；miss 就是 miss |
| 按项目作用域 | 条目只属于一个 `projectId`；别的项目 `peek` 一律 miss，A 项目的图永远不会给 B 项目 |
| 一次只有一份条目 | “当前项目最近一次**成功渲染**的图”；空图也算一次渲染结果（`nodes: []`），会覆盖旧图 |
| `version` 只在内容真变时 +1 | 同一 payload 重渲染不涨版本；`updatedAt` 只作参考，**从不参与判断** |
| 缓存字段 | 只有 `{id, label, kind}`（节点）与 `{source, target, label}`（边）：显示用字段，不是第二份图模型 |
| 有界 | `CACHE_MAX_NODES = 1024`、`CACHE_MAX_EDGES = 2048`；单页读取本身是 `LIMIT = 200` |

### 发布点（producer）

| 位置 | 条件 |
|---|---|
| `applyGraphV1`（成功渲染后） | `state.sourceKind === "project"`、`state.projectId` 非空、payload 自己的 `project_id` 与当前项目一致或缺失 |
| `applyGraphV1`（空图分支） | 同上；发布 `nodes: []`，不留上一轮旧图 |
| `applyNetwork`（旧 B0/B1 回退） | 同上（`mapWireNetwork` 的节点/边映射为缓存形状） |
| 不发布 | 旧 mechanism 研究投影（无项目作用域）——它不是项目网络；也不清空项目缓存 |

### 清空点（clear）

| 位置 | reason | 为什么 |
|---|---|---|
| `applySnapshot` + `dispose` | `project-switch` / `unmount` | §13.16.9 跨项目状态清理；**首个** snapshot 不算切换，不会清掉上一屏已渲染的图 |
| `showError` | `error` | 读失败后图未知，不能拿旧图顶替 |
| `showDisconnected` | `disconnected` | 传输层未连接同上 |
| `resetToIdle` | `idle` | 没有任何项目/任务，什么都不在屏上 |
| 不清 | `suspend()` / `resume()` | 切到验证台只是隐藏（layout-manager 的 suspend），这正是迷你网络能复用缓存的原因 |

## 3. 消费方（results-workspace）如何降级

`results-workspace` 只用 `peek`，不 import 本模块内部；`window.ACPNetworkCache` 不存在
（模块没加载）时保持诚实的“尚未缓存该项目网络”状态。一阶邻域是它自己的纯函数
`miniNetworkModel`（焦点 + 直接邻居 + 保留邻域内的边，默认上限 8 个邻居 / 16 条边，
确定性环形坐标，不跑布局）。

## 4. 已知缺口

- `ACPNetworkCache` 是 `window` 单例，与 `ACPViewerSlot` 一样**没有跨页面持久化**：刷新整页后
  需要网络界面重新渲染一次，迷你网络才会重新有内容（文案已说明“请先在网络界面打开本项目”）。
- 本模块 descriptor 声明 `supportedInstancing: "single"`；多实例同时挂载时最后一次 `dispose`
  会清空缓存。
- 浏览器像素（260×180 迷你图在窄容器/浅色主题下的实际观感）未在本机验收。

## 5. ACP-NEXT P3：分子球主图 / hover 卡 / 构象小窗（2026-12-03）

契约：`docs/reference/next-change/ACP_NEXT_Molecule_Workspace_Implementation_20261203.md`
§0/§1/§4/§5，设计正文见 `_scratch/design_plan_capture.md` 10:13:55 节（§四/§五/§六）。

### 5.1 主图 = 一个分子一个固定圆球

- 主图（`state.presentation === "main"`）里 species 渲染为**固定直径椭圆**：
  `SPECIES_BALL_D = 60`（56—64 px 规格内），`layeredStyle()` 的
  `node.is-species.is-main` 给出 `shape: ellipse` + 常量宽高。**球的大小不表示能量/电荷/排名**，
  数据里的 `w/h` 仍保留给布局与专家卡片，绝不参与主图尺寸。
- 名称在球外：`text-valign: bottom` + `text-margin-y`，标签仍是 `mainLabel`（用户名称）。
- 专家图保留现有结构卡：`node.is-molecule-card.is-expert` 继续用 `data(cardImage)`；
  主图 `node.is-molecule-card.is-main` 明确 `background-image: none`。
  所以 main/expert 切换仍是**纯 class patch**（`applyPresentationToCy`）：不请求、不布局、
  不动位置、不丢选中（`togglePresentation`）。
- 反应步骤：`node.is-reaction_step.is-main` 是小菱形（`STEP_GLYPH_D = 46`），从不画成球。
- TS 只在**真实 TS 资产**时出现在主图（契约 A 的 `acp3.chemistry.graph.v2` 才有资产字段）：
  `tsAssetPresent(node)` 只认 wire 明确给的
  `metadata.geometry_ref / geometry_sha256 / asset_id / xyz_file / has_ts_asset / ts_asset_status`。
  否则元素带 `is-ts-unverified` 且主图 `display: none`（专家图仍可见，虚线边框），
  不在前端补造 TS 资产，也不把 TS 合并进分子；多参与者反应的 junction 也不会为未核实 TS 浮空。
  旧 `graph.v1` wire 没有资产字段，保留原有 TS capsule，避免把所有历史 TS 一并隐藏。
- 未识别身份：`identity_kind === "unidentified"` → `is-unidentified`（主图虚线圆、专家图虚线边），
  仍是独立对象，不按名称/分子式/连接性归并。
- 角标/状态标记改为贴球位置；球与名称的关系由 Cytoscape 样式承担，DOM 结构不变。

### 5.2 hover 卡（主图与专家图都可用）

- 定时：`HOVER_DELAY_MS = 180`（规格 180—250 ms），鼠标移入卡片通过
  `mouseenter/focusin` 取消隐藏宽限（`HOVER_HIDE_GRACE_MS = 160`），不会闪退。
- 固定：单击分子球 / 画布 Enter / 触屏 tap 都打开**同一张卡**并 `data-net-hover-pinned="true"`；
  固定后 mouseout、悬浮其它对象都不会替换它。Esc、卡上 ×、空白处 tap 关闭。
- 内容（只消费契约 A，缺失即空态，不自行计算）：
  - 名称 / 编号（`displayName` + 只读 id 在 aria 里）；
  - `分子式 · 电荷 · 多重度`：`metadata.formula/charge/multiplicity`；缺失显示“未登记”，
    **不把缺失写成 0/1**（真实 0 电荷、单重态照实显示）；
  - 白色 2D depiction：`depictionSource.peek({digest, version, theme})`（同步、只读缓存，
    miss 就 miss，不触发准备/质检），回退 `metadata.depiction`；`safeDepictionSvg` 白名单；
  - `metadata.key_conformers` 最多 3 条（兼容 species 顶层 `key_conformers`）：
    label / rank / relative_energy_kj / source_label / selection_reason；按契约
    `(source_task_id, rank, conformer_id)` 确定性排序（仅展示，不改数据、不比较不同方法能量）；
  - 无构象显示“未登记构象”。
- 碰撞检测：纯函数 `hoverPlacement(anchor, viewport, card)`（已导出、有单元测试）：
  优先右侧、放不下换左侧、两侧都放不下居中；始终留 8 px 边距、不遮当前节点、不出屏；
  相机 pan/zoom 时按当前渲染位置重算（`viewport` 事件）。
- 边界：hover **不发起请求、不预取 XYZ、不创建 WebGL/第二个 Viewer、不跑布局、不动节点**、
  不发布 WorkspaceContext（测试断言请求数、`cytoscape.instances.length === 1`、
  宿主无 `WebGLRenderingContext` 时仍正常）。

### 5.3 构象小窗

- 从 hover 卡里某条 `key_conformers` 打开（按钮，键盘/触屏等价），只显示元数据：
  来源（`source_label/source_task_id`）、rank、状态（available/pending/unreadable）、
  几何引用（`geometry_ref`）、几何摘要（`geometry_sha256`）、方法标签、DFT 状态。
- DFT：`metadata.dft` 缺失或 `status=not_connected` 只显示“DFT 结果尚未接入”；
  `not_planned / not_computed / failed / partial / synthetic / available` 各有独立文案，
  **不显示 0 值、假能量或假按钮**（`dftInfo`）。
- “在 3D VIEW 中打开”：`commands.openStructure({nodeId, projectId, moleculeIdentityKey|contentChecksum,
  jobId?, conformerId, conformerSourceTaskId?, geometryRef, geometryDigest})`，
  交给 shell 的**唯一 Viewer**；本模块不加载 XYZ、不 factory、不建 scene/WebGL。
  没有 `geometry_ref` 时按钮禁用并说明“未登记几何引用…”，不给假入口。

### 5.4 空态

- 主按钮“绘制分子” → `commands.startResearch({route:"drawing", source:"network.empty.draw"})`；
  次按钮“导入结构 / RPH-P 结果” → 有 `commands.openImport` 就用，否则降级为
  `startResearch({route:"import", …})`；保留“重新读取 / 打开当前任务”。
- 后端版本 / 网络 schema / 契约候选 / 数据来源收进可折叠 `<details class="acp-net-tech">`
  技术详情；空态不再展示版本横幅（`acp-net-discovery` 折叠）。

### 5.5 i18n / 测试

- 新增文案只用 `t(key)`：key 先查 shell `i18n.js`（本轮**不修改**该文件），
  缺失时回退模块本地 `ZH` 字典（`frontend/js/modules/reaction-network/README` 所说的
  standalone fallback），所以独立宿主/测试也能显示中文。
- 新增测试：`frontend/js/module_tests/acp2_module_reaction_network_p3.test.js`
  （球投影/专家卡/class-patch 切换、反应步骤与 TS 资产门、未识别虚线圆、
  hover 内容与 3 条上限/空态、hover 放置纯函数、固定/Esc/Enter/触屏、
  构象小窗与 openStructure、无 WebGL/无 XYZ、空态按钮与技术详情、样式契约）。
- 命令：`node frontend/js/module_tests/run_all.js reaction_network`（本模块 125 passed）。

