using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;

namespace AcpWorkbench
{
    internal static class TestHooks
    {
#if ACP_APP_TEST_HOOKS
        public static void Write(string state, string source, string cancelledUri, string runtimeVersion, AppError error)
        {
            try
            {
                string path = Environment.GetEnvironmentVariable("ACP_APP_TEST_STATUS_FILE");
                if (string.IsNullOrWhiteSpace(path)) return;
                Dictionary<string, object> record = new Dictionary<string, object>();
                record["state"] = state;
                if (!string.IsNullOrEmpty(source)) record["source"] = source;
                if (!string.IsNullOrEmpty(cancelledUri)) record["cancelledUri"] = cancelledUri;
                if (!string.IsNullOrEmpty(runtimeVersion)) record["runtimeVersion"] = runtimeVersion;
                if (error != null)
                {
                    record["error"] = new Dictionary<string, object>
                    {
                        { "code", error.Code },
                        { "message", error.Message },
                        { "retryable", error.Retryable }
                    };
                }
                string directory = Path.GetDirectoryName(path);
                if (!string.IsNullOrEmpty(directory)) Directory.CreateDirectory(directory);
                File.AppendAllText(path, new JavaScriptSerializer().Serialize(record) + Environment.NewLine, new UTF8Encoding(false));
            }
            catch (Exception) { /* diagnostics never change application behavior */ }
        }

        public static string NavigationTarget()
        {
            return Environment.GetEnvironmentVariable("ACP_APP_TEST_NAVIGATE");
        }

        public static bool CloseAfterReady()
        {
            return string.Equals(Environment.GetEnvironmentVariable("ACP_APP_TEST_CLOSE_AFTER_READY"), "1", StringComparison.Ordinal);
        }

        public static bool CloseAfterBlocked()
        {
            return string.Equals(Environment.GetEnvironmentVariable("ACP_APP_TEST_CLOSE_AFTER_NAVIGATION_BLOCKED"), "1", StringComparison.Ordinal);
        }
#else
        /* Production has no status/navigation hooks and does not inspect their
         * environment variables. Test-only strings are compiled out. */
        public static void Write(string state, string source, string cancelledUri, string runtimeVersion, AppError error) { }
        public static string NavigationTarget() { return null; }
        public static bool CloseAfterReady() { return false; }
        public static bool CloseAfterBlocked() { return false; }
#endif
    }
}
