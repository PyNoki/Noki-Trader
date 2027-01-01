#Requires -Version 7.3
# Build only from a desktop executable compiled in this checkout.
[CmdletBinding()]
param(
    [string]$Executable = (Join-Path $PSScriptRoot '..\dist\NokiTrader.exe'),
    [string]$Destination = (Join-Path $PSScriptRoot ('..\dist\firefox-' + [Guid]::NewGuid().ToString('N')))
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path -Parent $PSScriptRoot
$exe = Get-Item -LiteralPath $Executable
$version = (Get-Content -LiteralPath (Join-Path $root 'manifest.json') -Raw | ConvertFrom-Json).version
if ($version -cnotmatch '^\d+\.\d+\.\d+$' -or $exe.VersionInfo.ProductName -cne 'Noki Trader' -or
    $exe.VersionInfo.ProductVersion -cne $version) { throw 'Rebuild NokiTrader.exe before packaging.' }

$destinationPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination)
# Always use a fresh source directory so stale files cannot reach Mozilla.
$null = New-Item -ItemType Directory -Path $destinationPath
$source = Join-Path $destinationPath 'source'
$null = New-Item -ItemType Directory -Path (Join-Path $source 'icons')
$names = @(
    'manifest.json','bridge.js','dashboard.html','desk.css','desk.js','engine.js','feed.js',
    'links.js','session.js','worker.js','backup.js','live-control.js','trade-host.js',
    'updates.js','update-panel.js','desktop-client.js','localhost-bridge.js','desktop-panel.js',
    'channel.json','icons/mark-16.png','icons/mark-32.png','icons/mark-48.png','icons/mark-128.png'
)
$assembly = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes($exe.FullName))
$payload = [IO.Compression.ZipArchive]::new($assembly.GetManifestResourceStream('payload.zip'))
try {
    foreach ($name in $names) {
        $key = if ($name -ceq 'manifest.json') { 'firefox-manifest.json' } else { $name }
        $entry = $payload.GetEntry($key)
        if (!$entry -or !$entry.Length) { throw "Missing desktop asset $key." }
        $target = Join-Path $source $name
        if ($name.EndsWith('.png')) {
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target)
            continue
        }
        $reader = [IO.StreamReader]::new($entry.Open())
        try { $text = $reader.ReadToEnd() } finally { $reader.Dispose() }
        if ($name -ceq 'manifest.json') {
            $manifest = $text | ConvertFrom-Json
            $gecko = $manifest.browser_specific_settings.gecko
            if ($manifest.version -cne $version -or $gecko.id -cne 'noki-trader@pynoki.github.io' -or
                $manifest.background.scripts -cnotcontains 'worker.js' -or $manifest.permissions -contains 'sidePanel') {
                throw 'Unexpected Firefox connector manifest.'
            }
            # Stable ordering across the Windows PowerShell and pwsh desktop builds.
            $sidebar = $manifest.sidebar_action
            $manifest.sidebar_action = [ordered]@{
                default_title = $sidebar.default_title
                default_panel = $sidebar.default_panel
                default_icon = $sidebar.default_icon
                open_at_install = $sidebar.open_at_install
            }
            $manifest.permissions = @($manifest.permissions) + 'nativeMessaging'
            $manifest.browser_specific_settings.gecko = [ordered]@{
                id = $gecko.id
                strict_min_version = '140.0'
                update_url = 'https://raw.githubusercontent.com/PyNoki/Noki-Trader/firefox-updates/updates.json'
                data_collection_permissions = @{
                    required = @('browsingActivity','websiteContent','websiteActivity','searchTerms')
                }
            }
            $manifest | Add-Member -NotePropertyName incognito -NotePropertyValue 'not_allowed'
            $text = $manifest | ConvertTo-Json -Depth 30
        }
        [IO.File]::WriteAllText($target, $text.Replace([Environment]::NewLine, [string][char]10))
    }
} finally { $payload.Dispose() }

$worker = Get-Content -Raw -LiteralPath (Join-Path $source 'worker.js')
if (!$worker.Contains('sendNativeMessage') -or !$worker.Contains('com.pynoki.noki_trader')) {
    throw 'The persistent connector needs the Noki Trader native messaging host.'
}
$archive = Join-Path $destinationPath "NokiTrader-Firefox-$version-submission.zip"
$package = [IO.Compression.ZipFile]::Open($archive, [IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($name in $names) {
        $entry = $package.CreateEntry($name)
        $entry.LastWriteTime = [DateTimeOffset]::new(2000,1,1,0,0,0,[TimeSpan]::Zero)
        $stream = $entry.Open()
        try { $stream.Write([IO.File]::ReadAllBytes((Join-Path $source $name))) } finally { $stream.Dispose() }
    }
} finally { $package.Dispose() }
Write-Host "Submission for Mozilla signing only: $archive"
