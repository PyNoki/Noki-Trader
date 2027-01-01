# Build with Windows PowerShell 5.1 or PowerShell 7 and .NET Framework 4.x.
[CmdletBinding()]
param(
    [switch]$Test,
    [string]$OutputPath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) {
    throw 'The 64-bit .NET Framework C# compiler is required.'
}
if (-not $OutputPath) { $OutputPath = Join-Path $root 'dist\NokiTrader.exe' }
$OutputPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputPath)
if ([IO.Path]::GetExtension($OutputPath) -ne '.exe') { throw 'OutputPath must name an .exe file.' }

Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$manifest = Get-Content -LiteralPath (Join-Path $root 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = [string]$manifest.version
if ($version -cnotmatch '^(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2}$' -or
    $version -eq '0.0.0' -or ($version.Split('.') | Where-Object { [int]$_ -gt 65534 })) {
    throw 'Expected an X.Y.Z version in manifest.json suitable for a Windows assembly.'
}
$fileVersion = "$version.0"

# Explicit payload list. No recursive project packaging, dev scripts or local settings.
$assets = @(
    'manifest.json', 'README.md', 'channel.json', 'bridge.js', 'dashboard.html',
    'desk.css', 'desk.js', 'engine.js', 'feed.js', 'links.js', 'session.js', 'worker.js',
    'backup.js', 'live-control.js', 'trade-host.js', 'updates.js', 'update-panel.js',
    'desktop-client.js', 'localhost-bridge.js', 'desktop-panel.js'
)
$icons = Get-Item -LiteralPath (Join-Path $root 'icons')
if (-not $icons.PSIsContainer -or ($icons.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Expected a regular icons directory.'
}
$assets += @(Get-ChildItem -LiteralPath $icons.FullName -File | Where-Object {
    $_.Name -match '^[a-z0-9_-][a-z0-9_.-]*\.png$'
} | ForEach-Object { 'icons/' + $_.Name })
$declared = @($manifest.background.service_worker) + @($manifest.icons.PSObject.Properties.Value)
foreach ($script in $manifest.content_scripts) {
    foreach ($property in $script.PSObject.Properties) {
        if ($property.Name -in 'js', 'css') { $declared += $property.Value }
    }
}
foreach ($name in $declared) {
    if ($assets -cnotcontains $name) { throw "Unapproved asset in manifest.json ($name)." }
}

# Keep permissions and Trade match patterns in sync. Firefox uses event pages
# and a sidebar instead of the Chromium service worker and side panel.
function New-FirefoxManifest {
    $firefox=Get-Content -LiteralPath (Join-Path $root 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $firefox.PSObject.Properties.Remove('minimum_chrome_version')
    $firefox.PSObject.Properties.Remove('side_panel')
    $firefox.permissions=@($firefox.permissions | Where-Object { $_ -ne 'sidePanel' })
    $firefox.background = [pscustomobject]@{scripts=@('links.js','engine.js','backup.js','worker.js')}
    $firefox | Add-Member -NotePropertyName 'sidebar_action' -NotePropertyValue @{
        default_title='Noki Trader'
        default_panel='dashboard.html?panel=1'
        default_icon='icons/mark-32.png'
        open_at_install=$false
    }
    $firefox | Add-Member -NotePropertyName 'browser_specific_settings' -NotePropertyValue @{
        gecko=@{ id='noki-trader@pynoki.github.io'; strict_min_version='139.0' }
    }
    return ($firefox | ConvertTo-Json -Depth 30)
}

function New-NokiPayload([string]$Path) {
    $zip = [IO.Compression.ZipFile]::Open($Path, [IO.Compression.ZipArchiveMode]::Create)
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes((New-FirefoxManifest))
        $entry = $zip.CreateEntry('firefox-manifest.json',[IO.Compression.CompressionLevel]::Optimal)
        $entry.LastWriteTime = [DateTimeOffset]::new(2000, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
        $stream=$entry.Open()
        try { $stream.Write($bytes,0,$bytes.Length) } finally { $stream.Dispose() }
        foreach ($name in ($assets | Sort-Object)) {
            $file = Get-Item -LiteralPath (Join-Path $root $name)
            if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                throw "Expected a regular file ($name)."
            }
            $entry = $zip.CreateEntry($name, [IO.Compression.CompressionLevel]::Optimal)
            $entry.LastWriteTime = [DateTimeOffset]::new(2000, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
            $source = $file.OpenRead()
            try {
                $destination = $entry.Open()
                try { $source.CopyTo($destination) } finally { $destination.Dispose() }
            } finally {
                $source.Dispose()
            }
        }
    } finally {
        $zip.Dispose()
    }
}

function New-NokiIcon([string]$Path) {
    # Include the notification area and taskbar sizes directly in the executable.
    $sizes = @(16, 32, 48, 128)
    $offset = 6 + 16 * $sizes.Count
    $images = @{}
    $writer = [IO.BinaryWriter]::new([IO.File]::Create($Path))
    try {
        $writer.Write([byte[]]@(0,0,1,0,$sizes.Count,0))
        foreach ($size in $sizes) {
            $name = $size.ToString()
            $png = [IO.File]::ReadAllBytes((Join-Path $root $manifest.icons.$name))
            if ($png.Length -lt 24 -or
                [BitConverter]::ToString($png, 0, 16) -ne '89-50-4E-47-0D-0A-1A-0A-00-00-00-0D-49-48-44-52' -or
                [Net.IPAddress]::NetworkToHostOrder([BitConverter]::ToInt32($png, 16)) -ne $size -or
                [Net.IPAddress]::NetworkToHostOrder([BitConverter]::ToInt32($png, 20)) -ne $size) {
                throw "Invalid program icon at size $size."
            }
            $images[$size] = $png
            $writer.Write([byte[]]@($size,$size,0,0,1,0,32,0))
            $writer.Write([int]$png.Length)
            $writer.Write([int]$offset)
            $offset += $png.Length
        }
        foreach ($size in $sizes) { $writer.Write([byte[]]$images[$size]) }
    } finally {
        $writer.Dispose()
    }
}

function Invoke-NokiCompiler([string[]]$Options) {
    $common = @(
        '/nologo', '/langversion:5', '/codepage:65001', '/optimize+', '/platform:anycpu',
        '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll',
        '/reference:System.Web.Extensions.dll', '/reference:System.Net.Http.dll',
        '/reference:System.IO.Compression.dll', '/reference:System.IO.Compression.FileSystem.dll'
    )
    & $compiler @common @Options
    if ($LASTEXITCODE -ne 0) { throw "C# compilation failed ($LASTEXITCODE)." }
}

$work = Join-Path ([IO.Path]::GetTempPath()) ('NokiTrader-' + [Guid]::NewGuid().ToString('N'))
$null = [IO.Directory]::CreateDirectory($work)
try {
    $zipPath = Join-Path $work 'payload.zip'
    $iconPath = Join-Path $work 'NokiTrader.ico'
    $assemblyInfo = Join-Path $work 'Version.cs'
    $exe = Join-Path $work 'NokiTrader.exe'
    New-NokiPayload $zipPath
    New-NokiIcon $iconPath
    [IO.File]::WriteAllText($assemblyInfo, @"
using System.Reflection;
[assembly: AssemblyTitle("Noki Trader")]
[assembly: AssemblyProduct("Noki Trader")]
[assembly: AssemblyVersion("$fileVersion")]
[assembly: AssemblyFileVersion("$fileVersion")]
[assembly: AssemblyInformationalVersion("$version")]
"@)
    $application = @(
        '/target:winexe', '/main:TradeDashboard.Program',
        "/win32icon:$iconPath", "/resource:$zipPath,payload.zip",
        $assemblyInfo, (Join-Path $PSScriptRoot 'Program.cs'),
        (Join-Path $PSScriptRoot 'FirefoxHost.cs'),
        (Join-Path $PSScriptRoot 'Loopback.cs'), (Join-Path $PSScriptRoot 'Releases.cs'),
        (Join-Path $PSScriptRoot 'BrowserSetup.cs'), (Join-Path $PSScriptRoot 'TraderPanel.cs')
    )
    Invoke-NokiCompiler (@("/out:$exe") + $application)
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
    if ($info.FileVersion -ne $fileVersion -or $info.ProductName -ne 'Noki Trader') {
        throw 'Incorrect file version or product metadata.'
    }

    if ($Test) {
        foreach ($suite in 'Release', 'Loopback', 'BrowserSetup', 'FirefoxHost') {
            $source = Join-Path $PSScriptRoot ($suite + 'Tests.cs')
            if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { continue }
            $implementation = if ($suite -eq 'Release') { 'Releases.cs' } else { $suite + '.cs' }
            $testExe = Join-Path $work ($suite + 'Tests.exe')
            $define = '/define:' + $suite.ToUpperInvariant() + '_TESTS'
            Invoke-NokiCompiler @('/target:exe', "/out:$testExe", $define, $source, (Join-Path $PSScriptRoot $implementation))
            & $testExe
            if ($LASTEXITCODE -ne 0) { throw "$suite tests failed ($LASTEXITCODE)." }
        }
        $updateTest = Join-Path $work 'UpdateTests.exe'
        Invoke-NokiCompiler (@('/define:UPDATE_TESTS', "/out:$updateTest") + $application)
        & (Join-Path $PSScriptRoot 'Test-Update.ps1') -Executable $updateTest
        & (Join-Path $PSScriptRoot 'Test-Lifecycle.ps1') -Executable $exe
    }

    $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($OutputPath))
    [IO.File]::Copy($exe, $OutputPath, $true)
    Write-Host "Built Noki Trader $version at $OutputPath"
} finally {
    # Only the named compiler inputs and outputs in this run's private staging folder.
    foreach ($file in 'payload.zip', 'NokiTrader.ico', 'Version.cs', 'NokiTrader.exe', 'ReleaseTests.exe', 'LoopbackTests.exe', 'BrowserSetupTests.exe', 'FirefoxHostTests.exe', 'UpdateTests.exe') {
        [IO.File]::Delete((Join-Path $work $file))
    }
    [IO.Directory]::Delete($work)
}
