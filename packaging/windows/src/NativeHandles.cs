using System;
using System.Runtime.InteropServices;

namespace AcpLauncher
{
    internal static class NativeHandles
    {
        private const int StdInput = -10;
        private const int StdOutput = -11;
        private const int StdError = -12;

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr GetStdHandle(int handle);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr handle);

        /// <summary>
        /// Detach the hidden supervisor from the interactive caller's standard
        /// handles.  Diagnostics go to controller.log instead.  The launcher
        /// starts the supervisor with bInheritHandles=false, so this is a
        /// defensive second layer for direct `supervise` invocations.
        /// </summary>
        public static void DetachStandardHandles()
        {
            CloseIfValid(StdInput);
            CloseIfValid(StdOutput);
            CloseIfValid(StdError);
        }

        private static void CloseIfValid(int kind)
        {
            try
            {
                IntPtr handle = GetStdHandle(kind);
                if (handle != IntPtr.Zero && handle != new IntPtr(-1))
                {
                    CloseHandle(handle);
                }
            }
            catch (Exception)
            {
            }
        }
    }
}
