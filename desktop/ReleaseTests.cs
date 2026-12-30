#if RELEASE_TESTS
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Threading;
using System.Web.Script.Serialization;

[assembly: AssemblyProduct("Noki Trader")]
[assembly: AssemblyFileVersion("2.3.4.0")]

namespace TradeDashboard
{
    internal static class ReleaseTests
    {
        private const string Repo = "example-owner/Example-Project";
        private const string Base = "https://github.com/" + Repo + "/releases/";
        private static readonly string Digest = new string('0', 64);
        private static readonly Version Current = new Version(1, 2, 3);
        private static int tests;

        private static void Check(bool condition, string name)
        {
            if (!condition) throw new Exception("Unexpected result: " + name);
            tests++;
        }

        private static void Reject(Action action, string name)
        {
            try { action(); }
            catch (InvalidDataException) { tests++; return; }
            throw new Exception("Accepted invalid input: " + name);
        }

        private static string Json(object value) { return new JavaScriptSerializer().Serialize(value); }

        private static string Body(string tag = "v2.3.4", string field = null, object other = null,
            bool draft = false, bool preview = false, bool duplicate = false)
        {
            var asset = new Dictionary<string, object> {
                { "name", "NokiTrader.exe" }, { "state", "uploaded" }, { "size", 99 },
                { "digest", "sha256:" + Digest },
                { "browser_download_url", Base + "download/" + tag + "/NokiTrader.exe" }
            };
            if (field != null) asset[field] = other;
            return Json(new {
                tag_name = tag, html_url = Base + "tag/" + tag, draft = draft, prerelease = preview,
                assets = duplicate ? new[] { asset, asset } : new[] { asset }
            });
        }

        private static Releases.Release Parse(string text) { return Releases.Parse(text, Repo, Current); }

        private static void Metadata()
        {
            Check(Releases.Repository(Json(new { repository = Repo })) == Repo, "valid embedded channel");
            foreach (var input in new[] { "", "org/..", "org/project/fork", "https://github.com/a/b", "org/pro?x",
                "org/repo#other", "org/repo\n", "user@host/evil", "owner/repo%2fother" })
                Reject(() => Releases.Repository(Json(new { repository = input })), input);
            var release = Parse(Body());
            Check(release.Version == "2.3.4" && release.Digest == Digest && release.Size == 99 &&
                release.PageUrl == Base + "tag/v2.3.4" &&
                release.Download.AbsoluteUri == Base + "download/v2.3.4/NokiTrader.exe", "stable version and exact asset");
            Check(Parse(Body("v1.2.3")) == null && Parse(Body("v0.9.0")) == null, "no downgrade or reinstall");
            Check(Parse(Body("v1.10.0")) != null, "numeric ordering");
            Reject(() => Parse(Body(draft: true)), "draft");
            Reject(() => Parse(Body(preview: true)), "preview");
            Reject(() => Parse(Body(duplicate: true)), "duplicate");
            Reject(() => Parse(Body().Replace(Repo, "somebody/else")), "redirected repo");
            foreach (var tag in new[] { "2.3.4", "v02.3.4", "v2.3", "v2.3.4.0", "v2.3.4-beta", "v65536.3.4", "v2.3.4\n" })
                Reject(() => Parse(Body(tag)), tag);
            foreach (object size in new object[] { 0, -1, 33554433, "100", 4.5, null })
                Reject(() => Parse(Body(field: "size", other: size)), "size");
            Check(Parse(Body(field: "size", other: 33554432)) != null, "32 MB inclusive");
            foreach (var digest in new[] { null, Digest, "sha256:" + Digest + "a", "sha256:abc", "md5:" + Digest, "sha256:" + new string('X', 64) })
                Reject(() => Parse(Body(field: "digest", other: digest)), "digest");
            Reject(() => Parse(Body(field: "name", other: "NokiTrader.exe.bat")), "wrong executable");
            Reject(() => Parse(Body(field: "state", other: "open")), "incomplete upload");
            Reject(() => Parse(Body(field: "browser_download_url", other: Base + "download/v9.0.0/NokiTrader.exe")), "wrong tag on asset URL");
            Check(Releases.IsAssetRedirect(new Uri("https://release-assets.githubusercontent.com/asset?signature=example")), "known CDN");
            foreach (var url in new[] { "http://objects.githubusercontent.com/foo", "https://github.com/other/asset",
                "https://objects.githubusercontent.com.evil.example/", "https://bad@objects.githubusercontent.com/file",
                "https://release-assets.githubusercontent.com:8443/asset" })
                Check(!Releases.IsAssetRedirect(new Uri(url)), "invalid redirect " + url);
        }

        private static void VerifyFile()
        {
            string self = Assembly.GetExecutingAssembly().Location;
            string actual;
            using (var sha = SHA256.Create())
            using (var file = File.OpenRead(self))
                actual = BitConverter.ToString(sha.ComputeHash(file)).Replace("-", "").ToLowerInvariant();
            int size = (int)new FileInfo(self).Length;
            var expected = new Version(2, 3, 4);
            Releases.Verify(self, actual, size, expected);
            Check(Releases.ProductVersion(self) == expected, "compiled product version");
            Reject(() => Releases.Verify(self, Digest, size, expected), "incorrect SHA-256");
            Reject(() => Releases.Verify(self, actual, size + 1, expected), "incorrect byte count");
            Reject(() => Releases.Verify(self, actual, size, new Version(2, 3, 3)), "newer but mismatched version");
            Reject(() => Releases.Verify(self, actual, size, new Version(2, 3, 5)), "older version");
            Reject(() => Releases.ProductVersion(typeof(object).Assembly.Location), "foreign product");
        }

        private static void Arguments()
        {
            string nonce = new string('a', 32);
            string stage = "NokiTrader.update-" + nonce + ".exe";
            string[] valid = { "--apply-update", "123", Digest };
            int pid;
            string id;
            Check(Releases.HelperArgs(valid, stage, out pid, out id) && pid == 123 && id == nonce, "strict helper arguments");
            foreach (var name in new[] { "NokiTrader.exe", "Other.exe", "NokiTrader.update-x.exe", stage + ".exe" })
                Check(!Releases.HelperArgs(valid, name, out pid, out id), "untrusted helper path");
            foreach (var args in new[] { new string[0], new[] { "--apply-update" },
                new[] { "--apply-update", "123", Digest, "arbitrary.exe" },
                new[] { "--apply-update", "-1", Digest }, new[] { "--apply-update", "0", Digest },
                new[] { "--apply-update", "not-a-pid", Digest }, new[] { "--apply-update", "123", Digest + "x" },
                new[] { "--apply-update", "123", "../other.exe" } })
                Check(!Releases.HelperArgs(args, stage, out pid, out id), "helper command line");
            Check(!Releases.HandleUpdate(new string[0]), "normal launch");
            Check(Releases.HandleUpdate(new[] { "--finish-update", "../other" }), "invalid cleanup path");
            var finish = new[] { "--finish-update", nonce };
            Check(Releases.Finishing(finish, "NokiTrader.exe"), "valid startup acknowledgement");
            Check(!Releases.Finishing(finish, stage), "the helper cannot confirm its own startup");
            Check(!Releases.Finishing(new[] { "--finish-update", nonce + ".exe" }, "NokiTrader.exe"), "unexpected suffix");
            Check(!Releases.Finishing(new[] { "--finish-update", nonce, "extra" }, "NokiTrader.exe"), "extra arguments");
            using (var signal = new ManualResetEvent(false))
            using (var current = Process.GetCurrentProcess())
            {
                Check(!Releases.WaitForSignal(current, signal, 100), "a running process alone is insufficient");
                signal.Set();
                Check(Releases.WaitForSignal(current, signal, 500), "explicit acknowledgement");
            }
        }

        public static void Main()
        {
            Metadata();
            VerifyFile();
            Arguments();
            Console.WriteLine("Offline release checks passed: " + tests);
        }
    }
}
#endif
