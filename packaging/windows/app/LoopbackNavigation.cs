using System;

namespace AcpWorkbench
{
    internal static class LoopbackNavigation
    {
        public static Uri ParseWorkbench(string value)
        {
            Uri uri;
            if (string.IsNullOrWhiteSpace(value) || !Uri.TryCreate(value, UriKind.Absolute, out uri))
                throw new AppError("INVALID_WORKBENCH_URL", "The launcher did not return an absolute Workbench URL.", false);
            if (!string.Equals(uri.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase))
                throw new AppError("INVALID_WORKBENCH_URL", "The embedded Workbench requires an http loopback URL.", false);
            if (!uri.IsLoopback)
                throw new AppError("INVALID_WORKBENCH_URL", "The embedded Workbench refuses a non-loopback URL.", false);
            if (!string.IsNullOrEmpty(uri.UserInfo))
                throw new AppError("INVALID_WORKBENCH_URL", "The Workbench URL must not contain credentials.", false);
            if (!string.IsNullOrEmpty(uri.Fragment))
                throw new AppError("INVALID_WORKBENCH_URL", "The Workbench URL must not contain a fragment.", false);
            return uri;
        }

        public static bool IsAllowed(Uri allowedOrigin, string candidate)
        {
            if (string.Equals(candidate, "about:blank", StringComparison.Ordinal)) return true;
            if (allowedOrigin == null || string.IsNullOrWhiteSpace(candidate)) return false;
            Uri next;
            if (!Uri.TryCreate(candidate, UriKind.Absolute, out next)) return false;
            return string.Equals(allowedOrigin.Scheme, next.Scheme, StringComparison.OrdinalIgnoreCase) &&
                string.Equals(allowedOrigin.DnsSafeHost, next.DnsSafeHost, StringComparison.OrdinalIgnoreCase) &&
                allowedOrigin.Port == next.Port;
        }
    }
}
