using System;
using System.Collections.Generic;
using System.Globalization;
using System.Web.Script.Serialization;

namespace AcpWorkbench
{
    internal sealed class AppError : Exception
    {
        public readonly string Code;
        public readonly bool Retryable;

        public AppError(string code, string message, bool retryable)
            : base(message)
        {
            Code = code;
            Retryable = retryable;
        }

        public AppError(string code, string message, bool retryable, Exception inner)
            : base(message, inner)
        {
            Code = code;
            Retryable = retryable;
        }
    }

    internal sealed class LauncherResult
    {
        public bool Ok;
        public string Schema;
        public string BackendState;
        public string BackendAction;
        public string BackendUrl;
        public string WorkbenchUrl;
        public string BackendVersion;
        public string ErrorCode;
        public string ErrorMessage;
        public bool ErrorRetryable;

        public string Address
        {
            get
            {
                if (!string.IsNullOrEmpty(WorkbenchUrl)) return WorkbenchUrl;
                return BackendUrl ?? string.Empty;
            }
        }
    }

    internal sealed class LauncherOutcome
    {
        public LauncherResult Result;
        public AppError Error;
        public int ExitCode;
        public string Diagnostics;

        public bool Success
        {
            get { return Error == null && Result != null && Result.Ok; }
        }
    }

    internal static class Json
    {
        public static Dictionary<string, object> Object(Dictionary<string, object> values, string name)
        {
            if (values == null || !values.ContainsKey(name)) return null;
            return values[name] as Dictionary<string, object>;
        }

        public static string String(Dictionary<string, object> values, string name)
        {
            if (values == null || !values.ContainsKey(name) || values[name] == null) return null;
            return Convert.ToString(values[name], CultureInfo.InvariantCulture);
        }

        public static bool Boolean(Dictionary<string, object> values, string name)
        {
            if (values == null || !values.ContainsKey(name) || values[name] == null) return false;
            try { return Convert.ToBoolean(values[name], CultureInfo.InvariantCulture); }
            catch (Exception) { return false; }
        }

        public static Dictionary<string, object> Parse(string text)
        {
            object value = new JavaScriptSerializer().DeserializeObject(text);
            Dictionary<string, object> result = value as Dictionary<string, object>;
            if (result == null) throw new FormatException("launcher JSON is not an object");
            return result;
        }

        public static LauncherResult ParseLauncher(string text)
        {
            Dictionary<string, object> root = Parse(text);
            Dictionary<string, object> backend = Object(root, "backend");
            Dictionary<string, object> error = Object(root, "error");
            LauncherResult result = new LauncherResult();
            result.Schema = String(root, "schema");
            result.Ok = Boolean(root, "ok");
            result.BackendState = String(backend, "state") ?? string.Empty;
            result.BackendAction = String(backend, "action") ?? string.Empty;
            result.BackendUrl = String(backend, "url") ?? string.Empty;
            result.WorkbenchUrl = String(backend, "workbenchUrl") ?? string.Empty;
            result.BackendVersion = String(backend, "version") ?? string.Empty;
            result.ErrorCode = String(error, "code");
            result.ErrorMessage = String(error, "message");
            result.ErrorRetryable = Boolean(error, "retryable");
            if (!string.Equals(result.Schema, "acp.launcher.result.v1", StringComparison.Ordinal))
                throw new FormatException("launcher result schema must be acp.launcher.result.v1");
            if (backend == null) throw new FormatException("launcher result has no backend object");
            return result;
        }
    }
}
