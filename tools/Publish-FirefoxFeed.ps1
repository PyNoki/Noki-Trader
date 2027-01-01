#Requires -Version 7.3
# Run only after the release Firefox installation check in the signing workflow.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Xpi,
    [Parameter(Mandatory)][string]$Version
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$repository = 'PyNoki/Noki-Trader'
$asset = 'NokiTrader-Firefox.xpi'
$id = 'noki-trader@pynoki.github.io'
if ($env:GITHUB_REPOSITORY -cne $repository -or !$env:GH_TOKEN -or $Version -cnotmatch '^\d+\.\d+\.\d+$') {
    throw 'Unexpected Firefox feed target.'
}
$headers = @{ Authorization = "Bearer $env:GH_TOKEN"; Accept = 'application/vnd.github+json' }
$api = "https://api.github.com/repos/$repository"
function Send-FeedRequest([string]$Method, [string]$Route, [hashtable]$Data) {
    Invoke-RestMethod "$api/$Route" -Method $Method -Headers $headers -ContentType 'application/json' -Body ($Data | ConvertTo-Json -Depth 10 -Compress)
}
$release = Invoke-RestMethod "$api/releases/latest" -Headers $headers
$file = @($release.assets | Where-Object name -CEQ $asset)
$link = "https://github.com/$repository/releases/download/v$Version/$asset"
$hash = 'sha256:' + (Get-FileHash -LiteralPath $Xpi).Hash.ToLowerInvariant()
if ($release.tag_name -cne "v$Version" -or $file.Count -ne 1 -or $file[0].browser_download_url -cne $link -or
    $file[0].state -cne 'uploaded' -or $file[0].digest -cne $hash) { throw 'The published Firefox file does not match the signed package.' }

$entry = [ordered]@{
    version = $Version
    update_link = $link
    update_hash = $hash
    applications = @{ gecko = @{ strict_min_version = '140.0' } }
}
$feed = @{ addons = @{ $id = @{ updates = @($entry) } } } | ConvertTo-Json -Depth 10
$branch = 'firefox-updates'
$ref = Invoke-RestMethod "$api/git/ref/heads/$branch" -Headers $headers -SkipHttpErrorCheck -StatusCodeVariable status
$parents = @()
if ($status -eq 200) {
    $parents = @($ref.object.sha)
    $current = Invoke-RestMethod "$api/contents/updates.json?ref=$($ref.object.sha)" -Headers $headers
    $old = ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($current.content)) | ConvertFrom-Json).addons.$id.updates[0]
    if ([version]$old.version -gt [version]$Version) { throw 'Refusing to downgrade Firefox.' }
    if ($old.version -ceq $Version) {
        if ($old.update_hash -cne $hash -or $old.update_link -cne $link) { throw 'Cannot replace an advertised Firefox release.' }
        Write-Host 'Firefox feed is current.'
        return
    }
} elseif ($status -ne 404) { throw "Could not read the Firefox branch (HTTP $status)." }

# The dedicated branch contains one file. A concurrent publisher cannot force a rewrite.
$tree = Send-FeedRequest Post 'git/trees' @{tree=@(@{path='updates.json';mode='100644';type='blob';content=$feed})}
$commit = Send-FeedRequest Post 'git/commits' @{message="Firefox connector v$Version";tree=$tree.sha;parents=$parents}
if ($parents.Count) {
    $null = Send-FeedRequest Patch "git/refs/heads/$branch" @{sha=$commit.sha;force=$false}
} else {
    $null = Send-FeedRequest Post 'git/refs' @{ref="refs/heads/$branch";sha=$commit.sha}
}
Write-Host "Published Firefox feed $Version at $($commit.sha)."
