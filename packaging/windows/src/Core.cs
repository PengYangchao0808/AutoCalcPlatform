using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;

namespace AcpLauncher
{
    internal static class ErrorCodes
    {
        public const string InvalidProfile = "INVALID_PROFILE";
        public const string ProfileNotFound = "PROFILE_NOT_FOUND";
        public const string LockTimeout = "LOCK_TIMEOUT";
        public const string PortConflict = "PORT_CONFLICT";
        public const string InstanceMismatch = "INSTANCE_MISMATCH";
        public const string IncompatibleService = "INCOMPATIBLE_SERVICE";
        public const string StartFailed = "START_FAILED";
        public const string ProcessExited = "PROCESS_EXITED";
        public const string ReadyTimeout = "READY_TIMEOUT";
        public const string ControllerUnreachable = "CONTROLLER_UNREACHABLE";
        public const string InvalidArguments = "INVALID_ARGUMENTS";
    }

    internal sealed class LauncherError
    {
        public string Code;
        public string Message;
        public bool Retryable;
        public string LogPath;
    }

    internal sealed class BackendResult
    {
        public string State = "not_ready";
        public string Action = "none";
        public string Url = "";
        public string WorkbenchUrl = "";
        public string InstanceId;
        public string Version = "";
    }

    internal sealed class BrowserResult
    {
        public string State = "skipped";
        public string Reason;
    }

    internal sealed class LauncherResult
    {
        public bool Ok;
        public BackendResult Backend = new BackendResult();
        public BrowserResult Browser = new BrowserResult();
        public List<string> Warnings = new List<string>();
        public LauncherError Error;

        public string ToJson()
        {
            JsonWriter writer = new JsonWriter();
            writer.StartObject();

            writer.Name("schema");
            writer.String("acp.launcher.result.v1");
            writer.Name("ok");
            writer.Boolean(Ok);

            writer.Name("backend");
            writer.StartObject();
            writer.Name("state");
            writer.String(Backend.State);
            writer.Name("action");
            writer.String(Backend.Action);
            writer.Name("url");
            writer.String(Backend.Url);
            writer.Name("workbenchUrl");
            writer.String(Backend.WorkbenchUrl);
            if (!string.IsNullOrEmpty(Backend.InstanceId))
            {
                writer.Name("instanceId");
                writer.String(Backend.InstanceId);
            }
            writer.Name("version");
            writer.String(Backend.Version);
            writer.EndObject();

            writer.Name("browser");
            writer.StartObject();
            writer.Name("state");
            writer.String(Browser.State);
            if (!string.IsNullOrEmpty(Browser.Reason))
            {
                writer.Name("reason");
                writer.String(Browser.Reason);
            }
            writer.EndObject();

            writer.Name("warnings");
            writer.StartArray();
            for (int i = 0; i < Warnings.Count; i++)
            {
                writer.String(Warnings[i]);
            }
            writer.EndArray();

            if (Error != null)
            {
                writer.Name("error");
                writer.StartObject();
                writer.Name("code");
                writer.String(Error.Code);
                writer.Name("message");
                writer.String(Error.Message);
                writer.Name("retryable");
                writer.Boolean(Error.Retryable);
                if (!string.IsNullOrEmpty(Error.LogPath))
                {
                    writer.Name("logPath");
                    writer.String(Error.LogPath);
                }
                writer.EndObject();
            }

            writer.EndObject();
            return writer.ToString();
        }
    }

    internal static class LauncherPaths
    {
        public static string Home()
        {
            string overrideRoot = Environment.GetEnvironmentVariable("ACP_LAUNCHER_HOME");
            if (!string.IsNullOrWhiteSpace(overrideRoot))
            {
                return Profile.CanonicalPath(overrideRoot);
            }
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            return Path.Combine(Path.Combine(local, "ACP"), "launcher");
        }

        public static string LogPath(string home)
        {
            return Path.Combine(Path.Combine(home, "logs"), "controller.log");
        }

        public static string InstancesDirectory(string home)
        {
            return Path.Combine(home, "instances");
        }

        public static void EnsureHome(string home)
        {
            Directory.CreateDirectory(home);
            Directory.CreateDirectory(Path.Combine(home, "profiles"));
            Directory.CreateDirectory(Path.Combine(home, "logs"));
            Directory.CreateDirectory(InstancesDirectory(home));
        }
    }

    internal static class SafeLog
    {
        private const long MaxBytes = 2 * 1024 * 1024;

        public static string PrepareLog(string path)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            try
            {
                FileInfo info = new FileInfo(path);
                if (info.Exists && info.Length > MaxBytes)
                {
                    string previous = path + ".1";
                    if (File.Exists(previous))
                    {
                        File.Delete(previous);
                    }
                    File.Move(path, previous);
                }
            }
            catch (IOException)
            {
                // A concurrently starting supervisor may hold the file.  Appending
                // to the fixed path is still safe; rotation is best effort.
            }
            catch (UnauthorizedAccessException)
            {
            }
            return path;
        }

        public static void Append(string path, string message)
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(path));
                using (FileStream stream = new FileStream(
                    path,
                    FileMode.Append,
                    FileAccess.Write,
                    FileShare.ReadWrite))
                using (StreamWriter writer = new StreamWriter(stream, new UTF8Encoding(false)))
                {
                    writer.WriteLine(DateTime.UtcNow.ToString("o") + " " + message);
                    writer.Flush();
                }
            }
            catch (Exception)
            {
                // Logging must never take down the launcher or the backend.
            }
        }
    }

    internal static class AtomicFile
    {
        public static void WriteAllText(string path, string content)
        {
            string directory = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(directory))
            {
                Directory.CreateDirectory(directory);
            }
            string temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            File.WriteAllText(temporary, content, new UTF8Encoding(false));
            try
            {
                if (File.Exists(path))
                {
                    File.Replace(temporary, path, null);
                }
                else
                {
                    File.Move(temporary, path);
                }
            }
            catch (Exception)
            {
                try
                {
                    File.Copy(temporary, path, true);
                }
                finally
                {
                    try
                    {
                        File.Delete(temporary);
                    }
                    catch (Exception)
                    {
                    }
                }
            }
        }
    }

    internal static class ProcessUtil
    {
        public static bool IsAlive(int pid)
        {
            if (pid <= 0)
            {
                return false;
            }
            try
            {
                Process process = Process.GetProcessById(pid);
                return !process.HasExited;
            }
            catch (ArgumentException)
            {
                return false;
            }
            catch (InvalidOperationException)
            {
                return false;
            }
            catch (Exception)
            {
                // Access denied is not evidence that the backend died.
                return true;
            }
        }

        public static string ExecutablePath()
        {
            return System.Reflection.Assembly.GetExecutingAssembly().Location;
        }

        public static string QuoteArgument(string argument)
        {
            if (argument == null)
            {
                return "\"\"";
            }
            if (argument.Length == 0)
            {
                return "\"\"";
            }
            bool needsQuotes = false;
            for (int i = 0; i < argument.Length; i++)
            {
                if (argument[i] == ' ' || argument[i] == '\t' || argument[i] == '"')
                {
                    needsQuotes = true;
                    break;
                }
            }
            if (!needsQuotes)
            {
                return argument;
            }

            StringBuilder builder = new StringBuilder();
            builder.Append('"');
            int backslashes = 0;
            for (int i = 0; i < argument.Length; i++)
            {
                char ch = argument[i];
                if (ch == '\\')
                {
                    backslashes++;
                    continue;
                }
                if (ch == '"')
                {
                    builder.Append('\\', backslashes * 2 + 1);
                    builder.Append('"');
                    backslashes = 0;
                    continue;
                }
                if (backslashes > 0)
                {
                    builder.Append('\\', backslashes);
                    backslashes = 0;
                }
                builder.Append(ch);
            }
            if (backslashes > 0)
            {
                builder.Append('\\', backslashes * 2);
            }
            builder.Append('"');
            return builder.ToString();
        }

        public static string JoinArguments(string[] arguments)
        {
            StringBuilder builder = new StringBuilder();
            for (int i = 0; i < arguments.Length; i++)
            {
                if (i > 0)
                {
                    builder.Append(' ');
                }
                builder.Append(QuoteArgument(arguments[i]));
            }
            return builder.ToString();
        }
    }
}
