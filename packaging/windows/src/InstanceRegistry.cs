using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;

namespace AcpLauncher
{
    internal sealed class InstanceRecord
    {
        public string Profile;
        public string RunRoot;
        public string Controller;
        public int Pid;

        public string ToJson()
        {
            JsonWriter writer = new JsonWriter();
            writer.StartObject();
            writer.Name("schema");
            writer.String("acp.launcher.instance.v1");
            writer.Name("profile");
            writer.String(Profile);
            writer.Name("runRoot");
            writer.String(RunRoot);
            writer.Name("controller");
            writer.String(Controller);
            writer.Name("pid");
            writer.Number(Pid);
            writer.Name("updatedUtc");
            writer.String(DateTime.UtcNow.ToString("o"));
            writer.EndObject();
            return writer.ToString();
        }

        public static InstanceRecord TryRead(string path)
        {
            try
            {
                Dictionary<string, object> values = JsonUtil.ParseObject(File.ReadAllText(path));
                InstanceRecord record = new InstanceRecord();
                record.Profile = JsonUtil.GetString(values, "profile");
                record.RunRoot = JsonUtil.GetString(values, "runRoot");
                record.Controller = JsonUtil.GetString(values, "controller");
                record.Pid = JsonUtil.GetInt(values, "pid");
                return record;
            }
            catch (Exception)
            {
                return null;
            }
        }
    }

    /// <summary>
    /// Best-effort cross-profile observation of controllers this launcher started.
    /// It is never ACP's run-root ownership lock; it only refuses to silently
    /// move an existing service to another port or run root.
    /// </summary>
    internal static class InstanceRegistry
    {
        public static string RecordPath(string home, string profileId)
        {
            return Path.Combine(LauncherPaths.InstancesDirectory(home), profileId + ".json");
        }

        public static void Write(string home, string profileId, string runRoot, string controller, int pid)
        {
            InstanceRecord record = new InstanceRecord();
            record.Profile = profileId;
            record.RunRoot = runRoot;
            record.Controller = controller;
            record.Pid = pid;
            AtomicFile.WriteAllText(RecordPath(home, profileId), record.ToJson());
        }

        public static void RemoveIfMatches(string home, string profileId, int pid, string controller)
        {
            string path = RecordPath(home, profileId);
            InstanceRecord record = InstanceRecord.TryRead(path);
            if (record == null)
            {
                return;
            }
            if (record.Pid == pid &&
                string.Equals(record.Controller, controller, StringComparison.OrdinalIgnoreCase))
            {
                try
                {
                    File.Delete(path);
                }
                catch (Exception)
                {
                }
            }
        }

        /// <summary>
        /// Returns an explicit conflict instead of guessing which instance wins.
        /// Stale records (dead backend pid) are ignored.
        /// </summary>
        public static LauncherError CheckConflicts(string home, Profile profile)
        {
            string directory = LauncherPaths.InstancesDirectory(home);
            if (!Directory.Exists(directory))
            {
                return null;
            }
            string[] files;
            try
            {
                files = Directory.GetFiles(directory, "*.json");
            }
            catch (Exception)
            {
                return null;
            }
            for (int i = 0; i < files.Length; i++)
            {
                InstanceRecord record = InstanceRecord.TryRead(files[i]);
                if (record == null || !ProcessUtil.IsAlive(record.Pid))
                {
                    continue;
                }
                bool sameRunRoot = !string.IsNullOrEmpty(profile.RunRoot) &&
                                   !string.IsNullOrEmpty(record.RunRoot) &&
                                   Profile.PathsEqual(profile.RunRoot, record.RunRoot);
                bool sameController = !string.IsNullOrEmpty(profile.Controller) &&
                                      !string.IsNullOrEmpty(record.Controller) &&
                                      string.Equals(
                                          profile.Controller,
                                          record.Controller,
                                          StringComparison.OrdinalIgnoreCase);
                if (sameRunRoot && !sameController)
                {
                    return new LauncherError
                    {
                        Code = ErrorCodes.PortConflict,
                        Message =
                            "Run root " + profile.RunRoot +
                            " is already served at " + record.Controller +
                            " (pid " + record.Pid + "); refusing to start a second port.",
                        Retryable = false,
                    };
                }
                if (sameController && !sameRunRoot)
                {
                    return new LauncherError
                    {
                        Code = ErrorCodes.InstanceMismatch,
                        Message =
                            "Controller " + profile.Controller +
                            " is already bound to run root " + record.RunRoot +
                            " (pid " + record.Pid + "); refusing to reuse it for " +
                            profile.RunRoot + ".",
                        Retryable = false,
                    };
                }
            }
            return null;
        }
    }
}
