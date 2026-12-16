<# Stage a pinned Microsoft WebView2 Fixed Runtime in the workspace; never use Evergreen. #>
[CmdletBinding()]
param(
    [string]$Version = '',
    [string]$PackageUrl = '',
    [string]$OfficialSha256 = '',
    [string]$RepoRoot = (Split-Path -Parent $PSScriptRoot)
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'native-build-common.ps1')
$RepoRoot = Get-LocalFullPath $RepoRoot
Assert-NoReparsePath $RepoRoot
$config = Get-NativeVersions $RepoRoot
if (-not $Version) { $Version = $config.fixedRuntime.version }
if (-not $PackageUrl) { $PackageUrl = $config.fixedRuntime.packageUrl }
if ($Version -cne $config.fixedRuntime.version -or $PackageUrl -cne $config.fixedRuntime.packageUrl) { throw 'RUNTIME_NOT_PINNED' }
if ($OfficialSha256 -and $OfficialSha256 -notmatch '^[0-9A-Fa-f]{64}$') { throw 'OFFICIAL_SHA256_INVALID' }
$allowed = @('msedge.sf.dl.delivery.mp.microsoft.com', 'msedge.sb.dl.delivery.mp.microsoft.com',
    'msedgewebview2release.blob.core.windows.net', 'msedgewebview2release.azureedge.net',
    'developer.microsoft.com', 'download.microsoft.com', 'go.microsoft.com')
[void](Assert-OfficialUri $PackageUrl $allowed)
$tools = Join-Path $RepoRoot '.tools'
$parent = Join-Path $tools 'webview2-fixed'
$runtime = Join-Path $parent $Version
$downloads = Join-Path $tools 'downloads'
Assert-NoReparsePath $runtime
Assert-NoReparsePath $downloads
New-Item -ItemType Directory -Force -Path $parent, $downloads | Out-Null
$manifestPath = Join-Path $runtime 'runtime-manifest.json'
if (Test-Path -LiteralPath $runtime) {
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { throw 'RUNTIME_CACHE_UNREGISTERED: existing files preserved.' }
    $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    if ($manifest.version -cne $Version -or $manifest.officialUrl -cne $PackageUrl -or
        $manifest.sourcePageUrl -cne $config.fixedRuntime.sourcePageUrl -or $manifest.architecture -cne 'x64') { throw 'RUNTIME_CACHE_MANIFEST_INVALID' }
    $verified = Assert-FixedRuntime $runtime $Version
    Assert-FileIndex $runtime $manifest.fileIndex
    Assert-FileIndex $runtime $manifest.licenseFiles
    if (@(Get-TreeFileIndex $runtime @('runtime-manifest.json')).Count -ne @($manifest.fileIndex).Count) { throw 'RUNTIME_CACHE_FILE_COUNT_CHANGED' }
    Write-Host "Revalidated pinned Runtime $Version, including signature, exact version, architecture, licenses and file hashes."
} else {
    $token = [Guid]::NewGuid().ToString('N')
    $cab = Join-Path $downloads "webview2-$Version-$token.cab"
    Write-Host "Downloading official WebView2 Fixed Runtime $Version (workspace cache)."
    $download = Save-OfficialDownload $PackageUrl $cab $allowed 1200
    $hash = (Get-FileHash -LiteralPath $cab -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($OfficialSha256 -and $hash -ine $OfficialSha256) { throw 'RUNTIME_OFFICIAL_SHA256_MISMATCH' }
    $stage = Join-Path $tools "webview2-stage-$token"
    New-Item -ItemType Directory -Path $stage | Out-Null
    $expand = Join-Path $env:SystemRoot 'System32\expand.exe'
    & $expand $cab '-F:*' $stage | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "RUNTIME_EXPAND_FAILED: exit=$LASTEXITCODE; staging preserved." }
    Assert-PlainTree $stage
    $executables = @(Get-ChildItem -LiteralPath $stage -Recurse -File -Filter 'msedgewebview2.exe')
    if ($executables.Count -ne 1) { throw 'RUNTIME_EXE_NOT_UNIQUE' }
    $unpacked = $executables[0].DirectoryName
    $verified = Assert-FixedRuntime $unpacked $Version
    $manifest = [ordered]@{
        schemaVersion = 1; purpose = 'webview2-fixed-runtime'; version = $Version; architecture = 'x64'
        officialUrl = $PackageUrl; finalDownloadUrl = $download.finalUrl
        sourcePageUrl = $config.fixedRuntime.sourcePageUrl; downloadedAtUtc = $download.downloadedAtUtc
        cabByteLength = (Get-Item -LiteralPath $cab).Length; computedSha256 = $hash
        officialHashCompared = [bool]$OfficialSha256
        officialSha256 = if ($OfficialSha256) { $OfficialSha256.ToLowerInvariant() } else { $null }
        actualFileVersion = $verified.actualFileVersion; actualPeMachine = $verified.actualPeMachine
        authenticodeStatus = $verified.authenticodeStatus; signer = $verified.signer
        signerThumbprint = $verified.signerThumbprint; licenseFiles = @($verified.licenseFiles)
        fileIndex = @(Get-TreeFileIndex $unpacked)
    }
    $manifest | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath (Join-Path $unpacked 'runtime-manifest.json') -Encoding UTF8
    if (Test-Path -LiteralPath $runtime) { throw 'RUNTIME_DESTINATION_APPEARED: staging preserved.' }
    Move-Item -LiteralPath $unpacked -Destination $runtime
}
# Only a fully revalidated runtime can become the default publisher input.
$pointer = [ordered]@{
    schemaVersion = 1; version = $Version; architecture = 'x64'
    runtimeDirectory = ".tools/webview2-fixed/$Version"
    runtimeManifestSha256 = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash.ToLowerInvariant()
}
$pointerPath = Join-Path $parent 'active-runtime.json'
Assert-NoReparsePath $pointerPath
$pointerTemp = $pointerPath + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
$pointer | ConvertTo-Json | Set-Content -LiteralPath $pointerTemp -Encoding UTF8
Move-Item -LiteralPath $pointerTemp -Destination $pointerPath -Force
Write-Host "Verified Runtime $Version registered in .tools/webview2-fixed/active-runtime.json."
