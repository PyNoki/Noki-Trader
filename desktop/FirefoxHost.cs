using Microsoft.Win32;
using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

namespace TradeDashboard
{
    // Only the signed Firefox build uses native messaging. Firefox passes the
    // host manifest path and extension ID as arguments, then one framed message.
    internal static class FirefoxHost
    {
        internal const string Extension = "noki-trader@pynoki.github.io";
        internal const string Name = "com.pynoki.noki_trader";
        private const string Key = @"Software\Mozilla\NativeMessagingHosts\" + Name;
        private static readonly string Root = Path.Combine(Environment.GetFolderPath(
            Environment.SpecialFolder.LocalApplicationData), "NokiTrader");
        private static readonly string Manifest = Path.Combine(Root, Name + ".json");
        private const int Limit = 256;

        internal static string Definition(string executable)
        {
            return new JavaScriptSerializer().Serialize(new {
                name = Name, description = "Noki Trader dashboard verification",
                path = executable, type = "stdio", allowed_extensions = new[] { Extension }
            });
        }

        private static void Configure(bool enable)
        {
            using (var current = Registry.CurrentUser.OpenSubKey(Key))
            {
                var existing = current == null ? null : current.GetValue("") as string;
                if (existing != null && !String.Equals(existing, Manifest, StringComparison.OrdinalIgnoreCase))
                    throw new IOException("A different host is registered.");
                if (!enable && existing == null) return;
            }
            if (!enable)
            {
                Registry.CurrentUser.DeleteSubKey(Key, false);
                File.Delete(Manifest);
                return;
            }
            string executable = Assembly.GetExecutingAssembly().Location;
            if (!String.Equals(Path.GetFileName(executable), "NokiTrader.exe", StringComparison.OrdinalIgnoreCase) ||
                executable.StartsWith(@"\\") || new DriveInfo(Path.GetPathRoot(executable)).DriveType == DriveType.Network)
                throw new IOException("Choose a local NokiTrader.exe.");
            Directory.CreateDirectory(Root);
            if ((File.GetAttributes(Root) & FileAttributes.ReparsePoint) != 0) throw new IOException("Linked directory.");
            string temp = Manifest + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                File.WriteAllText(temp, Definition(executable), new UTF8Encoding(false));
                if (File.Exists(Manifest)) File.Replace(temp, Manifest, null);
                else File.Move(temp, Manifest);
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
            using (var registration = Registry.CurrentUser.CreateSubKey(Key)) registration.SetValue("", Manifest);
        }

        private static string CurrentProof()
        {
            Mutex instance;
            if (!Mutex.TryOpenExisting(@"Local\NokiTrader-Desktop-0B91BE", out instance)) return null;
            using (instance)
            using (var file = File.OpenRead(Path.Combine(Root, @"Connector\noki-install.json")))
            {
                if (file.Length > Limit) return null;
                using (var reader = new StreamReader(file)) return ReadProof(reader.ReadToEnd());
            }
        }

        private static string ReadProof(string json)
        {
            var match = Regex.Match(json, @"\A\s*\{\s*""proof""\s*:\s*""([a-f0-9]{64})""\s*\}\s*\z");
            return match.Success ? match.Groups[1].Value : null;
        }

        internal static void Reply(Stream input, Stream output, Func<string> current)
        {
            var reader = new BinaryReader(input);
            uint length = reader.ReadUInt32();
            if (length == 0 || length > Limit) throw new IOException("Invalid native message size.");
            var body = reader.ReadBytes((int)length);
            if (length != body.Length) throw new EndOfStreamException();
            string proof = ReadProof(new UTF8Encoding(false,true).GetString(body));
            bool ok = proof != null && proof == current();
            var result = Encoding.UTF8.GetBytes(ok ? "{\"verified\":true}" : "{\"verified\":false}");
            var writer = new BinaryWriter(output);
            writer.Write(result.Length);
            writer.Write(result);
            writer.Flush();
        }

        internal static bool Handle(string[] args)
        {
            bool change = args.Length == 1 && (args[0] == "--enable-firefox" || args[0] == "--disable-firefox");
            if (!change && (args.Length == 0 || !args[0].EndsWith(".json", StringComparison.OrdinalIgnoreCase))) return false;
            try
            {
                if (change) Configure(args[0] == "--enable-firefox");
                else
                {
                    if (args.Length != 2 || args[1] != Extension ||
                        !String.Equals(args[0], Manifest, StringComparison.OrdinalIgnoreCase))
                        throw new IOException("Unexpected Firefox client.");
                    Reply(Console.OpenStandardInput(), Console.OpenStandardOutput(), CurrentProof);
                }
            }
            catch (Exception) { Environment.ExitCode = 1; }
            return true;
        }
    }
}
