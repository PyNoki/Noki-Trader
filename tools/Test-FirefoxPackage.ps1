#Requires -Version 7.3
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Source,
    [Parameter(Mandatory)][string]$Xpi
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$package = Get-Item -LiteralPath $Xpi
$path = (Get-Item -LiteralPath $Source).FullName
$manifest = Get-Content -Raw -LiteralPath (Join-Path $path 'manifest.json') | ConvertFrom-Json
$gecko = $manifest.browser_specific_settings.gecko
if ($gecko.id -cne 'noki-trader@pynoki.github.io' -or $gecko.strict_min_version -cne '140.0' -or
    $gecko.update_url -cne 'https://raw.githubusercontent.com/PyNoki/Noki-Trader/firefox-updates/updates.json' -or
    $manifest.permissions -cnotcontains 'nativeMessaging' -or $package.Length -gt 8MB) {
    throw 'Unexpected Firefox package or update channel.'
}
$files = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
foreach ($file in Get-ChildItem -LiteralPath $path -File -Recurse -Force) {
    $null = $files.Add([IO.Path]::GetRelativePath($path, $file.FullName).Replace('\','/'))
}
$zip = [IO.Compression.ZipFile]::OpenRead($package.FullName)
try {
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($entry in $zip.Entries) {
        $name = $entry.FullName
        if (!$seen.Add($name)) { throw 'Duplicate file in XPI.' }
        if ($name -cmatch '^META-INF/(?:mozilla\.(?:rsa|sf)|cose\.(?:manifest|sig)|manifest\.mf)$') { continue }
        if ($name -cin @('icons/','META-INF/') -and !$entry.Length) { continue }
        if (!$files.Remove($name)) { throw 'Unexpected file in XPI.' }
        $expected = Get-Item -LiteralPath (Join-Path $path $name)
        if ($entry.Length -ne $expected.Length) { throw "XPI file size mismatch for $name." }
        $stream = $entry.Open()
        try { $hash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash } finally { $stream.Dispose() }
        if ($hash -cne (Get-FileHash -LiteralPath $expected.FullName).Hash) { throw "XPI file mismatch for $name." }
    }
    if ($files.Count -ne 0) { throw "Missing XPI files: $($files -join ', ')." }
    if (!$seen.Contains('META-INF/mozilla.rsa') -and !$seen.Contains('META-INF/cose.sig')) {
        throw 'Missing source assets or Mozilla signature.'
    }
} finally { $zip.Dispose() }

# Matching the inputs and seeing signature filenames is insufficient. Let release
# Firefox enforce Mozilla signing on a permanent install in a disposable CI profile.
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'Permanent installation tests require a GitHub-hosted runner.'
}

function Test-DashboardConnection([string]$SessionUrl, [string]$Version) {
    # This is a clean hosted runner. Use the real extension and native host, but
    # run the dashboard in test mode so it won't launch a second default browser.
    $exe = (Get-Item -LiteralPath (Join-Path $PSScriptRoot '..\dist\NokiTrader.exe')).FullName
    $root = Join-Path $env:LOCALAPPDATA 'NokiTrader'
    $registration = 'HKCU:\Software\Mozilla\NativeMessagingHosts\com.pynoki.noki_trader'
    if ((Test-Path -LiteralPath $root) -or (Test-Path -LiteralPath $registration)) {
        throw 'Expected a clean Windows account for the browser test.'
    }
    $base = 'http://127.0.0.1:47853'
    $headers = @{Origin=$base; 'X-Noki-Trader'='1'}
    $enable = Start-Process -FilePath $exe -ArgumentList '--enable-firefox' -WindowStyle Hidden -Wait -PassThru
    if ($enable.ExitCode) { throw 'Failed to register the Firefox host.' }
    $trader = $null
    try {
        $trader = Start-Process -FilePath $exe -ArgumentList '--test-host' -WindowStyle Hidden -PassThru
        $state = $null
        for ($attempt = 0; $attempt -lt 60 -and !$trader.HasExited; ++$attempt) {
            try {
                $state = Invoke-RestMethod "$base/api/state" -NoProxy -Method Post -Headers $headers -TimeoutSec 2
                break
            } catch { Start-Sleep -Milliseconds 200 }
        }
        if (!$state -or !$state.folder.EndsWith("\NokiTrader-Test-$($trader.Id)\Connector") -or $state.version -cne $Version) {
            throw 'Expected the matching Trader test host.'
        }
        # The test host writes to a temporary root. Mirror its current session
        # file in the normal native host location on this disposable runner.
        $folder = New-Item -ItemType Directory -Path (Join-Path $root 'Connector')
        Copy-Item -LiteralPath (Join-Path $state.folder 'noki-install.json') -Destination $folder.FullName
        $navigation = @{url="$base/"} | ConvertTo-Json
        $null = Invoke-RestMethod "$SessionUrl/url" -Method Post -Body $navigation -NoProxy -ContentType application/json -TimeoutSec 30
        for ($attempt = 0; $attempt -lt 40; ++$attempt) {
            $report = Invoke-RestMethod "$base/api/connectors" -NoProxy -Method Post -Headers $headers -TimeoutSec 3
            if ($report.links.Count -eq 1) {
                $link = $report.links[0]
                if ($link.browser -cne 'firefox' -or !$link.persistent -or $link.version -cne $Version -or $link.busy) {
                    throw 'Unexpected connector reported after Firefox restart.'
                }
                Write-Host "Firefox connected through the native host. The launcher API reported persistent Firefox v$Version."
                return
            }
            Start-Sleep -Milliseconds 500
        }
        throw 'No signed Firefox dashboard connection after restart.'
    } finally {
        if ($trader -and !$trader.HasExited) {
            try { $null = Invoke-RestMethod "$base/api/exit-test" -NoProxy -Method Post -Headers $headers -TimeoutSec 3 } catch {}
            if (!$trader.WaitForExit(5000)) { $trader.Kill() }
        }
        $disable = Start-Process -FilePath $exe -ArgumentList '--disable-firefox' -WindowStyle Hidden -Wait -PassThru
        if ($disable.ExitCode -or (Test-Path -LiteralPath $registration)) { throw 'Failed to remove the test Firefox host.' }
    }
}

$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$marionette = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$listener.Start()
try {
    $marionette.Start()
    $port = $listener.LocalEndpoint.Port
    $browserPort = $marionette.LocalEndpoint.Port
} finally { $listener.Stop(); $marionette.Stop() }
$endpoint = "http://127.0.0.1:$port"
$profilePath = (New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP ("test-firefox-" + [guid]::NewGuid().ToString('N')))).FullName
$driver = Start-Process -FilePath (Join-Path $env:GECKOWEBDRIVER 'geckodriver.exe') -WindowStyle Hidden -PassThru -ArgumentList '--host','127.0.0.1','--port',$port,'--marionette-port',$browserPort
$session = $null
try {
    for ($attempt=0; $attempt -lt 50; ++$attempt) {
        if ($driver.HasExited) { throw 'Could not start GeckoDriver.' }
        try {
            if ((Invoke-RestMethod "$endpoint/status" -NoProxy -TimeoutSec 2).value.ready) { break }
        } catch { Start-Sleep -Milliseconds 200 }
    }
    $options = @{ capabilities = @{ alwaysMatch = @{
        browserName = 'firefox'
        'moz:firefoxOptions' = @{ args = @('-headless','-profile',$profilePath); prefs = @{ 'xpinstall.signatures.required' = $true } }
    } } } | ConvertTo-Json -Depth 10
    $session = (Invoke-RestMethod "$endpoint/session" -NoProxy -Method Post -Body $options -ContentType application/json -TimeoutSec 90).value.sessionId
    $request = @{ addon = [Convert]::ToBase64String([IO.File]::ReadAllBytes($package.FullName)); temporary = $false } | ConvertTo-Json
    $result = Invoke-RestMethod "$endpoint/session/$session/moz/addon/install" -NoProxy -Method Post -Body $request -ContentType application/json -TimeoutSec 90
    if ($result.value -cne $gecko.id) { throw 'Firefox rejected the signed connector or installed an unexpected ID.' }
    Write-Host "Firefox accepted the permanent connector v$($manifest.version)."

    # Reopen the same disposable profile without sending the package a second time.
    $null = Invoke-RestMethod "$endpoint/session/$session" -NoProxy -Method Delete -TimeoutSec 30
    $session = $null
    $session = (Invoke-RestMethod "$endpoint/session" -NoProxy -Method Post -Body $options -ContentType application/json -TimeoutSec 90).value.sessionId
    $state = Get-Content -LiteralPath (Join-Path $profilePath 'extensions.json') -Raw | ConvertFrom-Json -AsHashtable
    $installed = @($state.addons | Where-Object id -CEQ $gecko.id)
    if ($installed.Count -ne 1 -or !$installed[0].active -or $installed[0].version -cne $manifest.version -or $installed[0].signedState -lt 2) {
        throw 'Firefox did not retain the active signed connector across restart.'
    }
    Write-Host 'Firefox retained the active signed connector after restart.'
    Test-DashboardConnection "$endpoint/session/$session" $manifest.version
} finally {
    try {
        if ($session) { $null = Invoke-RestMethod "$endpoint/session/$session" -NoProxy -Method Delete -TimeoutSec 30 }
    } finally {
        if (!$driver.HasExited) { $driver.Kill() }
        $driver.Dispose()
    }
}
