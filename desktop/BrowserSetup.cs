using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Security;
using Microsoft.Win32;

namespace TradeDashboard
{
    internal static class BrowserSetup
    {
        // Chromium filters internal extension URLs passed to a desktop process.
        // The dashboard offers the address to paste in that browser instead.
        private const string Dashboard = "\"http://127.0.0.1:47853/\"";
        private const string FirefoxSetup = "about:debugging#/runtime/this-firefox";

        private sealed class Browser
        {
            internal readonly string Name, RelativePath, Address, Arguments;

            internal Browser(string name, string relativePath, string address, string arguments)
            {
                Name = name;
                RelativePath = relativePath;
                Address = address;
                Arguments = arguments;
            }
        }

        private static Browser Select(string key)
        {
            switch (key)
            {
                case "chrome": return new Browser("Chrome", @"Google\Chrome\Application\chrome.exe", "chrome://extensions/", Dashboard);
                case "edge": return new Browser("Edge", @"Microsoft\Edge\Application\msedge.exe", "edge://extensions/", Dashboard);
                case "firefox": return new Browser("Firefox", @"Mozilla Firefox\firefox.exe", FirefoxSetup, "-new-tab \"" + FirefoxSetup + "\"");
                case "firefoxDashboard": return new Browser("Firefox", @"Mozilla Firefox\firefox.exe", FirefoxSetup, "-new-tab " + Dashboard + " -new-tab \"" + FirefoxSetup + "\"");
                default: return null;
            }
        }

        private static IEnumerable<string> Locations(Browser browser)
        {
            foreach (var folder in new[] { Environment.SpecialFolder.ProgramFiles,
                Environment.SpecialFolder.ProgramFilesX86, Environment.SpecialFolder.LocalApplicationData })
            {
                string root = Environment.GetFolderPath(folder);
                if (root.Length < 3 || !char.IsLetter(root[0]) || root[1] != ':' || root[2] != '\\') continue;
                yield return Path.Combine(root, browser.RelativePath);
                if (folder == Environment.SpecialFolder.LocalApplicationData)
                    yield return Path.Combine(root, "Programs", browser.RelativePath);
            }
        }

        // An App Paths entry can prioritize an installed browser, never introduce
        // another executable, command-line switch, protocol handler or search path.
        internal static ProcessStartInfo Plan(string key, string candidate)
        {
            Browser browser = Select(key);
            if (browser == null || string.IsNullOrEmpty(candidate)) return null;
            if (candidate.Length >= 2 && candidate[0] == '"' && candidate[candidate.Length - 1] == '"')
                candidate = candidate.Substring(1, candidate.Length - 2);
            foreach (string path in Locations(browser))
                if (string.Equals(path, candidate, StringComparison.OrdinalIgnoreCase))
                    return new ProcessStartInfo(path, browser.Arguments) {
                        UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(path)
                    };
            return null;
        }

        private static string Registered(RegistryHive hive, RegistryView view, string executable)
        {
            try
            {
                using (var registry = RegistryKey.OpenBaseKey(hive, view))
                using (var entry = registry.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + executable))
                    return entry == null ? null : entry.GetValue(null, null, RegistryValueOptions.DoNotExpandEnvironmentNames) as string;
            }
            catch (SecurityException) { return null; }
            catch (UnauthorizedAccessException) { return null; }
            catch (IOException) { return null; }
        }

        private static IEnumerable<string> Candidates(Browser browser)
        {
            string executable = Path.GetFileName(browser.RelativePath);
            foreach (var hive in new[] { RegistryHive.CurrentUser, RegistryHive.LocalMachine })
                foreach (var view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
                    yield return Registered(hive, view, executable);
            foreach (string path in Locations(browser)) yield return path;
        }

        internal static string Launch(string key, bool test)
        {
            Browser browser = Select(key);
            if (browser == null) return "Choose Chrome, Edge or Firefox.";
            if (test) return null;
            bool found = false;
            foreach (string path in Candidates(browser))
            {
                var start = Plan(key, path);
                if (start == null || !File.Exists(start.FileName)) continue;
                try
                {
                    if ((File.GetAttributes(start.FileName) & FileAttributes.ReparsePoint) != 0) continue;
                    found = true;
                    using (var process = Process.Start(start))
                    {
                        if (process == null) break;
                        return null;
                    }
                }
                catch (Win32Exception) { break; }
                catch (InvalidOperationException) { break; }
                catch (UnauthorizedAccessException) { break; }
                catch (IOException) { break; }
                catch (SecurityException) { break; }
            }
            string error = found ? "Could not open " + browser.Name + "." :
                "Could not find " + browser.Name + " in its standard Windows install locations.";
            return error + " Open it manually and paste " + browser.Address + " in the address bar.";
        }
    }
}
