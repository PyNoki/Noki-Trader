#if BROWSERSETUP_TESTS
using System;
using System.IO;

namespace TradeDashboard
{
    // Offline checks. Plan builds a command line without resolving App Paths,
    // touching browser files, or starting a browser.
    internal static class BrowserSetupTests
    {
        private static int checks;

        private static void Check(bool condition, string name)
        {
            if (!condition) throw new Exception("Browser setup check failed: " + name);
            checks++;
        }

        private static void Browser(string key, string relative, string arguments)
        {
            string root = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string file = Path.Combine(root, relative);
            var plan = BrowserSetup.Plan(key, file);
            Check(plan != null && plan.FileName == file, key + " exact installed path");
            Check(plan.Arguments == arguments, key + " fixed arguments");
            Check(!plan.UseShellExecute, key + " no shell");
            Check(plan.WorkingDirectory == Path.GetDirectoryName(file), key + " browser working directory");
            Check(BrowserSetup.Plan(key, "\"" + file + "\"") != null, key + " quoted App Paths value");
            Check(BrowserSetup.Plan(key, file.ToUpperInvariant()) != null, key + " case-insensitive install path");
            Check(BrowserSetup.Launch(key, true) == null, key + " dry run");
            foreach (string path in new[] {
                null, "", Path.GetFileName(file), relative, @"\\server\share\" + relative,
                Path.Combine(root, "Downloads", Path.GetFileName(file)), file + ".cmd",
                file + " https://example.org", "\"" + file + "\" --another-option",
                file + " & something", Path.Combine(root, @"other\..\", relative),
                key == "edge" ? Path.Combine(root, @"Google\Chrome\Application\chrome.exe") :
                    Path.Combine(root, @"Microsoft\Edge\Application\msedge.exe")
            })
                Check(BrowserSetup.Plan(key, path) == null, key + " refused unapproved executable");
        }

        public static void Main()
        {
            const string dashboard = "\"http://127.0.0.1:47853/\"";
            Browser("chrome", @"Google\Chrome\Application\chrome.exe", dashboard);
            Browser("edge", @"Microsoft\Edge\Application\msedge.exe", dashboard);
            Browser("firefox", @"Mozilla Firefox\firefox.exe", "-new-tab \"about:debugging#/runtime/this-firefox\"");
            Browser("firefoxDashboard", @"Mozilla Firefox\firefox.exe", "-new-tab " + dashboard + " -new-tab \"about:debugging#/runtime/this-firefox\"");
            foreach (string key in new[] {
                null, "", " ", "Chrome", "edge ", "firefox.exe", "browser", "chrome://extensions/",
                "https://example.org", "chrome --flag", "firefox\n", @"C:\Windows\System32\cmd.exe"
            })
            {
                Check(!string.IsNullOrEmpty(BrowserSetup.Launch(key, true)), "invalid dry-run key");
                Check(BrowserSetup.Plan(key, "chrome.exe") == null, "invalid plan key");
            }
            Console.WriteLine("Offline browser setup checks passed: " + checks);
        }
    }
}
#endif
