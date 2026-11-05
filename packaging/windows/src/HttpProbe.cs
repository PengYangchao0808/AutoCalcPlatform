using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Text;

namespace AcpLauncher
{
    internal enum ProbeKind
    {
        Ready,
        NotRunning,
        Transient,
        Incompatible,
        InstanceMismatch,
        Unauthorized,
    }

    internal sealed class ProbeResult
    {
        public ProbeKind Kind;
        public string Message;
        public string Version;
        public string InstanceId;
        public string RunRoot;
        public string Service;
    }

    internal sealed class HttpFetch
    {
        public bool HasResponse;
        public int StatusCode;
        public string Body;
        public WebExceptionStatus ErrorStatus;
        public string Error;
    }

    internal static class HttpProbe
    {
        private const int ProbeTimeoutMs = 1500;

        public static ProbeResult Probe(Profile profile)
        {
            HttpFetch health = Fetch(profile.BaseUrl + "/api/health", ProbeTimeoutMs, "application/json");
            ProbeResult networkFailure = ClassifyNetwork(health);
            if (networkFailure != null)
            {
                return networkFailure;
            }
            if (health.StatusCode == 401 || health.StatusCode == 403)
            {
                return Unauthorized("Health endpoint rejected the launcher (HTTP " + health.StatusCode + ").");
            }
            if (health.StatusCode != 200)
            {
                return Transient("Health endpoint returned HTTP " + health.StatusCode + ".");
            }

            Dictionary<string, object> healthBody;
            try
            {
                healthBody = JsonUtil.ParseObject(health.Body);
            }
            catch (Exception ex)
            {
                return Incompatible("Health response is not an ACP JSON object: " + ex.Message);
            }
            string healthStatus = JsonUtil.GetString(healthBody, "status");
            if (!string.Equals(healthStatus, "ok", StringComparison.Ordinal))
            {
                return Incompatible("Health response does not report status=ok.");
            }

            HttpFetch statusFetch = Fetch(profile.BaseUrl + "/api/status", ProbeTimeoutMs, "application/json");
            networkFailure = ClassifyNetwork(statusFetch);
            if (networkFailure != null)
            {
                return networkFailure;
            }
            if (statusFetch.StatusCode == 401 || statusFetch.StatusCode == 403)
            {
                return Unauthorized("Status endpoint rejected the launcher (HTTP " + statusFetch.StatusCode + ").");
            }
            if (statusFetch.StatusCode != 200)
            {
                return Incompatible("Status endpoint returned HTTP " + statusFetch.StatusCode + ".");
            }

            Dictionary<string, object> status;
            try
            {
                status = JsonUtil.ParseObject(statusFetch.Body);
            }
            catch (Exception ex)
            {
                return Incompatible("Status response is not an ACP JSON object: " + ex.Message);
            }

            string service = JsonUtil.GetString(status, "service");
            string version = JsonUtil.GetString(status, "version");
            string host = JsonUtil.GetString(status, "host");
            string runRoot = JsonUtil.GetString(status, "run_root");
            if (string.IsNullOrEmpty(runRoot))
            {
                runRoot = JsonUtil.GetString(status, "runRoot");
            }
            object portValue = status.ContainsKey("port") ? status["port"] : null;
            if (!string.Equals(service, "ACP Workbench", StringComparison.Ordinal))
            {
                return Incompatible(
                    "Status service is not \"ACP Workbench\" (got " +
                    (service == null ? "missing" : "\"" + service + "\"") + ").");
            }
            if (string.IsNullOrWhiteSpace(version))
            {
                return Incompatible("Status response has no ACP version.");
            }
            if (portValue == null)
            {
                return Incompatible("Status response has no port (old service is not launcher-compatible).");
            }
            int reportedPort = JsonUtil.GetInt(status, "port");
            if (reportedPort != profile.Port)
            {
                return Incompatible(
                    "Status port " + reportedPort + " does not match controller port " +
                    profile.Port + ".");
            }
            if (!ControllerText.HostMatches(profile.Host, host))
            {
                return Incompatible(
                    "Status host \"" + (host == null ? string.Empty : host) +
                    "\" does not match controller host \"" + profile.Host + "\".");
            }

            if (profile.IsManaged)
            {
                if (string.IsNullOrWhiteSpace(runRoot))
                {
                    return Incompatible("Managed-local status response has no runRoot.");
                }
                if (!Profile.PathsEqual(profile.RunRoot, runRoot))
                {
                    return new ProbeResult
                    {
                        Kind = ProbeKind.InstanceMismatch,
                        Message =
                            "Controller " + profile.CanonicalController +
                            " serves run root " + runRoot +
                            " but the profile requires " + profile.RunRoot + ".",
                    };
                }
            }

            HttpFetch root = Fetch(profile.BaseUrl + "/", ProbeTimeoutMs, "text/html");
            networkFailure = ClassifyNetwork(root);
            if (networkFailure != null)
            {
                return networkFailure;
            }
            if (root.StatusCode == 401 || root.StatusCode == 403)
            {
                return Unauthorized("Workbench root rejected the launcher (HTTP " + root.StatusCode + ").");
            }
            if (root.StatusCode < 200 || root.StatusCode >= 400)
            {
                return Incompatible("Workbench root returned HTTP " + root.StatusCode + ".");
            }

            ProbeResult ready = new ProbeResult();
            ready.Kind = ProbeKind.Ready;
            ready.Message = "ACP Workbench is ready.";
            ready.Version = version;
            ready.RunRoot = runRoot;
            ready.Service = service;
            ready.InstanceId = JsonUtil.GetString(status, "instance_id");
            if (string.IsNullOrEmpty(ready.InstanceId))
            {
                ready.InstanceId = JsonUtil.GetString(status, "instanceId");
            }
            return ready;
        }

        private static ProbeResult ClassifyNetwork(HttpFetch fetch)
        {
            if (fetch.HasResponse)
            {
                return null;
            }
            switch (fetch.ErrorStatus)
            {
                case WebExceptionStatus.ConnectFailure:
                    return new ProbeResult
                    {
                        Kind = ProbeKind.NotRunning,
                        Message = "No listener at the controller endpoint.",
                    };
                case WebExceptionStatus.Timeout:
                    return Transient("Controller probe timed out; the service state is uncertain.");
                case WebExceptionStatus.NameResolutionFailure:
                    return Transient("Controller host could not be resolved.");
                case WebExceptionStatus.ServerProtocolViolation:
                    return Incompatible("Endpoint speaks a non-HTTP protocol; refusing to treat it as ACP.");
                default:
                    return Transient(
                        "Controller probe failed (" + fetch.ErrorStatus + "): " + fetch.Error);
            }
        }

        private static ProbeResult Transient(string message)
        {
            return new ProbeResult { Kind = ProbeKind.Transient, Message = message };
        }

        private static ProbeResult Incompatible(string message)
        {
            return new ProbeResult { Kind = ProbeKind.Incompatible, Message = message };
        }

        private static ProbeResult Unauthorized(string message)
        {
            return new ProbeResult { Kind = ProbeKind.Unauthorized, Message = message };
        }

        private static HttpFetch Fetch(string url, int timeoutMs, string accept)
        {
            HttpFetch fetch = new HttpFetch();
            HttpWebRequest request = null;
            try
            {
                request = (HttpWebRequest)WebRequest.Create(url);
                request.Method = "GET";
                request.Timeout = timeoutMs;
                request.ReadWriteTimeout = timeoutMs;
                request.Proxy = null;
                request.KeepAlive = false;
                request.AllowAutoRedirect = false;
                request.UserAgent = "AcpLauncher/1.0";
                request.Accept = accept;
                using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                {
                    fetch.HasResponse = true;
                    fetch.StatusCode = (int)response.StatusCode;
                    fetch.Body = ReadBody(response);
                }
                return fetch;
            }
            catch (WebException ex)
            {
                fetch.ErrorStatus = ex.Status;
                fetch.Error = ex.Message;
                HttpWebResponse response = ex.Response as HttpWebResponse;
                if (response != null)
                {
                    fetch.HasResponse = true;
                    fetch.StatusCode = (int)response.StatusCode;
                    fetch.Body = ReadBody(response);
                    response.Close();
                }
                return fetch;
            }
            catch (Exception ex)
            {
                fetch.ErrorStatus = WebExceptionStatus.UnknownError;
                fetch.Error = ex.Message;
                return fetch;
            }
        }

        private static string ReadBody(HttpWebResponse response)
        {
            try
            {
                using (Stream stream = response.GetResponseStream())
                {
                    if (stream == null)
                    {
                        return string.Empty;
                    }
                    using (StreamReader reader = new StreamReader(stream, Encoding.UTF8))
                    {
                        return reader.ReadToEnd();
                    }
                }
            }
            catch (Exception)
            {
                return string.Empty;
            }
        }
    }
}
