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
