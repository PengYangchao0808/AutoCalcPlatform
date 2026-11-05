# chemistry-diagnostics (ACP3 A-PR7)

NEXT 面板：把「这份输入作为化学研究对象自不自洽、缺什么」显示成**服务端权威的**
诊断清单。它是 `导入 → 诊断 → 计划预览` 的中间一步。

- **module id**: `chemistry-diagnostics`
- **descriptor**: `interfaceVersion: 1` · `version: 0.1.0` · `provides: ["chemistry.diagnostics"]` · `binds: ["structureRef"]` · `hosts: ["acp-web"]`
- **instance**: `{ mount, updateContext, loadSource, runDiagnostics, suspend, resume, dispose }`
- **默认位置**: `config` recipe 的 side 槽（`frontend/js/shell/recipes.js`）；也出现在布局编辑器的可选模块里。

## 数据来源

```
POST /api/v2/chemistry/diagnostics
  { project_id, ir: { kind: "molecular"|"reaction"|"research", payload: {…IR JSON…} },
    include_foundation: false }
  -> { schema:"acp3.chemistry.diagnostics.v1", preview_only:true, project_id,
       ir_kind, ir_digest, revision, counts:{error,warning,info},
       diagnostics:[{code,severity,object_kind,object_uid,field_path,
                     cause,action,retryable,detail}],
       report_fingerprint }
```

请求体是**一份 Chemical IR**（A-PR5 已提交的 wire 契约，`src/acp/api/v2_chemistry.py`），
不是自由文本。只经注入的 transport（`ACPClient.chemistryPreview` → `ACPClient.transport.request`）。
**本面板没有 fetch、没有第二张超时表（ANTI #28）、没有提交路径（不建任务、不写库、不轮询）。**

### 未就绪（blocked）——本面板不合成 IR

IR 由服务端 `POST /api/v2/chemistry/import`（UI-05b）生成：`source.digest`、`source.relative_path` 与
`bonds` 都是服务端事实。`structure-import` 把它带回并挂在 `structureRef.ir`；面板只**读取**它。
没有 `ir` 就显示 **未就绪**，并复述导入步骤记录的原因（`ref.ir_missing.reason`：
`project` / `format` / `input` / `unavailable` / `rejected` / `kind`），运行按钮禁用，不发任何请求。

### 导入提示 ≠ 诊断条目

`ref.import` 的 `warnings` 与 `foundation` 渲染在独立的 `data-diag-import="notes"` 块里，
**永不**进入 findings 列表、**永不**改变 counts；导入时的 `diagnostics` 只显示条数（明细留给诊断运行）：

- `foundation.available === false` → `键感知不可用（{reason}）：bonds 为空只表示“未感知到键”，不代表该物种没有键。`
- `bond_perception_skipped:*` / `bond_perception_dropped:*` → `本次导入没有做键感知（{code}）：bonds 为空只表示“未感知到键”，不代表该物种没有键。`
- 键感知已运行且 `bonds` 为空 → `该 IR 未包含任何键（服务端未报告键感知被跳过）。`（**另一句话**，绝不混用）

`charge`/`multiplicity` 不由前端声明：解析结果的 `0/1` 是 dataclass 静默默认值，导入请求一律发送
`null`（服务端回落到来源值或 `{"unknown_reason":...}`）。

**XYZ 已知限制**：XYZ 不在 Foundation 闭集格式内（`ir | mol | smiles`），所以 XYZ 导入恒为
atoms-only + `bonds: []` + `bond_perception_skipped:source_format_not_perceived`。
「未感知到键」是预期行为、不是 bug；补 XYZ 感知属于后续 A 切片。

## 状态（六态，绝不混同）

| 状态 | 文案 | 触发 |
|---|---|---|
| 未连接 | `未连接：{message}` | 无 HTTP 应答 / 503 |
| 不可用 | `化学诊断不可用：HTTP 404` + 「当前服务端没有提供 …」 | 404 / 405 / 501，或 2xx 但不是该 schema |
| 未就绪 | `未就绪：导入结果还不是 Chemical IR，无法运行化学诊断。` | 有结构、无 `ir` |
| 未检查 | `未检查：还没有对该结构运行化学诊断。` | 有 `ir`、无报告 |
| 检查通过 | `检查通过：本次检查未发现问题（0 条）。` | 报告存在且 0 条 |
| 诊断完成 | `诊断完成：{error} 个错误、{warning} 个警告、{info} 个提示。` | 报告存在且 >0 条 |
| 诊断失败 | `诊断失败：{message}` + `重试` | 5xx / transport |
| 请求被拒绝 | `请求被拒绝：input_invalid` + `规则：{rule} · 位置：{where}` | 422 `input_invalid`（IR codec 拒绝） |

422 是**有用的错误路径**：`params.rule` / `params.where` 原样显示，提示「服务端未接受这份 Chemical IR；
修正输入或 IR 后重试。」。「未检查」与「检查通过」是**两套文案**：没跑过不等于没问题。
`preview_only` 徽标常驻。

## 过期（stale）

报告只属于一份输入。面板记一个本地变更标签（`sourceTag`，仅用于判断“同一份输入”，
不是化学摘要）；上下文送来不同结构 → 报告**保留**但置灰并显示原因：`报告已过期：输入已更换`
/ `报告已过期：项目已切换`。同一份输入的回声不会触发任何读取。重新检查是显式点击。

## 无障碍与响应式

- 状态行是 `role="status" aria-live="polite"`（“诊断完成/失败”即由此播报，不重复播两遍）；
  复制结果另有 `acp-visually-hidden` 的 live 区。
- 每个 `code` 有 `复制代码` 按钮；`code` 使用 `overflow-wrap:anywhere`，长标识换行而不溢出。
- 严重级用**文字**（错误/警告/提示）加左侧 2px 色条，不只靠颜色。
- 宽度用 `ResizeObserver` 读容器（1440 / 1024 / 850 分档 → `data-diag-width`），不看 `window.innerWidth`。
- `prefers-reduced-motion` 下取消全部过渡。

## i18n

全部文案走 `ACPShell.i18n.t`，键前缀 `next.diag.*`；模块内 `ZH` 字典是 i18n 未加载时的
中文回退。zh-CN 与 en-US 在 `frontend/js/shell/i18n.js` 同一批次里成对存在。

## 反模式（本模块不做）

- 不在 JS 里计算化学：不判断价键、芳香性、`scientifically_supported` 或任何结论（ANTI-UI-02）。
- 不把 `counts` 与明细的差异悄悄抹平：不一致时明确写「服务端统计与明细条数不一致，已按明细显示」。
- 不伪造“可用”按钮：端点缺失时运行按钮禁用并给出原因，不生成替代结果。

## 测试

`frontend/js/module_tests/acp2_module_chemistry_diagnostics.test.js`（含
structure-import 交接与 `chemistry-preview-query` 客户端门面）；
静态契约 `tests/test_frontend_sync_chemistry_ui.py`。
