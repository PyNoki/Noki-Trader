using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;

namespace TradeDashboard
{
    internal static class LoopbackTests
    {
        private static readonly Uri Address = new Uri(Loopback.Origin);
        private static readonly string Host = "Host: " + Address.Authority + "\r\n";
        private const string Origin = "Origin: " + Loopback.Origin + "\r\n";
        private const string Marker = "X-Noki-Trader: 1\r\n";
        private static readonly string Local = Host + Origin + Marker;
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
                client.Connect(IPAddress.Loopback, Address.Port);
                using (var stream = client.GetStream())
                {
                    byte[] packet = Encoding.ASCII.GetBytes(line + " HTTP/1.1\r\n" + headers + "\r\n");
                    stream.Write(packet, 0, packet.Length);
                    // Wait for the server to close first, as a browser does.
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

        private static void CheckHandoff(Dictionary<string, byte[]> assets)
        {
            using (var server = new Loopback(assets, Api))
            {
                server.Start();
                for (int i = 0; i < 6; i++) Request("GET /", Host, 200, "text/html");
                // Start the next process while the old listener is active. A
                // copied handle keeps it bound even after the old server exits.
                // Use an event like the installer so a console encoding change or
                // a redirected input stream cannot change the handoff signal.
                string id = Guid.NewGuid().ToString("N");
                using (var released = new EventWaitHandle(false, EventResetMode.ManualReset, @"Local\NokiTrader.TestRebind." + id))
                using (var child = Process.Start(new ProcessStartInfo(typeof(LoopbackTests).Assembly.Location, "--rebind " + id) {
                    UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true
                }))
                {
                    server.Dispose();
                    released.Set();
                    var diagnostics = child.StandardError.ReadToEndAsync();
                    Check(child.WaitForExit(15000), "Child timed out after releasing the listener");
                    Check(child.ExitCode == 0, "Child rebind failed (" + child.ExitCode + "): " + diagnostics.Result);
                }
            }
        }

        private static void CheckRetry(Dictionary<string, byte[]> assets)
        {
            using (var held = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp))
            using (var server = new Loopback(assets, Api))
            {
                held.ExclusiveAddressUse = true;
                held.Bind(new IPEndPoint(IPAddress.Loopback, Address.Port)); // Bound, no live listener.
                var waits = new List<int>();
                server.Start(delegate(int elapsed) {
                    waits.Add(elapsed);
                    if (elapsed >= 1) held.Close();
                    Check(elapsed < 5, "Retry did not recover after port release");
                });
                Check(waits.Count >= 2 && waits[0] == 0, "No startup progress during a temporary port conflict");
                Request("GET /", Host, 200, "text/html");
            }
        }

        public static int Main(string[] args)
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
            if (args.Length == 2 && args[0] == "--rebind")
            {
                try
                {
                    using (var released = EventWaitHandle.OpenExisting(@"Local\NokiTrader.TestRebind." + args[1]))
                        Check(released.WaitOne(5000), "No release signal from the parent");
                    using (var successor = new Loopback(assets, Api))
                    {
                        // Exercise the production bounded retry rather than requiring
                        // Windows to make the port available on the very first bind.
                        successor.Start(seconds => Check(seconds < 5, "Port remained bound after parent shutdown"));
                        Request("GET /", Host, 200, "text/html");
                    }
                    return 0;
                }
                catch (Exception ex) { Console.Error.WriteLine(ex); return 2; }
            }
            using (var server = new Loopback(assets, Api))
            {
                server.Start();
                var elapsed = Stopwatch.StartNew();
                bool exclusive = false;
                using (var other = new Loopback(assets, Api))
                {
                    try { other.Start(delegate(int seconds) { Check(seconds < 5, "Waited on an active listener"); }); }
                    catch (InvalidOperationException ex)
                    {
                        exclusive = ex.InnerException is SocketException && ex.Message.Contains(Address.Authority);
                    }
                }
                Check(exclusive, "A second listener claimed the same address");
                Check(elapsed.ElapsedMilliseconds < 6000, "Active listener detection took too long");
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
                Request("GET /api/proof", "Host: localhost:" + Address.Port + "\r\n", 403);
                Request("GET /", "", 403);
                Request("GET /", Host + "Origin: https://example.invalid\r\n", 403);
                Request("OPTIONS /api/state", Host, 405);
                Request("PUT /api/state", Local, 405);
                foreach (string headers in new[] { Host, Host + Marker, Host + Origin, Origin + Marker,
                    Host + Marker + "Origin: null\r\n", Host + Origin + "X-Noki-Trader: 0\r\n",
                    Host + Marker + "Origin: " + Loopback.Origin + ".invalid\r\n",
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
            CheckHandoff(assets);
            CheckRetry(assets);
            Console.WriteLine("Loopback tests passed: " + count + " HTTP requests, exclusive binding, startup retries and child restart.");
            return 0;
        }
    }
}
