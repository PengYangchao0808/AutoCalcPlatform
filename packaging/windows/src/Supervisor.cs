using System;
using System.Diagnostics;
using System.IO;
using System.Text;

namespace AcpLauncher
{
    /// <summary>
    /// Hidden one-shot supervisor: starts the single ACP controller, mirrors its
    /// stdout/stderr into controller.log, and waits for it to exit.  It never
    /// interprets or executes scientific work and never exposes a stop/restart
    /// command.
    /// </summary>
    internal static class Supervisor
    {
        public static int Run(string home, string profileId)
        {
            // The supervisor is intentionally detached from the interactive
            // launcher.  It must not keep the launcher's console/pipe handles
            // open after the launcher exits, or a caller capturing stdout would
            // wait forever.  All diagnostics go to controller.log.
            NativeHandles.DetachStandardHandles();
            Console.SetOut(TextWriter.Null);
            Console.SetError(TextWriter.Null);

            Profile profile;
            try
            {
                profile = Profile.Load(home, profileId);
            }
            catch (ProfileException ex)
            {
                Console.Error.WriteLine(ex.Code + ": " + ex.Message);
                SafeLog.Append(LauncherPaths.LogPath(home), "supervise refused: " + ex.Code + ": " + ex.Message);
                return 2;
            }

            if (!profile.IsManaged)
            {
                Console.Error.WriteLine("supervise only starts managed-local profiles");
                return 2;
            }

            string logPath = SafeLog.PrepareLog(LauncherPaths.LogPath(home));
            object logLock = new object();
            Action<string> write = delegate(string line)
            {
                lock (logLock)
                {
                    SafeLog.Append(logPath, line);
                }
            };

            int supervisorPid = Process.GetCurrentProcess().Id;
            string claimError;
            if (!InstanceRegistry.TryRegisterStart(home, profile, supervisorPid, out claimError))
            {
                write("supervise refused ownership: " + claimError);
                return 4;
            }

            ProcessStartInfo info = new ProcessStartInfo();
            info.FileName = profile.AcpExecutable;
            info.Arguments = ProcessUtil.JoinArguments(new string[]
            {
                "run",
                "serve",
                "--host",
                profile.Host,
                "--port",
                profile.Port.ToString(),
                "--run-root",
                profile.RunRoot,
                "--no-browser",
            });
            info.WorkingDirectory = profile.WorkingDirectory;
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            info.RedirectStandardOutput = true;
            info.RedirectStandardError = true;
            // Keep the backend out of any inherited console / hidden Windows job.
            info.StandardOutputEncoding = Encoding.UTF8;
            info.StandardErrorEncoding = Encoding.UTF8;

            write("=== controller start profile=" + profile.Id +
                  " controller=" + profile.CanonicalController +
                  " runRoot=" + profile.RunRoot + " ===");
            write("command=" + profile.AcpExecutable + " " + info.Arguments);

            Process backend;
            try
            {
                backend = Process.Start(info);
            }
            catch (Exception ex)
            {
                InstanceRegistry.RemoveIfOwned(home, profile, supervisorPid, 0);
                write("supervisor failed to start backend: " + ex.Message);
                Console.Error.WriteLine("START_FAILED: " + ex.Message);
                return 1;
            }

            if (backend == null)
            {
                InstanceRegistry.RemoveIfOwned(home, profile, supervisorPid, 0);
                write("supervisor failed to start backend: Process.Start returned null");
                Console.Error.WriteLine("START_FAILED: Process.Start returned null");
                return 1;
            }

            try
            {
                if (!InstanceRegistry.UpdateBackend(
                        home,
                        profile,
                        supervisorPid,
                        backend.Id))
                {
                    write("could not update instance record: target ownership changed");
                }
                write("backend pid=" + backend.Id);
            }
            catch (Exception ex)
            {
                write("could not write instance record: " + ex.Message);
            }

            backend.OutputDataReceived += delegate(object sender, DataReceivedEventArgs args)
            {
                if (args.Data != null)
                {
                    write("[acp] " + args.Data);
                }
            };
            backend.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs args)
            {
                if (args.Data != null)
                {
                    write("[acp:err] " + args.Data);
                }
            };
            backend.BeginOutputReadLine();
            backend.BeginErrorReadLine();

            int exitCode;
            try
            {
                backend.WaitForExit();
                exitCode = backend.ExitCode;
            }
            catch (Exception ex)
            {
                write("supervisor lost backend: " + ex.Message);
                exitCode = 1;
            }

            // Give asynchronous readers a bounded moment to flush final lines.
            try
            {
                backend.WaitForExit(2000);
            }
            catch (Exception)
            {
            }

            write("=== controller exit code=" + exitCode + " ===");
            try
            {
                InstanceRegistry.RemoveIfOwned(
                    home,
                    profile,
                    supervisorPid,
                    backend.Id);
            }
            catch (Exception)
            {
            }
            try
            {
                backend.Dispose();
            }
            catch (Exception)
            {
            }
            return exitCode;
        }
    }
}
