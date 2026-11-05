using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;

namespace FakeAcp
{
    /// <summary>
    /// Test-only fake ACP controller.  It accepts exactly the launcher's fixed
    /// serve argv, serves /api/health, /api/status and /, and writes its own pid
    /// so tests can clean up precisely.  It never performs scientific work.
    /// </summary>
    internal static class Program
    {
        private static string _host;
        private static int _port;
        private static string _runRoot;
        private static string _pidFile;

        private static int Main(string[] args)
        {
            string error;
            if (!TryParse(args, out error))
            {
                Console.Error.WriteLine("INVALID_ARGS: " + error);
                return 23;
            }

            _pidFile = Environment.GetEnvironmentVariable("ACP_FAKE_PID_FILE");
            if (string.IsNullOrEmpty(_pidFile))
            {
                Console.Error.WriteLine("ACP_FAKE_PID_FILE is required");
                return 24;
            }
            WritePid(_pidFile);
            AppendSpawnLog();

            string mode = Environment.GetEnvironmentVariable("ACP_FAKE_MODE");
            if (string.IsNullOrEmpty(mode))
            {
                mode = "normal";
            }
            if (string.Equals(mode, "early_exit", StringComparison.Ordinal))
            {
                Console.Error.WriteLine("fake early exit requested");
                return 42;
            }

            int slowStart;
            if (int.TryParse(
                    Environment.GetEnvironmentVariable("ACP_FAKE_SLOW_START_MS"),
                    NumberStyles.Integer,
                    CultureInfo.InvariantCulture,
                    out slowStart) &&
                slowStart > 0)
            {
                Thread.Sleep(slowStart);
            }

            TcpListener listener;
            try
            {
                IPAddress address = IPAddress.Loopback;
                if (string.Equals(_host, "::1", StringComparison.Ordinal))
                {
                    address = IPAddress.IPv6Loopback;
                }
                listener = new TcpListener(address, _port);
                listener.Start();
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("FAKE_BIND_FAILED: " + ex.Message);
                return 25;
            }

            Console.Out.WriteLine("fake ACP listening on " + _host + ":" + _port);
            while (true)
            {
                TcpClient client = listener.AcceptTcpClient();
                Thread thread = new Thread(new ParameterizedThreadStart(HandleClient));
                thread.IsBackground = true;
                thread.Start(client);
            }
        }

        private static bool TryParse(string[] args, out string error)
        {
            error = null;
            if (args.Length != 9)
            {
                error = "expected 9 arguments, got " + args.Length;
                return false;
            }
            if (!string.Equals(args[0], "run", StringComparison.Ordinal) ||
                !string.Equals(args[1], "serve", StringComparison.Ordinal))
            {
                error = "expected 'run serve'";
                return false;
            }
            Dictionary<string, string> values = new Dictionary<string, string>();
            for (int i = 2; i <= 7; i += 2)
            {
                if (!args[i].StartsWith("--", StringComparison.Ordinal))
                {
                    error = "invalid option at " + i;
                    return false;
                }
                values[args[i]] = args[i + 1];
            }
            if (!string.Equals(args[8], "--no-browser", StringComparison.Ordinal))
            {
                error = "--no-browser must be the final bare flag";
                return false;
            }
            if (!values.ContainsKey("--host") ||
                !values.ContainsKey("--port") ||
                !values.ContainsKey("--run-root"))
            {
                error = "missing required serve options";
                return false;
            }
            if (values.Count != 3)
            {
                error = "unexpected serve options";
                return false;
            }
            _host = values["--host"];
            if (!int.TryParse(values["--port"], NumberStyles.Integer, CultureInfo.InvariantCulture, out _port))
            {
                error = "invalid port";
                return false;
            }
            _runRoot = values["--run-root"];
            return true;
        }

        private static void WritePid(string path)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            File.WriteAllText(
                path,
                Process.GetCurrentProcess().Id.ToString(CultureInfo.InvariantCulture));
        }

        private static void AppendSpawnLog()
        {
            string path = Environment.GetEnvironmentVariable("ACP_FAKE_SPAWN_LOG");
            if (string.IsNullOrEmpty(path))
            {
                return;
            }
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            using (FileStream stream = new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.ReadWrite))
            using (StreamWriter writer = new StreamWriter(stream, new UTF8Encoding(false)))
            {
                writer.WriteLine(
                    Process.GetCurrentProcess().Id.ToString(CultureInfo.InvariantCulture));
            }
        }

        private static void HandleClient(object state)
        {
            TcpClient client = (TcpClient)state;
            try
            {
                client.ReceiveTimeout = 5000;
                NetworkStream stream = client.GetStream();
                StreamReader reader = new StreamReader(stream, Encoding.ASCII);
                string requestLine = reader.ReadLine();
                while (true)
                {
                    string line = reader.ReadLine();
                    if (line == null || line.Length == 0)
                    {
                        break;
                    }
                }
                if (string.IsNullOrEmpty(requestLine))
                {
                    return;
                }
                string[] parts = requestLine.Split(' ');
                string path = parts.Length >= 2 ? parts[1] : "/";
                Dictionary<string, string> headers = new Dictionary<string, string>();
                headers["Content-Type"] = "application/json; charset=utf-8";
                int status = 200;
                string body;

                string mode = Environment.GetEnvironmentVariable("ACP_FAKE_MODE");
                if (string.IsNullOrEmpty(mode))
                {
                    mode = "normal";
                }

                if (string.Equals(path, "/api/health", StringComparison.Ordinal))
                {
                    if (string.Equals(mode, "unauthorized", StringComparison.Ordinal))
                    {
                        status = 401;
                        body = "{\"detail\":\"unauthorized\"}";
                    }
                    else if (string.Equals(mode, "no_health_status", StringComparison.Ordinal))
                    {
                        body = "{\"service\":\"ACP Workbench\"}";
                    }
                    else
                    {
                        body = "{\"status\":\"ok\"}";
                    }
                }
                else if (string.Equals(path, "/api/status", StringComparison.Ordinal))
                {
                    string service = "ACP Workbench";
                    if (string.Equals(mode, "wrong_service", StringComparison.Ordinal))
                    {
                        service = "Not ACP";
                    }
                    string version = Environment.GetEnvironmentVariable("ACP_FAKE_VERSION");
                    if (string.IsNullOrEmpty(version))
                    {
                        version = "0.3.0-fake";
                    }
                    if (string.Equals(mode, "no_version", StringComparison.Ordinal))
                    {
                        version = "";
                    }
                    string runRoot = _runRoot;
                    string overrideRoot = Environment.GetEnvironmentVariable("ACP_FAKE_RUNROOT_OVERRIDE");
                    if (!string.IsNullOrEmpty(overrideRoot))
                    {
                        runRoot = overrideRoot;
                    }
                    string host = _host;
                    string overrideHost = Environment.GetEnvironmentVariable("ACP_FAKE_HOST_OVERRIDE");
                    if (!string.IsNullOrEmpty(overrideHost))
                    {
                        host = overrideHost;
                    }
                    int port = _port;
                    int portOffset;
                    if (int.TryParse(
                            Environment.GetEnvironmentVariable("ACP_FAKE_PORT_OFFSET"),
                            NumberStyles.Integer,
                            CultureInfo.InvariantCulture,
                            out portOffset))
                    {
                        port += portOffset;
                    }
                    body =
                        "{\"service\":\"" + Escape(service) + "\"," +
                        "\"version\":\"" + Escape(version) + "\"," +
                        "\"status\":\"ok\"," +
                        "\"host\":\"" + Escape(host) + "\"," +
                        "\"port\":" + port.ToString(CultureInfo.InvariantCulture) + "," +
                        "\"run_root\":\"" + Escape(runRoot) + "\"," +
                        "\"queue\":{}}";
                }
                else if (string.Equals(path, "/__shutdown", StringComparison.Ordinal))
                {
                    body = "bye";
                    headers["Content-Type"] = "text/plain";
                    Thread exitThread = new Thread(new ThreadStart(delegate
                    {
                        Thread.Sleep(150);
                        Environment.Exit(0);
                    }));
                    exitThread.IsBackground = true;
                    exitThread.Start();
                }
                else if (string.Equals(path, "/", StringComparison.Ordinal))
                {
                    if (string.Equals(mode, "root_404", StringComparison.Ordinal))
                    {
                        status = 404;
                        body = "not found";
                        headers["Content-Type"] = "text/plain";
                    }
                    else
                    {
                        body = "<!doctype html><title>fake ACP Workbench</title>";
                        headers["Content-Type"] = "text/html; charset=utf-8";
                    }
                }
                else
                {
                    status = 404;
                    body = "not found";
                    headers["Content-Type"] = "text/plain";
                }

                byte[] bodyBytes = Encoding.UTF8.GetBytes(body);
                StringBuilder response = new StringBuilder();
                response.Append("HTTP/1.1 ").Append(status).Append(" ")
                        .Append(status == 200 ? "OK" : status == 401 ? "Unauthorized" : "Error")
                        .Append("\r\n");
                response.Append("Content-Length: ").Append(bodyBytes.Length).Append("\r\n");
                response.Append("Connection: close\r\n");
                foreach (KeyValuePair<string, string> header in headers)
                {
                    response.Append(header.Key).Append(": ").Append(header.Value).Append("\r\n");
                }
                response.Append("\r\n");
                byte[] headerBytes = Encoding.ASCII.GetBytes(response.ToString());
                stream.Write(headerBytes, 0, headerBytes.Length);
                stream.Write(bodyBytes, 0, bodyBytes.Length);
                stream.Flush();
            }
            catch (Exception)
            {
            }
            finally
            {
                try
                {
                    client.Close();
                }
                catch (Exception)
                {
                }
            }
        }

        private static string Escape(string value)
        {
            if (value == null)
            {
                return string.Empty;
            }
            StringBuilder builder = new StringBuilder();
            for (int i = 0; i < value.Length; i++)
            {
                char ch = value[i];
                if (ch == '"' || ch == '\\')
                {
                    builder.Append('\\');
                }
                if (ch == '\r')
                {
                    builder.Append("\\r");
                }
                else if (ch == '\n')
                {
                    builder.Append("\\n");
                }
                else
                {
                    builder.Append(ch);
                }
            }
            return builder.ToString();
        }
    }
}
