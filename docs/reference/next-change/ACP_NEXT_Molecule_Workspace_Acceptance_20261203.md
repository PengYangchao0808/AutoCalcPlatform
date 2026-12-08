# ACP-NEXT 分子工作区与 RPH-P 兼容 — 最终验收报告（2026-12-03）

- 验收角色：`acceptance`（独立最终验收）
- 分支：`feat/acp3-a-chemsem-network`（大量未提交改动，未回退、未 commit）
- 契约：`docs/reference/next-change/ACP_NEXT_Molecule_Workspace_Implementation_20261203.md`
- 设计验收表：`E:\Calculations\AI4S_ML_Studys\Phobol\_scratch\design_plan_capture.md`（10:13:55 方案）第九节
- 结论摘要：**P0–P4 在 ACP 宿主（`/next/`）上基本达成；共 8 行 PASS、2 行 PASS(限定)、1 行 NOT_VERIFIED（构象小窗），另有 DSH 宿主 2D 编辑器资源缺口为 NOT_VERIFIED。** 共修复 4 处证据驱动的小集成缺陷（含 1 处 CSS，略超 20 行上限，见 §7），修复后前端全量 1524 passed / 0 failed。没有把未验证项写成通过。

---

## 1. 环境与证据

| 项 | 值 |
|---|---|
| ACP 服务 | `http://127.0.0.1:8772/next/`，进程 PID 84708（验收期间未重启；读取当前源码静态文件） |
| 浏览器 | Chrome Headless 158.0.8127.37，CDP 端口 9233（页面 `http://127.0.0.1:8772/next/`） |
| Node | `C:\Users\彭扬超\AppData\Local\Programs\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe` v24.21.0 |
| Python | `C:\Users\彭扬超\AppData\Local\Programs\ACP\venv\Scripts\python.exe`（3.12.7，websocket-client 1.8.0） |
| 真实 RPH-P 快照 | `E:\Calculations\AI4S_ML_Studys\Phobol\_scratch\rph_p_snapshot\snapshot.json`（31 records / 30 systems / 11 geometries） |
| 验收脚本 | `E:\Calculations\AI4S_ML_Studys\Phobol\_ui_shots\acceptance_20261203\run_acceptance.py`（全场景）、`run_interaction.py`（指针/触摸专项） |
| 机器可读结果 | `E:\Calculations\AI4S_ML_Studys\Phobol\_scratch\acceptance_browser.json`、`acceptance_interaction.json` |
| 截图 | `E:\Calculations\AI4S_ML_Studys\Phobol\_ui_shots\acceptance_20261203\`（20 张，见 §9） |

最终一轮浏览器验收：**console error = 0，HTTP ≥400 = 0**（`acceptance_browser.json` 的 `console`/`http` 均为空）。验收过程中曾出现 1 条真实 404（`GET /api/v2/task-view?project_id=rph-snapshot:…`），已修复并复测为 0（见 §7.2）。

---

## 2. 测试与构建数字（全部本轮复跑，均为最终代码）

| 套件 | 命令 | 结果 |
|---|---|---|
| 前端全量模块测试 | `& $node frontend/js/module_tests/run_all.js`（`ACP_PYTHON` 指向 ACP venv） | **1524 passed / 0 failed**，`NODE_EXIT=0`（基线 1457，净增 67） |
| DSH 插件测试 | `& $node --test "test/*.test.mjs"`（`frontend/dsh-plugin`） | **142 tests / 142 pass / 0 fail** |
| DSH 插件资源构建 | `& $node scripts/build.mjs` + `--check` | `built 39 files`（manifest 38 entries），digest `cf8e0a457698aedc0866de5f2c6c975794c5a3bc441f4935c7e276367586f4d7`；`--check` → `assets are up to date`，退出码 0（幂等） |
| ACP 后端 pytest | `python -m pytest tests/test_acp3_conformer_metadata.py tests/test_acp_rph_p_projection.py tests/test_acp_chemistry_graph_projection.py tests/test_acp_api_structure_viewer.py -q` | **178 passed**，1 warning，`EXIT=0`（基线 126，净增 52；任务背景的 52 新增两项也包含在这 4 个文件里） |
| RPH pytest | `RPH\.venv\Scripts\python.exe -m pytest tests/test_rph_p_acp_snapshot.py -q`（cwd=`RPH`） | **19 passed**，`EXIT=0` |
| 真实浏览器验收 | CDP 全场景（见 §6） | console 0 / HTTP≥400 0；快照渲染 31 records、30 systems、73 species、99 graph objects（73 species + 26 reaction steps）、52 edges |

说明：`run_all.js` 在未设置 `ACP_PYTHON` 时，`wizard_submit_payload` 的目录交叉校验会打印 SKIP 并以子进程 Python 报错收尾（测试计数仍为 1524/0）；本轮以 ACP venv 复跑，SKIP 消除、退出码 0。

---

## 3. DSH 插件资源重建与 Ketcher 缺口

构建产物变化（相对构建前已提交的 `assets/`）：

- 新增：`assets/modules/structure-editor.js`
- 变更：`assets/core.bundle.js`、`assets/manifest.json`、`assets/modules/{molecule-viewer,reaction-network,research-canvas,structure-import,task-explorer}.js`、`assets/panels.css`
- `manifest.mount = "present"`；`manifest.skipped` 仅含：`3Dmol`（单独注入行）、`elk`、`cytoscape-elk`（DSH 渲染器不用）、`mock-alpha/beta`（demo）
- 二次构建字节一致（`--check` 通过），无 drift。

**Ketcher（iframe `/js/vendor/ketcher/`）在 DSH 插件宿主下的资源缺口 — NOT_VERIFIED，不得视为可用：**

1. `frontend/next/index.html` 没有 Ketcher 的 `<script>`/`<link>` 标签（它只在运行时由 `structure-editor` 以 iframe 加载 `DEFAULT_FRAME_URL = "/js/vendor/ketcher/index.html"`，`frontend/js/modules/structure-editor/module.js:51`）。
2. 因此 `frontend/dsh-plugin/scripts/build.mjs` 的静态依赖收集根本不会看到 Ketcher：vendor 目录（约 31 MB：`static/js`、`static/css`、`LICENSE`）**不在** `assets/manifest.json` 的任何 entry 中（`ketcher` 匹配 entry 数 = 0，assets 树内 Ketcher 文件数 = 0）。`core.bundle.js` 里仍保留该绝对 iframe URL（1 处），
3. DSH 宿主的 `src/static-assets.js` 只服务提交的 `assets/` 树中的文件，`cordis.patch.yml` 只配置 `uiBase: /acp`；宿主没有 `/js/**` 路由。故 DSH 宿主下 iframe 会 404，`structure-editor` 会进入其诚实的 `unavailable/blocked` 状态（不是假画布；对应模块测试 `structure-editor: a failed Ketcher init is an honest unavailable state` 通过）。
4. 对照 ACP 宿主：`http://127.0.0.1:8772/js/vendor/ketcher/index.html` → 200（870 B，Ketcher 3.21.0 真实加载，见 §5.2）。

→ **DSH 宿主 2D 编辑器：NOT_VERIFIED（资源缺口，需把 `frontend/js/vendor/ketcher/**` 纳入插件资源或在 DSH 宿主提供等价静态路由）；DSH 宿主运行期渲染本轮也未实际打开验证，仅验证构建 + manifest + 插件测试。**

---

## 4. 逐条对照方案第九节（验收表）

| 范围 | 判定 | 证据与说明 |
|---|---|---|
| 设置（窄栏/缩放/低高度不裁切、无控制台异常、按钮可达） | **PASS** | 1214/850/640 为 popover，375/320 自动转 bottom sheet；菜单 rect 全部在视口内（1214: 8.2/46.5/292.2/432.5，inside=true；375: 8/346/367/752；320: 8/286/312/692），滚动高度=可视高度、5 个条目全部可见；Esc 关闭并把焦点还给 `#acp-settings-btn`；`overlayManager.activeId` 单层。截图 `01/02/09/16`。console 0。 |
| 2D（能实际绘制和编辑、布局稳定、服务端 IR 与诊断正确） | **PASS（限定 ACP 宿主）** | `/next/` 真实 Ketcher 3.21.0：`window.ketcher` 就绪、`setMolecule('CCO')` → `getSmiles()` 返回 `CCO`（真实编辑往返）；白色结构纸面、工具栏/元素栏/右侧 320px 属性栏可见；375/320 下 iframe 宽度自适应（375/320）、无横向溢出。**DSH 宿主：NOT_VERIFIED（见 §3 Ketcher 资源缺口）**。截图 `03/08/08b`。 |
| 导入（只在模态中发生；主界面保持 3D 预览；不误覆盖草稿） | **PASS（前两项）/ 部分 NOT_VERIFIED（不误覆盖草稿未在浏览器中实际驱动）** | 3D 主界面顶部 `导入结构` 打开同一个 `structure-import` 模态（role=dialog、aria-modal、4 来源页签：文件/粘贴文本/任务/RPH-P；预览按钮在无候选时禁用）；页面级无拖放接收（模态内小拖放区）。修复前该模态无任何 CSS，位于页脚之后、视口外（见 §7.1），修复后为 fixed 居中层（1214×900 下 rect 247/250–967/650，inside=true，背景遮罩 rgba(4,10,18,0.66)）。Esc 关闭并把焦点还给触发按钮 `import`。截图 `13`。 |
| 网络（同一分子只有一个球；不同构象不重复成球；关系清楚） | **PASS** | 真实快照：`73 物种 · 0 结构 · 0 过渡态 · 0 任务/尝试 · 52 边 · 26 反应步骤`；示例 species 的 cytoscape style 为 `shape=ellipse, width/height=60px, text-valign=bottom`（固定直径球，名称在球外，不编码能量/排序）；反应步骤为独立 glyph（26 个）；身份由服务端投影按 canonical isomeric SMILES+charge+multiplicity 分组（后端 pytest 178 覆盖）。截图 `05`。 |
| hover（有二维结构和真实构象入口；无 WebGL、无 XYZ 预取） | **PASS** | 强制 hover 卡片：白色 2D depiction（内联 SVG）、`分子式 C10H13NO3 · 电荷 0 · 多重度 1`、`关键构象 → 未登记构象`、`结构 0 / 任务 0 / 缺证据`；卡片在视口内（inside=true）；出现前后 canvas 数不变（`noWebGLAdded=true`）；真实鼠标 hover 与键盘（画布 `tabindex=0`，ArrowDown 选点 + Enter）都能打开/固定同一张卡（`已固定`）。截图 `06/18`。 |
| 构象小窗（明确来源与状态；DFT 未接入不伪造） | **NOT_VERIFIED（无可用真实数据）** | 真实 RPH-P 快照 73 个 species 的 `key_conformers` 全部为空（`conformer_status=not_registered`；契约规定 initial_guess 永不进入 key_conformers）。前端因此没有 `[data-net-conformer-id]` 打开器（0 个），`.acp-net-conformer` 元素存在但无入口可打开；hover 卡如实显示 `未登记构象`，未伪造 DFT。截图 `07` 记录该空态；**小窗本体与「在 3D VIEW 中打开」的构象路径无法用真实快照驱动，标注 NOT_VERIFIED**。 |
| 3D（全程只有一个 Viewer；切换/关闭/返回不黑屏不串结构） | **PASS（单 Viewer/三态/结构渲染）** | 分子工作区只有 1 个 `#acp-panel-shared-viewer`（shared-viewer 实例）、1 个可见 canvas（`visibleCanvases=1`，`viewerCanvases=1`），无第二个 WebGL；通过导入 seam（inline XYZ water）渲染真实球棍模型；已实测「加载失败」三态之一（见 §6.4 已知缺口）；`switchSurface('molecular')` 无 structureRef 时按设计回落到 research，不产生空 Viewer。截图 `04/11`。 |
| RPH-P（31 条记录、30 个体系正确；四个特殊用例语义） | **PASS（渲染与计数）/ 逐用例 UI 语义以 pytest 为主** | 快照选择器显示 `snapshot.json 记录 31 · 体系 30`；横幅 `外部 RPH-P 快照 · 未写入 ACP 项目 · 非实时任务数据`（`data-rphp-records=31`、`systems=30`）；渲染 73 species + 26 steps + 52 edges；031/032/033/oxyallyl_001 的身份/分母/边语义由 `tests/test_acp_rph_p_projection.py` 与 RPH `tests/test_rph_p_acp_snapshot.py` 覆盖（178 + 19 passed）。浏览器未逐条打开这 4 个体系做人工比对 → 该子项为 **PARTIAL/NOT_VERIFIED（人工逐例）**。截图 `05a/05`。 |
| 可访问性（键盘、触屏均有等价路径；hover 不是唯一入口） | **PASS** | 键盘：设置按钮 Enter 打开菜单、焦点入菜单首项、Tab 保持菜单内、Esc 关闭并还原焦点（4 个可聚焦项）；网络画布 `tabindex=0`、`aria-label=化学网络画布`，ArrowDown + Enter 打开 inspector 并固定 hover 卡；指针：真实 CDP 鼠标点击打开 inspector（`run_interaction.py`: inspector=true、containsTarget=true）；触摸：真实 CDP touchStart/End 打开 inspector（同上，`navigator.maxTouchPoints=1`、`ontouchstart=true` 于导航前启用）。hover 不是唯一入口（点击/键盘/触摸均可）。截图 `18/19/20`。 |
| 响应式（桌面和窄栏无横向溢出；2D 白色结构纸面可读） | **PASS** | 1214/850/640/375/320 全部 `scrollWidth == clientWidth`（溢出 false）；设置菜单在 375/320 变 sheet 且不裁切；绘图页 375/320 无溢出、Ketcher 白色画布可读（截图 `08/08b`）；网络 375 无溢出、主/次按钮可达；320 首页无溢出。截图 `02/08/08b/15/16/17`。 |
| 工程（模块测试、插件测试、构建漂移检查、真实浏览器验收） | **PASS（ACP 宿主）/ DSH 宿主运行期 NOT_VERIFIED** | 前端 1524/0、插件 142/0、DSH build + `--check` 幂等、ACP pytest 178、RPH pytest 19、真实浏览器 console/HTTP 错误 0。DSH 宿主未实际打开页面验证（环境里只有构建与插件测试证据）。 |

---

## 5. 关键场景证据（截图与量测）

### 5.1 主页 / 空态
- `01_home_1214.png`：无项目时的 guide home（新建项目/项目管理/最近项目）；无横向溢出。
- `12_network_empty_1214.png`：无项目时的化学网络空态，主按钮 `绘制分子`（78×30 @14,146.7）、次按钮 `导入结构 / RPH-P 结果`（154.8×30 @100,146.7）均可见可点。
- 关闭外部快照后 shell 回到 guide home（`12b`），并非缺口。

### 5.2 2D 绘图（ACP 宿主，真实 Ketcher）
- `03_drawing_1214.png`：`机理绘图` 工作区，Ketcher iframe（893×538 @0,330）加载完成；右侧属性栏显示 `编辑器就绪 / Ketcher 3.21.0`；`setMolecule('CCO')` → `getSmiles()='CCO'`；**修复前**标题行残留 `正在准备二维编辑工作区…`，**修复后消失**（`staleLoadingText=false`）。
- `08_drawing_375.png`、`08b_drawing_320.png`：iframe 宽度 = 375/320，无横向溢出；白色画布可读。

### 5.3 3D 主界面（唯一 Viewer）
- `04_molecular_1214.png`：water 球棍渲染，1 个 shared-viewer、1 个可见 canvas（1212×765）；顶部导入按钮 32×32 可见。
- `11_molecular_loadfail.png`：由网络 inspector 的「查看 3D」进入时，因外部快照节点无 ACP structureRef 显示 `结构加载失败 / 未知 structureRef.kind: (空)`（单 Viewer 未破，但文案技术化，见 §6.4）。

### 5.4 网络 / RPH-P
- `05a_rph_picker.png`：`导入 RPH-P 快照`，目录输入框 + `共 1 个快照` + `记录 31 · 体系 30`。
- `05_network_rph_1214.png`：外部快照横幅、`73 物种 · 0 结构 · 0 过渡态 · 0 任务/尝试 · 52 边 · 26 反应步骤`、60px 椭圆球（名称在球外）。
- `06_hover_rph.png`：hover 卡（2D SVG、分子式/电荷/多重度、关键构象空态、缺证据）。
- `07_conformer_empty.png`：构象小窗空态证据（hover 卡内 `未登记构象`；无打开器）。
- `14_inspector.png`：点击/键盘打开的物种 inspector（节点标识/身份键/修订/声明状态/查看 3D）。
- `18_network_keyboard.png`：键盘路径打开 inspector 并固定 hover 卡。
- `19_pointer_click.png`、`20_touch_tap.png`：真实鼠标点击 / 真实触摸 tap 均打开对应节点 inspector。

---

## 6. 已知缺口（按严重度）

1. **DSH 宿主 2D 编辑器资源缺口（最重要，NOT_VERIFIED）**：Ketcher 目录（约 31 MB）未进入插件 `assets/`，DSH 宿主无 `/js/**` 路由；iframe URL 仍指向绝对路径 → 宿主下 2D 编辑器会 404 并进入诚实的 unavailable 状态。需要把 `frontend/js/vendor/ketcher/**` 纳入构建产物（或在 DSH 宿主提供静态路由），并加一条构建漂移检查防止回退。
2. **构象小窗 + 「在 3D VIEW 中打开」构象路径无真实数据可验证（NOT_VERIFIED）**：真实快照 `key_conformers` 全空（符合契约），因此小窗无打开入口。建议后续用带 key_conformers 的 ACP 项目 fixture 做一次真实浏览器验收；当前只验证了「未登记构象」空态与 DFT 不伪造。
3. **外部快照物种的「查看 3D」传空 structureRef**：`11_molecular_loadfail.png` 显示 `未知 structureRef.kind: (空)`。单 Viewer 约束未被破坏，但对用户是技术化失败态；建议外部快照场景隐藏/禁用该动作或给「外部快照未提供 ACP 结构引用」的明确文案（未修，超出小修范围）。
4. **合成 projectId 显示为项目 chip**：顶栏项目按钮显示 `rph-snapshot:4f25e224a4c39b26 (不…)`（截图 `05`）。数据层已用 `ACPRphPSnapshotSource.isExternalProjectId` 区分，UI 层仍把合成 ID 当项目名显示；属文案/来源表达缺口。
5. **人工逐例语义比对未做**：031/032/033/oxyallyl_001 的浏览器人工核对未执行（后端/RPH pytest 已覆盖）；报告中按 NOT_VERIFIED（人工逐例）处理。
6. **DSH 宿主运行期页面验收未做**：本轮只验证 DSH 构建/manifest/插件测试；宿主实际渲染未打开。

---

## 7. 验收中修复的小缺陷（证据驱动，均为小改）

| # | 文件与位置 | 改动 | 证据 |
|---|---|---|---|
| 7.1 | `frontend/css/modules/structure-import.css:271-306` | 为 `structure-import` 模态补最小 overlay/panel CSS（`position:fixed; inset:0; z-index:1000;`、居中/窄屏 bottom sheet、面板底/边/滚动、页签/按钮/拖放区基础样式）。**修复前**：该模态没有任何 CSS，被 append 到 `<body>` 尾部，`getBoundingClientRect().top=768.9 > vh=749`，在视口下方且无遮罩，实际不可用。**注**：这是本次唯一略超「每处 ≤20 行」的改动（约 24 行有效 CSS，纯布局、无 JS 逻辑）。 | `13_import_modal_1214.png`；修复后 rect 247/250–967/650 inside=true。 |
| 7.2 | `frontend/js/modules/task-explorer/module.js:3872-3888, 4195` | 新增 `projectScope(pid)`：外部快照合成 projectId（`rph-snapshot:*`）不作为 ACP 项目 id 查询，读成无项目 scope；mount 初始 projectId 同样净化。**修复前**：加载真实快照后产生 1 条真实 404 `GET /api/v2/task-view?project_id=rph-snapshot%3A…`（console error 1）。 | 修复后复测：无该请求、console 0 / HTTP≥400 0。 |
| 7.3 | `frontend/js/modules/research-canvas/module.js:356-361` | 编辑器 mount 成功后清理挂载前的 `正在准备二维编辑工作区…`（编辑器自身已有「编辑器就绪」，旧状态行是陈旧文案）。 | 修复前 `staleLoadingText=true`；修复后 `false`、`statusLine=""`。 |
| 7.4 | `frontend/js/modules/structure-import/module.js:1179-1185` | 模态打开后把焦点移入 dialog（`tabindex=-1` + focus）。**修复前**：焦点留在 opener（或 shell 面板标题），而 shell 面板标题的 Esc 阶梯会 `stopPropagation()`，导致从 3D 顶栏打开导入模态后 Esc 关不掉（焦点陷阱也不完整）。 | 修复后：打开后 `activeElement=SECTION.acp-import-modal`，Esc 关闭并把焦点还给 `import` 按钮（`import_modal_1214.afterEsc={open:false, focus:"import"}`）。 |

修复后回归：前端全量 **1524 passed / 0 failed**（`NODE_EXIT=0`）；DSH 构建 `--check` 仍幂等（39 files，digest `cf8e0a45…`）；浏览器 console 0 / HTTP≥400 0。`src/**` 业务逻辑未改，RPH 仓库未改，未 commit，未删除他人文件。

另有 2 个新增文件来自并行任务（非本次验收创建）：`frontend/css/modules/structure-editor.css`、`frontend/css/shell/rph-p-snapshot.css`；DSH `assets/` 由构建脚本重新生成（新增 `assets/modules/structure-editor.js` 等）。

---

## 8. 截图索引

`E:\Calculations\AI4S_ML_Studys\Phobol\_ui_shots\acceptance_20261203\`

| 文件 | 内容 |
|---|---|
| `01_home_1214.png` | guide home（1214×900） |
| `02_settings_375.png` | 设置菜单 bottom sheet（375） |
| `03_drawing_1214.png` | 真实 Ketcher 绘图页（1214） |
| `04_molecular_1214.png` | 唯一 3D Viewer 渲染 water（1214） |
| `05a_rph_picker.png` | RPH-P 快照选择模态（31/30） |
| `05_network_rph_1214.png` | 外部快照网络：横幅 + 73 球 + 52 边 |
| `06_hover_rph.png` | hover 卡：2D + 未登记构象 |
| `07_conformer_empty.png` | 构象小窗空态证据（无可打开构象） |
| `08_drawing_375.png` / `08b_drawing_320.png` | 窄屏绘图 |
| `09_settings_850.png` | 设置菜单（850） |
| `10_layout_editor.png` | 配置布局 dialog（1214，互斥、Esc） |
| `11_molecular_loadfail.png` | 「查看 3D」空 structureRef 的加载失败态（单 Viewer） |
| `12_network_empty_1214.png` | 无项目网络空态（主/次按钮） |
| `12b_network_empty_after_close.png` | 关闭外部快照后的 guide home |
| `13_import_modal_1214.png` | 导入结构模态（fixed 居中，4 来源） |
| `14_inspector.png` | 物种 inspector |
| `15_home_320.png` / `16_settings_320.png` | 320 首页 / 设置 |
| `17_network_375.png` | 网络空态 375 |
| `18_network_keyboard.png` | 键盘 ArrowDown+Enter 打开 inspector 并固定 hover |
| `19_pointer_click.png` / `20_touch_tap.png` | 真实鼠标点击 / 触摸 tap 打开 inspector |

---

## 9. 复跑命令（可复现）

```powershell
$node='C:\Users\彭扬超\AppData\Local\Programs\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
$py='C:\Users\彭扬超\AppData\Local\Programs\ACP\venv\Scripts\python.exe'
# DSH 插件资源 + 插件测试
cd frontend/dsh-plugin
& $node scripts/build.mjs
& $node scripts/build.mjs --check
& $node --test "test/*.test.mjs"
# 前端全量
cd ../..
$env:ACP_PYTHON=$py
& $node frontend/js/module_tests/run_all.js
# ACP 后端
& $py -m pytest tests/test_acp3_conformer_metadata.py tests/test_acp_rph_p_projection.py tests/test_acp_chemistry_graph_projection.py tests/test_acp_api_structure_viewer.py -q
# RPH
cd E:\Calculations\AI4S_ML_Studys\Phobol\RPH
& .\.venv\Scripts\python.exe -m pytest tests/test_rph_p_acp_snapshot.py -q
# 浏览器验收（需 8772 服务 + 9233 CDP 页面）
$env:PYTHONIOENCODING='utf-8'
python E:\Calculations\AI4S_ML_Studys\Phobol\_ui_shots\acceptance_20261203\run_acceptance.py
python E:\Calculations\AI4S_ML_Studys\Phobol\_ui_shots\acceptance_20261203\run_interaction.py
```

---

## 10. 补验收附记（同日 11:35 后，关闭两项 NOT_VERIFIED）

### 10.1 构象小窗 + 「在 3D VIEW 中打开」：已用 fixture 验证

真实 RPH-P 批次没有 `key_conformers`（契约要求 `initial_guess` 不得冒充构象），因此原报告该项为 NOT_VERIFIED。补验收用**契约合法 fixture 快照**（复制真实快照，仅给 2 个 species 写入 `key_conformers`：C01 rank 1/ΔE 0.00、C02 rank 2/ΔE 3.40，来源 Confsearch）走同一 `/api/v2/rph-p/project` 后端投影 + 前端激活链路：

- hover 卡显示 `关键构象` 两行：`C01 · rank 1 · ΔE 0.00 kJ/mol · Confsearch · Confsearch rank 1`、`C02 · rank 2 · ΔE 3.40 kJ/mol ...`；无构象的 species 仍显示「未登记构象」（73/73 中 71 个）。
- 点击构象行打开小窗：`来源 Confsearch / rank 1 / 状态 可用 / 几何引用 geometries/fixture_c01.xyz / 结构摘要 未登记 / 方法 GFN2-xTB // B97-3c / DFT 结果尚未接入`；小窗明确写「小窗不创建 WebGL；三维只在唯一 Viewer 中打开」，未创建第二个 canvas。
- 断言证据：`_ui_shots/probe_conformer/conformer_window.png`、`conformer_focus.png`；DOM 断言 `document.querySelectorAll('[data-net-conformer-id]').length === 2`、弹窗内无 canvas。
- 该项从 **NOT_VERIFIED → PASS（fixture 数据；真实 RPH-P 无构象时按空态）**。

### 10.2 外部快照「在 3D VIEW 中打开」空 structureRef：已修复

原报告 §6.3 的 `未知 structureRef.kind: (空)` 已定位为外部快照无 ACP 结构引用。已在 `reaction-network/module.js` 增加外部快照判定（`ACPRphPSnapshotSource.isExternalProjectId(projectId)`）：命中时构象小窗的「在 3D VIEW 中打开」**禁用**，并显示诚实文案「外部 RPH-P 快照未提供 ACP 结构引用，无法进入 3D VIEW；请先在 ACP 项目登记结构」，不再跳到技术化失败态。

- 复核：点击后页面停留在化学网络，`title` 不变、disabled=true、无异常；截图 `_ui_shots/probe_conformer/conformer_external_guard.png`。
- 该项从 **FAIL → PASS（明确禁用 + 原因）**；后续若 ACP 为外部快照生成真实 `structureRef`，可恢复跳转。

### 10.3 Ketcher 纳入 DSH 插件资源（构建层 PASS，真机 DSH 运行仍 NOT_VERIFIED）

- `frontend/dsh-plugin/scripts/build.mjs` 递归收集 `frontend/js/vendor/ketcher/**` → `assets/vendor/ketcher/**`（18 文件 / 31,263,969 B，Buffer 复制、确定性排序）；`static-assets.js` 补 `.wasm=application/wasm`、`.woff/.woff2/.ttf/.otf=font/*`、`.md=text/markdown`。
- `structure-editor` iframe URL 解析：`deps.iframeUrl` > `window.ACP_ENV.assetBase` > `deps.ketcherBase` > `/js/vendor/ketcher/index.html`，因此 DSH 宿主可用 `<assetBase>/vendor/ketcher/index.html`。
- 构建：`built 57 files`，manifest 56 entries / 39,757,297 B，digest `08afbe12071b8fc5`，`--check` 幂等；插件测试 **146 passed / 0 failed**；前端全量 **1527 passed / 0 failed**。
- ACP 宿主回归：CDP 9233 下 iframe 仍为 `/js/vendor/ketcher/index.html`，`window.ketcher` 就绪、console 0；直连 8772 的 Ketcher index/main.js/LICENSE 均 200。
- 插件 asset handler 模拟：`/acp/vendor/ketcher/index.html` 200 text/html、main.js 200 text/javascript、css 200 text/css、未列路径 404、`../` 穿越 400。
- **仍属 NOT_VERIFIED**：真实 DSH 宿主页面（本机 DSH web 401、插件未在本 profile 安装/重载）未实际打开；CSP 上若宿主限制 `frame-src` / `worker-src blob:` / `'unsafe-eval'`，Ketcher 的 blob Worker 与动态函数可能受限。插件包体积从约 5.08 MB 增至 **39.78 MB**（Ketcher 31.26 MB，单体最大 chunk 21.4 MB），安装/asar 打包影响未测。
- 注意：`frontend/js/vendor/ketcher/**` 与 `assets/vendor/ketcher/**` 目前是未跟踪新文件，必须随本轮一并入库，否则构建 `--check` 与 DSH 包都会缺资源。

### 10.4 更新后的整体判定

| 项 | 原判定 | 现判定 |
|---|---|---|
| 构象小窗 | NOT_VERIFIED | **PASS（fixture）** |
| 外部快照查看 3D | FAIL（技术化失败态） | **PASS（禁用 + 明确原因）** |
| DSH Ketcher 资源 | NOT_VERIFIED | **构建/manifest/handler PASS；DSH 真机运行 NOT_VERIFIED** |
| 其余 8 项 PASS / 2 项 PASS(限定) | 不变 | 不变 |

测试基线更新：前端 **1527 passed / 0 failed**、插件 **146 passed / 0 failed**、ACP pytest **178 passed**、RPH pytest **19 passed**。

