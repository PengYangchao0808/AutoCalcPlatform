using System;
using System.Drawing;
using System.Threading;
using System.Windows.Forms;

namespace AcpLauncher
{
    /// <summary>
    /// Minimal transient status window.  It has no tray icon, no fake progress,
    /// and no stop/restart controls.  Closing it never stops the supervised
    /// backend; the backend and its hidden supervisor continue independently.
    /// </summary>
    internal static class LauncherUi
    {
        public static LauncherResult Run(string home, string profileId, bool requestBrowser)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            MainForm form = new MainForm(home, profileId, requestBrowser);
            form.Begin();
            Application.Run(form);
            return form.Result;
        }

        private sealed class MainForm : Form
        {
            private readonly LauncherEngine _engine;
            private readonly string _profileId;
            private readonly bool _requestBrowser;
            private readonly Label _stage;
            private readonly TextBox _detail;
            private readonly Button _retry;
            private readonly Button _copy;
            private readonly Button _details;
            private bool _running;
            private string _workbenchUrl;

            public LauncherResult Result;

            public MainForm(string home, string profileId, bool requestBrowser)
            {
                _engine = new LauncherEngine(home);
                _profileId = profileId;
                _requestBrowser = requestBrowser;
                Text = "ACP Workbench";
                ClientSize = new Size(560, 240);
                StartPosition = FormStartPosition.CenterScreen;
                FormBorderStyle = FormBorderStyle.FixedDialog;
                MaximizeBox = false;
                MinimizeBox = false;

                _stage = new Label();
                _stage.AutoSize = false;
                _stage.Location = new Point(18, 18);
                _stage.Size = new Size(520, 26);
                _stage.Font = new Font(Font.FontFamily, 10f, FontStyle.Regular);
                _stage.Text = "正在准备…";
                Controls.Add(_stage);

                _detail = new TextBox();
                _detail.Multiline = true;
                _detail.ReadOnly = true;
                _detail.ScrollBars = ScrollBars.Vertical;
                _detail.Location = new Point(18, 52);
                _detail.Size = new Size(520, 118);
                _detail.Visible = false;
                Controls.Add(_detail);

                _retry = new Button();
                _retry.Text = "重试";
                _retry.Location = new Point(18, 196);
                _retry.Size = new Size(88, 28);
                _retry.Enabled = false;
                _retry.Click += delegate { StartWork(); };
                Controls.Add(_retry);

                _copy = new Button();
                _copy.Text = "复制地址";
                _copy.Location = new Point(116, 196);
                _copy.Size = new Size(100, 28);
                _copy.Enabled = false;
                _copy.Click += delegate
                {
                    if (!string.IsNullOrEmpty(_workbenchUrl))
                    {
                        try
                        {
                            Clipboard.SetText(_workbenchUrl);
                        }
                        catch (Exception)
                        {
                        }
                    }
                };
                Controls.Add(_copy);

                _details = new Button();
                _details.Text = "诊断";
                _details.Location = new Point(226, 196);
                _details.Size = new Size(88, 28);
                _details.Click += delegate
                {
                    _detail.Visible = !_detail.Visible;
                    _details.Text = _detail.Visible ? "收起诊断" : "诊断";
                    if (_detail.Visible)
                    {
                        ClientSize = new Size(560, 340);
                    }
                    else
                    {
                        ClientSize = new Size(560, 240);
                    }
                };
                Controls.Add(_details);
            }

            public void Begin()
            {
                StartWork();
            }

            private void StartWork()
            {
                if (_running)
                {
                    return;
                }
                _running = true;
                _retry.Enabled = false;
                _detail.Text = string.Empty;
                _stage.Text = "正在准备…";
                Thread thread = new Thread(new ThreadStart(Work));
                thread.IsBackground = true;
                thread.Start();
            }

            private void Work()
            {
                LauncherResult result;
                try
                {
                    result = _engine.Ensure(_profileId, _requestBrowser, SetStage);
                }
                catch (Exception ex)
                {
                    result = new LauncherResult();
                    result.Ok = false;
                    result.Backend.State = "not_ready";
                    result.Browser.State = "skipped";
                    result.Browser.Reason = "not_ready";
                    result.Error = new LauncherError
                    {
                        Code = ErrorCodes.StartFailed,
                        Message = ex.Message,
                        Retryable = true,
                        LogPath = LauncherPaths.LogPath(LauncherPaths.Home()),
                    };
                }
                Result = result;
                Finish(result);
            }

            private void SetStage(string text)
            {
                if (IsDisposed)
                {
                    return;
                }
                try
                {
                    if (InvokeRequired)
                    {
                        BeginInvoke(new Action<string>(SetStage), text);
                    }
                    else
                    {
                        _stage.Text = text;
                    }
                }
                catch (Exception)
                {
                }
            }

            private void Finish(LauncherResult result)
            {
                if (IsDisposed)
                {
                    return;
                }
                try
                {
                    if (InvokeRequired)
                    {
                        BeginInvoke(new Action<LauncherResult>(Finish), result);
                        return;
                    }
                    _running = false;
                    if (result.Ok)
                    {
                        _workbenchUrl = result.Backend.WorkbenchUrl;
                        _stage.Text = "就绪，正在打开 Workbench…";
                        _copy.Enabled = true;
                        _detail.Text = "地址: " + _workbenchUrl +
                                       Environment.NewLine +
                                       "版本: " + result.Backend.Version +
                                       Environment.NewLine +
                                       "动作: " + result.Backend.Action;
                        Close();
                        return;
                    }

                    _stage.Text = "启动失败: " + result.Error.Code;
                    _detail.Text = result.Error.Message;
                    if (!string.IsNullOrEmpty(result.Error.LogPath))
                    {
                        _detail.Text += Environment.NewLine + "日志: " + result.Error.LogPath;
                    }
                    _detail.Visible = true;
                    _details.Text = "收起诊断";
                    ClientSize = new Size(560, 340);
                    _retry.Enabled = result.Error.Retryable;
                }
                catch (Exception)
                {
                }
            }
        }
    }
}
