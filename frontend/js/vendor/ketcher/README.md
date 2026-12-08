# Ketcher (vendored, fixed version) — `frontend/js/vendor/ketcher/`

本地化、固定版本的 [Ketcher](https://github.com/epam/ketcher) 二维结构编辑器独立构建。
`structure-editor` 模块以**同源 iframe** 嵌入它（`/js/vendor/ketcher/index.html`），
页面本身不加载 Ketcher 脚本，也不访问任何 CDN。

## 版本与来源（可复核）

| 项 | 值 |
|---|---|
| 上游 | `https://github.com/epam/ketcher` |
| 版本 | **v3.21.0**（固定） |
| 构建 | 官方 release 资产 `ketcher-standalone-3.21.0.zip` |
| 下载 URL | `https://github.com/epam/ketcher/releases/download/v3.21.0/ketcher-standalone-3.21.0.zip` |
| release zip sha256 | `215f5ac6cd280342df3ba3a4f8347e9b72c40ec5cc1e1e9fc2751de5b3e5c73c`（13,050,414 字节，本机 `Get-FileHash` 实测） |
| 许可证 | Apache-2.0（见同目录 `LICENSE`，取自 `epam/ketcher` 的 `v3.21.0` tag） |
| npm 备选 | `https://registry.npmjs.org/ketcher-standalone/` 只提供 struct-service provider（依赖 `ketcher-core`/`indigo-ketcher`，需要构建器才能得到 UI），因此在无构建器的 ACP 前端里**不能**直接嵌入；官方 standalone zip 才是可 iframe 的完整编辑器。该判断记录在此，便于复核。 |

## 本地文件与 sha256

只保留运行真正需要的文件（官方 zip 中的 `duo/popup/closable` 变体未收录）：

```
index.html                         8d03f711433af96a61ef6ee255f46828d03a621ee3d31398627165d9ece18551
LICENSE                            3d54b234fa88c11d1d96380ff5fe29f3c5d8e1078ef914dfe8185ce4b1fbeac7
static/css/main.dbef78a8.css       729a88c6ddf3c0861cf311a6b87935a983d7889b1614b1462cdb937bc987a611
static/css/622.5b956bf4.chunk.css  6bbd658eabd31c105f7dc0075fdee4d0ee41625e53d09db5a16d30a4af8eeaf9
static/js/main.63a73984.js         76b331c35dd3f013d8701b2e8e540c0fcb42c45aeef96f40bd1d5d0e80423728
static/js/127.79e62b30.chunk.js    23f4f8fae23e725fa3b65899091d6e96a325c07185cbdf4b5fd8ecea14d5331b
static/js/435.72ec44bb.chunk.js    7bb76b7f5bb7c04eaf8c6dac5b8931051cec90e7f60eb7ea9d2bb7cc23589b7d
static/js/622.c629cbfa.chunk.js    abacc1b80f4e32e9d094fb26604cfdbd99084ddfb40b1891888402f7956fd45c
static/js/874.c98c2866.chunk.js    c9c65c11738e9b7ebdb67e482b1f6726bffac8ad01ca06e798d7cc0555b3d052
favicon.ico / favicon-*.png / apple-touch-icon.png / logo.svg / manifest.json / robots.txt / asset-manifest.json
```

`go.mod`/`node_modules` 不存在；这里没有任何可执行的构建步骤，也没有 postinstall 脚本。
全部 17 个文件合计 31,259,494 字节。

## 为什么可以同源 iframe 嵌入（证据）

官方 standalone 构建在初始化时把编辑器实例挂到 iframe 的全局：

```
onInit: n => { globalThis.window.ketcher = n, ... }
```

（在 `static/js/main.63a73984.js` 中检索 `window.ketcher=` 可直接看到该赋值。）
文档化的实例方法包括 `getSmiles()`、`getMolfile()`、`setMolecule()`、
`addFragment()`、`getKet()`、`getRxn()`、`setSettings()`，以及 `editor` 对象。
`structure-editor` 只使用 `getSmiles/getMolfile/setMolecule` 与
`editor.undo/redo/clear/zoom`，并逐个做能力探测：构建没有暴露的接口会把对应按钮
置灰并说明原因（不伪造）。

`index.html` 内的资源路径是 `./static/...` 相对路径，因此 iframe 放在
`/js/vendor/ketcher/` 下即可由现有 `/js` 静态挂载直接服务；不需要新增服务器路由。
`indigo-ketcher` 的 WASM 以 base64 内联在 `874` chunk 中，没有独立 `.wasm` 请求。

## 升级流程（未来）

1. 下载目标版本的官方 `ketcher-standalone-<ver>.zip`（固定 URL，不用 `latest`）；
2. 用 release zip 的 sha256 记录来源；
3. 只替换上表文件，同步更新 `structure-editor/module.js` 的 `KETCHER_VERSION`；
4. 更新本 README 的版本/哈希表；
5. 跑 `node frontend/js/module_tests/run_all.js structure_editor` 与 `research_canvas`；
6. 在浏览器里打开 `/next/` → 绘制，确认 iframe 编辑器可绘制、SMILES/MOL 进出正常。

## 已知边界

- 官方 standalone 编辑器自带完整工具栏；ACP 的外层工具栏只做文档级操作
  （撤销/重做/清空/缩放/文本进出），不重复实现原子/键工具。
- `editor.zoom` 在部分构建中不存在：此时放大/缩小按钮置灰并提示由 Ketcher 自带
  工具栏提供，不伪造缩放。
- 该目录只被 `structure-editor` 引用，是 ACP-NEXT 前端唯一的 2D 编辑实现。
