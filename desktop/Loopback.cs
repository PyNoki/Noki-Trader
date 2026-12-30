using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace TradeDashboard
{
    // One bodyless HTTP/1.1 request per connection. No filesystem access, proxy
    // support, CORS, or fallback routes. Only the supplied assets can be served.
    internal sealed class Loopback : IDisposable
    {
#if LOOPBACK_TESTS || UPDATE_TESTS
        // A real connector can poll /api/proof while the app is closed. Keep
        // the request-counting fixtures out of that browser's trusted origin.
        public const string Origin = "http://127.0.0.1:47863";
#else
        public const string Origin = "http://127.0.0.1:47853";
#endif
        private static readonly Uri Address = new Uri(Origin);
        private const int MaxClients = 16;
        private const int TimeoutMs = 4000;
        private const int MaxBindWaitSeconds = 180;
        private const uint HandleFlagInherit = 1;
        private const string Json = "application/json; charset=utf-8";

        private readonly Dictionary<string, byte[]> assets;
        private readonly Func<string, string> api;
        private readonly TcpListener listener = new TcpListener(IPAddress.Loopback, Address.Port);
        private readonly HashSet<TcpClient> clients = new HashSet<TcpClient>();
        private Thread thread;
        private volatile bool disposed;

        public Loopback(Dictionary<string, byte[]> assets, Func<string, string> api)
        {
            if (assets == null) throw new ArgumentNullException("assets");
            if (api == null) throw new ArgumentNullException("api");
            this.assets = new Dictionary<string, byte[]>(assets, StringComparer.Ordinal);
            this.api = api;
        }

        // .NET Framework's direct Process.Start can pass socket handles to the
        // updater or a browser. That keeps the old listener alive after exit.
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);

        private static bool? HasListener()
        {
            try
            {
                foreach (var endpoint in IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners())
                    if (endpoint.Port == Address.Port && (endpoint.Address.Equals(IPAddress.Loopback) ||
                        endpoint.Address.Equals(IPAddress.Any) || endpoint.Address.Equals(IPAddress.IPv6Any))) return true;
                return false;
            }
            catch (NetworkInformationException) { return null; }
            catch (System.Security.SecurityException) { return null; }
        }

        public void Start() { Start(null); }

        public void Start(Action<int> waiting)
        {
            var clock = Stopwatch.StartNew();
            int last = -1;
            while (true)
            {
                try { StartListener(); return; }
                catch (SocketException ex)
                {
                    if (ex.SocketErrorCode != SocketError.AddressAlreadyInUse &&
                        ex.SocketErrorCode != SocketError.AccessDenied) throw;

                    // A stopping process may still own the endpoint. Never
                    // enable SO_REUSEADDR or change the trusted local origin.
                    int elapsed = (int)(clock.ElapsedMilliseconds / 1000);
                    if (elapsed != last)
                    {
                        // Allow a short handoff. Only wait longer when Windows
                        // confirms there is no live listener on this endpoint.
                        bool? occupied = elapsed >= 2 ? HasListener() : false;
                        if (occupied == true)
                            throw new InvalidOperationException("Another application is listening on " + Address.Authority +
                                ". Close the other application and reopen Noki Trader.", ex);
                        if (elapsed >= MaxBindWaitSeconds || occupied == null ||
                            (elapsed >= 2 && ex.SocketErrorCode == SocketError.AccessDenied))
                            throw new InvalidOperationException("Windows did not release " + Address.Authority +
                                ". Check that the local port is available and reopen Noki Trader.", ex);
                        last = elapsed;
                        if (waiting != null) waiting(elapsed);
                    }
                    Thread.Sleep(200);
                }
            }
        }

        private void StartListener()
        {
            lock (clients)
            {
                if (disposed) throw new ObjectDisposedException("Loopback");
                if (thread != null) throw new InvalidOperationException("The dashboard is already running.");
                listener.ExclusiveAddressUse = true;
                try
                {
                    if (!SetHandleInformation(listener.Server.Handle, HandleFlagInherit, 0))
                        throw new System.ComponentModel.Win32Exception();
                    listener.Start(MaxClients);
                    thread = new Thread(Accept) { IsBackground = true, Name = "Noki Trader loopback" };
                    thread.Start();
                }
                catch
                {
                    listener.Stop();
                    throw;
                }
            }
        }

        private void Accept()
        {
            while (!disposed)
            {
                TcpClient client;
                try { client = listener.AcceptTcpClient(); }
                catch (ObjectDisposedException) { return; }
                catch (InvalidOperationException) { return; }
                catch (SocketException)
                {
                    if (disposed) return;
                    Thread.Sleep(100);
                    continue;
                }
                lock (clients)
                {
                    if (disposed || clients.Count >= MaxClients ||
                        !SetHandleInformation(client.Client.Handle, HandleFlagInherit, 0))
                    {
                        client.Close();
                        continue;
                    }
                    clients.Add(client);
                    if (!ThreadPool.QueueUserWorkItem(Serve, client))
                    {
                        clients.Remove(client);
                        client.Close();
                    }
                }
            }
        }

        public void Dispose()
        {
            lock (clients)
            {
                if (disposed) return;
                disposed = true;
                listener.Stop();
                foreach (TcpClient client in clients) client.Close();
            }
            if (thread != null && thread.IsAlive) thread.Join(1000);
        }

        private void Serve(object state)
        {
            var client = (TcpClient)state;
            try
            {
                using (NetworkStream stream = client.GetStream())
                {
                    stream.WriteTimeout = TimeoutMs;
                    Handle(stream);
                }
            }
            catch (IOException) { } // Client disconnected or timed out.
            catch (SocketException) { }
            catch (ObjectDisposedException) { }
            catch (InvalidOperationException) { } // Shutdown during GetStream.
            finally
            {
                lock (clients) clients.Remove(client);
                client.Close();
            }
        }

        private static string[] ReadHeaders(NetworkStream stream)
        {
            var clock = Stopwatch.StartNew();
            byte[] buffer = new byte[16384];
            int used = 0;
            while (used < buffer.Length)
            {
                int remaining = TimeoutMs - (int)clock.ElapsedMilliseconds;
                if (remaining <= 0) return null;
                stream.ReadTimeout = remaining;
                int read = stream.Read(buffer, used, buffer.Length - used);
                if (read <= 0) return null;
                int end = used + read;
                for (int i = used; i < end; i++)
                {
                    int b = buffer[i];
                    if (b > 126 || (b < 32 && b != 9 && b != 13 && b != 10)) return null;
                    if (i < 3 || b != 10 || buffer[i - 1] != 13 || buffer[i - 2] != 10 || buffer[i - 3] != 13) continue;
                    if (i + 1 != end) return null; // Reject bodies and pipelined requests.
                    return Encoding.ASCII.GetString(buffer, 0, i - 3)
                        .Split(new[] { "\r\n" }, StringSplitOptions.None);
                }
                used = end;
            }
            return null;
        }

        private void Handle(NetworkStream stream)
        {
            string[] lines = ReadHeaders(stream);
            if (lines == null || lines.Length > 65) { Error(stream, "400 Bad Request"); return; }
            string[] request = lines[0].Split(' ');
            if (request.Length != 3 || request[2] != "HTTP/1.1" || request[1].Length > 512 ||
                !Regex.IsMatch(request[1], @"\A/[a-zA-Z0-9_./-]*\z"))
            { Error(stream, "400 Bad Request"); return; }

            var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (int i = 1; i < lines.Length; i++)
            {
                int colon = lines[i].IndexOf(':');
                if (colon <= 0 || lines[i].IndexOfAny(new[] { '\r', '\n' }) >= 0)
                { Error(stream, "400 Bad Request"); return; }
                string name = lines[i].Substring(0, colon);
                if (!Regex.IsMatch(name, @"\A[A-Za-z0-9_-]+\z") || headers.ContainsKey(name))
                { Error(stream, "400 Bad Request"); return; }
                headers.Add(name, lines[i].Substring(colon + 1).Trim(' ', '\t'));
            }
            string host, length, origin, marker;
            if (!headers.TryGetValue("Host", out host) || host != Address.Authority)
            { Error(stream, "403 Forbidden"); return; }
            if (headers.ContainsKey("Transfer-Encoding") || headers.ContainsKey("Expect") ||
                headers.ContainsKey("Upgrade") || (headers.TryGetValue("Content-Length", out length) && length != "0"))
            { Error(stream, "400 Bad Request"); return; }

            string method = request[0], path = request[1];
            // The extension verifies this one read-only response before trusting
            // the host. Ordinary web origins receive no cross-origin read grant.
            if (method == "GET" && path == "/api/proof") { Call(stream, "proof"); return; }
            headers.TryGetValue("Origin", out origin);
            if (origin != null && origin != Origin) { Error(stream, "403 Forbidden"); return; }
            if (method == "POST")
            {
                if (origin != Origin || !headers.TryGetValue("X-Noki-Trader", out marker) || marker != "1")
                { Error(stream, "403 Forbidden"); return; }
                if (!Regex.IsMatch(path, @"\A/api/[A-Za-z][A-Za-z0-9_-]{0,63}\z"))
                { Error(stream, "404 Not Found"); return; }
                Call(stream, path.Substring(5));
                return;
            }
            if (method != "GET") { Error(stream, "405 Method Not Allowed"); return; }
            string key = path == "/" ? "dashboard.html" : path.Substring(1);
            byte[] bytes;
            if (key.StartsWith("api/", StringComparison.Ordinal) ||
                !Regex.IsMatch(key, @"\A[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*\z") ||
                !assets.TryGetValue(key, out bytes) || bytes == null)
            { Error(stream, "404 Not Found"); return; }
            Respond(stream, "200 OK", Mime(key), bytes);
        }

        private void Call(NetworkStream stream, string verb)
        {
            if (disposed) return;
            string json;
            try { json = api(verb); }
            catch (Exception) { Error(stream, "500 Internal Server Error"); return; }
            if (json == null) { Error(stream, "404 Not Found"); return; }
            Respond(stream, "200 OK", Json, Encoding.UTF8.GetBytes(json));
        }

        private static string Mime(string key)
        {
            switch (Path.GetExtension(key).ToLowerInvariant())
            {
                case ".html": return "text/html; charset=utf-8";
                case ".css": return "text/css; charset=utf-8";
                case ".js": return "text/javascript; charset=utf-8";
                case ".json": return Json;
                case ".png": return "image/png";
                case ".svg": return "image/svg+xml";
                case ".ico": return "image/x-icon";
                case ".woff2": return "font/woff2";
                case ".md": case ".txt": return "text/plain; charset=utf-8";
                default: return "application/octet-stream";
            }
        }

        private static void Error(NetworkStream stream, string status)
        {
            Respond(stream, status, Json, Encoding.UTF8.GetBytes("{\"error\":\"" + status + "\"}"));
        }

        private static void Respond(NetworkStream stream, string status, string type, byte[] data)
        {
            string header = "HTTP/1.1 " + status + "\r\nContent-Type: " + type +
                "\r\nContent-Length: " + data.Length + "\r\nConnection: close\r\nCache-Control: no-store\r\n" +
                "Content-Security-Policy: default-src 'self'; object-src 'none'; base-uri 'none'; " +
                "frame-src 'none'; frame-ancestors 'none'; form-action 'none'\r\n" +
                "X-Frame-Options: DENY\r\nX-Content-Type-Options: nosniff\r\n" +
                "Cross-Origin-Resource-Policy: same-origin\r\nReferrer-Policy: same-origin\r\n\r\n";
            byte[] bytes = Encoding.ASCII.GetBytes(header);
            stream.Write(bytes, 0, bytes.Length);
            stream.Write(data, 0, data.Length);
        }
    }
}
