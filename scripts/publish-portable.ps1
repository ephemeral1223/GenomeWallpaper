<# Exact SDK, locked restore, folder self-contained win-x64 and mandatory verified Fixed Runtime. #>
[CmdletBinding()]
param(
    [string]$RunId = '001',
    [string]$RepositoryRoot = (Split-Path -Parent $PSScriptRoot),
    [string]$RuntimeDirectory = '',
    [string]$AssetsDirectory = '',
    [string]$OutputDirectory = '',
    [string]$DotnetPath = ''
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'native-build-common.ps1')
Assert-RunId $RunId
$RepositoryRoot = Get-LocalFullPath $RepositoryRoot
Assert-NoReparsePath $RepositoryRoot
$versions = Get-NativeVersions $RepositoryRoot
if (-not $AssetsDirectory) { $AssetsDirectory = Join-Path $RepositoryRoot 'dist\we' }
$AssetsDirectory = Get-LocalFullPath $AssetsDirectory
Assert-PlainTree $AssetsDirectory
foreach ($name in @('index.html', 'theme.css', 'assets/app.js', 'assets/science-worker.js', 'assets/core-job.js')) {
    if (-not (Test-Path -LiteralPath (Join-Path $AssetsDirectory $name) -PathType Leaf)) { throw "WEB_ASSET_MISSING: $name" }
}
if (-not $RuntimeDirectory) {
    $pointerPath = Join-Path $RepositoryRoot '.tools\webview2-fixed\active-runtime.json'
    Assert-NoReparsePath $pointerPath
    if (-not (Test-Path -LiteralPath $pointerPath -PathType Leaf)) { throw 'FIXED_RUNTIME_NOT_READY: run scripts/setup-webview2.ps1.' }
    $pointer = Get-Content -LiteralPath $pointerPath -Raw | ConvertFrom-Json
    if ($pointer.version -cne $versions.fixedRuntime.version -or $pointer.architecture -cne 'x64' -or
        $pointer.runtimeDirectory -cne ".tools/webview2-fixed/$($versions.fixedRuntime.version)") { throw 'RUNTIME_POINTER_INVALID' }
    $RuntimeDirectory = Assert-PathUnderRoot (Join-Path $RepositoryRoot $pointer.runtimeDirectory) (Join-Path $RepositoryRoot '.tools\webview2-fixed')
    if ((Get-FileHash -LiteralPath (Join-Path $RuntimeDirectory 'runtime-manifest.json') -Algorithm SHA256).Hash -ine $pointer.runtimeManifestSha256) { throw 'RUNTIME_POINTER_HASH_MISMATCH' }
}
$RuntimeDirectory = Get-LocalFullPath $RuntimeDirectory
$runtimeVerified = Assert-FixedRuntime $RuntimeDirectory $versions.fixedRuntime.version
$runtimeManifestPath = Join-Path $RuntimeDirectory 'runtime-manifest.json'
$runtimeManifest = Get-Content -LiteralPath $runtimeManifestPath -Raw | ConvertFrom-Json
if ($runtimeManifest.version -cne $versions.fixedRuntime.version -or
    $runtimeManifest.officialUrl -cne $versions.fixedRuntime.packageUrl -or
    $runtimeManifest.sourcePageUrl -cne $versions.fixedRuntime.sourcePageUrl -or
    $runtimeManifest.architecture -cne 'x64') { throw 'RUNTIME_MANIFEST_NOT_PINNED' }
Assert-FileIndex $RuntimeDirectory $runtimeManifest.fileIndex
Assert-FileIndex $RuntimeDirectory $runtimeManifest.licenseFiles
if (@(Get-TreeFileIndex $RuntimeDirectory @('runtime-manifest.json')).Count -ne @($runtimeManifest.fileIndex).Count) { throw 'RUNTIME_FILE_COUNT_CHANGED' }
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $RepositoryRoot "dist\portable\$RunId" }
$OutputDirectory = Assert-NewPortableOutput $OutputDirectory $RepositoryRoot @($AssetsDirectory, $RuntimeDirectory)
Initialize-NativeBuildEnvironment $RepositoryRoot
if (-not $DotnetPath) { $DotnetPath = Join-Path $RepositoryRoot '.tools\dotnet\dotnet.exe' }
$DotnetPath = Get-LocalFullPath $DotnetPath
Assert-NoReparsePath $DotnetPath
$sdkDirectory = Split-Path -Parent $DotnetPath
$sdkManifestPath = Join-Path $sdkDirectory 'sdk-manifest.json'
if (-not (Test-Path -LiteralPath $sdkManifestPath -PathType Leaf)) { throw 'SDK_MANIFEST_REQUIRED: bootstrap a verified workspace SDK.' }
$sdkManifest = Get-Content -LiteralPath $sdkManifestPath -Raw | ConvertFrom-Json
if ($sdkManifest.version -cne $versions.sdk.version -or $sdkManifest.officialHashCompared -ne $true -or
    $sdkManifest.indexUrl -cne $versions.sdk.indexUrl -or $sdkManifest.channelUrl -cne $versions.sdk.channelUrl) { throw 'SDK_MANIFEST_NOT_PINNED' }
Assert-PlainTree $sdkDirectory
Assert-FileIndex $sdkDirectory $sdkManifest.fileIndex
if (@(Get-ChildItem -LiteralPath $sdkDirectory -Recurse -File -Force).Count -ne @($sdkManifest.fileIndex).Count + 1) { throw 'SDK_CACHE_FILE_COUNT_CHANGED' }
$dotnet = Get-PinnedDotnet $RepositoryRoot $DotnetPath
$hostRoot = Join-Path $RepositoryRoot 'apps\windows\GenomeWallpaper.Host'
$project = Join-Path $hostRoot 'GenomeWallpaper.Host.csproj'
$lockPath = Join-Path $hostRoot 'packages.lock.json'
Assert-RealPackageLock $lockPath
$packageCache = Join-Path $RepositoryRoot '.tools\nuget-packages'
Assert-NoReparsePath $packageCache
$stage = Join-Path $RepositoryRoot ('.tools\publish-stage-' + [Guid]::NewGuid().ToString('N'))
Assert-NoReparsePath $stage
New-Item -ItemType Directory -Path $stage | Out-Null
$publish = Join-Path $stage 'native'
$package = Join-Path $stage 'package'
$restoreArgs = @('restore', $project, '--locked-mode', '--packages', $packageCache,
    '--configfile', (Join-Path $PSScriptRoot 'nuget.config'), '-r', 'win-x64')
$buildArgs = @('build', $project, '--no-restore', '--no-incremental', '-c', 'Release', '-r', 'win-x64',
    '-p:DebugType=None', '-p:DebugSymbols=false', "-p:PathMap=$RepositoryRoot=/_/", '-p:UseSharedCompilation=false')
$publishArgs = @('publish', $project, '--no-restore', '-c', 'Release', '-r', 'win-x64',
    '--self-contained', 'true', '-p:PublishTrimmed=false', '-p:PublishAot=false',
    '-p:PublishSingleFile=false', '-p:DebugType=None', '-p:DebugSymbols=false', "-p:PathMap=$RepositoryRoot=/_/", '-p:UseSharedCompilation=false', '-o', $publish)
Push-Location $RepositoryRoot
try {
    & $dotnet @restoreArgs
    if ($LASTEXITCODE -ne 0) { throw "LOCKED_RESTORE_FAILED: exit=$LASTEXITCODE; staging preserved." }
    # Recompile instead of reusing an older DLL containing its developer PDB path.
    & $dotnet @buildArgs
    if ($LASTEXITCODE -ne 0) { throw "RELEASE_REBUILD_FAILED: exit=$LASTEXITCODE; staging preserved." }
    & $dotnet @publishArgs
    if ($LASTEXITCODE -ne 0) { throw "PUBLISH_FAILED: exit=$LASTEXITCODE; staging preserved." }
} finally { Pop-Location }
Assert-PlainTree $publish
if (-not (Test-Path -LiteralPath (Join-Path $publish 'GenomeWallpaper.Host.exe') -PathType Leaf)) { throw 'PUBLISHED_HOST_MISSING' }
function Copy-PlainContents {
    param([string]$From, [string]$To)
    Assert-PlainTree $From
    New-Item -ItemType Directory -Path $To | Out-Null
    foreach ($item in Get-ChildItem -LiteralPath $From -Force) { Copy-Item -LiteralPath $item.FullName -Destination $To -Recurse }
}
Copy-PlainContents $publish $package
Copy-PlainContents $AssetsDirectory (Join-Path $package 'web')
Copy-PlainContents $RuntimeDirectory (Join-Path $package 'runtime')
$provenance = Join-Path $package 'provenance'
New-Item -ItemType Directory -Path $provenance | Out-Null
Copy-Item -LiteralPath $sdkManifestPath -Destination (Join-Path $provenance 'sdk-manifest.json')
Copy-Item -LiteralPath $lockPath -Destination (Join-Path $provenance 'host.packages.lock.json')
Copy-Item -LiteralPath (Join-Path $RepositoryRoot 'native-dependencies.json') -Destination $provenance
Copy-Item -LiteralPath (Join-Path $RepositoryRoot 'global.json') -Destination $provenance
function Copy-ComponentLicenses {
    param([string]$Component, [string]$Source)
    $index = @(Get-LicenseIndex $Source)
    if ($index.Count -eq 0) { throw "COMPONENT_LICENSES_MISSING: $Component" }
    Assert-FileIndex $Source $index
    $target = Join-Path $package "licenses\$Component"
    New-Item -ItemType Directory -Path $target | Out-Null
    foreach ($entry in $index) {
        if ($entry.byteLength -le 0) { throw "EMPTY_LICENSE: $Component/$($entry.path)" }
        $destination = Assert-PathUnderRoot (Join-Path $target $entry.path) $target
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination) | Out-Null
        Copy-Item -LiteralPath (Join-Path $Source $entry.path) -Destination $destination
    }
    return [pscustomobject]@{ component = $Component; licenseFiles = $index }
}
$licenseComponents = @()
$licenseComponents += Copy-ComponentLicenses 'webview2-sdk' (Join-Path $packageCache "microsoft.web.webview2\$($versions.webView2Sdk.version)")
$licenseComponents += Copy-ComponentLicenses 'webview2-fixed-runtime' $RuntimeDirectory
$runtimeConfig = Get-Content -LiteralPath (Join-Path $publish 'GenomeWallpaper.Host.runtimeconfig.json') -Raw | ConvertFrom-Json
$frameworks = @(Get-JsonValue $runtimeConfig.runtimeOptions 'includedFrameworks')
foreach ($expected in @('Microsoft.NETCore.App', 'Microsoft.AspNetCore.App', 'Microsoft.WindowsDesktop.App')) {
    $framework = @($frameworks | Where-Object { $_.name -ceq $expected })
    if ($framework.Count -ne 1 -or $framework[0].version -notmatch '^10\.0\.\d+$') { throw "SELF_CONTAINED_FRAMEWORK_MISSING: $expected" }
    $name = $expected.ToLowerInvariant() + '.runtime.win-x64'
    $source = Join-Path $packageCache "$name\$($framework[0].version)"
    $licenseComponents += Copy-ComponentLicenses $name $source
}
$licenseComponents | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath (Join-Path $package 'licenses\component-index.json') -Encoding UTF8
@'
This release candidate contains the complete folder self-contained host, local web assets,
and a pinned Microsoft WebView2 Fixed Runtime. Component license texts and notices are
preserved in licenses/ and the unmodified runtime/ tree. The Fixed Runtime includes its
own third-party credits viewer. This notice does not grant a license to project source.
Building this directory does not prove Wallpaper Engine or clean-machine compatibility.
'@ | Set-Content -LiteralPath (Join-Path $package 'NOTICE.txt') -Encoding UTF8
@'
# Start the packaged controller; additional arguments are forwarded verbatim.
& (Join-Path $PSScriptRoot 'GenomeWallpaper.Host.exe') @args
exit $LASTEXITCODE
'@ | Set-Content -LiteralPath (Join-Path $package 'run.ps1') -Encoding UTF8
@'
@echo off
"%~dp0GenomeWallpaper.Host.exe" %*
'@ | Set-Content -LiteralPath (Join-Path $package 'run.cmd') -Encoding ASCII
@'
@echo off
"%~dp0GenomeWallpaper.Host.exe" --companion %*
set "DNAWALL_EXIT=%ERRORLEVEL%"
if not "%DNAWALL_EXIT%"=="0" (
  echo GenomeWallpaper could not start. See README.zh-CN.md and the local logs.
  pause
)
exit /b %DNAWALL_EXIT%
'@ | Set-Content -LiteralPath (Join-Path $package 'start-controller.cmd') -Encoding ASCII
@'
@echo off
"%~dp0GenomeWallpaper.Host.exe" --desktop %*
set "DNAWALL_EXIT=%ERRORLEVEL%"
if not "%DNAWALL_EXIT%"=="0" (
  echo GenomeWallpaper could not start. See README.zh-CN.md and the local logs.
  pause
)
exit /b %DNAWALL_EXIT%
'@ | Set-Content -LiteralPath (Join-Path $package 'start-wallpaper.cmd') -Encoding ASCII
Copy-Item -LiteralPath (Join-Path $RepositoryRoot 'docs/release/PORTABLE.zh-CN.md') -Destination (Join-Path $package 'README.zh-CN.md')
Assert-PlainTree $package
$manifest = [ordered]@{
    schemaVersion = 1; purpose = 'portable-win-x64-package'; runId = $RunId
    generatedAtUtc = [DateTime]::UtcNow.ToString('o'); entryFile = 'GenomeWallpaper.Host.exe'
    sdkVersion = $versions.sdk.version; webView2SdkVersion = $versions.webView2Sdk.version
    fixedRuntimeVersion = $versions.fixedRuntime.version; runtimeBundled = $true
    actualRuntimeFileVersion = $runtimeVerified.actualFileVersion; architecture = 'x64'
    deployment = 'folder-self-contained'; publishTrimmed = $false; publishAot = $false; publishSingleFile = $false
    frameworks = $frameworks; restoreLockedMode = $true
    restoreArguments = @('restore', 'apps/windows/GenomeWallpaper.Host/GenomeWallpaper.Host.csproj', '--locked-mode', '--packages', '.tools/nuget-packages', '--configfile', 'scripts/nuget.config', '-r', 'win-x64')
    forceRecompile = $true; developerPathsMapped = $true
    buildArguments = @('build', 'apps/windows/GenomeWallpaper.Host/GenomeWallpaper.Host.csproj', '--no-restore', '--no-incremental', '-c', 'Release', '-r', 'win-x64', '-p:DebugType=None', '-p:DebugSymbols=false', '-p:PathMap=<repository>=/_/', '-p:UseSharedCompilation=false')
    publishArguments = @('publish', 'apps/windows/GenomeWallpaper.Host/GenomeWallpaper.Host.csproj', '--no-restore', '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true', '-p:PublishTrimmed=false', '-p:PublishAot=false', '-p:PublishSingleFile=false', '-p:DebugType=None', '-p:DebugSymbols=false', '-p:PathMap=<repository>=/_/', '-p:UseSharedCompilation=false', '-o', '<unique-staging>/native')
    sourceSdkManifestSha256 = (Get-FileHash -LiteralPath $sdkManifestPath -Algorithm SHA256).Hash.ToLowerInvariant()
    sourceRuntimeManifestSha256 = (Get-FileHash -LiteralPath $runtimeManifestPath -Algorithm SHA256).Hash.ToLowerInvariant()
    sourceHostLockSha256 = (Get-FileHash -LiteralPath $lockPath -Algorithm SHA256).Hash.ToLowerInvariant()
    webSourceFiles = @(Get-TreeFileIndex $AssetsDirectory)
    cleanMachineStatus = 'NOT_TESTED'; wallpaperEngineStatus = 'NOT_TESTED'; desktopStatus = 'NOT_TESTED'
    fileIndex = @(Get-TreeFileIndex $package)
}
$manifest | ConvertTo-Json -Depth 16 | Set-Content -LiteralPath (Join-Path $package 'package-manifest.json') -Encoding UTF8
Assert-FileIndex $package $manifest.fileIndex
[void](Assert-NewPortableOutput $OutputDirectory $RepositoryRoot @($AssetsDirectory, $RuntimeDirectory))
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $OutputDirectory) | Out-Null
Move-Item -LiteralPath $package -Destination $OutputDirectory
Write-Host "Portable directory built: $OutputDirectory (package-manifest.json). Target desktop / clean machine / Wallpaper Engine gates remain NOT_TESTED."
