using System;
using System.Security.Cryptography;
using System.Text;

namespace AcpLauncher
{
    /// <summary>
    /// One start target is the pair (canonical controller, canonical run root).
    /// Profile ids are deliberately NOT part of the mutex or registry key: two
    /// profiles that point at the same target must serialize and reconcile, and
    /// two different targets must not block each other.
    /// </summary>
    internal static class TargetIdentity
    {
        public static string Material(Profile profile)
        {
            // Windows paths and controller hosts are case-insensitive; identity
            // comparison and the mutex/registry key must agree with PathsEqual.
            return Environment.UserName + "|" +
                   profile.CanonicalController.ToLowerInvariant() + "|" +
                   Profile.CanonicalPath(profile.RunRoot).ToUpperInvariant();
        }

        public static string Hash(Profile profile)
        {
            byte[] hash;
            using (SHA256 sha = SHA256.Create())
            {
                hash = sha.ComputeHash(Encoding.UTF8.GetBytes(Material(profile)));
            }
            StringBuilder builder = new StringBuilder();
            for (int i = 0; i < 16; i++)
            {
                builder.Append(hash[i].ToString("x2"));
            }
            return builder.ToString();
        }

        public static string MutexName(Profile profile)
        {
            return "Local\\ACP.Launcher." + SafeUser() + "." + Hash(profile);
        }

        public static string RecordFileName(Profile profile)
        {
            return Hash(profile) + ".json";
        }

        private static string SafeUser()
        {
            string user = Environment.UserName;
            StringBuilder safe = new StringBuilder();
            for (int i = 0; i < user.Length && safe.Length < 24; i++)
            {
                char ch = user[i];
                if (char.IsLetterOrDigit(ch) || ch == '-' || ch == '_')
                {
                    safe.Append(ch);
                }
            }
            if (safe.Length == 0)
            {
                safe.Append("user");
            }
            return safe.ToString();
        }
    }
}
