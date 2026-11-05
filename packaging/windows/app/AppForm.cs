using System;
using System.Drawing;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace AcpWorkbench
{
    internal sealed class AppForm : Form
    {
        private const string RuntimeInstallUrl = "https://developer.microsoft.com/microsoft-edge/webview2/consumer/";
        private readonly string _profileId;
        private readonly CancellationTokenSource _cancellation = new CancellationTokenSource();
        private readonly Panel _statusPage = new Panel();
        private readonly Panel _card = new Panel();
        private readonly Label _title = new Label();
        private readonly Label _detail = new Label();
        private readonly Label _stage = new Label();
        private readonly TextBox _address = new TextBox();
        private readonly Button _retry = new Button();
        private readonly Button _copy = new Button();
        private readonly Button _diagnosticsButton = new Button();
        private readonly TextBox _diagnostics = new TextBox();
        private readonly LinkLabel _runtimeLink = new LinkLabel();
        private Panel _webHost;
        private Label _notice;
        private WebView2 _webView;
        private Uri _allowedOrigin;
        private string _runtimeVersion;
        private string _lastDiagnostics = string.Empty;
        private bool _operationActive;
        private bool _closed;

        public int ExitCode { get; private set; }

        public AppForm(string profileId)
        {
            _profileId = profileId;
            Text = "Auto-Calc Workbench";
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(1280, 800);
            MinimumSize = new Size(900, 600);
            Font = new Font("Segoe UI", 9F, FontStyle.Regular, GraphicsUnit.Point);
            BuildStatusPage();
            Controls.Add(_statusPage);
            _statusPage.Dock = DockStyle.Fill;
            FormClosing += OnAppClosing;
            Shown += async delegate { await StartAsync(); };
        }

        private void BuildStatusPage()
        {
            _statusPage.BackColor = SystemColors.Control;
            _card.Size = new Size(620, 540);
            _card.BackColor = SystemColors.Window;
            _card.BorderStyle = BorderStyle.FixedSingle;
            _statusPage.Controls.Add(_card);
            _statusPage.Resize += delegate
            {
                _card.Left = Math.Max(12, (_statusPage.ClientSize.Width - _card.Width) / 2);
                _card.Top = Math.Max(12, (_statusPage.ClientSize.Height - _card.Height) / 2);
            };

            TableLayoutPanel layout = new TableLayoutPanel();
            layout.Dock = DockStyle.Fill;
            layout.Padding = new Padding(30, 26, 30, 24);
            layout.ColumnCount = 1;
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F));
            layout.RowCount = 8;
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 28F));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 50F));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 72F));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 28F));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 38F));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 44F));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100F));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 30F));
            _card.Controls.Add(layout);

            Label brand = new Label();
            brand.Text = "AUTO-CALC";
            brand.Dock = DockStyle.Fill;
            brand.Font = new Font("Segoe UI", 9F, FontStyle.Bold);
            brand.ForeColor = Color.Teal;
            layout.Controls.Add(brand, 0, 0);

            _title.Dock = DockStyle.Fill;
            _title.Font = new Font("Segoe UI", 18F, FontStyle.Bold);
            _title.Text = "正在检查 ACP 服务";
            layout.Controls.Add(_title, 0, 1);

            _detail.Dock = DockStyle.Fill;
            _detail.Text = "正在检查 launcher 与 WebView2 Runtime。";
            layout.Controls.Add(_detail, 0, 2);

            _stage.Dock = DockStyle.Fill;
            _stage.ForeColor = SystemColors.GrayText;
            _stage.Text = "当前阶段：检查";
            layout.Controls.Add(_stage, 0, 3);

            _address.Dock = DockStyle.Fill;
            _address.ReadOnly = true;
            _address.BorderStyle = BorderStyle.FixedSingle;
            _address.Visible = false;
            layout.Controls.Add(_address, 0, 4);

            FlowLayoutPanel actions = new FlowLayoutPanel();
            actions.Dock = DockStyle.Fill;
            actions.WrapContents = false;
            _retry.Text = "重新检查并重试";
            _retry.AutoSize = true;
            _retry.Click += async delegate { await StartAsync(); };
            _copy.Text = "复制地址";
            _copy.AutoSize = true;
            _copy.Enabled = false;
            _copy.Click += delegate
            {
                if (!string.IsNullOrEmpty(_address.Text)) Clipboard.SetText(_address.Text);
            };
            _diagnosticsButton.Text = "诊断";
            _diagnosticsButton.AutoSize = true;
            _diagnosticsButton.Click += delegate
            {
                _diagnostics.Visible = !_diagnostics.Visible;
                _diagnosticsButton.Text = _diagnostics.Visible ? "收起诊断" : "诊断";
            };
            actions.Controls.Add(_retry);
            actions.Controls.Add(_copy);
            actions.Controls.Add(_diagnosticsButton);
            layout.Controls.Add(actions, 0, 5);

            _diagnostics.Dock = DockStyle.Fill;
            _diagnostics.Multiline = true;
            _diagnostics.ReadOnly = true;
            _diagnostics.ScrollBars = ScrollBars.Vertical;
            _diagnostics.Visible = false;
            layout.Controls.Add(_diagnostics, 0, 6);

            _runtimeLink.Text = "WebView2 Runtime 官方安装说明";
            _runtimeLink.Dock = DockStyle.Fill;
            _runtimeLink.Visible = false;
            _runtimeLink.LinkClicked += delegate
            {
                /* Only this explicit documentation link may use the system
                 * browser. The Workbench itself never leaves the APP. */
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(RuntimeInstallUrl) { UseShellExecute = true });
            };
            layout.Controls.Add(_runtimeLink, 0, 7);
        }

        private async Task StartAsync()
        {
            if (_operationActive || _closed) return;
            _operationActive = true;
            _retry.Enabled = false;
            try
            {
                ShowStage("checking", "正在检查 ACP 服务", "正在检查 launcher 与 WebView2 Runtime。", "检查");
                string launcher = LauncherClient.ResolveLauncherPath();
                if (!File.Exists(launcher))
                    throw new AppError("LAUNCHER_NOT_FOUND", "未找到 AcpLauncher.exe。请将 AcpLauncher.exe 放在 APP 旁，或设置 ACP_LAUNCHER 环境变量。", false);

                _runtimeVersion = ProbeRuntime();
                TestHooks.Write("runtime", null, null, _runtimeVersion, null);
                ShowStage("waiting", "正在等待 ACP 服务就绪", "正在检查、复用或启动服务；没有假百分比，也不会自动安装依赖。", "等待");
                LauncherOutcome outcome = await LauncherClient.RunEnsureAsync(launcher, _profileId, _cancellation.Token);
                if (!outcome.Success)
                {
                    ShowLauncherFailure(outcome);
                    return;
                }

                _allowedOrigin = LoopbackNavigation.ParseWorkbench(outcome.Result.WorkbenchUrl);
                ShowStage(
                    "service_ready",
                    "服务已就绪，正在加载工作台",
                    "服务状态与计算授权分开；权限由 Workbench 自身的授权界面表达。",
                    outcome.Result.BackendAction == "reused" ? "复用" : "启动");
                _address.Text = outcome.Result.Address;
                _address.Visible = !string.IsNullOrEmpty(_address.Text);
                _copy.Enabled = _address.Visible;
                try { await OpenWorkbenchAsync(); }
                catch (AppError) { throw; }
                catch (Exception error)
                {
                    throw new AppError("WEBVIEW2_INIT_FAILED", error.Message, true, error);
                }
            }
            catch (AppError error)
            {
                ShowError(error, string.Empty, null);
            }
            catch (WebView2RuntimeNotFoundException error)
            {
                ShowError(new AppError("WEBVIEW2_RUNTIME_NOT_FOUND", error.Message, false), string.Empty, null);
            }
            catch (Exception error)
            {
                ShowError(new AppError("APP_START_FAILED", error.Message, true, error), string.Empty, null);
            }
            finally
            {
                _operationActive = false;
                if (!_closed) _retry.Enabled = true;
            }
        }

        private string ProbeRuntime()
        {
            try
            {
                string version = CoreWebView2Environment.GetAvailableBrowserVersionString();
                if (string.IsNullOrWhiteSpace(version))
                    throw new AppError("WEBVIEW2_RUNTIME_NOT_FOUND", "未检测到 WebView2 Runtime。请使用下方官方安装说明；APP 不会自动安装依赖。", false);
                return version;
            }
            catch (WebView2RuntimeNotFoundException error)
            {
                throw new AppError("WEBVIEW2_RUNTIME_NOT_FOUND", "未检测到 WebView2 Runtime。请使用下方官方安装说明；APP 不会自动安装依赖。 " + error.Message, false, error);
            }
            catch (DllNotFoundException error)
            {
                throw new AppError("WEBVIEW2_LOADER_UNAVAILABLE", "WebView2Loader.dll 不可用，请核对 APP 的 runtimes/win-x64/native 布局。", false, error);
            }
        }

        private async Task OpenWorkbenchAsync()
        {
            DisposeWebView();
            _webHost = new Panel();
            _webHost.Dock = DockStyle.Fill;
            Panel noticeBar = new Panel();
            noticeBar.Dock = DockStyle.Top;
            noticeBar.Height = 38;
            noticeBar.Padding = new Padding(12, 8, 12, 4);
            noticeBar.BackColor = Color.Cornsilk;
            noticeBar.Visible = false;
            _notice = new Label();
            _notice.Dock = DockStyle.Fill;
            _notice.Text = string.Empty;
            noticeBar.Controls.Add(_notice);
            _webHost.Controls.Add(noticeBar);
            _webView = new WebView2();
            _webView.Dock = DockStyle.Fill;
            _webHost.Controls.Add(_webView);
            _webView.BringToFront();
            Controls.Add(_webHost);
            _statusPage.BringToFront();

            string localAppData = Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if (string.IsNullOrWhiteSpace(localAppData))
                localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string udf = Path.Combine(
                localAppData,
                "ACP", "app", "WebView2", _profileId);
            Directory.CreateDirectory(udf);
            TestHooks.Write("webview_environment_start", null, null, _runtimeVersion, null);
            CoreWebView2Environment environment = await CoreWebView2Environment.CreateAsync(null, udf, null);
            TestHooks.Write("webview_environment_ready", null, null, _runtimeVersion, null);
            TestHooks.Write("webview_ensure_start", null, null, _runtimeVersion, null);
            _webView.CreateControl();
            IntPtr webViewHandle = _webView.Handle;
            if (webViewHandle == IntPtr.Zero)
                throw new AppError("WEBVIEW2_INIT_FAILED", "WebView2 WinForms handle could not be created.", true);
            await _webView.EnsureCoreWebView2Async(environment);
            TestHooks.Write("webview_ensure_ready", null, null, _runtimeVersion, null);
            CoreWebView2Settings settings = _webView.CoreWebView2.Settings;
            settings.AreHostObjectsAllowed = false;
            settings.IsWebMessageEnabled = false;
            settings.AreDevToolsEnabled = false;
            settings.IsScriptEnabled = true;
            _webView.CoreWebView2.NavigationStarting += OnNavigationStarting;
            _webView.CoreWebView2.NavigationCompleted += OnNavigationCompleted;
            _webView.CoreWebView2.NewWindowRequested += OnNewWindowRequested;
            _webView.Source = _allowedOrigin;
        }

        private void OnNavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs args)
        {
            if (LoopbackNavigation.IsAllowed(_allowedOrigin, args.Uri))
            {
                if (_notice != null && _notice.Parent != null) _notice.Parent.Visible = false;
                return;
            }
            args.Cancel = true;
            ShowBlocked(args.Uri);
        }

        private void OnNewWindowRequested(object sender, CoreWebView2NewWindowRequestedEventArgs args)
        {
            args.Handled = true;
            ShowBlocked(args.Uri);
        }

        private void ShowBlocked(string uri)
        {
            if (_notice != null && _notice.Parent != null)
            {
                _notice.Text = "已阻止外部导航：" + uri;
                _notice.Parent.Visible = true;
                _notice.Parent.BringToFront();
            }
            TestHooks.Write("navigation_blocked", CurrentSource(), uri, _runtimeVersion, null);
            if (TestHooks.CloseAfterBlocked() && !_closed) BeginInvoke(new Action(Close));
        }

        private void OnNavigationCompleted(object sender, CoreWebView2NavigationCompletedEventArgs args)
        {
            if (!args.IsSuccess)
            {
                ShowError(
                    new AppError("WEBVIEW_NAVIGATION_FAILED", "Workbench 导航未完成：" + args.WebErrorStatus, true),
                    string.Empty,
                    null);
                return;
            }
            _statusPage.Visible = false;
            _webHost.Visible = true;
            _webHost.BringToFront();
            ExitCode = 0;
            string source = CurrentSource();
            TestHooks.Write("ready", source, null, _runtimeVersion, null);
            if (TestHooks.CloseAfterReady() && !_closed)
            {
                BeginInvoke(new Action(Close));
                return;
            }
            string target = TestHooks.NavigationTarget();
            if (!string.IsNullOrWhiteSpace(target) && !_closed)
                BeginInvoke(new Action(delegate { _webView.CoreWebView2.Navigate(target); }));
        }

        private string CurrentSource()
        {
            if (_webView == null || _webView.Source == null) return string.Empty;
            return _webView.Source.AbsoluteUri;
        }

        private void ShowLauncherFailure(LauncherOutcome outcome)
        {
            string address = outcome.Result == null ? string.Empty : outcome.Result.Address;
            ShowError(outcome.Error, outcome.Diagnostics, address);
        }

        private void ShowStage(string state, string title, string detail, string stage)
        {
            if (_closed) return;
            _statusPage.Visible = true;
            _statusPage.BringToFront();
            _title.Text = title;
            _detail.Text = detail;
            _stage.Text = "当前阶段：" + stage;
            _runtimeLink.Visible = false;
            TestHooks.Write(state, CurrentSource(), null, _runtimeVersion, null);
        }

        private void ShowError(AppError error, string diagnostics, string address)
        {
            if (_closed || error.Code == "OPERATION_CANCELLED") return;
            ExitCode = 1;
            _statusPage.Visible = true;
            _statusPage.BringToFront();
            _title.Text = "ACP 工作台尚未就绪";
            _detail.Text = error.Message;
            _stage.Text = "失败：" + error.Code;
            _address.Text = address ?? string.Empty;
            _address.Visible = _address.Text.Length > 0;
            _copy.Enabled = _address.Visible;
            _lastDiagnostics = "code=" + error.Code + Environment.NewLine + diagnostics;
            _diagnostics.Text = _lastDiagnostics;
            _runtimeLink.Visible = error.Code == "WEBVIEW2_RUNTIME_NOT_FOUND";
            TestHooks.Write("failed", CurrentSource(), null, _runtimeVersion, error);
        }

        private void OnAppClosing(object sender, FormClosingEventArgs args)
        {
            if (_closed) return;
            _closed = true;
            _cancellation.Cancel();
            DisposeWebView();
            /* No launcher stop/restart and no backend process is signalled here. */
        }

        private void DisposeWebView()
        {
            if (_webView != null)
            {
                try { _webView.Dispose(); } catch (Exception) { }
                _webView = null;
            }
            if (_webHost != null)
            {
                try { _webHost.Dispose(); } catch (Exception) { }
                _webHost = null;
                _notice = null;
            }
        }
    }
}
