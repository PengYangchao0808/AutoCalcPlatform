using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

namespace AcpLauncher
{
    internal static class TestHooks
    {
        public static bool Enabled
        {
            get
            {
#if ACP_LAUNCHER_TEST_HOOKS
                return true;
#else
                return false;
#endif
            }
        }

        public static int IntEnvironment(string name, int fallback)
        {
#if ACP_LAUNCHER_TEST_HOOKS
            string value = Environment.GetEnvironmentVariable(name);
            int parsed;
            if (!string.IsNullOrEmpty(value) && int.TryParse(value, out parsed) && parsed > 0)
            {
                return parsed;
            }
#endif
            return fallback;
        }

        public static int LockTimeoutMs
        {
            get { return IntEnvironment("ACP_LAUNCHER_LOCK_TIMEOUT_MS", 30000); }
        }

        public static int ReadyTimeoutMs
        {
            get { return IntEnvironment("ACP_LAUNCHER_READY_TIMEOUT_MS", 45000); }
        }

        public static int PollIntervalMs
        {
            get { return IntEnvironment("ACP_LAUNCHER_POLL_MS", 250); }
        }

        public static bool SuppressUi
        {
            get
            {
#if ACP_LAUNCHER_TEST_HOOKS
                return string.Equals(
                    Environment.GetEnvironmentVariable("ACP_LAUNCHER_TEST_NO_UI"),
                    "1",
                    StringComparison.Ordinal);
#else
                return false;
#endif
            }
        }
    }

    internal static class BrowserLauncher
    {
        public static BrowserResult Open(string url)
        {
            BrowserResult result = new BrowserResult();
#if ACP_LAUNCHER_TEST_HOOKS
            string sink = Environment.GetEnvironmentVariable("ACP_LAUNCHER_TEST_BROWSER_SINK");
            if (!string.IsNullOrEmpty(sink))
            {
                try
                {
                    string directory = Path.GetDirectoryName(sink);
                    if (!string.IsNullOrEmpty(directory))
                    {
                        Directory.CreateDirectory(directory);
                    }
                    File.AppendAllText(sink, url + Environment.NewLine, new UTF8Encoding(false));
                    result.State = "requested";
                    result.Reason = "test_sink";
                    return result;
                }
                catch (Exception ex)
                {
                    result.State = "failed";
                    result.Reason = "test_sink_error: " + ex.Message;
                    return result;
                }
            }
#endif
            try
            {
                ProcessStartInfo info = new ProcessStartInfo(url);
                info.UseShellExecute = true;
                info.WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                Process process = Process.Start(info);
                if (process == null)
                {
                    result.State = "failed";
                    result.Reason = "shell did not start a browser";
                    return result;
                }
                result.State = "requested";
                return result;
            }
            catch (Exception ex)
            {
                result.State = "failed";
                result.Reason = ex.Message;
                return result;
            }
        }
    }

    internal sealed class LauncherEngine
    {
        private readonly string _home;

        public LauncherEngine(string home)
        {
            _home = home;
        }

        public LauncherResult Status(string profileId)
        {
            LauncherResult result = NewResult();
            Profile profile;
            try
            {
                profile = Profile.Load(_home, profileId);
            }
            catch (ProfileException ex)
            {
                return Fail(result, ex.Code, ex.Message, false, null, null);
            }

            ProbeResult probe = HttpProbe.Probe(profile);
            result.Backend.Url = profile.BaseUrl;
            result.Backend.WorkbenchUrl = profile.BaseUrl + "/";
            if (probe.Kind == ProbeKind.Ready)
            {
                result.Ok = true;
                result.Backend.State = "ready";
                result.Backend.Action = "reused";
                result.Backend.Version = probe.Version;
                result.Backend.InstanceId = probe.InstanceId;
                result.Browser.State = "skipped";
                result.Browser.Reason = "status";
                return result;
            }

            LauncherError error = ErrorForProbe(profile, probe, false);
            result.Backend.State = "unreachable";
            return Fail(result, error.Code, error.Message, error.Retryable, error.LogPath, profile);
        }

        public LauncherResult Ensure(
            string profileId,
            bool requestBrowser,
            Action<string> stage)
        {
            LauncherResult result = NewResult();
            stage = stage ?? delegate { };
            Profile profile;
            try
            {
                stage("正在读取启动配置…");
                profile = Profile.Load(_home, profileId);
            }
            catch (ProfileException ex)
            {
                return Fail(result, ex.Code, ex.Message, false, null, null);
            }

            result.Backend.Url = profile.BaseUrl;
            result.Backend.WorkbenchUrl = profile.BaseUrl + "/";

            if (!profile.IsManaged)
            {
                stage("正在检查外部服务…");
                ProbeResult externalProbe = HttpProbe.Probe(profile);
                if (externalProbe.Kind == ProbeKind.Ready)
                {
                    result.Ok = true;
                    result.Backend.State = "ready";
                    result.Backend.Action = "reused";
                    result.Backend.Version = externalProbe.Version;
                    result.Backend.InstanceId = externalProbe.InstanceId;
                    FinishBrowser(result, requestBrowser, false, false);
                    return result;
                }
                LauncherError externalError = ErrorForProbe(profile, externalProbe, false);
                result.Backend.State = "unreachable";
                return Fail(
                    result,
                    externalError.Code,
                    externalError.Message,
                    externalError.Retryable,
                    externalError.LogPath,
                    profile);
            }

            stage("正在检查已有服务…");
            LauncherError conflict = InstanceRegistry.CheckConflicts(_home, profile);
            if (conflict != null)
            {
                conflict.LogPath = LauncherPaths.LogPath(_home);
                result.Backend.State = "conflict";
                return Fail(result, conflict.Code, conflict.Message, conflict.Retryable, conflict.LogPath, profile);
            }

            string mutexName = MutexName(profile);
            bool contended = false;
            using (Mutex mutex = new Mutex(false, mutexName))
            {
                bool locked = false;
                try
                {
                    stage("正在获取启动锁…");
                    locked = mutex.WaitOne(0, false);
                    if (!locked)
                    {
                        contended = true;
                        int lockTimeout = TestHooks.LockTimeoutMs;
                        try
                        {
                            locked = mutex.WaitOne(lockTimeout, false);
                        }
                        catch (AbandonedMutexException)
                        {
                            locked = true;
                        }
                        if (!locked)
                        {
                            result.Backend.State = "lock_timeout";
                            return Fail(
                                result,
                                ErrorCodes.LockTimeout,
                                "Timed out waiting for another launcher to finish starting this profile.",
                                true,
                                LauncherPaths.LogPath(_home),
                                profile);
                        }
                    }
                }
                catch (Exception ex)
                {
                    result.Backend.State = "lock_failed";
                    return Fail(
                        result,
                        ErrorCodes.LockTimeout,
                        "Could not acquire the launcher mutex: " + ex.Message,
                        true,
                        LauncherPaths.LogPath(_home),
                        profile);
                }

                try
                {
                    // A concurrent launcher for a different controller can finish
                    // between the pre-lock check and lock acquisition.  Re-check
                    // the explicit conflict rules while holding this profile lock.
                    LauncherError lockConflict = InstanceRegistry.CheckConflicts(_home, profile);
                    if (lockConflict != null)
                    {
                        lockConflict.LogPath = LauncherPaths.LogPath(_home);
                        result.Backend.State = "conflict";
                        return Fail(
                            result,
                            lockConflict.Code,
                            lockConflict.Message,
                            lockConflict.Retryable,
                            lockConflict.LogPath,
                            profile);
                    }

                    stage("正在检查服务状态…");
                    ProbeResult first = HttpProbe.Probe(profile);
                    if (first.Kind == ProbeKind.Ready)
                    {
                        result.Ok = true;
                        result.Backend.State = "ready";
                        result.Backend.Action = "reused";
                        result.Backend.Version = first.Version;
                        result.Backend.InstanceId = first.InstanceId;
                        FinishBrowser(result, requestBrowser, contended, false);
                        return result;
                    }
                    if (first.Kind != ProbeKind.NotRunning)
                    {
                        bool bindable = first.Kind == ProbeKind.Transient &&
                                        PortAvailability.IsBindable(profile.Host, profile.Port);
                        if (!bindable)
                        {
                            LauncherError error = ErrorForProbe(profile, first, false);
                            result.Backend.State = "not_started";
                            return Fail(
                                result,
                                error.Code,
                                error.Message,
                                error.Retryable,
                                error.LogPath,
                                profile);
                        }
                    }

                    stage("正在启动 ACP 服务…");
                    Process supervisor;
                    string startError;
                    if (!SupervisorProcess.Start(_home, profile, out supervisor, out startError))
                    {
                        result.Backend.State = "start_failed";
                        return Fail(
                            result,
                            ErrorCodes.StartFailed,
                            startError,
                            true,
                            LauncherPaths.LogPath(_home),
                            profile);
                    }

                    result.Backend.Action = "started";
                    result.Backend.State = "starting";
                    stage("正在等待服务就绪…");
                    DateTime deadline = DateTime.UtcNow.AddMilliseconds(TestHooks.ReadyTimeoutMs);
                    ProbeResult lastProbe = first;
                    while (DateTime.UtcNow < deadline)
                    {
                        Thread.Sleep(TestHooks.PollIntervalMs);
                        ProbeResult probe = HttpProbe.Probe(profile);
                        lastProbe = probe;
                        if (probe.Kind == ProbeKind.Ready)
                        {
                            result.Ok = true;
                            result.Backend.State = "ready";
                            result.Backend.Version = probe.Version;
                            result.Backend.InstanceId = probe.InstanceId;
                            FinishBrowser(result, requestBrowser, contended, false);
                            return result;
                        }
                        if (probe.Kind == ProbeKind.Incompatible ||
                            probe.Kind == ProbeKind.Unauthorized ||
                            probe.Kind == ProbeKind.InstanceMismatch)
                        {
                            LauncherError error = ErrorForProbe(profile, probe, false);
                            result.Backend.State = "not_ready";
                            return Fail(
                                result,
                                error.Code,
                                error.Message,
                                error.Retryable,
                                error.LogPath,
                                profile);
                        }
                        bool exited = false;
                        try
                        {
                            exited = supervisor.HasExited;
                        }
                        catch (Exception)
                        {
                        }
                        if (exited)
                        {
                            result.Backend.State = "exited";
                            return Fail(
                                result,
                                ErrorCodes.ProcessExited,
                                "The supervisor exited before the service became ready. Last probe: " +
                                lastProbe.Message,
                                true,
                                LauncherPaths.LogPath(_home),
                                profile);
                        }
                    }

                    result.Backend.State = "not_ready";
                    result.Warnings.Add(
                        "Readiness timed out; the backend was not assumed to be stopped and may still start.");
                    return Fail(
                        result,
                        ErrorCodes.ReadyTimeout,
                        "ACP did not become ready within " +
                        TestHooks.ReadyTimeoutMs + " ms. Last probe: " + lastProbe.Message,
                        true,
                        LauncherPaths.LogPath(_home),
                        profile);
                }
                finally
                {
                    if (locked)
                    {
                        try
                        {
                            mutex.ReleaseMutex();
                        }
                        catch (ApplicationException)
                        {
                        }
                    }
                }
            }
        }

        private static LauncherResult NewResult()
        {
            LauncherResult result = new LauncherResult();
            result.Backend.State = "not_ready";
            result.Backend.Action = "none";
            result.Browser.State = "skipped";
            return result;
        }

        private static LauncherResult Fail(
            LauncherResult result,
            string code,
            string message,
            bool retryable,
            string logPath,
            Profile profile)
        {
            result.Ok = false;
            result.Error = new LauncherError
            {
                Code = code,
                Message = message,
                Retryable = retryable,
                LogPath = logPath,
            };
            if (profile != null)
            {
                result.Backend.Url = profile.BaseUrl;
                result.Backend.WorkbenchUrl = profile.BaseUrl + "/";
            }
            if (result.Browser.State != "failed")
            {
                result.Browser.State = "skipped";
                if (string.IsNullOrEmpty(result.Browser.Reason))
                {
                    result.Browser.Reason = "not_ready";
                }
            }
            return result;
        }

        private static void FinishBrowser(
            LauncherResult result,
            bool requestBrowser,
            bool contended,
            bool statusOnly)
        {
            if (statusOnly)
            {
                result.Browser.State = "skipped";
                result.Browser.Reason = "status";
                return;
            }
            if (!requestBrowser)
            {
                result.Browser.State = "skipped";
                result.Browser.Reason = "no_browser";
                return;
            }
            if (contended)
            {
                result.Browser.State = "skipped";
                result.Browser.Reason = "lock_contention";
                result.Warnings.Add(
                    "Another launcher was starting this profile; the automatic browser request was suppressed.");
                return;
            }
            BrowserResult browser = BrowserLauncher.Open(result.Backend.WorkbenchUrl);
            result.Browser = browser;
            if (string.Equals(browser.State, "failed", StringComparison.Ordinal))
            {
                result.Warnings.Add("Browser could not be opened: " + browser.Reason);
            }
        }

        private LauncherError ErrorForProbe(Profile profile, ProbeResult probe, bool duringStart)
        {
            LauncherError error = new LauncherError();
            error.LogPath = LauncherPaths.LogPath(_home);
            error.Retryable = true;
            switch (probe.Kind)
            {
                case ProbeKind.InstanceMismatch:
                    error.Code = ErrorCodes.InstanceMismatch;
                    error.Retryable = false;
                    break;
                case ProbeKind.Incompatible:
                case ProbeKind.Unauthorized:
                    error.Code = ErrorCodes.IncompatibleService;
                    error.Retryable = false;
                    break;
                case ProbeKind.NotRunning:
                    error.Code = duringStart ? ErrorCodes.ProcessExited : ErrorCodes.ControllerUnreachable;
                    break;
                case ProbeKind.Transient:
                    error.Code = ErrorCodes.ControllerUnreachable;
                    break;
                default:
                    error.Code = ErrorCodes.ControllerUnreachable;
                    break;
            }
            error.Message = probe.Message;
            return error;
        }

        private static string MutexName(Profile profile)
        {
            string material = Environment.UserName + "|" + profile.Id + "|" +
                              Profile.CanonicalPath(profile.RunRoot) + "|" + profile.CanonicalController;
            byte[] hash;
            using (SHA256 sha = SHA256.Create())
            {
                hash = sha.ComputeHash(Encoding.UTF8.GetBytes(material));
            }
            StringBuilder builder = new StringBuilder();
            for (int i = 0; i < 16; i++)
            {
                builder.Append(hash[i].ToString("x2"));
            }
            string user = Environment.UserName;
            StringBuilder safeUser = new StringBuilder();
            for (int i = 0; i < user.Length && safeUser.Length < 24; i++)
            {
                char ch = user[i];
                if (char.IsLetterOrDigit(ch) || ch == '-' || ch == '_')
                {
                    safeUser.Append(ch);
                }
            }
            if (safeUser.Length == 0)
            {
                safeUser.Append("user");
            }
            return "Local\\ACP.Launcher." + safeUser + "." + profile.Id + "." + builder;
        }
    }

    internal static class SupervisorProcess
    {
        public static bool Start(
            string home,
            Profile profile,
            out Process process,
            out string error)
        {
            process = null;
            error = null;
            try
            {
                string arguments = ProcessUtil.JoinArguments(new string[]
                {
                    "supervise",
                    "--profile",
                    profile.Id,
                });
                process = NativeProcess.StartHidden(
                    ProcessUtil.ExecutablePath(),
                    arguments,
                    profile.WorkingDirectory);
                if (process == null)
                {
                    error = "Windows did not start the supervisor process.";
                    return false;
                }
                return true;
            }
            catch (Exception ex)
            {
                error = "Could not start supervisor: " + ex.Message;
                return false;
            }
        }
    }
}
