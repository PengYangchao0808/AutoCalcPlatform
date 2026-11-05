using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

namespace AcpLauncher
{
    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            try
            {
                return Run(args);
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("AcpLauncher internal error: " + ex);
                return 70;
            }
        }

        private static int Run(string[] args)
        {
            string command = "ensure";
            int index = 0;
            if (args.Length > 0 && !args[0].StartsWith("-", StringComparison.Ordinal))
            {
                command = args[0];
                index = 1;
            }

            string profileId = "default";
            bool json = false;
            bool noBrowser = false;
            for (int i = index; i < args.Length; i++)
            {
                string arg = args[i];
                if (string.Equals(arg, "--json", StringComparison.OrdinalIgnoreCase))
                {
                    json = true;
                }
                else if (string.Equals(arg, "--no-browser", StringComparison.OrdinalIgnoreCase))
                {
                    noBrowser = true;
                }
                else if (string.Equals(arg, "--profile", StringComparison.OrdinalIgnoreCase))
                {
                    if (i + 1 >= args.Length)
                    {
                        return UsageError(json, "--profile requires a value.");
                    }
                    profileId = args[++i];
                }
                else if (string.Equals(arg, "--help", StringComparison.OrdinalIgnoreCase) ||
                         string.Equals(arg, "-h", StringComparison.OrdinalIgnoreCase))
                {
                    PrintHelp();
                    return 0;
                }
                else
                {
                    return UsageError(json, "Unknown argument: " + arg);
                }
            }

            if (!string.Equals(command, "ensure", StringComparison.OrdinalIgnoreCase) &&
                !string.Equals(command, "status", StringComparison.OrdinalIgnoreCase) &&
                !string.Equals(command, "supervise", StringComparison.OrdinalIgnoreCase))
            {
                return UsageError(json, "Unknown command: " + command);
            }

            string home = LauncherPaths.Home();
            if (string.Equals(command, "supervise", StringComparison.OrdinalIgnoreCase))
            {
                if (json)
                {
                    return UsageError(false, "supervise is internal and does not accept --json.");
                }
                return Supervisor.Run(home, profileId);
            }

            LauncherEngine engine = new LauncherEngine(home);
            bool isStatus = string.Equals(command, "status", StringComparison.OrdinalIgnoreCase);
            bool showWindow = !json && !isStatus && !TestHooks.SuppressUi;
            LauncherResult result;

            if (isStatus)
            {
                result = engine.Status(profileId);
            }
            else if (showWindow)
            {
                result = LauncherUi.Run(home, profileId, !noBrowser);
            }
            else
            {
                result = engine.Ensure(profileId, !noBrowser, null);
            }

            if (json)
            {
                Console.Out.WriteLine(result.ToJson());
            }
            else if (!showWindow)
            {
                if (result.Ok)
                {
                    Console.Out.WriteLine("ACP Workbench ready: " + result.Backend.WorkbenchUrl);
                    Console.Out.WriteLine("Action: " + result.Backend.Action);
                }
                else
                {
                    Console.Error.WriteLine(result.Error.Code + ": " + result.Error.Message);
                    if (!string.IsNullOrEmpty(result.Error.LogPath))
                    {
                        Console.Error.WriteLine("Log: " + result.Error.LogPath);
                    }
                }
            }

            return ExitCode(result);
        }

        private static int ExitCode(LauncherResult result)
        {
            if (result == null)
            {
                return 1;
            }
            if (result.Ok)
            {
                return 0;
            }
            if (result.Error == null)
            {
                return 1;
            }
            switch (result.Error.Code)
            {
                case ErrorCodes.InvalidProfile: return 2;
                case ErrorCodes.ProfileNotFound: return 3;
                case ErrorCodes.LockTimeout: return 4;
                case ErrorCodes.PortConflict: return 5;
                case ErrorCodes.InstanceMismatch: return 6;
                case ErrorCodes.IncompatibleService: return 7;
                case ErrorCodes.StartFailed: return 8;
                case ErrorCodes.ProcessExited: return 9;
                case ErrorCodes.ReadyTimeout: return 10;
                case ErrorCodes.ControllerUnreachable: return 11;
                default: return 1;
            }
        }

        private static int UsageError(bool json, string message)
        {
            if (json)
            {
                LauncherResult result = new LauncherResult();
                result.Ok = false;
                result.Backend.State = "not_ready";
                result.Browser.State = "skipped";
                result.Browser.Reason = "invalid_arguments";
                result.Error = new LauncherError
                {
                    Code = ErrorCodes.InvalidArguments,
                    Message = message,
                    Retryable = false,
                };
                Console.Out.WriteLine(result.ToJson());
            }
            else
            {
                Console.Error.WriteLine(message);
                Console.Error.WriteLine("Use AcpLauncher.exe --help for usage.");
            }
            return 2;
        }

        private static void PrintHelp()
        {
            Console.Out.WriteLine("AcpLauncher.exe (Windows launcher for ACP Workbench)");
            Console.Out.WriteLine();
            Console.Out.WriteLine("  AcpLauncher.exe [--no-browser] [--json]");
            Console.Out.WriteLine("  AcpLauncher.exe ensure --profile default [--no-browser] [--json]");
            Console.Out.WriteLine("  AcpLauncher.exe status --profile default [--json]");
            Console.Out.WriteLine();
            Console.Out.WriteLine("The launcher only supervises the single 'acp run serve' backend");
            Console.Out.WriteLine("configured by the profile. It has no stop/restart/exec/port override.");
        }
    }
}
