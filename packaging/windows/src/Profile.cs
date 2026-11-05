using System;
using System.Collections.Generic;
using System.IO;
using System.Text.RegularExpressions;

namespace AcpLauncher
{
    internal sealed class ProfileException : Exception
    {
        public readonly string Code;

        public ProfileException(string code, string message)
            : base(message)
        {
            Code = code;
        }
    }

    /// <summary>
    /// A launcher profile.  The launcher never stores scientific configuration;
    /// it only records how to reach or start the single ACP controller.
    /// </summary>
    internal sealed class Profile
    {
        public string Id;
        public string Schema;
        public string Mode;
        public string Controller;
        public string AcpExecutable;
        public string WorkingDirectory;
        public string RunRoot;
        public Uri ControllerUri;

        public bool IsManaged
        {
            get { return string.Equals(Mode, "managed-local", StringComparison.Ordinal); }
        }

        public string CanonicalController
        {
            get { return ControllerText.Canonical(ControllerUri); }
        }

        public string Host
        {
            get { return ControllerUri.DnsSafeHost; }
        }

        public int Port
        {
            get { return ControllerUri.Port; }
        }

        public string BaseUrl
        {
            get { return CanonicalController; }
        }

        public static Profile Load(string home, string id)
        {
            if (!ProfileId.IsValid(id))
            {
                throw new ProfileException(
                    ErrorCodes.InvalidProfile,
                    "Profile id must match ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$.");
            }

            string path = ProfilePath(home, id);
            if (!File.Exists(path))
            {
                throw new ProfileException(
                    ErrorCodes.ProfileNotFound,
                    "Launcher profile was not found: " + path);
            }

            string text;
            try
            {
                text = File.ReadAllText(path);
            }
            catch (Exception ex)
            {
                throw new ProfileException(
                    ErrorCodes.InvalidProfile,
                    "Launcher profile could not be read: " + ex.Message);
            }

            Dictionary<string, object> values;
            try
            {
                values = JsonUtil.ParseObject(text);
            }
            catch (Exception ex)
            {
                throw new ProfileException(
                    ErrorCodes.InvalidProfile,
                    "Launcher profile is not valid JSON: " + ex.Message);
            }

            Profile profile = new Profile();
            profile.Id = id;
            profile.Schema = JsonUtil.GetString(values, "schema");
            profile.Mode = JsonUtil.GetString(values, "mode");
            profile.Controller = JsonUtil.GetString(values, "controller");
            profile.AcpExecutable = JsonUtil.GetString(values, "acpExecutable");
            profile.WorkingDirectory = JsonUtil.GetString(values, "workingDirectory");
            profile.RunRoot = JsonUtil.GetString(values, "runRoot");

            if (!string.Equals(profile.Schema, "acp.launcher.profile.v1", StringComparison.Ordinal))
            {
                throw new ProfileException(
                    ErrorCodes.InvalidProfile,
                    "Profile schema must be acp.launcher.profile.v1.");
            }
            if (!string.Equals(profile.Mode, "managed-local", StringComparison.Ordinal) &&
                !string.Equals(profile.Mode, "external", StringComparison.Ordinal))
            {
                throw new ProfileException(
                    ErrorCodes.InvalidProfile,
                    "Profile mode must be managed-local or external.");
            }

            profile.ControllerUri = ParseController(profile.Controller);
            profile.Controller = ControllerText.Canonical(profile.ControllerUri);

            if (profile.IsManaged)
            {
                RequireAbsoluteFile(profile.AcpExecutable, "acpExecutable");
                RequireAbsoluteDirectory(profile.WorkingDirectory, "workingDirectory");
                RequireAbsolutePath(profile.RunRoot, "runRoot");
                if (!profile.ControllerUri.IsLoopback ||
                    !string.Equals(profile.ControllerUri.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase))
                {
                    throw new ProfileException(
                        ErrorCodes.InvalidProfile,
                        "managed-local requires a loopback http controller.");
                }
            }
            else if (!string.IsNullOrEmpty(profile.AcpExecutable) &&
                     !Path.IsPathRooted(profile.AcpExecutable))
            {
                throw new ProfileException(
                    ErrorCodes.InvalidProfile,
                    "acpExecutable must be an absolute path when it is set.");
            }
            else if (!string.IsNullOrEmpty(profile.WorkingDirectory) &&
                     !Path.IsPathRooted(profile.WorkingDirectory))
            {
                throw new ProfileException(
                    ErrorCodes.InvalidProfile,
                    "workingDirectory must be an absolute path when it is set.");
            }
            else if (!string.IsNullOrEmpty(profile.RunRoot) && !Path.IsPathRooted(profile.RunRoot))
            {
                throw new ProfileException(
                    ErrorCodes.InvalidProfile,
                    "runRoot must be an absolute path when it is set.");
            }

            return profile;
        }

        public static string ProfilePath(string home, string id)
        {
            return Path.Combine(Path.Combine(home, "profiles"), id + ".json");
        }

        public static string CanonicalPath(string path)
        {
            if (string.IsNullOrEmpty(path))
            {
                return string.Empty;
            }
            string full;
            try
            {
                full = Path.GetFullPath(path);
            }
            catch (Exception)
            {
                return path;
            }
            full = full.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            if (full.Length == 2 && full[1] == ':')
            {
                full += Path.DirectorySeparatorChar;
            }
            return full;
        }

        public static bool PathsEqual(string left, string right)
        {
            return string.Equals(
                CanonicalPath(left),
                CanonicalPath(right),
                StringComparison.OrdinalIgnoreCase);
        }

        private static Uri ParseController(string controller)
        {
            Uri uri;
            if (string.IsNullOrWhiteSpace(controller) ||
                !Uri.TryCreate(controller, UriKind.Absolute, out uri))
            {
                throw new ProfileException(
                    ErrorCodes.InvalidProfile,
                    "Profile controller must be an absolute http URL.");
            }
            if (!string.Equals(uri.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase) &&
                !string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase))
            {
                throw new ProfileException(
                    ErrorCodes.InvalidProfile,
                    "Profile controller must use http or https.");
            }
            if (!string.IsNullOrEmpty(uri.UserInfo))
            {
                throw new ProfileException(
                    ErrorCodes.InvalidProfile,
                    "Profile controller must not contain credentials.");
            }
            if ((uri.AbsolutePath != "/" && uri.AbsolutePath != string.Empty) ||
                !string.IsNullOrEmpty(uri.Query) ||
                !string.IsNullOrEmpty(uri.Fragment))
            {
                throw new ProfileException(
                    ErrorCodes.InvalidProfile,
                    "Profile controller must be a base URL without a path, query or fragment.");
            }
            if (string.IsNullOrEmpty(uri.Host))
            {
                throw new ProfileException(
                    ErrorCodes.InvalidProfile,
                    "Profile controller has no host.");
            }
            return uri;
        }

        private static void RequireAbsoluteFile(string value, string name)
        {
            RequireAbsolutePath(value, name);
            if (!File.Exists(value))
            {
                throw new ProfileException(
                    ErrorCodes.InvalidProfile,
                    name + " does not exist: " + value);
            }
        }

        private static void RequireAbsoluteDirectory(string value, string name)
        {
            RequireAbsolutePath(value, name);
            if (!Directory.Exists(value))
            {
                throw new ProfileException(
                    ErrorCodes.InvalidProfile,
                    name + " does not exist: " + value);
            }
        }

        private static void RequireAbsolutePath(string value, string name)
        {
            if (string.IsNullOrWhiteSpace(value) || !Path.IsPathRooted(value))
            {
                throw new ProfileException(
                    ErrorCodes.InvalidProfile,
                    name + " must be an absolute path.");
            }
        }
    }

    internal static class ProfileId
    {
        private static readonly Regex Valid = new Regex(
            "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$",
            RegexOptions.CultureInvariant);

        public static bool IsValid(string id)
        {
            return !string.IsNullOrEmpty(id) && Valid.IsMatch(id);
        }
    }

    internal static class ControllerText
    {
        public static string Canonical(Uri uri)
        {
            UriBuilder builder = new UriBuilder(uri);
            builder.Path = string.Empty;
            builder.Query = string.Empty;
            builder.Fragment = string.Empty;
            builder.UserName = string.Empty;
            builder.Password = string.Empty;
            string value = builder.Uri.GetComponents(
                UriComponents.SchemeAndServer,
                UriFormat.UriEscaped);
            return value.TrimEnd('/');
        }

        public static bool HostMatches(string expected, string actual)
        {
            if (string.IsNullOrWhiteSpace(expected) || string.IsNullOrWhiteSpace(actual))
            {
                return false;
            }
            string left = NormalizeHost(expected);
            string right = NormalizeHost(actual);
            if (string.Equals(left, right, StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
            return IsLoopbackName(left) && IsLoopbackName(right);
        }

        private static string NormalizeHost(string host)
        {
            string value = host.Trim();
            if (value.StartsWith("[", StringComparison.Ordinal) &&
                value.EndsWith("]", StringComparison.Ordinal))
            {
                value = value.Substring(1, value.Length - 2);
            }
            return value;
        }

        private static bool IsLoopbackName(string host)
        {
            return string.Equals(host, "localhost", StringComparison.OrdinalIgnoreCase) ||
                   string.Equals(host, "127.0.0.1", StringComparison.Ordinal) ||
                   string.Equals(host, "::1", StringComparison.Ordinal);
        }
    }
}
