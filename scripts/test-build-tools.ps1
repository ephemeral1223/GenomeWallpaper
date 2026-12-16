# Focused offline regression checks; no downloads, builds, system installs, or deletions.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'native-build-common.ps1')
$repo = Split-Path -Parent $PSScriptRoot
$scratch = Join-Path $repo ('.local\build-tool-tests-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $scratch | Out-Null
$script:checks = 0
function Check {
    param([bool]$Value, [string]$Name)
    if (-not $Value) { throw "REGRESSION_FAILED: $Name" }
    $script:checks++
}
function Rejects {
    param([scriptblock]$Action, [string]$Expected)
    $caught = ''
    try { & $Action | Out-Null } catch { $caught = $_.Exception.Message }
    Check ($caught.Contains($Expected)) "Expected rejection $Expected; observed $caught"
}
function SdkFile {
    param([string]$Url = 'https://builds.dotnet.microsoft.com/sdk.zip')
    return [pscustomobject]@{ rid = 'win-x64'; url = $Url; hash = ('a' * 128) }
}
$sdk = [pscustomobject]@{ version = '10.0.403'; files = @((SdkFile)) }
$metadata = [pscustomobject]@{ releases = @([pscustomobject]@{ sdk = $sdk }) }
$found = Find-DotnetSdkArchive $metadata '10.0.403'
Check ($found.url -ceq $sdk.files[0].url) 'sdk.files shape without sdk-files or sdks'
$metadata = [pscustomobject]@{ releases = @([pscustomobject]@{ sdks = @($sdk) }) }
Check ((Find-DotnetSdkArchive $metadata '10.0.403').sha512.Length -eq 128) 'sdks-only exact lookup'
$sdk2 = [pscustomobject]@{ version = '10.0.403'; 'sdk-files' = @((SdkFile)) }
$metadata = [pscustomobject]@{ releases = @([pscustomobject]@{ sdk = $sdk2 }) }
Check ((Find-DotnetSdkArchive $metadata '10.0.403').version -ceq '10.0.403') 'sdk-files shape'
Rejects { Find-DotnetSdkArchive $metadata '10.0.999' } 'SDK_ARCHIVE_NOT_UNIQUE'
$sdk.files[0].hash = 'bad'
$bad = [pscustomobject]@{ releases = @([pscustomobject]@{ sdk = $sdk }) }
Rejects { Find-DotnetSdkArchive $bad '10.0.403' } 'SDK_METADATA_SHA512_INVALID'
$sdk.files[0].hash = 'a' * 128
$sdk.files += SdkFile 'https://builds.dotnet.microsoft.com/other.zip'
Rejects { Find-DotnetSdkArchive $bad '10.0.403' } 'SDK_ARCHIVE_NOT_UNIQUE'
$bytes = New-Object byte[] 128
$bytes[0] = 0x4D; $bytes[1] = 0x5A; $bytes[0x3C] = 0x50
$bytes[0x50] = 0x50; $bytes[0x51] = 0x45; $bytes[0x54] = 0x64; $bytes[0x55] = 0x86
$pe = Join-Path $scratch 'x64.exe'
[IO.File]::WriteAllBytes($pe, $bytes)
$machines = @(Get-PeMachine $pe)
Check ($machines.Count -eq 1 -and $machines[0] -eq 0x8664 -and $machines[0] -is [int]) 'PE helper emits exactly one integer'
$fakeRuntime = Join-Path $scratch 'x86-runtime'
New-Item -ItemType Directory -Path $fakeRuntime | Out-Null
$bytes[0x54] = 0x4C; $bytes[0x55] = 0x01
[IO.File]::WriteAllBytes((Join-Path $fakeRuntime 'msedgewebview2.exe'), $bytes)
Rejects { Assert-FixedRuntime $fakeRuntime '156.0.4314.58' } 'FIXED_RUNTIME_NOT_X64'
$bytes[0] = 0
[IO.File]::WriteAllBytes($pe, $bytes)
Rejects { Get-PeMachine $pe } 'PE_DOS_HEADER_INVALID'
Assert-ExactRuntimeVersion '156.0.4314.58' '156.0.4314.58'
$script:checks++
Rejects { Assert-ExactRuntimeVersion '156.0.4314.59' '156.0.4314.58' } 'RUNTIME_VERSION_MISMATCH'
Rejects { Assert-ExactRuntimeVersion '156.0' '156.0.4314.58' } 'RUNTIME_VERSION_MISMATCH'
$hosts = @('builds.dotnet.microsoft.com')
[void](Assert-OfficialUri 'https://builds.dotnet.microsoft.com/sdk.zip' $hosts)
$script:checks++
Rejects { Assert-OfficialUri 'https://user:secret@builds.dotnet.microsoft.com/sdk.zip' $hosts } 'UNAPPROVED_DOWNLOAD_URL'
Rejects { Assert-OfficialUri 'https://untrusted.example/sdk.zip' $hosts } 'UNAPPROVED_DOWNLOAD_URL'
Rejects { Assert-OfficialUri 'http://builds.dotnet.microsoft.com/sdk.zip' $hosts } 'UNAPPROVED_DOWNLOAD_URL'
Rejects { Assert-OfficialUri 'https://builds.dotnet.microsoft.com:444/sdk.zip' $hosts } 'UNAPPROVED_DOWNLOAD_URL'
Rejects { Assert-RunId '../outside' } 'INVALID_RUN_ID'
Rejects { Assert-RunId 'a/b' } 'INVALID_RUN_ID'
$fakeRepo = Join-Path $scratch 'repo'
$portable = Join-Path $fakeRepo 'dist\portable'
New-Item -ItemType Directory -Force -Path $portable | Out-Null
$newOut = Join-Path $portable 'new-output'
Check ((Assert-NewPortableOutput $newOut $fakeRepo) -ceq $newOut) 'new safe output accepted'
Rejects { Assert-NewPortableOutput (Join-Path $fakeRepo '..\outside') $fakeRepo } 'PATH_OUTSIDE_ALLOWED_ROOT'
Rejects { Assert-NewPortableOutput $portable $fakeRepo } 'PATH_OUTSIDE_ALLOWED_ROOT'
New-Item -ItemType Directory -Path (Join-Path $portable 'existing') | Out-Null
Rejects { Assert-NewPortableOutput (Join-Path $portable 'existing') $fakeRepo } 'OUTPUT_ALREADY_EXISTS'
Rejects { Assert-NewPortableOutput $newOut $fakeRepo @((Join-Path $newOut 'input')) } 'OUTPUT_OVERLAPS_INPUT'
$inputDir = Join-Path $scratch 'plain'
New-Item -ItemType Directory -Path $inputDir | Out-Null
Set-Content -LiteralPath (Join-Path $inputDir 'LICENSE') -Value 'synthetic test only'
$index = @(Get-TreeFileIndex $inputDir)
Assert-FileIndex $inputDir $index
$script:checks++
Set-Content -LiteralPath (Join-Path $inputDir 'LICENSE') -Value 'changed'
Rejects { Assert-FileIndex $inputDir $index } 'INDEXED_FILE_CHANGED'
$junction = Join-Path $scratch 'junction'
New-Item -ItemType Junction -Path $junction -Target $inputDir | Out-Null
Rejects { Assert-PlainTree $junction } 'REPARSE_PATH_NOT_ALLOWED'
$lock = Join-Path $scratch 'fake-lock.json'
Set-Content -LiteralPath $lock -Value '{"version":1,"dependencies":{"net10.0":{"fake":{"type":"Direct","contentHash":"PENDING_RESTORE"}}}}'
Rejects { Assert-RealPackageLock $lock } 'DEPENDENCY_LOCK_HASH_INVALID'
foreach ($path in @('native-build-common.ps1', 'setup-dotnet.ps1', 'setup-webview2.ps1', 'publish-portable.ps1')) {
    $tokens = $null; $errors = $null
    [void][Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $path), [ref]$tokens, [ref]$errors)
    Check ($errors.Count -eq 0) "PowerShell syntax: $path"
}
Write-Host "PASS: $script:checks focused offline checks on PowerShell $($PSVersionTable.PSVersion). Test artifacts retained under .local for diagnosis."
