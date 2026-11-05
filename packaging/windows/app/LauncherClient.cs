using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace AcpWorkbench
{
    internal static class LauncherClient
    {
        public const int TimeoutMs = 45000;
        public const int MaxOutputChars = 262144;
        private const int MaxErrorChars = 32768;

        public static string ResolveLauncherPath()
        {
            string configured = Environment.GetEnvironmentVariable("ACP_LAUNCHER");
            if (!string.IsNullOrWhiteSpace(configured)) return Path.GetFullPath(configured.Trim());
            return Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "AcpLauncher.exe");
        }

        public static async Task<LauncherOutcome> RunEnsureAsync(
            string launcherPath,
            string profileId,
            CancellationToken cancellation)
        {
            ProcessStartInfo info = new ProcessStartInfo();
            info.FileName = launcherPath;
            info.Arguments = "ensure --profile " + profileId + " --no-browser --json";
            info.WorkingDirectory = Path.GetDirectoryName(launcherPath);
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            info.WindowStyle = ProcessWindowStyle.Hidden;
            info.RedirectStandardOutput = true;
            info.RedirectStandardError = true;
            info.StandardOutputEncoding = Encoding.UTF8;
            info.StandardErrorEncoding = Encoding.UTF8;

            StringBuilder stdout = new StringBuilder();
            StringBuilder stderr = new StringBuilder();
            bool outputExceeded = false;
            using (Process process = new Process())
            {
                process.StartInfo = info;
                process.OutputDataReceived += delegate(object sender, DataReceivedEventArgs args)
                {
                    AppendBounded(stdout, args.Data, MaxOutputChars, ref outputExceeded);
                };
                process.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs args)
                {
                    bool ignored = false;
                    AppendBounded(stderr, args.Data, MaxErrorChars, ref ignored);
                };
                try
                {
                    if (!process.Start())
                        return Failed("LAUNCHER_START_FAILED", "The ACP launcher could not be started.", true, -1, null, null);
                    process.BeginOutputReadLine();
                    process.BeginErrorReadLine();
                }
                catch (Exception ex)
                {
                    return Failed("LAUNCHER_START_FAILED", ex.Message, true, -1, null, null);
                }

                bool exited;
                using (cancellation.Register(delegate { KillOnlyLauncher(process); }))
                {
                    exited = await Task.Run(delegate { return process.WaitForExit(TimeoutMs); }).ConfigureAwait(false);
                }
                if (cancellation.IsCancellationRequested)
                {
                    KillOnlyLauncher(process);
                    return Failed("OPERATION_CANCELLED", "The application closed while the launcher was running.", true, -1, null, null);
                }
                if (!exited)
                {
                    /* Only this launcher child is signalled. Any backend it may
                     * already have started is deliberately left alone. */
                    KillOnlyLauncher(process);
                    return Failed(
                        "LAUNCHER_TIMEOUT",
                        "The launcher did not finish within 45 seconds. A backend it already started may still be running; retry to reconcile its status.",
                        true,
                        -1,
                        null,
                        stderr.ToString());
                }
                process.WaitForExit();
                int exitCode = process.ExitCode;
                if (outputExceeded)
                    return Failed("LAUNCHER_OUTPUT_TOO_LARGE", "The launcher exceeded the 256 KiB output limit.", false, exitCode, null, stderr.ToString());

                LauncherResult result;
                try { result = Json.ParseLauncher(stdout.ToString()); }
                catch (Exception ex)
                {
                    return Failed("LAUNCHER_BAD_OUTPUT", "The launcher did not return a valid acp.launcher.result.v1 document: " + ex.Message, false, exitCode, null, stderr.ToString());
                }
                if (!result.Ok)
                {
                    string code = string.IsNullOrEmpty(result.ErrorCode) ? "LAUNCHER_FAILED" : result.ErrorCode;
                    string message = string.IsNullOrEmpty(result.ErrorMessage) ? "The launcher reported that the service is not ready." : result.ErrorMessage;
                    return Failed(code, message, result.ErrorRetryable, exitCode, result, stderr.ToString());
                }
                if (exitCode != 0)
                    return Failed("LAUNCHER_FAILED", "The launcher returned success JSON with a non-zero exit code.", false, exitCode, result, stderr.ToString());
                if (!string.Equals(result.BackendState, "ready", StringComparison.Ordinal))
                    return Failed("BACKEND_NOT_READY", "The launcher returned success without a ready backend.", true, exitCode, result, stderr.ToString());
                LauncherOutcome ready = new LauncherOutcome();
                ready.Result = result;
                ready.ExitCode = exitCode;
                ready.Diagnostics = Diagnostics(result, stderr.ToString());
                return ready;
            }
        }

        private static LauncherOutcome Failed(
            string code,
            string message,
            bool retryable,
            int exitCode,
            LauncherResult result,
            string stderr)
        {
            LauncherOutcome outcome = new LauncherOutcome();
            outcome.Error = new AppError(code, message, retryable);
            outcome.Result = result;
            outcome.ExitCode = exitCode;
            outcome.Diagnostics = Diagnostics(result, stderr) + Environment.NewLine + "exitCode=" + exitCode;
            return outcome;
        }

        private static string Diagnostics(LauncherResult result, string stderr)
        {
            StringBuilder text = new StringBuilder();
            if (result != null)
            {
                text.Append("schema=").AppendLine(result.Schema);
                text.Append("backend.state=").AppendLine(result.BackendState);
                text.Append("backend.action=").AppendLine(result.BackendAction);
                text.Append("backend.url=").AppendLine(result.BackendUrl);
                text.Append("backend.workbenchUrl=").AppendLine(result.WorkbenchUrl);
                text.Append("backend.version=").AppendLine(result.BackendVersion);
            }
            if (!string.IsNullOrWhiteSpace(stderr))
            {
                string detail = stderr.Length > 4000 ? stderr.Substring(0, 4000) : stderr;
                text.Append("launcher.stderr=").AppendLine(detail);
            }
            return text.ToString();
        }

        private static void AppendBounded(StringBuilder target, string line, int limit, ref bool exceeded)
        {
            if (line == null) return;
            if (target.Length + line.Length + 1 > limit)
            {
                exceeded = true;
                return;
            }
            target.AppendLine(line);
        }

        private static void KillOnlyLauncher(Process process)
        {
            try
            {
                if (!process.HasExited) process.Kill();
            }
            catch (Exception) { /* already exited or shutting down */ }
        }
    }
}
