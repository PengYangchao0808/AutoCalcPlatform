using System;
using System.Text.RegularExpressions;
using System.Windows.Forms;

namespace AcpWorkbench
{
    internal static class Program
    {
        private static readonly Regex ProfileId = new Regex(
            "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$",
            RegexOptions.CultureInvariant | RegexOptions.Compiled);

        [STAThread]
        private static int Main(string[] args)
        {
            string profile;
            if (!TryParseProfile(args, out profile))
            {
                Console.Error.WriteLine("Usage: AcpWorkbench.exe [--profile <validated-id>]");
                return 2;
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (AppForm form = new AppForm(profile))
            {
                Application.Run(form);
                return form.ExitCode;
            }
        }

        private static bool TryParseProfile(string[] args, out string profile)
        {
            profile = "default";
            if (args.Length == 0) return true;
            if (args.Length != 2 || !string.Equals(args[0], "--profile", StringComparison.Ordinal)) return false;
            if (!ProfileId.IsMatch(args[1])) return false;
            profile = args[1];
            return true;
        }
    }
}
