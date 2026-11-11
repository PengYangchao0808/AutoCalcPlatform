# reaction-network — 化学网络（ACP3 A-PR8 / UI-03 + 迷你网络缓存，plan §13.16.6 / §13.16.7）

2026-11-06开发切片：默认客户端显式尝试graph-v2，旧服务不存在该路径才回退。v2增加独立ReactionStep、历史task_record与未解析reference；不伪造attempt或化学身份。用户可在同画布声明反应假设（角色/计量），编辑期间使用宿主dirty-provider。图例默认收起；显式构象展开与默认expert层分开，结构记录仍不等于构象聚类。浏览器隔离fixture通过不代表BCB真科学/DSH安装态通过。

- 文件：`frontend/js/modules/reaction-network/module.js`（classic script，无构建、无 ESM）
- 样式：`frontend/css/modules/reaction-network.css`（模块内作用域，只消费 shell 角色变量）
- 测试：`frontend/js/module_tests/acp2_module_reaction_network.test.js` +
  `acp2_module_reaction_network_query.test.js` + `acp2_module_reaction_network_ui03.test.js`
- 注册名：`window.ACPNextModules["reaction-network"]`（descriptor `0.5.0`，`provides: ["network.read"]`）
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
