using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace TradeDashboard
{
    internal static class Releases
    {
        private const string Product = "Noki Trader";
        private const string FileName = "NokiTrader.exe";
        private const int MaxAsset = 32 * 1024 * 1024;
        private const int MaxJson = 2 * 1024 * 1024;
        private const string Hex = @"\A[0-9a-fA-F]{64}\z";
        private const string Nonce = @"\A[0-9a-f]{32}\z";
        private const string EventPrefix = @"Local\NokiTrader.Update.";
        private const string StartupPrefix = @"Local\NokiTrader.Started.";
        private static string Self { get { return Application.ExecutablePath; } }

        internal sealed class Release
        {
            public string Version { get; private set; }
            public string PageUrl { get; private set; }
            internal readonly Uri Download;
            internal readonly string Digest;
            internal readonly int Size;

            internal Release(string page, string version, string url, string digest, int size)
            {
                PageUrl = page;
                Version = version;
                Download = new Uri(url);
                Digest = digest;
                Size = size;
            }
        }

        private static void Require(bool valid, string error)
        {
            if (!valid) throw new InvalidDataException(error);
        }

        private static Dictionary<string, object> Json(string text)
        {
            var parser = new JavaScriptSerializer { MaxJsonLength = MaxJson, RecursionLimit = 32 };
            var data = parser.DeserializeObject(text) as Dictionary<string, object>;
            Require(data != null, "Invalid release information.");
            return data;
        }

        private static T Field<T>(Dictionary<string, object> obj, string key)
        {
            object value;
            if (!obj.TryGetValue(key, out value) || !(value is T))
                throw new InvalidDataException("Missing or invalid release field: " + key);
            return (T)value;
        }

        // The caller supplies the embedded resource. No UI value or remote response selects the repo.
        internal static string Repository(string channelJson)
        {
            string repo = Field<string>(Json(channelJson), "repository");
            Require(Regex.IsMatch(repo, @"\A(?![^/]*--)[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?/(?!\.+\z)[a-zA-Z0-9_.-]{1,100}\z"),
                "This copy has no valid update channel.");
            return repo;
        }

        internal static Release Parse(string body, string repo, Version installed)
        {
            var root = Json(body);
            Require(!Field<bool>(root, "draft") && !Field<bool>(root, "prerelease"), "Expected a stable release.");
            string tag = Field<string>(root, "tag_name");
            Require(Regex.IsMatch(tag, @"\Av(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2}\z"), "Invalid release tag.");
            var version = new Version(tag.Substring(1));
            Require(version.Major <= 65535 && version.Minor <= 65535 && version.Build <= 65535, "Release version out of range.");
            string prefix = "https://github.com/" + repo + "/releases/";
            string page = prefix + "tag/" + tag;
            Require(Field<string>(root, "html_url") == page, "Unexpected release repository or tag.");
            if (version <= installed) return null;

            string url = prefix + "download/" + tag + "/" + FileName;
            Release result = null;
            foreach (var value in Field<object[]>(root, "assets"))
            {
                var asset = value as Dictionary<string, object>;
                if (asset == null || Field<string>(asset, "name") != FileName) continue;
                Require(result == null && Field<string>(asset, "state") == "uploaded" &&
                    Field<string>(asset, "browser_download_url") == url, "Unexpected or duplicate executable asset.");
                int size = Field<int>(asset, "size");
                Require(size > 0 && size <= MaxAsset, "The executable exceeds the 32 MB limit or is empty.");
                string digest = Field<string>(asset, "digest");
                Require(digest.StartsWith("sha256:", StringComparison.Ordinal) && Regex.IsMatch(digest.Substring(7), Hex),
                    "Missing GitHub SHA-256 digest.");
                result = new Release(page, version.ToString(), url, digest.Substring(7), size);
            }
            Require(result != null, "The latest release has no " + FileName + " asset.");
            return result;
        }

        internal static bool IsAssetRedirect(Uri uri)
        {
            return uri != null && uri.IsAbsoluteUri && uri.Scheme == Uri.UriSchemeHttps &&
                uri.IsDefaultPort && uri.UserInfo == "" && uri.Fragment == "" &&
                (uri.Host == "release-assets.githubusercontent.com" || uri.Host == "objects.githubusercontent.com" ||
                 uri.Host == "github-releases.githubusercontent.com");
        }

        // Repository redirects are never followed. Only a validated download URL
        // can redirect to GitHub's asset storage, with no cookies or credentials.
        private static async Task Fetch(Uri address, Stream destination, int expected, Action<int> progress = null, bool startup = false)
        {
            bool asset = expected > 0;
            using (var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(asset ? 120 : startup ? 5 : 20)))
            using (var http = new HttpClient(new HttpClientHandler {
                AllowAutoRedirect = false, UseCookies = false, UseDefaultCredentials = false,
                SslProtocols = SslProtocols.Tls12
            }))
            {
                http.DefaultRequestHeaders.UserAgent.ParseAdd("NokiTrader-Updater/1.0");
                http.DefaultRequestHeaders.Accept.ParseAdd(asset ? "application/octet-stream" : "application/vnd.github+json");
                for (int hops = 0; ; ++hops)
                {
                    using (var response = await http.GetAsync(address, HttpCompletionOption.ResponseHeadersRead, timeout.Token).ConfigureAwait(false))
                    {
                        int status = (int)response.StatusCode;
                        if (asset && hops < 3 && (status == 301 || status == 302 || status == 303 || status == 307 || status == 308))
                        {
                            address = response.Headers.Location;
                            Require(IsAssetRedirect(address), "Unexpected download redirect.");
                            continue;
                        }
                        Require(status == 200, "GitHub could not provide this release (HTTP " + status + ").");
                        long? length = response.Content.Headers.ContentLength;
                        int limit = asset ? expected : MaxJson;
                        Require(!length.HasValue || (asset ? length == expected : length <= limit), "Unexpected response length.");
                        using (timeout.Token.Register(response.Dispose))
                        using (var input = await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
                        {
                            byte[] buffer = new byte[65536];
                            int total = 0, count, reported = -1;
                            while ((count = await input.ReadAsync(buffer, 0, buffer.Length, timeout.Token).ConfigureAwait(false)) > 0)
                            {
                                total += count;
                                Require(total <= limit, "Download exceeds its permitted size.");
                                await destination.WriteAsync(buffer, 0, count, timeout.Token).ConfigureAwait(false);
                                if (asset && progress != null)
                                {
                                    int percent = (int)(total * 100L / expected);
                                    if (percent != reported) progress(reported = percent);
                                }
                            }
                            Require(!asset || total == expected, "Incomplete download.");
                            return;
                        }
                    }
                }
            }
        }

        internal static async Task<Release> CheckAsync(string channelJson, bool startup = false)
        {
            string repo = Repository(channelJson);
            Version installed = ProductVersion(Self);
            using (var data = new MemoryStream())
            {
                await Fetch(new Uri("https://api.github.com/repos/" + repo + "/releases/latest"), data, 0, null, startup).ConfigureAwait(false);
                return Parse(Encoding.UTF8.GetString(data.ToArray()), repo, installed);
            }
        }

        private static bool Regular(string path)
        {
            return File.Exists(path) && (File.GetAttributes(path) & FileAttributes.ReparsePoint) == 0;
        }

        internal static Version ProductVersion(string path)
        {
            Require(Regular(path), "Expected a regular application file.");
            var info = FileVersionInfo.GetVersionInfo(path);
            Require(info.ProductName == Product && info.FilePrivatePart == 0, "Unexpected application metadata.");
            return new Version(info.FileMajorPart, info.FileMinorPart, info.FileBuildPart);
        }

        private static string Hash(Stream input)
        {
            using (var sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "");
        }

        internal static void Verify(string file, string digest, int size, Version expected)
        {
            Require(Regular(file) && size > 0 && size <= MaxAsset, "Unexpected update file.");
            using (var stream = File.OpenRead(file))
                Require(stream.Length == size && string.Equals(Hash(stream), digest, StringComparison.OrdinalIgnoreCase),
                    "The download did not match GitHub's SHA-256 digest.");
            Require(ProductVersion(file) == expected, "The executable version differs from the release tag.");
        }

        private static string StagingName(string id) { return "NokiTrader.update-" + id + ".exe"; }

        private static Process Start(string path, string arguments)
        {
            var process = Process.Start(new ProcessStartInfo(path, arguments) {
                // .NET Framework's direct launch can pass a live socket to the helper.
                WorkingDirectory = Path.GetDirectoryName(path), UseShellExecute = true
            });
            if (process == null) throw new InvalidOperationException("The update process did not start.");
            return process;
        }

        // Call only after consent. The UI must exit once the verified child confirms
        // it has opened a handle to this process. No path is supplied by a command line.
        internal static async Task StageAndLaunchAsync(Release release, Action<string, int> progress)
        {
            Require(release != null && Path.GetFileName(Self) == FileName && !new Uri(Self).IsUnc,
                "Use an installed local copy named " + FileName + " to update.");
            Version version = new Version(release.Version);
            Require(version > ProductVersion(Self), "The installed version is already current.");
            string id = Guid.NewGuid().ToString("N");
            string stage = Path.Combine(Path.GetDirectoryName(Self), StagingName(id));
            bool created = false;
            try
            {
                using (var output = new FileStream(stage, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    created = true;
                    await Fetch(release.Download, output, release.Size, n => progress("downloading", n)).ConfigureAwait(false);
                    progress("verifying", -1);
                    output.Flush(true);
                }
                // Protect the verified file against replacement until the child starts.
                using (File.OpenRead(stage))
                using (var self = Process.GetCurrentProcess())
                {
                    Verify(stage, release.Digest, release.Size, version);
                    progress("installing", -1);
                    bool fresh;
                    using (var ready = new EventWaitHandle(false, EventResetMode.ManualReset, EventPrefix + id, out fresh))
                    {
                        Require(fresh, "Another update is active.");
                        string args = "--apply-update " + self.Id.ToString(CultureInfo.InvariantCulture) + " " + release.Digest;
                        using (var helper = Start(stage, args))
                        {
                            bool ok = await Task.Run(() => WaitForSignal(helper, ready, 15000)).ConfigureAwait(false);
                            Require(ok && !helper.HasExited, "The updater could not start. Your installed copy was kept.");
                        }
                    }
                }
            }
            catch
            {
                if (created) TryDelete(stage);
                throw;
            }
        }

        private static bool TryDelete(string path)
        {
            try { File.Delete(path); return true; }
            catch (IOException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
        }

        internal static bool HelperArgs(string[] args, string self, out int pid, out string id)
        {
            pid = 0;
            var match = Regex.Match(Path.GetFileName(self), @"\ANokiTrader\.update-([0-9a-f]{32})\.exe\z");
            id = match.Groups[1].Value;
            return match.Success && args.Length == 3 && args[0] == "--apply-update" &&
                int.TryParse(args[1], NumberStyles.None, CultureInfo.InvariantCulture, out pid) && pid > 0 &&
                Regex.IsMatch(args[2], Hex);
        }

        private static string FileHash(string file)
        {
            Require(Regular(file), "Unexpected application file.");
            using (var stream = File.OpenRead(file)) return Hash(stream);
        }

        internal static bool WaitForSignal(Process process, WaitHandle signal, int milliseconds)
        {
            var clock = Stopwatch.StartNew();
            while (clock.ElapsedMilliseconds < milliseconds)
            {
                if (signal.WaitOne(100)) return true;
                if (process.HasExited) return signal.WaitOne(0);
            }
            return false;
        }

        private static void Apply(string[] args, bool resumed, Action<bool> showProgress)
        {
            int pid;
            string id;
            Require(HelperArgs(args, Self, out pid, out id) && !new Uri(Self).IsUnc, "Invalid update request.");
            string dir = Path.GetDirectoryName(Self);
            string target = Path.Combine(dir, FileName);
            string backup = Path.Combine(dir, "NokiTrader.previous.exe");
            string digest = args[2].ToUpperInvariant();
            string original;
            using (var ready = EventWaitHandle.OpenExisting(EventPrefix + id))
            using (var parent = Process.GetProcessById(pid))
            {
                Require(string.Equals(parent.MainModule.FileName, target, StringComparison.OrdinalIgnoreCase) &&
                    FileHash(Self) == digest && ProductVersion(Self) > ProductVersion(target), "Unexpected installation or update.");
                // Through 0.4.2, this process may have inherited the parent's listener.
                // Keep it alive until the old app has seen the ready signal, then exit
                // to release the port. The clean helper repeats all checks and owns
                // the exchange, startup acknowledgement and rollback.
                if (!resumed && ProductVersion(target) < new Version(0, 4, 3))
                {
                    using (var clean = Start(Self, "--resume-update " + args[1] + " " + digest))
                    {
                        while (!parent.WaitForExit(100))
                            if (clean.HasExited) return;
                    }
                    return;
                }
                if (File.Exists(backup)) ProductVersion(backup);
                original = FileHash(target);
                if (showProgress != null) showProgress(true);
                ready.Set();
                // v0.3.0 and v0.3.1 can show a misleading startup dialog on exit.
                // Give the user time to dismiss it before replacing the old file.
                int wait = ProductVersion(target) <= new Version(0, 3, 1) ? 300000 : 60000;
                Require(parent.WaitForExit(wait), "The previous application did not exit. Close any Noki Trader error dialog and retry. Your installed copy was kept.");
            }

            // The running helper image is locked on Windows. Use a second, verified
            // same-volume copy for the atomic exchange and preserve the old EXE.
            string pending = Path.Combine(dir, "NokiTrader.replace-" + Guid.NewGuid().ToString("N") + ".tmp");
            File.Copy(Self, pending, false);
            try
            {
                Require(FileHash(pending) == digest && FileHash(target) == original, "The installation changed during the update.");
                if (File.Exists(backup)) ProductVersion(backup);
                File.Replace(pending, target, backup);
            }
            finally { TryDelete(pending); }

            bool canRestore = true;
            try
            {
                Require(FileHash(target) == digest, "The installed file failed verification.");
                bool fresh;
                using (var started = new EventWaitHandle(false, EventResetMode.ManualReset, StartupPrefix + id, out fresh))
                {
                    Require(fresh, "Unexpected startup event.");
                    using (var child = Start(target, "--finish-update " + id))
                    {
                        canRestore = false;
                        if (showProgress != null) showProgress(false);
                        if (WaitForSignal(child, started, 210000)) return;
                        canRestore = child.HasExited;
                        throw new InvalidOperationException(canRestore ? "The new version failed to start." :
                            "Startup was not confirmed. The previous copy is NokiTrader.previous.exe.");
                    }
                }
            }
            catch
            {
                if (canRestore && FileHash(target) == digest && FileHash(backup) == original)
                {
                    File.Replace(backup, target, null);
                    using (Start(target, "")) { }
                    throw new InvalidOperationException("The new version could not start. The previous version has been restored.");
                }
                throw;
            }
        }

        // The new app can delete only an adjacent, byte-identical staging copy
        // once the helper has exited. A failed cleanup is safe to ignore.
        private static void Cleanup(string id)
        {
            string stage = Path.Combine(Path.GetDirectoryName(Self), StagingName(id));
            try
            {
                if (!Regular(stage) || FileHash(stage) != FileHash(Self)) return;
                for (int i = 0; i < 30 && !TryDelete(stage); i++) Thread.Sleep(250);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        internal static bool Finishing(string[] args, string self)
        {
            return args.Length == 2 && args[0] == "--finish-update" && Path.GetFileName(self) == FileName &&
                Regex.IsMatch(args[1], Nonce);
        }

        // Called by the relaunched application only after the local server and UI are ready.
        internal static void ConfirmStartup(string[] args)
        {
            if (!Finishing(args, Self)) return;
            try
            {
                using (var started = EventWaitHandle.OpenExisting(StartupPrefix + args[1])) started.Set();
                Task.Run(() => Cleanup(args[1]));
            }
            catch (WaitHandleCannotBeOpenedException) { }
        }

        internal static bool HandleUpdate(string[] args, Action<bool> showProgress = null)
        {
            if (args.Length == 0) return false;
            if (args[0] == "--finish-update") return !Finishing(args, Self);
            bool resumed = args[0] == "--resume-update";
            if (!resumed && args[0] != "--apply-update") return false;
            if (resumed) args[0] = "--apply-update";
            try { Apply(args, resumed, showProgress); }
            catch (Exception error)
            {
                Environment.ExitCode = 1;
#if UPDATE_TESTS
                Console.Error.WriteLine(error);
#else
                MessageBox.Show(error.Message + "\nCheck your installation folder before retrying.", Product,
                    MessageBoxButtons.OK, MessageBoxIcon.Warning);
#endif
            }
            return true;
        }
    }
}
