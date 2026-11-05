using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

namespace AcpLauncher
{
    /// <summary>
    /// Starts the hidden supervisor with bInheritHandles=false.  .NET
    /// Process.Start uses an inheritable CreateProcess when redirection is
    /// enabled, which lets a detached child keep a caller's stdout pipe open.
    /// This launcher needs a fully detached supervisor, not a shell and not
    /// inherited console/pipe handles.
    /// </summary>
    internal static class NativeProcess
    {
        private const uint CreateNoWindow = 0x08000000;
        private const uint CreateUnicodeEnvironment = 0x00000400;
        private const int StartfUseShowWindow = 0x00000001;
        private const short SwHide = 0;

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct StartupInfo
        {
            public int cb;
            public string lpReserved;
            public string lpDesktop;
            public string lpTitle;
            public int dwX;
            public int dwY;
            public int dwXSize;
            public int dwYSize;
            public int dwXCountChars;
            public int dwYCountChars;
            public int dwFillAttribute;
            public int dwFlags;
            public short wShowWindow;
            public short cbReserved2;
            public IntPtr lpReserved2;
            public IntPtr hStdInput;
            public IntPtr hStdOutput;
            public IntPtr hStdError;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ProcessInformation
        {
            public IntPtr hProcess;
            public IntPtr hThread;
            public int dwProcessId;
            public int dwThreadId;
        }

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool CreateProcess(
            string applicationName,
            StringBuilder commandLine,
            IntPtr processAttributes,
            IntPtr threadAttributes,
            bool inheritHandles,
            uint creationFlags,
            IntPtr environment,
            string currentDirectory,
            ref StartupInfo startupInfo,
            out ProcessInformation processInformation);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr handle);

        public static Process StartHidden(string executable, string arguments, string workingDirectory)
        {
            StartupInfo startup = new StartupInfo();
            startup.cb = Marshal.SizeOf(typeof(StartupInfo));
            startup.dwFlags = StartfUseShowWindow;
            startup.wShowWindow = SwHide;

            StringBuilder commandLine = new StringBuilder();
            commandLine.Append('"');
            commandLine.Append(executable);
            commandLine.Append('"');
            if (!string.IsNullOrEmpty(arguments))
            {
                commandLine.Append(' ');
                commandLine.Append(arguments);
            }

            ProcessInformation information;
            bool started = CreateProcess(
                executable,
                commandLine,
                IntPtr.Zero,
                IntPtr.Zero,
                false,
                CreateNoWindow | CreateUnicodeEnvironment,
                IntPtr.Zero,
                workingDirectory,
                ref startup,
                out information);
            if (!started)
            {
                int code = Marshal.GetLastWin32Error();
                throw new System.ComponentModel.Win32Exception(code);
            }

            try
            {
                return Process.GetProcessById(information.dwProcessId);
            }
            finally
            {
                if (information.hThread != IntPtr.Zero)
                {
                    CloseHandle(information.hThread);
                }
                if (information.hProcess != IntPtr.Zero)
                {
                    CloseHandle(information.hProcess);
                }
            }
        }
    }
}
