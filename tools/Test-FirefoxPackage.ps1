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
    if ($files.Count -ne 0 -or (!$seen.Contains('META-INF/mozilla.rsa') -and !$seen.Contains('META-INF/cose.sig'))) {
        throw 'Missing source assets or Mozilla signature.'
    }
} finally { $zip.Dispose() }

# Matching the inputs and seeing signature filenames is insufficient. Let release
# Firefox enforce Mozilla signing on a permanent install in a disposable CI profile.
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'Permanent installation tests require a GitHub-hosted runner.'
}
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$listener.Start()
try { $port = $listener.LocalEndpoint.Port } finally { $listener.Stop() }
$endpoint = "http://127.0.0.1:$port"
$driver = Start-Process -FilePath (Join-Path $env:GECKOWEBDRIVER 'geckodriver.exe') -WindowStyle Hidden -PassThru -ArgumentList '--host','127.0.0.1','--port',$port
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
        'moz:firefoxOptions' = @{ args = @('-headless'); prefs = @{ 'xpinstall.signatures.required' = $true } }
    } } } | ConvertTo-Json -Depth 10
    $session = (Invoke-RestMethod "$endpoint/session" -NoProxy -Method Post -Body $options -ContentType application/json -TimeoutSec 90).value.sessionId
    $request = @{ addon = [Convert]::ToBase64String([IO.File]::ReadAllBytes($package.FullName)); temporary = $false } | ConvertTo-Json
    $result = Invoke-RestMethod "$endpoint/session/$session/moz/addon/install" -NoProxy -Method Post -Body $request -ContentType application/json -TimeoutSec 90
    if ($result.value -cne $gecko.id) { throw 'Firefox rejected the signed connector or installed an unexpected ID.' }
    Write-Host "Firefox accepted the permanent connector v$($manifest.version)."
} finally {
    try {
        if ($session) { $null = Invoke-RestMethod "$endpoint/session/$session" -NoProxy -Method Delete -TimeoutSec 30 }
    } finally {
        if (!$driver.HasExited) { $driver.Kill() }
        $driver.Dispose()
    }
}
