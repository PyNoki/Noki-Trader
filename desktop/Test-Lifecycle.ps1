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
    $report = Invoke-RestMethod "$base/api/connectors" -Method Post -Headers $headers -TimeoutSec 3
    if ($report.version -ne $state.version -or $report.links.Count -ne 0 -or
        ($report.PSObject.Properties.Name -join ',') -ne 'version,links') {
        throw 'Unexpected initial launcher status.'
    }
    foreach ($verb in 'link-edge-0_4_7-idle','link-chrome-0_4_6-idle','link-firefox-0_4_7-busy','link-chrome-0_4_7-busy') {
        $ack = Invoke-RestMethod "$base/api/$verb" -Method Post -Headers $headers -TimeoutSec 3
        if (!$ack.ok -or $ack.version -ne $state.version) { throw 'Missing bridge acknowledgement.' }
    }
    foreach ($verb in 'link-opera-0_4_7-idle','link-edge-0_4_7-idle-signed','link-firefox-0_04_7-idle','link-chrome-0_4_99999-idle','link-chrome-0_4_7-invalid') {
        try {
            Invoke-RestMethod "$base/api/$verb" -Method Post -Headers $headers -TimeoutSec 3 | Out-Null
            throw "Invalid connector report accepted ($verb)."
        } catch {
            if ([int]$_.Exception.Response.StatusCode -ne 404) { throw }
        }
    }
    $report = Invoke-RestMethod "$base/api/connectors" -Method Post -Headers $headers -TimeoutSec 3
    if ($report.links.Count -ne 3 -or ($report.links.browser -join ',') -ne 'chrome,edge,firefox' -or
        ($report.links.version -join ',') -ne '0.4.7,0.4.7,0.4.7' -or ($report.links.busy -join ',') -ne 'True,False,True' -or
        ($report.links[0].PSObject.Properties.Name -join ',') -ne 'browser,version,busy' -or
        ($report.links[2].PSObject.Properties.Name -join ',') -ne 'browser,version,busy,persistent' -or
        $report.links[2].persistent) { throw 'Unexpected launcher connection data.' }
    Invoke-RestMethod "$base/api/link-firefox-0_5_0-idle-signed" -Method Post -Headers $headers -TimeoutSec 3 | Out-Null
    $report = Invoke-RestMethod "$base/api/connectors" -Method Post -Headers $headers -TimeoutSec 3
    if (!$report.links[2].persistent -or $report.links[2].busy -or $report.links[2].version -ne '0.5.0') {
        throw 'Signed Firefox connector not recognized.'
    }
    Write-Host 'Recent dashboard connection reporting passed.'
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
