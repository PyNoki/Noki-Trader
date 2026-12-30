using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;

namespace TradeDashboard
{
    internal static class LoopbackTests
    {
        private const string Host = "Host: 127.0.0.1:47853\r\n";
        private const string Origin = "Origin: " + Loopback.Origin + "\r\n";
        private const string Marker = "X-Noki-Trader: 1\r\n";
        private const string Local = Host + Origin + Marker;
        private static int count, calls;

        private static void Check(bool result, string message)
        {
            if (!result) throw new Exception(message);
        }

        private static string Api(string verb)
        {
            Interlocked.Increment(ref calls);
            if (verb == "fail") throw new InvalidOperationException("fixture-private-detail");
            if (verb == "unknown") return null;
            return "{\"name\":\"" + verb + "\"}";
        }

        private static string Request(string line, string headers, int status, string mime = null)
        {
            string response;
            using (var client = new TcpClient(AddressFamily.InterNetwork))
            {
                client.ReceiveTimeout = 5000;
                client.SendTimeout = 5000;
                client.Connect(IPAddress.Loopback, 47853);
                using (var stream = client.GetStream())
                {
                    byte[] packet = Encoding.ASCII.GetBytes(line + " HTTP/1.1\r\n" + headers + "\r\n");
                    stream.Write(packet, 0, packet.Length);
                    client.Client.Shutdown(SocketShutdown.Send);
                    using (var reader = new StreamReader(stream, Encoding.UTF8))
                        response = reader.ReadToEnd();
                }
            }
            int split = response.IndexOf("\r\n\r\n", StringComparison.Ordinal);
            Check(split > 0, line + " returned no HTTP headers");
            string head = response.Substring(0, split);
            string body = response.Substring(split + 4);
            Check(head.StartsWith("HTTP/1.1 " + status + " ", StringComparison.Ordinal),
                line + " expected " + status + " but got " + head.Split('\r')[0]);
            Check(head.Contains("Content-Length: " + Encoding.UTF8.GetByteCount(body)), "Incorrect byte length");
            Check(mime == null || head.Contains("Content-Type: " + mime), "Wrong content type");
            Check(head.Contains("Cache-Control: no-store") && head.Contains("Connection: close"), "Caching or connection reuse");
            Check(head.Contains("Content-Security-Policy: default-src 'self'") && head.Contains("frame-ancestors 'none'") &&
                head.Contains("X-Frame-Options: DENY") && head.Contains("X-Content-Type-Options: nosniff"), "Missing browser protections");
            Check(head.IndexOf("access-control-", StringComparison.OrdinalIgnoreCase) < 0, "Unexpected CORS");
            count++;
            return body;
        }

        public static int Main()
        {
            var assets = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase)
            {
                { "dashboard.html", Encoding.UTF8.GetBytes("Fixture \u2605") },
                { "desk.js", Encoding.UTF8.GetBytes("script") },
                { "desk.css", Encoding.UTF8.GetBytes("styles") },
                { "icons/mark-32.png", new byte[] { 65, 66 } },
                { "../not-allowed.txt", new byte[0] },
                { "api/state", new byte[0] }
            };
            using (var server = new Loopback(assets, Api))
            {
                server.Start();
                bool exclusive = false;
                using (var other = new Loopback(assets, Api))
                {
                    try { other.Start(); }
                    catch (SocketException) { exclusive = true; }
                }
                Check(exclusive, "A second listener claimed the same address");
                Check(Request("GET /", Host, 200, "text/html") == "Fixture \u2605", "Missing UTF-8 index");
                Check(Request("GET /dashboard.html", Host, 200) == "Fixture \u2605", "Missing explicit index");
                Request("GET /desk.js", Host, 200, "text/javascript");
                Request("GET /desk.css", Host, 200, "text/css");
                Check(Request("GET /icons/mark-32.png", Host, 200, "image/png") == "AB", "Wrong binary asset");
                assets.Add("late.js", new byte[0]);
                foreach (string path in new[] { "/late.js", "/DESK.js", "/noki-install.json", "/../not-allowed.txt",
                    "//desk.js", "/./desk.js", "/api/state", "/api/exit-test", "/missing" })
                    Request("GET " + path, Host, 404);
                foreach (string path in new[] { "/%2e%2e/desk.js", "/desk.js?x=1", "/icons\\mark-32.png",
                    Loopback.Origin + "/desk.js", "/api/proof#suffix" })
                    Request("GET " + path, Host, 400);
                Request("GET /api/proof", "Host: localhost:47853\r\n", 403);
                Request("GET /", "", 403);
                Request("GET /", Host + "Origin: https://example.invalid\r\n", 403);
                Request("OPTIONS /api/state", Host, 405);
                Request("PUT /api/state", Local, 405);
                foreach (string headers in new[] { Host, Host + Marker, Host + Origin, Origin + Marker,
                    Host + Marker + "Origin: null\r\n", Host + Origin + "X-Noki-Trader: 0\r\n",
                    Host + Marker + "Origin: http://127.0.0.1:47853.invalid\r\n",
                    "Host: 127.0.0.1:47854\r\n" + Origin + Marker })
                    Request("POST /api/state", headers, 403);
                foreach (string extra in new[] { Host, "origin: " + Loopback.Origin + "\r\n", Marker,
                    "Content-Length: 1\r\n", "Transfer-Encoding: chunked\r\n", " folded\r\n",
                    "Invalid Header: value\r\n", "X: a\nb\r\n", "Upgrade: websocket\r\n" })
                    Request("POST /api/state", Local + extra, 400);
                string many = Local;
                for (int i = 0; i < 65; i++) many += "X-" + i + ": y\r\n";
                Request("POST /api/state", many, 400);
                Request("POST /api/other/path", Local, 404);
                Request("POST /desk.js", Local, 404);
                Check(calls == 0, "An invalid request reached the callback");
                Check(Request("GET /api/proof", Host, 200, "application/json") == "{\"name\":\"proof\"}", "Wrong proof route");
                Request("GET /api/proof", Host + "Origin: chrome-extension://fixture\r\n", 200);
                Check(Request("POST /api/exit-test", Local, 200) == "{\"name\":\"exit-test\"}", "Wrong API verb");
                Request("POST /api/state", Local.ToLowerInvariant() + "content-length: 0\r\n", 200);
                Request("POST /api/unknown", Local, 404);
                Check(!Request("POST /api/fail", Local, 500).Contains("fixture-private-detail"), "Callback error leaked");
                Check(calls == 6, "Unexpected API callback count");
            }
            using (var next = new Loopback(assets, Api)) next.Start();
            Console.WriteLine("Loopback tests passed: " + count + " HTTP requests, exclusivity and port release.");
            return 0;
        }
    }
}
