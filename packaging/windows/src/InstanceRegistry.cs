using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

namespace AcpLauncher
{
    internal sealed class InstanceRecord
    {
        public string Profile;
        public string RunRoot;
        public string Controller;
        public int SupervisorPid;
        public int BackendPid;
        public string State;

        public bool IsLive()
        {
            return ProcessUtil.IsAlive(SupervisorPid) || ProcessUtil.IsAlive(BackendPid);
        }

        public int LivePid()
        {
            if (ProcessUtil.IsAlive(SupervisorPid))
            {
                return SupervisorPid;
            }
            if (ProcessUtil.IsAlive(BackendPid))
            {
                return BackendPid;
            }
            return 0;
        }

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
            writer.Name("supervisorPid");
            writer.Number(SupervisorPid);
            writer.Name("backendPid");
            writer.Number(BackendPid);
            // Old readers used `pid` for the backend; keep it as a compatibility
            // projection while the launcher itself reads supervisorPid/backendPid.
            writer.Name("pid");
            writer.Number(BackendPid);
            writer.Name("state");
            writer.String(State);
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
                record.SupervisorPid = JsonUtil.GetInt(values, "supervisorPid");
                record.BackendPid = JsonUtil.GetInt(values, "backendPid");
                if (record.BackendPid == 0)
                {
                    record.BackendPid = JsonUtil.GetInt(values, "pid");
                }
                record.State = JsonUtil.GetString(values, "state");
                if (string.IsNullOrEmpty(record.State))
                {
                    record.State = record.BackendPid != 0 ? "running" : "starting";
                }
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
    /// Records are keyed by target (controller + run root), never by profile id.
    /// This is not ACP's run-root ownership lock; it only prevents duplicate
    /// supervisors and refuses to silently move a service to another port/root.
    /// </summary>
    internal static class InstanceRegistry
    {
        public static string RecordPath(string home, Profile profile)
        {
            return Path.Combine(
                LauncherPaths.InstancesDirectory(home),
                TargetIdentity.RecordFileName(profile));
        }

        public static InstanceRecord FindTargetRecord(string home, Profile profile)
        {
            return InstanceRecord.TryRead(RecordPath(home, profile));
        }

        /// <summary>
        /// Live record for exactly this target, with either its supervisor or its
        /// backend still alive.  Used to reconcile instead of spawning a duplicate.
        /// </summary>
        public static InstanceRecord FindLiveTarget(string home, Profile profile)
        {
            InstanceRecord record = FindTargetRecord(home, profile);
            if (record == null)
            {
                return null;
            }
            if (!string.Equals(
                    record.Controller,
                    profile.CanonicalController,
                    StringComparison.OrdinalIgnoreCase) ||
                !Profile.PathsEqual(record.RunRoot, profile.RunRoot))
            {
                return null;
            }
            return record.IsLive() ? record : null;
        }

        /// <summary>
        /// Claim the target before starting a backend.  A live record owned by a
        /// different supervisor is never replaced.
        /// </summary>
        public static bool TryRegisterStart(
            string home,
            Profile profile,
            int supervisorPid,
            out string error)
        {
            error = null;
            string path = RecordPath(home, profile);
            InstanceRecord existing = InstanceRecord.TryRead(path);
            if (existing != null && existing.IsLive() && existing.SupervisorPid != supervisorPid)
            {
                error =
                    "Another live supervisor (" + existing.SupervisorPid +
                    ") or backend (" + existing.BackendPid +
                    ") already owns " + profile.CanonicalController + ".";
                return false;
            }

            InstanceRecord record = NewRecord(profile, supervisorPid);
            if (existing != null && existing.SupervisorPid == supervisorPid)
            {
                // The launcher may write the spawn intent after the supervisor
                // already registered its backend.  Never erase that live fact.
                record.BackendPid = existing.BackendPid;
                record.State = string.IsNullOrEmpty(existing.State)
                    ? "starting"
                    : existing.State;
            }
            try
            {
                AtomicFile.WriteAllText(path, record.ToJson());
                return true;
            }
            catch (Exception ex)
            {
                error = "Could not write instance record: " + ex.Message;
                return false;
            }
        }

        /// <summary>
        /// Create-only spawn intent written by the launcher right after it starts
        /// the hidden supervisor.  File.Move fails if a record already exists, so
        /// this can never overwrite a live supervisor/backend record.
        /// </summary>
        public static bool TryRegisterSpawnIntent(
            string home,
            Profile profile,
            int supervisorPid,
            out string error)
        {
            error = null;
            string path = RecordPath(home, profile);
            string directory = Path.GetDirectoryName(path);
            string temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                if (!string.IsNullOrEmpty(directory))
                {
                    Directory.CreateDirectory(directory);
                }
                File.WriteAllText(temporary, NewRecord(profile, supervisorPid).ToJson(), new UTF8Encoding(false));
                try
                {
                    File.Move(temporary, path);
                }
                catch (IOException)
                {
                    TryDelete(temporary);
                    if (File.Exists(path))
                    {
                        // Another writer already created the target record. Keep it.
                        return true;
                    }
                    error = "Could not create the spawn intent record.";
                    return false;
                }
                return true;
            }
            catch (Exception ex)
            {
                TryDelete(temporary);
                error = "Could not write spawn intent: " + ex.Message;
                return false;
            }
        }

        private static InstanceRecord NewRecord(Profile profile, int supervisorPid)
        {
            InstanceRecord record = new InstanceRecord();
            record.Profile = profile.Id;
            record.RunRoot = profile.RunRoot;
            record.Controller = profile.CanonicalController;
            record.SupervisorPid = supervisorPid;
            record.BackendPid = 0;
            record.State = "starting";
            return record;
        }

        private static void TryDelete(string path)
        {
            try
            {
                File.Delete(path);
            }
            catch (Exception)
            {
            }
        }

        public static bool UpdateBackend(
            string home,
            Profile profile,
            int supervisorPid,
            int backendPid)
        {
            InstanceRecord record = FindTargetRecord(home, profile);
            if (record == null || record.SupervisorPid != supervisorPid)
            {
                return false;
            }
            record.BackendPid = backendPid;
            record.State = "running";
            try
            {
                AtomicFile.WriteAllText(RecordPath(home, profile), record.ToJson());
                return true;
            }
            catch (Exception)
            {
                return false;
            }
        }

        public static void RemoveIfOwned(
            string home,
            Profile profile,
            int supervisorPid,
            int backendPid)
        {
            InstanceRecord record = FindTargetRecord(home, profile);
            if (record == null || record.SupervisorPid != supervisorPid)
            {
                return;
            }
            // The supervisor owns the record.  Do not let a dying supervisor
            // delete a newer record that another ensure may already have claimed.
            if (record.BackendPid != 0 && backendPid != 0 && record.BackendPid != backendPid)
            {
                return;
            }
            DeleteRecord(home, profile);
        }

        public static void RemoveStale(string home, Profile profile)
        {
            InstanceRecord record = FindTargetRecord(home, profile);
            if (record != null && !record.IsLive())
            {
                DeleteRecord(home, profile);
            }
        }

        private static void DeleteRecord(string home, Profile profile)
        {
            try
            {
                File.Delete(RecordPath(home, profile));
            }
            catch (Exception)
            {
            }
        }

        /// <summary>
        /// Returns an explicit conflict instead of guessing which instance wins.
        /// A record is active when either its supervisor or backend is alive.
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
                if (record == null || !record.IsLive())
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
                            " (pid " + record.LivePid() + "); refusing to start a second port.",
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
                            " (pid " + record.LivePid() + "); refusing to reuse it for " +
                            profile.RunRoot + ".",
                        Retryable = false,
                    };
                }
            }
            return null;
        }
    }
}
