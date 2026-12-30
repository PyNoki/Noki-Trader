# Exercise the real updater and restart against a local old version, without
# contacting GitHub, opening a browser or touching the user's installation.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Executable)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$path = (Resolve-Path -LiteralPath $Executable).Path
$meta = [Diagnostics.FileVersionInfo]::GetVersionInfo($path)
if ($meta.Comments -cne 'Noki Trader isolated update test' -or $meta.ProductName -cne 'Noki Trader') {
    throw 'Test-Update requires a dedicated UPDATE_TESTS build.'
}
$port = 47863
$base = "http://127.0.0.1:$port"
$headers = @{ Origin=$base; 'X-Noki-Trader'='1' }
$id = [Guid]::NewGuid().ToString('N')
$work = [IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetTempPath()) "NokiTrader-UpdateTest-$id"))
$target = Join-Path $work 'NokiTrader.exe'
$backup = Join-Path $work 'NokiTrader.previous.exe'
$stage = Join-Path $work "NokiTrader.update-$id.exe"
$source = Join-Path $work 'Old.cs'

function Start-UpdateFixture([string]$File, [string]$Arguments) {
    $start = [Diagnostics.ProcessStartInfo]::new($File, $Arguments)
    $start.WorkingDirectory = $work
    $start.UseShellExecute = $false
    $start.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $start.CreateNoWindow = $true
    $start.EnvironmentVariables['TEMP'] = $work
    $start.EnvironmentVariables['TMP'] = $work
    [Diagnostics.Process]::Start($start)
}

$old = $child = $listening = $null
$clients = @()
$null = New-Item -ItemType Directory -Path $work
try {
    # The old listener closes each response first. The test client deliberately
    # leaves some connections half-open until the new host starts binding.
    [IO.File]::WriteAllText($source, @"
using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Reflection;
[assembly: AssemblyProduct("Noki Trader")]
[assembly: AssemblyVersion("0.4.1.0")]
[assembly: AssemblyFileVersion("0.4.1.0")]
class Old {
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);

    static int Main(string[] args) {
        if (args.Length != 2) return 1; // Unexpected rollback.
        var server = new TcpListener(IPAddress.Loopback, $port);
        server.ExclusiveAddressUse = true;
        try { server.Start(); }
        catch (SocketException e) { return e.ErrorCode; }
        using (var listening = EventWaitHandle.OpenExisting(@"Local\NokiTrader.TestListening." + args[0]))
        using (var ready = new EventWaitHandle(false, EventResetMode.ManualReset, @"Local\NokiTrader.Update." + args[0])) {
            listening.Set();
            for (int i = 0; i < 6; i++) {
                using (var client = server.AcceptTcpClient()) {
                    client.ReceiveTimeout = 4000;
                    var stream = client.GetStream();
                    var input = new StreamReader(stream);
                    if (input.ReadLine() != "GET / HTTP/1.1") return 2;
                    while (!String.IsNullOrEmpty(input.ReadLine())) {}
                    var response = Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
                    stream.Write(response, 0, response.Length);
                    client.Client.Shutdown(SocketShutdown.Send);
                }
            }
            // Reproduce old .NET Framework launches which pass an inheritable
            // listener to the updater. Only the updater can break this chain.
            if (!SetHandleInformation(server.Server.Handle, 1, 1)) return 3;
            var path = Path.Combine(Environment.CurrentDirectory, "NokiTrader.update-" + args[0] + ".exe");
            var command = "--apply-update " + Process.GetCurrentProcess().Id + " " + args[1];
            using (var helper = Process.Start(new ProcessStartInfo(path, command) { UseShellExecute = false })) {
                if (!ready.WaitOne(20000) || helper.HasExited) return 4;
            }
            server.Stop();
            return 0;
        }
    }
}
"@)
    $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    & $compiler /nologo /target:winexe "/out:$target" $source
    if ($LASTEXITCODE -ne 0) { throw 'Could not compile the old version fixture.' }
    $original = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash
    $digest = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
    Copy-Item -LiteralPath $path -Destination $stage
    $listening = [Threading.EventWaitHandle]::new($false, 'ManualReset', "Local\NokiTrader.TestListening.$id")
    $old = Start-UpdateFixture $target "$id $digest"
    if (-not $listening.WaitOne(6000)) {
        if ($old.HasExited) { throw "Old listener failed on port $port (code $($old.ExitCode)). Check for an existing host or lingering connections." }
        throw 'Old listener did not start.'
    }
    $request = [Text.Encoding]::ASCII.GetBytes("GET / HTTP/1.1`r`nHost: 127.0.0.1:$port`r`nConnection: close`r`n`r`n")
    for ($i = 0; $i -lt 6; $i++) {
        $client = [Net.Sockets.TcpClient]::new('127.0.0.1', $port)
        $clients += $client
        $client.ReceiveTimeout = 4000
        $stream = $client.GetStream()
        $stream.Write($request, 0, $request.Length)
        $reader = [IO.StreamReader]::new($stream)
        if (-not $reader.ReadToEnd().EndsWith("`r`n`r`nok")) { throw 'Old host response missing.' }
        if ($i -lt 3) { $client.Close() }
    }

    if (-not $old.WaitForExit(24000)) { throw 'The updater did not release the old application.' }
    if ($old.ExitCode -ne 0) { throw "The old application could not hand off to the updater (code $($old.ExitCode))." }
    Start-Sleep -Milliseconds 1200
    foreach ($client in $clients) { $client.Close() }
    # The original helper can delegate the install. Only a restarted host that
    # confirmed startup and outlived all helpers can remove the staging EXE.
    $clock = [Diagnostics.Stopwatch]::StartNew()
    while (Test-Path -LiteralPath $stage) {
        if ($clock.Elapsed.TotalSeconds -ge 220) { throw 'Startup or staged update cleanup timed out.' }
        if ($clock.Elapsed.TotalSeconds -gt 5 -and -not (Test-Path -LiteralPath $backup)) {
            throw 'The updater did not install the staged version or rolled back.'
        }
        Start-Sleep -Milliseconds 200
    }
    if ((Get-FileHash -LiteralPath $target).Hash -ne $digest -or (Get-FileHash -LiteralPath $backup).Hash -ne $original) {
        throw 'The installed executable or previous version has the wrong hash.'
    }
    $state = Invoke-RestMethod "$base/api/state" -Method Post -Headers $headers -TimeoutSec 3
    if ($state.folder -notmatch '\\NokiTrader-Test-(\d+)\\Connector$') { throw 'Expected a restarted test host.' }
    $candidate = [Diagnostics.Process]::GetProcessById([int]$Matches[1])
    if ($candidate.MainModule.FileName -ne $target) { throw 'Unexpected host process.' }
    $child = $candidate
    $null = $child.Handle # Retain the process handle to read ExitCode after shutdown on Windows PowerShell.
    if ($state.version -ne ([Version]$meta.FileVersion).ToString(3) -or $state.dashboardRequested -ne $true -or
        $state.phase -ne 'updated' -or $state.trayVisible -ne $false) {
        throw 'The installed version did not request the dashboard after startup.'
    }
    try { Invoke-RestMethod "$base/api/exit-test" -Method Post -Headers $headers -TimeoutSec 3 | Out-Null }
    catch { Write-Verbose $_.Exception.Message } # The listener can close before the final response.
    if (-not $child.WaitForExit(8000)) { throw 'The updated host did not exit.' }
    if ($child.ExitCode -ne 0) { throw "The updated host failed during shutdown (code $($child.ExitCode))." }
    Write-Host "Desktop update to $($state.version) passed with recent HTTP traffic, backup, dashboard request and cleanup."
} finally {
    foreach ($client in $clients) { $client.Close() }
    foreach ($proc in $old, $child) {
        if ($proc) {
            if (-not $proc.HasExited) { $proc.Kill(); $proc.WaitForExit() }
            $proc.Dispose()
        }
    }
    # Also catch a restart that failed before returning its PID through /api/state.
    foreach ($proc in (Get-Process -Name 'NokiTrader',"NokiTrader.update-$id" -ErrorAction SilentlyContinue)) {
        if ($proc.Path -in $target, $stage -and -not $proc.HasExited) { $proc.Kill(); $proc.WaitForExit() }
    }
    if ($listening) { $listening.Dispose() }
    $folder = Get-Item -LiteralPath $work
    if ($folder.FullName -eq $work -and -not ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        Remove-Item -LiteralPath $work -Recurse -Force
    }
}
