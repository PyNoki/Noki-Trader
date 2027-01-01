# Exercise production connector preparation and Firefox's stdio protocol on a clean Windows runner.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Executable)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:RUNNER_OS -cne 'Windows') {
    throw 'This test requires a clean GitHub-hosted Windows runner.'
}
$exe = Get-Item -LiteralPath $Executable
$root = Join-Path $env:LOCALAPPDATA 'NokiTrader'
$hostName = 'com.pynoki.noki_trader'
$extension = 'noki-trader@pynoki.github.io'
$manifest = Join-Path $root "$hostName.json"
$key = "HKCU:\Software\Mozilla\NativeMessagingHosts\$hostName"
if ((Test-Path -LiteralPath $root) -or (Test-Path -LiteralPath $key)) { throw 'Found existing Trader state.' }
function Invoke-TraderSetupMode([string]$Option) {
    $task = Start-Process -FilePath $exe.FullName -ArgumentList $Option -WindowStyle Hidden -PassThru
    if (!$task.WaitForExit(15000) -or $task.ExitCode -ne 0) { throw "Setup failed for $Option." }
}
function Test-FirefoxStream([string]$Value, [bool]$Expected) {
    $info = [Diagnostics.ProcessStartInfo]::new($exe.FullName)
    $info.ArgumentList.Add($manifest)
    $info.ArgumentList.Add($extension)
    $info.UseShellExecute = $false
    $info.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $hostProcess = [Diagnostics.Process]::Start($info)
    try {
        $inputBytes = [Text.Encoding]::UTF8.GetBytes((@{proof=$Value} | ConvertTo-Json -Compress))
        $writer = [IO.BinaryWriter]::new($hostProcess.StandardInput.BaseStream)
        $writer.Write([int]$inputBytes.Length)
        $writer.Write($inputBytes)
        $writer.Flush()
        if (!$hostProcess.WaitForExit(10000) -or $hostProcess.ExitCode -ne 0) { throw 'Native host failed.' }
        $reader = [IO.BinaryReader]::new($hostProcess.StandardOutput.BaseStream)
        $length = $reader.ReadInt32()
        if ($length -lt 1 -or $length -gt 64) { throw 'Unexpected reply length.' }
        $result = [Text.Encoding]::UTF8.GetString($reader.ReadBytes($length))
        if ($result -cne (@{verified=$Expected} | ConvertTo-Json -Compress)) { throw 'Unexpected native reply.' }
    } finally { $hostProcess.Dispose() }
}
Invoke-TraderSetupMode '--prepare-connector'
Invoke-TraderSetupMode '--prepare-connector'
foreach ($directory in 'Connector','Firefox') {
    $data = Get-Content -Raw -LiteralPath (Join-Path $root "$directory\manifest.json") | ConvertFrom-Json
    if ($data.version -cne $exe.VersionInfo.ProductVersion -or $data.permissions -contains 'nativeMessaging' -or
        (Test-Path -LiteralPath (Join-Path $root "$directory\noki-install.json"))) { throw "Unexpected prepared files in $directory." }
}
if (Test-Path -LiteralPath $key) { throw 'Preparation registered Firefox without opt-in.' }
Invoke-TraderSetupMode '--enable-firefox'
try {
    $entry = Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
    if ((Get-Item -LiteralPath $key).GetValue('') -ne $manifest -or $entry.path -ne $exe.FullName -or
        $entry.allowed_extensions.Count -ne 1 -or $entry.allowed_extensions[0] -cne $extension) {
        throw 'Firefox registration mismatch.'
    }
    $session = [Threading.Mutex]::new($false,'Local\NokiTrader-Desktop-0B91BE')
    try {
        @{proof='a'*64} | ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $root 'Connector\noki-install.json')
        Test-FirefoxStream ('a'*64) $true
        Test-FirefoxStream ('b'*64) $false
    } finally { $session.Dispose() }
    Test-FirefoxStream ('a'*64) $false
} finally { Invoke-TraderSetupMode '--disable-firefox' }
if ((Test-Path -LiteralPath $key) -or (Test-Path -LiteralPath $manifest)) { throw 'Firefox registration was not removed.' }
Write-Host 'Connector preparation, opt-in registration, native messaging and removal passed.'
