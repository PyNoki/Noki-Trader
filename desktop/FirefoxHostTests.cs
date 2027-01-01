using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;

namespace TradeDashboard
{
    internal static class FirefoxHostTests
    {
        private static string Ask(string request, int? length = null)
        {
            using (var sent = new MemoryStream())
            using (var answer = new MemoryStream())
            {
                var writer = new BinaryWriter(sent);
                writer.Write(length ?? request.Length);
                writer.Write(Encoding.UTF8.GetBytes(request));
                sent.Position = 0;
                FirefoxHost.Reply(sent, answer, () => new string('a',64));
                answer.Position = 0;
                var reader = new BinaryReader(answer);
                int bytes = reader.ReadInt32();
                if (bytes != answer.Length-4) throw new Exception("Invalid native reply frame");
                return Encoding.UTF8.GetString(reader.ReadBytes(bytes));
            }
        }

        public static void Main()
        {
            var definition = new JavaScriptSerializer().DeserializeObject(
                FirefoxHost.Definition(@"C:\Example path\NokiTrader.exe")) as Dictionary<string,object>;
            var clients = (object[])definition["allowed_extensions"];
            if (clients.Length != 1 || (string)clients[0] != "noki-trader@pynoki.github.io" ||
                (string)definition["type"] != "stdio" || (string)definition["name"] != "com.pynoki.noki_trader" ||
                (string)definition["path"] != @"C:\Example path\NokiTrader.exe") throw new Exception("Invalid host definition");
            string ok = "{\"proof\":\"" + new string('a',64) + "\"}";
            if (Ask(ok) != "{\"verified\":true}") throw new Exception("Native match failed");
            foreach (string invalid in new[]{ "{}", ok.Replace('a','b'), ok.Replace("}", ",\"cmd\":\"state\"}"), "null" })
                if (Ask(invalid) != "{\"verified\":false}") throw new Exception("Unexpected native response");
            foreach (int count in new[]{ 0, 257, -1, ok.Length+1 })
            {
                try { Ask(ok,count); }
                catch (IOException) { continue; }
                throw new Exception("Invalid frame accepted");
            }
            Console.WriteLine("Firefox native host registration format, proof comparison and framing passed.");
        }
    }
}
