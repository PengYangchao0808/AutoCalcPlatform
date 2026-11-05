# Windows AcpLauncher.exe（.NET Framework 可验证首版）

`AcpLauncher.exe` 是 Workbench 的 Windows 启动器：它只负责检查/复用/启动**唯一**的
`acp run serve` 后端，然后打开默认浏览器。它不新增 Python console script，不执行任何
科学任务，不复制科学配置，也不管理 ACP 的 run-root 所有权锁。

本目录是**首版可验证实现**：使用系统自带的 .NET Framework 4.x `csc.exe` 和 WinForms，
无 NuGet、无 dotnet SDK 依赖。未来迁移 .NET LTS 时保留同一 CLI/JSON/profile 契约，再评估
WebView2 状态窗口；当前实现不依赖 WebView2。

## 构建

```powershell
python packaging/windows/build.py --out C:\temp\acp-launcher-build
```

- 版本只从 `src/cccp/version.py` 读取，不在启动器中复制版本常量。
- `--out` 必须是空目录；构建生成 `AcpLauncher.exe` 和
  `AcpLauncher.manifest.json`（`schema=acp.windows.manifest.v1`，含源文件与 EXE 的
  SHA-256/size facts）。
- 生成物不提交；正常发布流程仍由现有四发行构建拥有，本目录不修改
  `scripts/build_release.py`。

测试构建可显式加条件编译符号（仅测试使用）：

```powershell
python packaging/windows/build.py --out C:\temp\acp-launcher-test --define ACP_LAUNCHER_TEST_HOOKS
```

## CLI

```text
AcpLauncher.exe [--no-browser] [--json]
AcpLauncher.exe ensure --profile default [--no-browser] [--json]
AcpLauncher.exe status --profile default [--json]
AcpLauncher.exe supervise --profile default   # 内部隐藏，仅日志监督
```

- 无子命令：ensure + 轻量状态窗口；ready 后请求默认浏览器打开 Workbench。
- `--json`：隐式无窗口，stdout 只有一个 `acp.launcher.result.v1` JSON，诊断写 stderr。
- 没有 stop/restart、任意 exec、任意端口或 runroot 覆盖参数。
- `status` 不启动服务；不可达时返回结构化错误。
- 窗口关闭、DSH 退出或启动器退出都**不会**停止后端。启动器退出后 supervisor 与后端继续。

## Profile

唯一路径：`%LOCALAPPDATA%\ACP\launcher\profiles\<validated-id>.json`。测试/隔离运行可用
`ACP_LAUNCHER_HOME` 重定向 launcher 根目录。

```json
{
  "schema": "acp.launcher.profile.v1",
  "mode": "managed-local",
  "controller": "http://127.0.0.1:8765",
  "acpExecutable": "C:\\venv\\Scripts\\acp.exe",
  "workingDirectory": "C:\\work",
  "runRoot": "D:\\ACP\\runs"
}
```

- `mode=managed-local`：绝对路径、loopback `http` controller；由 launcher 启动/复用后端。
- `mode=external`：可远程 HTTP(S)，仅探测，**绝不 spawn**。
- runRoot 的科学配置由 ACP 管理，launcher 不复制。

## ensure 语义

1. 读 profile；校验 id/schema/mode/路径/controller。
2. 扫描同一 launcher home 的实例记录：同 runRoot 不同端口 → `PORT_CONFLICT`；同端口不同
   runRoot → `INSTANCE_MISMATCH`。不 kill、不换端口。
3. 获取当前用户 + profile + 规范化 runRoot/controller 命名的跨进程 Mutex；只做启动互斥，
   不触碰 ACP 的 `.manager.lock`。
4. 锁内重新 probe；必要时启动隐藏的**同 EXE** `supervise` 进程。
5. 有界 readiness；拿到 ready 后释放锁并返回。锁竞争中的后来者复用服务但抑制自动浏览器，
   避免同批重复弹窗；之后非竞争双击仍会打开浏览器。

Probe 不只看 HTTP 200：

- `/api/health` 必须 `status=ok`；
- `/api/status` 必须 `service="ACP Workbench"`、版本非空、host/port 匹配；
- managed-local 的 `run_root` 必须与 profile 规范化一致；
- `/` 必须 2xx/3xx；
- 401/403、identity mismatch、旧服务缺字段、非 ACP 端口或不确定超时都不 spawn。

`acp run serve` 的 argv 固定为：

```text
run serve --host <loopback> --port <port> --run-root <runRoot> --no-browser
```

使用绝对 `acpExecutable`、固定 `workingDirectory`、无 shell、Windows 正确引号。
URL 不含凭据，日志也不写凭据。

## 日志与生命周期

- `%LOCALAPPDATA%\ACP\launcher\logs\controller.log`（固定文件，2 MiB 轮转到 `.1`）。
- supervisor 启动后端并同步其 stdout/stderr 到日志，等待后端退出。
- launcher 通过 supervisor 退出状态 + HTTP probe 识别早退；readiness 超时只报告，不假定
  进程已停止。测试会实际证明 launcher 退出后 backend 仍存活，并用 fake fixture 写入的 PID
  精确清理。
- 不自动安装任何依赖。

## JSON 结果

`schema=acp.launcher.result.v1`：

```json
{
  "schema": "acp.launcher.result.v1",
  "ok": true,
  "backend": {"state": "ready", "action": "started", "url": "http://127.0.0.1:8765", "workbenchUrl": "http://127.0.0.1:8765/", "version": "0.3.0"},
  "browser": {"state": "skipped", "reason": "no_browser"},
  "warnings": []
}
```

- ready 但浏览器打开失败：`ok=true`，`browser.state=failed`。
- 非零退出表示未 ready。
- 稳定错误码：`INVALID_PROFILE`、`PROFILE_NOT_FOUND`、`LOCK_TIMEOUT`、`PORT_CONFLICT`、
  `INSTANCE_MISMATCH`、`INCOMPATIBLE_SERVICE`、`START_FAILED`、`PROCESS_EXITED`、
  `READY_TIMEOUT`、`CONTROLLER_UNREACHABLE`。

## UI

WinForms 轻量临时窗口：检查/复用/启动/等待/失败文案；失败保留窗口，支持重试、复制地址、
折叠诊断。没有托盘、假百分比或 stop/restart。launcher 不全局推断 `readOnly`。

## 测试与验收

```powershell
$env:PYTHONPATH = "src"
python -m pytest tests/test_acp2_windows_launcher.py -q
python scripts/acceptance/windows_launcher_probe.py
```

测试会真实编译生产 EXE，并用 `tests/fixtures/acp2/windows_launcher/FakeAcp.cs`
编译 fake ACP exe；fake 只解析固定的 serve argv、提供 health/status/根页面并写自己的 PID。
覆盖冷启动、热复用、并发 single-flight、launcher 退出后存活、错误服务、runRoot 不匹配、
配置缺失/非法、早退、含空格/中文路径、external 零 spawn、端口/实例冲突、readiness 超时。
不启动真实 ACP 生产服务，不运行真实 QC。

`windows_launcher_probe.py` 输出 PASS/FAIL/NOT_VERIFIED 三态；非 Windows 或缺少
`csc.exe` 时必须是 `NOT_VERIFIED`，不能当 PASS。

## 原生 APP：AcpWorkbench.exe

`packaging/windows/app/` 是独立的 net462 / C# 5 WinForms + WebView2 壳。它复用上述
launcher 与 Workbench，不复制业务表单，也不改变 launcher 的 CLI、profile 或后端生命周期。
启动器路径优先取 `ACP_LAUNCHER`，否则取 APP 旁的 `AcpLauncher.exe`；APP 自己只接受
`--profile <validated-id>`（默认 `default`）。

先显式下载官方 `Microsoft.Web.WebView2 1.0.4314.35` nupkg，再把本地路径传给构建器。
构建器不会隐式联网，并固定校验：

```text
URL    https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/1.0.4314.35
SHA256 90778deb1b77e36292828b4b5833c9255c27533f40e0ddd55891ae718944edc4
```

```powershell
python packaging/windows/build_app.py --out C:\temp\acp-app-build `
  --webview2-package C:\temp\Microsoft.Web.WebView2.1.0.4314.35.nupkg
```

`--out` 必须为空。构建先调用现有 `build.py` 生成 launcher，再用 Framework64 `csc.exe`
以 `/platform:x64 /target:winexe` 编译 APP，并生成 `AcpWorkbench.manifest.json`
（`schema=acp.windows.app.manifest.v1`）。manifest 记录 WebView2 SDK 版本、包 hash、
编译目标以及每个 payload 文件的 SHA-256/size。nupkg、DLL、EXE 均不提交源码树。
运行布局必须保留：

```text
AcpLauncher.exe
AcpWorkbench.exe
Microsoft.Web.WebView2.Core.dll
Microsoft.Web.WebView2.WinForms.dll
runtimes/win-x64/native/WebView2Loader.dll
```

APP 启动只显示检查/启动或复用/等待/失败，ready 后让 Workbench 占据主窗口。失败支持
重试、复制地址和折叠诊断；没有托盘、stop/restart、假百分比或自动依赖安装。缺 WebView2
Runtime 时只显示官方安装说明链接。UDF 固定为
`%LOCALAPPDATA%\ACP\app\WebView2\<profile>`。不注入 host object/token，不启用 Web
Message/DevTools，不用 file/custom scheme。顶层导航仅允许 `about:blank` 和 launcher
返回的精确 loopback origin；其它导航取消并显示“已阻止”。关闭 APP 只释放 WebView2，
不停止 backend；若 launcher 尚在运行，仅取消 APP 自己启动的 launcher 子进程。

测试构建必须显式使用 `--test-hooks`，生产构建不包含状态文件或导航 hook：

```powershell
$env:PYTHONPATH = "src"
$env:ACP_WEBVIEW2_PACKAGE = "C:\temp\Microsoft.Web.WebView2.1.0.4314.35.nupkg"
python -m pytest tests/test_acp2_windows_app.py -q -p no:cacheprovider
python scripts/acceptance/windows_app_probe.py --run-tests
```

测试仅使用 FakeAcp，隔离 UDF，验证真实 WebView2 Source、APP 关闭后 backend 存活和
外域导航取消；不启动真实 ACP/QC。非 Windows、缺 csc/package/runtime 或进程沙箱阻止
WebView2 时按 FAIL/NOT_VERIFIED 如实报告，不把未运行的真实导航写成 PASS。
