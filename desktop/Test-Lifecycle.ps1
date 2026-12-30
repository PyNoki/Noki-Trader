# Run the actual Windows message loop. A responsive host alone does not prove
# that ExitThread released the tray menu, listener, and update handoff cleanly.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Executable)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$path = (Resolve-Path -LiteralPath $Executable).Path
$base = 'http://127.0.0.1:47853'
$headers = @{ Origin=$base; 'X-Noki-Trader'='1' }
$start = [Diagnostics.ProcessStartInfo]::new($path, '--test-host')
$start.UseShellExecute = $false
$start.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
$start.CreateNoWindow = $true
$start.RedirectStandardError = $true
$child = [Diagnostics.Process]::Start($start)
try {
    $diagnostic = $child.StandardError.ReadToEndAsync()
    $state = $null
    $clock = [Diagnostics.Stopwatch]::StartNew()
    while (-not $child.HasExited -and $clock.ElapsedMilliseconds -lt 12000) {
        try {
            $state = Invoke-RestMethod "$base/api/state" -Method Post -Headers $headers -TimeoutSec 2
            break
        } catch { Start-Sleep -Milliseconds 150 }
    }
    if (-not $state -or -not $state.folder.EndsWith("\NokiTrader-Test-$($child.Id)\Connector")) {
        throw 'Expected an isolated Noki Trader test host. Check that the desktop app is closed.'
    }
    if ($state.dashboardRequested -or $state.trayVisible -or $state.phase -ne 'idle') {
        throw 'A test host must be ready without opening a browser, checking for updates or showing an icon.'
    }
    foreach ($verb in 'startupOff','startupOn') {
        $wanted = $verb -eq 'startupOn'
        Invoke-RestMethod "$base/api/$verb" -Method Post -Headers $headers -TimeoutSec 3 | Out-Null
        $clock.Restart()
        do {
            Start-Sleep -Milliseconds 75
            $state = Invoke-RestMethod "$base/api/state" -Method Post -Headers $headers -TimeoutSec 3
        } while ($state.startupCheck -ne $wanted -and $clock.ElapsedMilliseconds -lt 3000)
        $path = Join-Path (Split-Path -Parent $state.folder) 'startup-check.txt'
        if ($state.startupCheck -ne $wanted -or -not $state.startupConfigured -or
            (Get-Content -LiteralPath $path -Raw) -ne $verb.Substring(7)) { throw 'Startup check setting did not persist.' }
    }
    # The listener may close before sending the final response.
    try { Invoke-RestMethod "$base/api/exit-test" -Method Post -Headers $headers -TimeoutSec 3 | Out-Null }
    catch { Write-Verbose $_.Exception.Message }
    if (-not $child.WaitForExit(8000)) { throw 'The Noki Trader test host did not exit.' }
    $child.WaitForExit()
    if ($child.ExitCode -ne 0) {
        throw "Desktop shutdown failed ($($child.ExitCode)). $($diagnostic.Result)"
    }
    Write-Host 'Desktop lifecycle passed. The tray and loopback host exited cleanly.'
} finally {
    if (-not $child.HasExited) {
        $child.Kill()
        $child.WaitForExit()
    }
    $child.Dispose()
}
