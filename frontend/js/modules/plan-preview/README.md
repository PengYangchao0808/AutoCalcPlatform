# plan-preview (ACP3 A-PR7 / A-PR9)

NEXT 面板：把 `compile-preview` 的两级结果**分开**显示——「科学计划」（编译器推导出的
步骤与依赖）与「执行可用性」（这台机器到底能不能跑）。A-PR9 的产品要点就是这个分界。

- **module id**: `plan-preview`
- **descriptor**: `interfaceVersion: 1` · `version: 0.1.0` · `provides: ["chemistry.plan"]` · `binds: ["structureRef"]` · `hosts: ["acp-web"]`
- **instance**: `{ mount, updateContext, loadSource, runPreview, suspend, resume, dispose }`
- **默认位置**: `config` recipe 的 bottom 槽（该工作区 `--shell-bottom-h: 280px`，见 `plan-preview.css`）；也出现在布局编辑器的可选模块里。

## 数据来源

```
POST /api/v2/chemistry/compile-preview
  { project_id, ir: { kind, payload }, rulepack_id: null, include_lowering: true }
  -> { schema:"acp3.chemistry.plan-preview.v1", preview_only:true,
       ir_ref:{kind,ir_digest,revision}, compiler_version,
       rulepack:{rule_id,version}, plan|null, plan_id, diagnostics[],
       capability_view:[{capability_id,selectable,blocked_state,installed,
                         enabled,runtime_available,scientifically_supported}],
       catalog:{snapshot_digest,source,freshness},
       lowering:null|{ok:true,recipe,step_map,recipe_validation}|{ok:false,gaps},
       refusal:null|{code,message,where,context},
       preview_fingerprint }

GET  /api/v2/chemistry/catalog[?project_id=…]     （可选，缺失即降级）
```

请求体同样是**一份 Chemical IR**。只经注入的 transport（`ACPClient.chemistryPreview`）。
**无 fetch、无第二张超时表（ANTI #28）、无提交/执行入口。**

### 未就绪（blocked）

面板不合成 IR：IR 由服务端 `POST /api/v2/chemistry/import` 生成并被 `structure-import` 挂在
`structureRef.ir`（`source.digest` / `source.relative_path` / `bonds` 都是服务端事实）。没有 `ir`
时显示 `未就绪：导入结果还不是 Chemical IR，无法生成计划预览。` + 导入步骤记录的原因
（`ref.ir_missing.reason`）+ 禁用按钮，不发请求。
422 `input_invalid` 时显示 `请求被拒绝：input_invalid` 与 `规则：{rule} · 位置：{where}`。

### 导入提示 ≠ 计划内容

`ref.import` 的 `warnings` / `foundation` 渲染在独立的 `data-plan-import="notes"` 块，位于动作行之下、
拒绝块与两级内容之外；`diagnostics` 只显示条数：

- 键感知未运行 → `未感知到键`（`键感知不可用（{reason}）…` 或 `本次导入没有做键感知（{code}）…`，
  都带 `不代表该物种没有键`）；
- 键感知已运行且 `bonds` 为空 → `该 IR 未包含任何键（服务端未报告键感知被跳过）。`

**XYZ 已知限制**：XYZ 不在 Foundation 闭集格式内，所以 XYZ 来源的预览恒为 atoms-only +
`bond_perception_skipped`，显示「未感知到键」。预期行为，非 bug；后续 A 切片补感知。

## 信息层级

```
头部：来源 · 仅预览徽标
状态行（aria-live）
不可用 / 过期提示
动作：生成/重新生成预览（+ 失败时 重试）
拒绝块（role="alert"）—— 在计划之前，绝不与成功混淆
  科学计划
    计划来源：编译器版本 / 规则包 rule_id@version / 计划标识 /
              输入类型 / 输入摘要 / 修订 / 预览指纹 / 随预览返回的诊断数
    步骤（step_id、意图、所需能力、依赖、所需证据、质量门、仅诊断步骤）
    执行配方缺口（lowering.ok === false）或 执行配方（预览）（ok === true）
  执行可用性
    能力目录：来源 / 新鲜度 / 快照摘要（+ 不可用说明）
    运行时可用性未知说明（catalog.source ∈ {builtin-default, unknown} 或缺目录）
    能力四态：每项能力一格一列 —— 已安装 / 已启用 / 运行时可用 / 科学支持（是/否/未知）
              + 可选择/不可选择 + 阻塞状态原文
```

两级之间是 2px 分隔线，级内是 1px——层级靠分隔强度区分，不用浮动卡片。

## 拒绝 / 缺口 / 未确认（第一等状态）

| 状态 | 编码 | 文案 |
|---|---|---|
| 拒绝 | `refusal != null` → `data-plan-refused="true"`，块 `data-plan-refusal="<code>"`，`role="alert"` | `计划被拒绝` / 原因代码 / 说明 / 位置 / 上下文；`被拒绝的计划不是成功：没有步骤可用，也没有任何可运行入口。` |
| 缺口 | `lowering.ok === false` → `data-plan-lowering="gaps"` | `执行配方缺口` + 每条缺口（对象渲染 `k=v`，字符串原样）；`补齐前本计划不可进入执行。` |
| 配方（预览） | `lowering.ok === true` → `data-plan-receipt="ok"` | 配方标识 / 已映射步骤 / 配方校验 + `实际执行需要在任务配置中选择工作流并显式提交，本面板不提供执行入口。` |
| 运行时未确认 | `catalog.source` 为 `builtin-default`/`unknown`/缺失 | `运行时可用性未知：目录来源为 {source}，因此无法确认这些能力在本机是否具备运行条件。执行未确认。` |

整个面板**没有**任何 `立即运行`/`可执行` 按钮或文案；`lowering.ok === false` 时连配方块都不渲染。

## 不发明字段

响应里没有预算 / 费用 / 队列 / 主机字段，面板就不显示它们，也不放占位符装作有数据
（`frontend/js/module_tests/acp2_module_plan_preview.test.js` 会扫描源码里的
`budget`/`cost`/`queue`/`host_id`/`estimated_`/`confidence`）。

## 无障碍与响应式

- 状态行 `role="status" aria-live="polite"`；拒绝与缺口块 `role="alert"`。
- 四态格在 1440/1024 为 4 列，`data-plan-width="mid"/"narrow"` 降为 2 列，compact 为 1 列；
  宽度来自 `ResizeObserver` 读容器，不用 `window.innerWidth`。
- 长标识（step_id / capability_id / plan_id / 指纹）`overflow-wrap:anywhere` + 可选中。
- `prefers-reduced-motion` 下取消全部过渡。

## i18n

键前缀 `next.plan.*`（含 `next.plan.state.*` 四态标签），模块内 `ZH` 为中文回退；
zh-CN / en-US 在 `frontend/js/shell/i18n.js` 同批成对。

## 测试

`frontend/js/module_tests/acp2_module_plan_preview.test.js`；
静态契约 `tests/test_frontend_sync_chemistry_ui.py`（含四态顺序与“无提交路径”断言）。
