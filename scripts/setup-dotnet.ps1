<# Workspace-only exact SDK bootstrap. Downloads official metadata and verifies the archive SHA-512. #>
[CmdletBinding()]
param(
    [string]$Version = '',
    [string]$ReleaseMetadataUrl = '',
    [string]$RepoRoot = (Split-Path -Parent $PSScriptRoot)
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'native-build-common.ps1')
$RepoRoot = Get-LocalFullPath $RepoRoot
Assert-NoReparsePath $RepoRoot
$config = Get-NativeVersions $RepoRoot
if (-not $Version) { $Version = $config.sdk.version }
if ($Version -cne $config.sdk.version) { throw 'SDK_VERSION_NOT_PINNED' }
if (-not $ReleaseMetadataUrl) { $ReleaseMetadataUrl = $config.sdk.indexUrl }
if ($ReleaseMetadataUrl -cne $config.sdk.indexUrl) { throw 'SDK_INDEX_NOT_PINNED' }
$allowed = @('builds.dotnet.microsoft.com', 'dotnetcli.blob.core.windows.net', 'dotnetcli.azureedge.net')
$tools = Join-Path $RepoRoot '.tools'
$destination = Join-Path $tools 'dotnet'
$downloads = Join-Path $tools 'downloads'
Assert-NoReparsePath $destination
Assert-NoReparsePath $downloads
New-Item -ItemType Directory -Force -Path $tools, $downloads | Out-Null
$workspaceTemp = Join-Path $tools 'temp'
Assert-NoReparsePath $workspaceTemp
New-Item -ItemType Directory -Force -Path $workspaceTemp | Out-Null
$env:TEMP = $workspaceTemp
$env:TMP = $workspaceTemp
$env:DOTNET_CLI_HOME = Join-Path $tools 'dotnet-home'
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
$env:DOTNET_SKIP_FIRST_TIME_EXPERIENCE = '1'
$env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = 'false'
$env:DOTNET_GENERATE_ASPNET_CERTIFICATE = 'false'
if (Test-Path -LiteralPath $destination) {
    $manifestPath = Join-Path $destination 'sdk-manifest.json'
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { throw 'SDK_CACHE_UNREGISTERED: existing directory is preserved; inspect or isolate it.' }
    $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    if ($manifest.version -cne $Version -or $manifest.indexUrl -cne $config.sdk.indexUrl -or
        $manifest.channelUrl -cne $config.sdk.channelUrl -or $manifest.officialSha512 -notmatch '^[0-9a-f]{128}$') { throw 'SDK_CACHE_MANIFEST_INVALID' }
    Assert-PlainTree $destination
    Assert-FileIndex $destination $manifest.fileIndex
    Assert-FileIndex $destination $manifest.licenseFiles
    if (@(Get-ChildItem -LiteralPath $destination -Recurse -File -Force).Count -ne @($manifest.fileIndex).Count + 1) { throw 'SDK_CACHE_FILE_COUNT_CHANGED' }
    $exe = Get-PinnedDotnet $RepoRoot
    & $exe --info
    if ($LASTEXITCODE -ne 0) { throw 'SDK_CACHE_INFO_FAILED' }
    Write-Host "Verified cached SDK $Version."
    return
}
$token = [Guid]::NewGuid().ToString('N')
$indexPath = Join-Path $downloads "dotnet-index-$token.json"
$indexDownload = Save-OfficialDownload $ReleaseMetadataUrl $indexPath $allowed
$index = Get-Content -LiteralPath $indexPath -Raw | ConvertFrom-Json
$channels = @(Get-JsonValue $index 'releases-index' | Where-Object { (Get-JsonValue $_ 'channel-version') -ceq $config.sdk.channel })
if ($channels.Count -ne 1 -or (Get-JsonValue $channels[0] 'releases.json') -cne $config.sdk.channelUrl) { throw 'SDK_CHANNEL_METADATA_CONFLICT' }
$channelPath = Join-Path $downloads "dotnet-channel-$token.json"
$channelDownload = Save-OfficialDownload $config.sdk.channelUrl $channelPath $allowed
$channel = Get-Content -LiteralPath $channelPath -Raw | ConvertFrom-Json
$archiveInfo = Find-DotnetSdkArchive $channel $Version
[void](Assert-OfficialUri $archiveInfo.url $allowed)
$archivePath = Join-Path $downloads "dotnet-sdk-$Version-win-x64.zip"
$reused = Test-Path -LiteralPath $archivePath -PathType Leaf
$archiveDownload = $null
if (-not $reused) {
    Write-Host "Downloading official .NET SDK $Version (workspace cache)."
    $archiveDownload = Save-OfficialDownload $archiveInfo.url $archivePath $allowed 1200
}
Assert-NoReparsePath $archivePath
$archiveHash = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA512).Hash.ToLowerInvariant()
if ($archiveHash -cne $archiveInfo.sha512) { throw 'SDK_ARCHIVE_SHA512_MISMATCH: cached archive preserved for diagnosis.' }
$stage = Join-Path $tools "sdk-stage-$token"
if (Test-Path -LiteralPath $stage) { throw 'SDK_STAGE_ALREADY_EXISTS' }
New-Item -ItemType Directory -Path $stage | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($archivePath)
try {
    $seen = @{}
    foreach ($entry in $zip.Entries) {
        $name = $entry.FullName.Replace('\', '/')
        $segments = @($name.TrimEnd('/').Split('/'))
        $unixType = ($entry.ExternalAttributes -shr 16) -band 0xF000
        if (-not $name -or $name.StartsWith('/') -or $name.Contains(':') -or $segments -contains '..' -or
            $segments -contains '.' -or $segments -contains '' -or $unixType -eq 0xA000) { throw 'SDK_ZIP_UNSAFE_ENTRY' }
        $target = Assert-PathUnderRoot (Join-Path $stage $name) $stage
        $key = $target.ToLowerInvariant()
        if ($seen.ContainsKey($key)) { throw 'SDK_ZIP_DUPLICATE_ENTRY' }
        $seen[$key] = $true
    }
} finally { $zip.Dispose() }
[IO.Compression.ZipFile]::ExtractToDirectory($archivePath, $stage)
Assert-PlainTree $stage
$stageExe = Get-PinnedDotnet $RepoRoot (Join-Path $stage 'dotnet.exe')
$info = (& $stageExe --info 2>&1 | Out-String)
if ($LASTEXITCODE -ne 0) { throw 'SDK_STAGED_INFO_FAILED' }
Set-Content -LiteralPath (Join-Path $stage 'sdk-info.txt') -Value $info -Encoding UTF8
$licenses = @(Get-LicenseIndex $stage)
if ($licenses.Count -eq 0) { throw 'SDK_LICENSE_FILES_MISSING' }
$manifest = [ordered]@{
    schemaVersion = 1; purpose = 'workspace-dotnet-sdk'; version = $Version; architecture = 'x64'
    verifiedAtUtc = [DateTime]::UtcNow.ToString('o'); indexUrl = $config.sdk.indexUrl; channelUrl = $config.sdk.channelUrl
    indexFinalUrl = $indexDownload.finalUrl; channelFinalUrl = $channelDownload.finalUrl
    indexSha256 = (Get-FileHash -LiteralPath $indexPath -Algorithm SHA256).Hash.ToLowerInvariant()
    channelSha256 = (Get-FileHash -LiteralPath $channelPath -Algorithm SHA256).Hash.ToLowerInvariant()
    archiveUrl = $archiveInfo.url; officialSha512 = $archiveInfo.sha512; computedSha512 = $archiveHash
    officialHashCompared = $true; archiveReusedFromCache = $reused
    archiveFinalUrl = if ($null -ne $archiveDownload) { $archiveDownload.finalUrl } else { $null }
    licenseFiles = $licenses; fileIndex = @(Get-TreeFileIndex $stage)
}
$manifest | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath (Join-Path $stage 'sdk-manifest.json') -Encoding UTF8
if (Test-Path -LiteralPath $destination) { throw 'SDK_DESTINATION_APPEARED: staging preserved.' }
Move-Item -LiteralPath $stage -Destination $destination
Write-Host "SDK $Version verified and staged at .tools/dotnet; no system installation or PATH change."
