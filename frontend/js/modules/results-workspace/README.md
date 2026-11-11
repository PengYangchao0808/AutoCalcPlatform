> 2026-11-06：此装配已从 NEXT 和 DSH 入口退役，不再注册或允许布局恢复。当前结构入口为 molecular 的独立查看器；计算入口为 execution 的独立能量分析页。以下记录仅用于历史实现追溯，不能据此恢复旧侧栏。

# results-workspace — 验证工作台（ACP3 A-PR8 / UI-04，plan §13.16.7）

- 文件：`frontend/js/modules/results-workspace/module.js`（classic script，无构建、无 ESM）
- 样式：`frontend/css/modules/results-workspace.css`（模块内作用域，只消费 `base.css` /
  `shell.css` 变量；同时复用已在入口链接的 `.acp-result-*` / `.acp-ev-*` 类）
- 测试：`frontend/js/module_tests/acp2_module_validation.test.js` +
  `acp2_module_validation_viewer_slot.test.js` + `acp2_module_validation_sidebar.test.js`
- 注册名：`window.ACPNextModules["results-workspace"]`
- 配方位置：`execution` 的 `main` 槽（`js/shell/recipes.js`）；`side` 槽是**唯一**的
  `shared-viewer` 面板（`molecule-viewer`）。

## 1. 这个模块拥有什么

“一份 Viewer、一份当前任务”里的**当前任务**部分：

```
[结果类型 tab 条] [状态行] [表面头：返回网络 · 物种或反应 · 结构 · 任务·attempt · 执行状态]
科学结论（针对 claim）
证据判据与诊断（只统计服务端判据）
原始来源（provenance / 任务）
结构与帧 · 频率 · IRC · 输出 · 日志（内嵌 exec-detail 的日志/文件/阶段）
Artifact 可用性 / 查看 / 下载
适用的专用结果（能量/路径/PES/NMR/证据 tab，按真实工作流）
迷你网络（默认折叠，展开 260×180）
```

它**不**创建 Viewer、scene、WebGL 上下文或第二份结果订阅：3D 归 `molecule-viewer`，
本模块通过 `window.ACPViewerSlot`（`ACPViewerSlot.subscribeResults`）复用同一个
context 订阅。

## 2. 两个独立维度（不得互相折叠）

| 维度 | 取值 | 规则 |
|---|---|---|
| 执行状态 | `QUEUED / RUNNING / PAUSED / WAITING_REVIEW / FAILED / CANCELLED / COMPLETED` | 全枚举；`PAUSED`（kind `paused`）与 `WAITING_REVIEW`（kind `review`）**不是** running；`COMPLETED` ≠ 科学成立 |
| 科学结论 | `supported / refuted / inconclusive / not_evaluated` | 原样投影 claim 状态；**没有 claim 时显示 `尚无关联判断`**，绝不替服务端写 `not_evaluated` |

`数据来源`：`ACPClient.science.fetchView({jobId, attempt}, {projectId, permission})`
（claims + artifacts + provenance）、`ACPClient.jobDetail.fetchDetail`（状态/工作流），
或测试注入的 `deps.{science, jobDetail, taskStatus}`。

## 3. 空 / 部分状态（诚实文案）

| 情况 | 呈现 |
|---|---|
| 只有输入结构 | 结构来源标为 **初始输入结构**（`data-acp-frame-source="input"`）+ “计算结果尚未生成：当前显示的是任务输入结构。” |
| 有计算结果条目 | `计算结果结构`（`structure-entry`），“帧、频率与 IRC 由左侧共享视图显示。” |
| 任务文件 | `任务文件结构`——输入还是产物不推断 |
| 完全没有结构 | “计算结果尚未生成；本区只显示任务状态与日志，不会加载示例分子。”**不发任何结构请求** |
| 无 claim | `尚无关联判断`，判据区写明“无可展示的判据” |
| 工件不可读 | 显示可用性 + `准备数据`；未注入准备接缝则禁用并写明原因；仅 `{ok:true, availability:"readable"}` 后解锁 |
| 网络未缓存 | 迷你网络显示“尚未缓存该项目网络”，**不发起新的项目网络请求** |

## 4. 科学诚实

- 判据区只显示服务端声明的**计数**（`evidence_refs` 数、`blocking_missing_checks` 数、
  `evidence_status`）与结论来源说明；该渲染函数内没有 `supported` / `refuted` 字面量
  （测试按源码切片断言）。
- “无显著虚频”“能量高”都不产生结论；TS 焦点只追加“需要相关振动模式与适用连通性证据，
  虚频数量本身不构成判定”的提示。
- 迷你网络的邻域与坐标是**纯函数**（`miniNetworkModel`）：确定性环形坐标，不跑布局引擎。

## 5. 数据缝（宿主/测试注入）

```js
resultsWorkspace.factory({
  doc, context, commands, i18n, modules, client,
  science,          // { fetchView(ref, scope) }          // 缺省 window.ACPClient.science
  jobDetail,        // { fetchDetail(jobId) }             // 缺省 window.ACPClient.jobDetail
  taskStatus,       // (ref) => { status, workflow }      // 可选，优先于 jobDetail
  networkCache,     // 可选注入；默认读 window.ACPNetworkCache.peek({projectId, focus})
                  //   -> {projectId, version, updatedAt, focus, nodes, edges} | null（只读缓存）
  prepareArtifact,  // ({artifactId, role, taskRef}) => {ok, availability}
  scope             // { permission }（默认 "read"）
})
```

`networkCache.peek` 是**只读缓存**接缝：迷你网络只用它，从不读项目网络接口、从不布局。
`reaction-network` 已通过 `window.ACPNetworkCache` 发布（**仅当前项目、最后一次成功渲染**的载荷），因此不注入也能读到；无缓存、异项目、无聚焦对象或聚焦对象不在缓存图内时，迷你网络分别显示 `not_cached` / `not_in_cache` / `no_focus` / `empty` 的诚实状态，且任何状态下都不发起项目网络请求。

## 6. 相关策略

- 任务侧栏可见性：`frontend/js/shell/global-regions.js` 的**单一策略**
  `SURFACE_POLICY`（Validation = `hidden`，理由 `validation-owns-current-task`）；隐藏时
  取消订阅、suspend 模块（停轮询）、移出焦点；运行事实仍由平台管理。
- 返回网络：`commands.returnToNetwork()` + `researchNavigation` 的 `returnToken`；
  无化学对象关联的任务显示 `shell.validation.unlinked_object`（含“此任务尚未关联化学对象”），
  任务本身仍可从头部“在任务台查询”找回。

## 7. 已知缺口

- `results-workspace.css` 尚未被 `frontend/next/index.html` 链接（该入口是共享集成点，
  本切片只读）；未链接时布局退化为块级但语义完整，浏览器像素未验收。
- 迷你网络的“已缓存邻域”来自 `window.ACPNetworkCache`（由 `reaction-network` 发布，项目切换/卸载/出错时清除；`suspend/resume` 不清，这正是切面后仍能画迷你图的原因）。
- 证据视图的 `attempt` 必须已知（`fetchView` 要求整数 attempt）；未知 attempt 时本模块
  不请求、只显示任务状态。
