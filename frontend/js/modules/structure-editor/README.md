# structure-editor — ACP-NEXT 二维绘制工作区（P2）

- 文件：`frontend/js/modules/structure-editor/module.js`（classic script，无构建、无 ESM）
- 样式：`frontend/css/modules/structure-editor.css`（画布与工具区跟随 Studio 主题）
- 注册名：`window.ACPNextModules["structure-editor"]`
- 测试：`frontend/js/module_tests/acp2_module_structure_editor.test.js`
  （`node frontend/js/module_tests/run_all.js structure_editor`）

## 1. 它是什么

通过同源 iframe 嵌入本地 **Ketcher v3.21.0**。版本和许可见
`frontend/js/vendor/ketcher/README.md`。

- Ketcher 负责：原子、键、环/模板、电荷、立体化学、选择、复制粘贴、自带撤销/重做/缩放。
- ACP 负责：草稿与 dirty、项目上下文、服务端 Chemical IR、诊断、布局与主题、导入/导出文本。
- 宽屏默认显示文本交换栏。绘图区宽度不超过 900px 时，文本交换栏改为按需打开的抽屉。
- Ketcher 工具栏在窄画布上换行。深浅两种主题都使用纯色纸面。
- Macromolecules 模式沿用 Studio 配色，文本交换按需打开。窄画布上的单体库以抽屉打开。

## 2. 模块契约

```js
window.ACPNextModules["structure-editor"] = {
  descriptor: { id, interfaceVersion: 1, version: "0.1.0",
                provides: ["structure.edit"], hosts: ["acp-web"],
                supportedInstancing: "single" },
  factory: function (deps) { /* → ModuleInstance */ },
  ketcherVersion: "3.21.0",
  iframeUrl: "/js/vendor/ketcher/index.html"
};
```

`ModuleInstance`：`mount(host)`、`updateContext(next)`、`resize()`、`suspend()`、`resume()`、
`dispose()`，以及**文档交换 API**：

| 方法 | 语义 |
|---|---|
| `getDocument(format?)` | 读取画布的 `smiles`（默认）或 `molfile` 文本，返回 `{ok, format, text}` 或结构化错误。侧栏文本通过「从画布读取」更新。 |
| `setDocument(text, format, filename?)` | 用 SMILES/MOL 文本替换画布；`xyz` 被显式拒绝（见 §3）。 |
| `isDirty()` / `markClean()` | 编辑文档 dirty 标志（异步导出不会改它）。 |
| `undo()` / `redo()` / `clear()` / `zoom(in\|out)` | 能力探测后调用 Ketcher；未暴露的接口返回 `E_KETCHER_API` / `E_ZOOM_UNAVAILABLE`，绝不伪造。 |
| `whenReady()` | 等待 iframe 的 `window.ketcher`（默认最多 45s，200ms 轮询）。 |

`deps`：`{ context?, i18n?, request?, commands?, ketcher?, iframeUrl?, toolbar?, onChange? }`。
`ketcher` 是测试/宿主注入缝：可以是实例、Promise 或工厂；生产环境缺省走 iframe。

`onChange({dirty, format, kind})` 只告诉消费者 dirty 状态，不携带化学结论。

## 3. 科学边界（冻结）

- 价态与芳香性由 Ketcher/Indigo 处理。Chemical IR 与诊断由 ACP 服务端提供。
- 编辑文档 = 纯 SMILES/MOL 文本。`research-canvas` 取该文本后提交
  `POST /structures/parse` → `POST /api/v2/chemistry/import`，IR/诊断/来源全部来自服务端。
- **XYZ 不进入 2D 画布**：XYZ 只有原子坐标，`setDocument(..., "xyz")` 返回
  `E_XYZ_NO_2D` 并显示「二维拓扑未感知」；几何请走唯一 3D Viewer。
- 未就绪/加载失败有独立状态：`loading / ready / unavailable / failed`，根节点
  `data-acp-editor-phase`；失败时显示本地资源不可用的原因（不假装画布可用）。

## 4. Ketcher 集成证据

- 官方 standalone 构建 `onInit: n => globalThis.window.ketcher = n`；
- iframe `src=/js/vendor/ketcher/index.html`，资源为相对路径 `./static/...`，由现有
  `/js` 静态挂载直接服务，无需新路由；
- 全部本地化：脚本/样式/图标/LICENSE 在 `frontend/js/vendor/ketcher/`，无 CDN；
- 版本固定 v3.21.0，来源 release zip sha256 见 vendor README。

## 5. 已知边界

- Ketcher 自有工具栏承担原子/键/环/电荷/立体工具；ACP 外层不做第二套绘图工具，
  避免两套编辑器状态。
- Ketcher 原生工具栏提供缩放。`zoom()` 会报告程序接口是否可用。
- `mount` 后编辑器就绪是异步的；消费者应等待 `whenReady()` 或用 `onChange`。
- 本模块不持久化任何文档；草稿由 `research-canvas` 的本地存储负责。
