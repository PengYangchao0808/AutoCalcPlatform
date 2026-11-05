# Windows AcpLauncher、桌面 APP 与 DSH 左栏：用户操作与故障排查

**日期**：2026-11-05
**性质**：操作指南 / 故障排查（描述已落地实现；未实现项与未验证项在各节显式标注，不把规划写成已交付）
**上位**：[packaging/windows/README.md](../../../packaging/windows/README.md)（启动器 CLI/profile/日志/错误码契约正文）、[DSH 插件 README](../../../frontend/dsh-plugin/README.md) §9（宿主半路由与左栏状态页契约）

本文面向**使用者与运维**：怎样在一台 Windows 机器上把 `AcpLauncher.exe`、ACP 后端与
DSH 左栏接起来，以及每个失败态该看哪里。内部实现（C# 源码结构、probe 细节、FakeAcp
fixture）不在本文，见上面的上位契约。

---

## 1. 这是什么，不是什么

`AcpLauncher.exe` 是 Workbench 的 Windows 启动器：检查是否已有符合 profile 的
`acp run serve` 后端，没有就启动它，然后打开默认浏览器。DSH 插件用同一条启动器链路，
把入口收在左栏 `ACP` 状态页里；`AcpWorkbench.exe` 则复用同一 ensure/JSON 契约，在
WinForms + WebView2 主窗口中直接加载相同的 HTTP Workbench，不另开系统浏览器。

| 是 | 不是 |
|---|---|
| Windows 桌面外层启动器（.NET Framework 4.x + WinForms，本机 `csc.exe` 构建） | 第五个发行角色；四发行仍是 `cccp` / `acp-worker` / `acp-web` + 根 `acp` |
| 只做「检查 / 复用 / 启动 / 等待 / 打开浏览器」 | 新的科学执行入口，或第二个 `acp` CLI / console script |
| 后端进程的启动者与观察者（日志同步到 `controller.log`） | 后端生命周期的所有者：启动器退出、DSH 退出都不停止后端 |
| 读 profile 决定启动哪个 `acp.exe`、用哪个 runRoot | 科学配置的写入者：runRoot 的配置仍由 ACP 自己管理，启动器不复制 |

首版**没有** stop/restart、托盘图标、任意 exec、任意端口/runroot 覆盖参数，也不自动
安装依赖、不自动换端口、不 kill 它没有启动的进程。

## 2. 进程与身份

```text
双击 AcpLauncher.exe ─┬─（必要时）supervise（同一个 EXE 的隐藏子命令）
                      │        └─ acp run serve --host <loopback> --port <port>
                      │                                  --run-root <runRoot> --no-browser
                      └─ 默认浏览器 → <workbenchUrl>

DSH ── POST <apiPrefix>/launcher ──> 宿主半 → ACP_LAUNCHER（EXE 绝对路径）
                                          └─ AcpLauncher.exe ensure --profile default --no-browser --json
DSH ── GET  <apiPrefix>/launcher ──> 宿主半 → AcpLauncher.exe status --profile default --json

AcpWorkbench.exe ──> AcpLauncher.exe ensure --profile default --no-browser --json
                   └─ ready → WebView2 → <workbenchUrl>（仅精确 loopback origin）
```

- 后端 argv 固定：`run serve --host <loopback> --port <port> --run-root <runRoot> --no-browser`。
  绝对 `acpExecutable`、固定 `workingDirectory`、无 shell。
- 启动器用「当前用户 + 规范化 runRoot/controller」命名的跨进程 Mutex 做**启动互斥**，profile ID
  不再作为隔离键；不同 profile 指向同一目标也共享启动锁与目标实例记录。超时或调用方退出后的
  重试先等待/探测仍存活的 supervisor，不重复 spawn。启动器不触碰 ACP 自己的 `.manager.lock`。
  锁竞争中的后来者复用服务但抑制自动浏览器，避免同批重复弹窗。
- 唯一 profile 路径：`%LOCALAPPDATA%\ACP\launcher\profiles\<id>.json`。测试/隔离运行可用
  `ACP_LAUNCHER_HOME` 重定向 launcher 根目录。
- 日志：`%LOCALAPPDATA%\ACP\launcher\logs\controller.log`（固定文件，2 MiB 轮转到 `.1`）。
  日志与 URL 都不写凭据。

## 3. 从零接起来（一次设置）

示例中的路径一律是**占位符**；本文不声称任何一台机器已经按此配置。

### 3.1 构建 EXE

需要 .NET Framework 4.x 的 `csc.exe`（系统自带；无 NuGet、无 dotnet SDK）。

```powershell
python packaging/windows/build.py --out <空目录>
```

产出 `AcpLauncher.exe`（版本取自 `src/cccp/version.py`）与
`AcpLauncher.manifest.json`（schema `acp.windows.manifest.v1`）。`--out` 必须是空目录；
生成物不提交。

桌面 APP 用另一个空目录构建，并显式提供已下载、固定哈希校验的 WebView2 SDK 包：

```powershell
python packaging/windows/build_app.py --out <另一个空目录> --webview2-package <Microsoft.Web.WebView2.1.0.4314.35.nupkg>
```

该命令同时产出 `AcpWorkbench.exe`、`AcpLauncher.exe`、两个 WebView2 托管 DLL、x64
`WebView2Loader.dll` 与 `AcpWorkbench.manifest.json`；构建本身不联网、不安装 Runtime。
SDK 包下载地址、固定 SHA-256 和目录布局见[上位构建说明](../../../packaging/windows/README.md)。

### 3.2 放稳定位置并创建 profile

把 `AcpLauncher.exe` 放到长期位置，例如 `<启动器目录>\AcpLauncher.exe`。然后写
`%LOCALAPPDATA%\ACP\launcher\profiles\default.json`：

```json
{
  "schema": "acp.launcher.profile.v1",
  "mode": "managed-local",
  "controller": "http://127.0.0.1:8765",
  "acpExecutable": "<venv>\\Scripts\\acp.exe",
  "workingDirectory": "<工作目录>",
  "runRoot": "<runRoot 绝对路径>"
}
```

- 文件名中的 `<id>` 必须与插件配置 `launcherProfile`（缺省 `default`）一致。
- `mode=managed-local`：要求绝对路径 + loopback `http` controller；由启动器启动/复用后端。
- `mode=external`：允许远程 HTTP(S)，只探测，**绝不 spawn**。
- `runRoot` 用原生文件系统上的绝对路径，不要放 `/tmp` 或相对目录；它的科学配置由 ACP 管理。

### 3.3 让宿主进程知道 EXE 在哪

插件配置里**只配环境变量名**（缺省 `launcherEnv: ACP_LAUNCHER`），不配路径：

```yaml
launcherEnv: ACP_LAUNCHER
launcherProfile: default
launcherTimeoutMs: 45000
```

在**承载 DSH 的进程环境**（用户环境变量即可）里设置

```text
ACP_LAUNCHER = <启动器目录>\AcpLauncher.exe
```

- 为什么不能直接写进 `cordis.patch.yml`：该文件随插件包分发，升级即被覆盖，且不应携带
  某台机器的绝对路径。宿主每次请求时从 `process.env` 按变量名解析，值不回显给浏览器。
- 设置后必须**完整退出并重启 DSH**，或走正式安装 / 升级插件流程，让宿主进程读到新环境。
  只重载页面不够。

### 3.4 安装 / 升级 DSH 插件

Desktop profile 由 DSH 应用独占管理：用应用内插件页安装本地包（`link:`），或会话内
`plugin_manager` 工具 `action:"install_bundle"`。升级需重启（DSH 不支持原地升级）；
卸载不影响已提交的科学任务。

### 3.5 使用

三条等价入口：

- **双击 `AcpLauncher.exe`**：ensure → ready → 默认浏览器打开 Workbench。
- **DSH 左栏 `ACP`**：状态页（正在检查 / 复用 / 启动 / 等待 / 已就绪）→ ready 后同一窗口
  出现工作台，不另开浏览器、不复制会话。
- **启动 `AcpWorkbench.exe`**：使用 `ACP_LAUNCHER` 或 APP 旁的启动器完成 ensure → ready 后在
  WebView2 主窗口加载同一 Workbench。缺少 WebView2 Runtime 时显示官方安装入口，不自动安装。

## 4. 浏览器直连与 DSH 代理：安全边界不同

| 路径 | 谁在连接 | Origin / 写授权由谁决定 |
|---|---|---|
| 双击 EXE 打开的浏览器 | 浏览器直连 Controller（`http://127.0.0.1:<port>/`） | Controller 自己的 Origin 与写授权策略 |
| 桌面 APP | WebView2 直连同一 Controller；仅允许 launcher 返回的精确 loopback origin 和 `about:blank` | Controller 自己的 Origin 与写授权策略；APP 不注入 host object、token 或 Web Message |
| DSH 左栏工作台 | 同源代理 `<apiPrefix>/*` → `<controller>/api/*` | 插件 `readOnly`（默认 `true`）+ Controller 策略 |

要点：

- 启动器**不**解决 Origin 问题，**不**授予写权限。能启动后端 ≠ 能提交写入。
- DSH 启动 POST 只接受 loopback Host、同源 Origin、JSON、自定义防伪头和空 JSON 对象；跨站或
  表单请求在调用 EXE 前拒绝。ready 实例的 scheme/host/有效端口还必须等于插件 `controller`，
  否则报 `controller_mismatch`，避免启动一个工作区却展示另一个工作区。
- 插件默认 `readOnly: true`：写命名空间被只读 facade 剥离；组件参数不能把它降级为可写。
  需要写入时必须由安装方在 `cordis.patch.yml` 里显式 `readOnly: false`，并自行确认 Origin /
  授权前提——这一步与本启动器无关。
- 左栏权限徽标显示「当前入口只读 / 当前入口可写」；权限未确认时按只读处理。
- 两条路径都不代表科学链路已验证：面板加载成功、后端 ready 都不是 RPH/模型/QC 闭环证据。

## 5. 状态与错误码逐条处置

### 5.1 启动器自身的稳定错误码（`acp.launcher.result.v1`）

| 码 | 含义 | 处置 |
|---|---|---|
| `INVALID_PROFILE` | profile 内容非法（schema/mode/路径/controller 不符合） | 对照 §3.2 修字段；`managed-local` 必须绝对路径 + loopback `http` |
| `PROFILE_NOT_FOUND` | `%LOCALAPPDATA%\ACP\launcher\profiles\<id>.json` 不存在 | 建文件；核对文件名 id 与 `launcherProfile` 一致 |
| `LOCK_TIMEOUT` | 另一个启动器实例持锁超时 | 等同批启动完成后再试（`retryable`） |
| `PORT_CONFLICT` | 同一 launcher home 下：同 runRoot、不同端口 | 改 profile 端口使其一致；启动器**不 kill、不换端口** |
| `INSTANCE_MISMATCH` | 同端口、不同 runRoot | 让 profile 的 runRoot 与该端口上的服务一致，或换端口 |
| `INCOMPATIBLE_SERVICE` | 端口上是别的服务（401/403、identity 不符、旧服务缺字段、非 ACP） | 换端口；不要复用该端口 |
| `START_FAILED` | 子进程启动失败 | 查 `acpExecutable` 绝对路径、`workingDirectory`、venv 的 Python 依赖 |
| `PROCESS_EXITED` | 启动后早退 | 看 `controller.log` 尾部：通常是 `acp run serve` 自身报错（配置、端口、权限） |
| `READY_TIMEOUT` | 有界 readiness 超时 | 只报告，**不假定进程已停**；随后 `status` 对账，再查日志（`retryable`） |
| `CONTROLLER_UNREACHABLE` | 探测不到 controller | external 模式检查地址/网络；managed-local 检查服务是否真的在跑 |

判定「ACP 服务」不只看 HTTP 200：`/api/health` 必须 `status=ok`，`/api/status` 必须
`service="ACP Workbench"`、版本非空、host/port 匹配；`managed-local` 还要求 `/api/status`
的 `run_root` 与 profile 规范化一致，`/` 返回 2xx/3xx。

### 5.2 DSH 插件层（宿主半映射后）

| HTTP | `error.code` | 含义与处置 |
|---|---|---|
| 503 | `launcher_unconfigured` | 宿主进程环境没有 `ACP_LAUNCHER`（或为空）。按 §3.3 设置并**重启 DSH**；不配置时不会自动启动后端，但已有工作台仍可打开、靠健康探测等连接恢复 |
| 504 | `launcher_timeout` | 超过 `launcherTimeoutMs`（默认 45 s）。插件只终止自己启动的子进程，**启动器可能已拉起后端**：再点「重新检查并重试」，由 `status`/`ensure` 对账，不要手工 kill 正在跑的计算 |
| 409 | `controller_mismatch` | launcher 的 ready URL 与插件代理 `controller` 不同。统一两处配置；不会挂载错误工作区，也不会停止已启动实例 |
| 403 | `forbidden_host` / `origin_*` / `cross_site_request` | 启动 POST 的 Host/Origin/Fetch Metadata 安全门拒绝；没有调用 EXE。正常用户应从 DSH 同源左栏进入 |
| 415 | `unsupported_media_type` | 自建脚本未使用 `application/json`；普通表单不能触发启动 |
| 400 | `launcher_header_required` / `invalid_body` | 缺 `x-acp-launcher-request: 1`，或请求体不是空/`{}`、超过 1 KiB |
| 502 | `launcher_bad_output` | 启动器 stdout 不是单个 `acp.launcher.result.*` JSON（被别的程序替换、或版本不兼容） |
| 502 | `launcher_output_too_large` | 输出超过 256 KiB，子进程被终止；查启动器是否在刷错误栈 |
| 502 | `launcher_unavailable` | EXE 无法执行（路径错、权限、宿主关闭中）；路径不会回显，按 §3.3 自查 |
| 502 | 启动器原码（如 `PROFILE_NOT_FOUND`） | 见 §5.1 |
| 405 | `method_not_allowed` | 只接受 GET/HEAD/POST；通常是自建脚本用错了方法 |

客户端另有本地失败态：`launcher_unreachable`（连宿主半都失败，`retryable`）、
`launcher_bad_response`（响应不是结构化信封）、`backend_not_ready`（拿到结果但
`backend.state` 不是 ready）、`host_config_unavailable`（注入的宿主配置无效）。
它们都落在同一状态页上，带「诊断」明细。

## 6. 按现象排查

### 6.1 左栏显示「未配置 ACP 启动器」

宿主进程没读到 `ACP_LAUNCHER`。确认变量设置在**承载 DSH 的那个进程环境**里（不是只在
某个终端里 `set`），然后完整重启 DSH。插件不会因此去猜路径或启动后端。

### 6.2 状态页停在「正在等待 ACP 服务就绪」很久后失败

1. 看 HTTP 码：504 = 插件超时；502 + 启动器码 = 启动器判定失败。
2. 查 `controller.log` 尾部与 `.1` 备份。
3. 手动对账（不启动新服务）：`AcpLauncher.exe status --profile default --json`。
4. 若是 `PROCESS_EXITED`：直接用同一 profile 里的 `acpExecutable` 手工跑一次
   `run serve … --no-browser`，看它自身的报错。

### 6.3 端口冲突 / 实例不匹配

启动器**不会**换端口或杀进程。要么改 profile 的端口回到既有服务，要么停掉既有服务后
再用新端口——停服务属于运维操作，先确认没有运行中的任务。

### 6.4 早退（启动后立刻失败）

绝大多数是 `acpExecutable` 或 `workingDirectory` 不对：

- `acpExecutable` 必须是**绝对路径**，且该 venv 装的是带 `acp` 入口的完整发行
  （`acp-web` 角色或根 `acp`，不是 `cccp` / `acp-worker`）。
- `workingDirectory` 必须存在；相对输出目录会基于它解析。
- runRoot 必须是原生文件系统的绝对路径，且当前用户可写。

### 6.5 浏览器没有弹出

`ok=true` 且 `browser.state="failed"` 是**后端已就绪、浏览器打开失败**，不是启动失败。
用状态页的「复制地址」手动打开 `backend.workbenchUrl`。锁竞争中的后来者也会被抑制自动
浏览器（避免重复弹窗），这不是故障。

### 6.6 工作台断线（琥珀横幅）

「连接中断不代表计算已停止。」先确认后端是否仍在：`status --json`，或直接打开
`/api/health`。恢复后工作台会由 `GET <apiPrefix>/health` 探测**原地**清除横幅，保留同一
shell / 同一 host，不 reboot，也不自动重放任何写请求。**不要**因为界面断线就 kill 进程或
重提任务；断线期间的任务状态以 Controller 为权威，恢复后先核对再操作。

### 6.7 按钮是灰的 / 写操作不见了

这是 `readOnly: true`（默认）的预期行为，不是缺陷。写权限由安装方在插件配置里放开，并需
自行满足 Origin / 授权条件；启动器不参与这一判断。

### 6.8 想停止或重启后端

首版没有 stop/restart/托盘。停服务、重启 `acp.service` 属于发布/运维流程，不在本指南
授权范围内；确认没有运行中任务后再由有权限的人执行。

## 7. 验证命令与已验证范围

```powershell
# 启动器：构建 + manifest + 无 spawn status 探针（PASS/FAIL/NOT_VERIFIED 三态）
python scripts/acceptance/windows_launcher_probe.py --run-tests

# 启动器 pytest（真实 csc 构建的 EXE + FakeAcp；不含真实 ACP 生产服务、不含真实 QC）
python -m pytest tests/test_acp2_windows_launcher.py -q

# DSH 插件：确定性资源构建 + node:test（需要 Node ≥ 24；或用 ACP_TEST_NODE 指定）
node frontend/dsh-plugin/scripts/build.mjs --check
node --test "frontend/dsh-plugin/test/*.test.mjs"

# 真实 Chromium + fixture API（不是真实 Controller、不是真实 DSH）
node frontend/dsh-plugin/test/browser-smoke.mjs

# 桌面 APP：真实 WebView2 + FakeAcp；需要固定 WebView2 SDK 包与本机 Runtime
python -m pytest tests/test_acp2_windows_app.py -q
python scripts/acceptance/windows_app_probe.py --webview2-package <Microsoft.Web.WebView2.1.0.4314.35.nupkg>
```

| 范围 | 状态（2026-11-05 文档核对时） |
|---|---|
| 启动器生产构建 + `acp.windows.manifest.v1` + 无 spawn `status --json` | **PASS**（`facts.version=0.3.0`；`status --json` 返回 `PROFILE_NOT_FOUND`、exit 3） |
| `tests/test_acp2_windows_launcher.py` | **27 passed**；含真实 DSH host → EXE → FakeAcp、超时重试、跨 profile 互斥与调用方终止后对账 |
| 插件 `build.mjs --check` / `node --test` | **PASS**：39 个资产一致；**139 passed**，含 Origin/CSRF 与 controller 错配负例 |
| 真实 Chromium + fixture API | **PASS**：挂载、宽度、保留/恢复、原地健康恢复和 launcher 零后台 POST |
| `tests/test_acp2_windows_app.py` + APP 构建/Runtime 探针 | **7 passed / PASS**：真实 WebView2 精确 Source、外域取消、后端存活、payload hash 与 Runtime 检测 |
| 真实 DSH GUI 的 slot / 焦点 / SSE 整链（左栏启动 → 工作台 → 任务可见） | **NOT_VERIFIED**：未安装/重启真实 DSH，无整链证据 |
| 真实计算 / 模型 / QC / LSF | **不涉及**：本指南不提交任何计算，也不重启生产服务 |

fixture 与单测通过不能替代真实 DSH 验收；`NOT_VERIFIED` 不因文档更新变成 PASS。

## 8. 明确的非目标（首版）

- 无 stop/restart/托盘/自动更新；无任意 exec、端口或 runroot 覆盖参数。
- 不自动安装依赖、不自动换端口、不 kill 非自己启动的进程。
- 不做资源计划、不判断计算是否授权、不推断全局 `readOnly`。
- 不修改 `scripts/build_release.py` / BOM，不改变四发行内容，不做新的科学执行入口。
