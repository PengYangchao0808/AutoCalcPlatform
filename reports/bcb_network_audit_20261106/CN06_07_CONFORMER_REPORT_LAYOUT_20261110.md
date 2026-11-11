# CN-06/07 构象报告详情布局修复（2026-11-10）

接力交接里最明确的可修复项是「构象报告详情的布局重叠」。本轮修复了该缺陷，并把「不重叠 / 不横向溢出」变成可复跑的几何断言，而不是只靠人看截图。任务仍为 `IN_PROGRESS` / `NOT_VERIFIED`：可信 BCB 原子映射、受控分析、接口双评与真实反应证据未在本轮范围内。

## 复现条件

与 CN-14 回放一致：任务 `cn14-conformer-report-fixture` 当前 `attempt = 2`，`attempt 1` 有两个已发布报告版本。NEXT 与只读 DSH 宿主都能发现并恢复两个版本，错误摘要被拒、跨项目返回 404；缺陷只在渲染层：

- 检查器（固定右侧 300—360 px 栏）里的详情行互相叠字；
- 面板出现横向滚动条，`<select>` 的长选项把内容推出栏外。

## 根因

1. **行重叠**：`reaction-network.css` 用一条 blanket 规则给检查器的所有直接子项设了 `min-height: 0`。检查器是 `display:flex; flex-direction:column; overflow:auto`，子项默认 `flex-shrink:1`；`min-height:0` 取消了列向 flex 项的自动最小高度，内容高于面板时每一行被等比压扁，文字溢出到下一行而不是触发滚动。
2. **横向溢出**：报告表单复用了画布工具栏的 `.acp-net-filters`（单行 `flex-wrap` 工具条布局），而版本 `<select>` 的选项文本是 `resource_id · sha256:<64 hex>`；`<select>` 的固有宽度由最长选项决定，直接撑破面板。字段 `<label>` 也没有宽度上限。
3. **次生问题**：`.acp-net-detail-label { flex: 0 0 auto }` 不让步，`报告 SHA-256 摘要` 这类长标签会把值挤出可见区。

## 修复内容

| 文件 | 改动 |
|---|---|
| `frontend/css/modules/reaction-network.css` | 从 blanket shrink 规则中移除 `.acp-net-detail > *` 的 `min-height:0`，检查器子项只保留 `min-width:0`；`.acp-net-detail-row` 增加 baseline 对齐与 `line-height`；label 改为 `flex:0 0 auto` + `max-width:50%`，value 改为 `flex:1 1 0` + `min-width:0`；新增检查器专用 `.acp-net-report-form`（纵向字段列、input/select `width:100%` 且 `max-width:100%`、提交按钮保持按钮宽度）。 |
| `frontend/js/modules/reaction-network/module.js` | 报告表单改用 `acp-net-report-form`（不再复用画布过滤器），并加 `data-net-report-form` / `data-net-conformer-report` 钩子；版本下拉选项压缩为 `resource_id · sha256:<12 hex>…`，完整摘要放进选项 `title`，选中后仍把**完整**摘要写入摘要输入框。 |
| `scripts/acceptance/acp3_network_bcb_hosts.mjs` | `--report` 新增 `inspectLayout()`：逐行比较 `getBoundingClientRect()` 判重叠、比较面板 `scrollWidth/clientWidth` 判横向溢出、检查表单控件是否越界；回执新增 `layout` 字段。 |
| `frontend/js/module_tests/acp2_module_reaction_network.test.js` | 断言报告表单是检查器表单（4 个 label 各包一个 input）、选项保留完整摘要且标签紧凑。 |
| `frontend/js/module_tests/acp2_module_reaction_network_ui03.test.js` | 新增样式契约：检查器子项不得有 `min-height:0`、label 有 50% 上限、value 可换行、报告表单为纵向列且控件宽度受限。 |

## 验证

| 层 | 命令 | 结果 |
|---|---|---|
| 网络模块前端回归 | `node frontend/js/module_tests/run_all.js reaction_network` | 101 passed / 0 failed |
| 全量前端模块 | `node frontend/js/module_tests/run_all.js` | 1446 passed / 0 failed（exit 0） |
| DSH 插件单元 | `node --test "frontend/dsh-plugin/test/*.test.mjs"` | 142 pass / 0 fail |
| DSH 资源确定性 | `node frontend/dsh-plugin/scripts/build.mjs --check` | 38 files，digest `0aa082f383b263e5` |
| 双宿主浏览器（NEXT + 只读 DSH） | 见下复跑命令 | 两端均 `restoredAttempt=1`、两个版本摘要一致、错误摘要被拒、跨项目 404；`layout = { rows: 9, overlapCount: 0, horizontalOverflow: 0, widestControl: 316 }` |
| 静态资源清单 | 由 `acp.api.static_assets.build_manifest` 重建 | 270 files，digest `46b06b70fa2775ba269cc5f13c41dc48d10d1a49517745e2dedfe9c6296b5026`；`tests/test_acp2_m501_release_artifacts.py` 通过 |

复跑命令（本轮实际使用；`<fixture-project>` 每次服务启动后从 `/api/v2/projects` 读取）：

```powershell
$env:PYTHONPATH="<repo>\src;<repo>\artifacts\next-python-deps"
python scripts/acceptance/acp3_network_bcb_replay.py `
  --database artifacts\BCB-restored-runs\acp_jobs.db `
  --replay-root artifacts\<new-run-root> --conformer-report-fixture --port 8895
node scripts/acceptance/acp3_network_bcb_hosts.mjs `
  http://127.0.0.1:8895 <fixture-project> <alternate-project> artifacts\<out> --report
```

## 证据位置

- 本目录 `cn14-report-layout/`：
  - 修复后：`next-conformer-report.png`、`dsh-conformer-report.png`、`next.receipt.json`、`browser.receipt.json`；
  - 修复前对照：`before-next-conformer-report.png`、`before-dsh-conformer-report.png`（来自 `report-browser-10d32549` 回放，可直接看到叠字与横向溢出）。
- 完整回放输出（含首屏/结构详情截图）：`artifacts/cn14-report-browser-fcd5ad54/`。

## 已知限制与残留

- **沙盒与子进程（非本改动）**：在受限的 `workspace-write` 模式下，全量前端测试的唯一失败项是 `wizard_submit runner guard`——它用 `child_process.spawnSync` 捕获子进程 stdout，受限管道返回 `EPERM`，取不到 `REJECTED` 文本。放开文件沙盒后同一命令为 1446 passed / 0 failed。
- **先于本次改动的契约漂移**：`tests/test_acp2_dsh_plugin_contract.py::test_core_bundle_follows_the_classic_entry_order_and_skips_mocks`、`tests/test_frontend_sync_chemistry_ui.py::test_module_inventory_resolves_in_the_next_entry` / `..._dsh_manifest` 仍失败，原因是 `results-workspace` 模块已从 `frontend/next/index.html` 移除、其 DSH 资产已删除，但模块源码、样式、模块测试与 `MODULE_INVENTORY` 仍在。`shell/recipes.js` 已改为 `execution` 直接组合 `energy-profile`，故更可能是「退役未收尾」。两条收敛路径：恢复入口引用，或连同源码/样式/测试/清单一起退役；需由该改动的作者确认意图。
- **DSH 宿主可视高度**：DSH 挂载内的 shell 约 720 px 高（先于本次改动），截图只露出检查器上半段；几何断言测量的是完整 DOM，包含屏幕外的行。
- **仍未验收**：可信 BCB 原子映射、受控构象分析的科学适用性、CN-02 接口双评与契约冻结、真实反应端点/频率证据、清洁候选 BOM 与科学门。
