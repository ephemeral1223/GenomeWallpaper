# Shared bootstrap/publish checks. Dot-sourcing defines functions only: no downloads or writes.
Set-StrictMode -Version Latest

function Get-JsonValue {
    param($Object, [string]$Name)
    if ($null -eq $Object) { return $null }
    $property = $Object.PSObject.Properties[$Name]
    if ($null -ne $property) { return $property.Value }
    return $null
}

function Get-NativeVersions {
    param([string]$RepositoryRoot)
    $config = Get-Content -LiteralPath (Join-Path $RepositoryRoot 'native-dependencies.json') -Raw | ConvertFrom-Json
    $globalConfig = Get-Content -LiteralPath (Join-Path $RepositoryRoot 'global.json') -Raw | ConvertFrom-Json
    if ($config.sdk.version -cne $globalConfig.sdk.version -or $globalConfig.sdk.rollForward -cne 'disable') {
        throw 'SDK_VERSION_CONFLICT: native-dependencies.json and global.json must pin the same exact SDK.'
    }
    return $config
}

function Get-LocalFullPath {
    param([string]$Path)
    if ([string]::IsNullOrWhiteSpace($Path)) { throw 'PATH_EMPTY' }
    $full = [System.IO.Path]::GetFullPath($Path)
    if ($full.StartsWith('\\')) { throw 'UNC_PATH_NOT_SUPPORTED: use a local disk.' }
    return $full.TrimEnd([System.IO.Path]::DirectorySeparatorChar)
}

function Assert-PathUnderRoot {
    param([string]$Path, [string]$Root, [switch]$AllowRoot)
    $full = Get-LocalFullPath $Path
    $rootFull = Get-LocalFullPath $Root
    $prefix = $rootFull + [System.IO.Path]::DirectorySeparatorChar
    if (($AllowRoot -and $full.Equals($rootFull, [StringComparison]::OrdinalIgnoreCase)) -or
        $full.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { return $full }
    throw "PATH_OUTSIDE_ALLOWED_ROOT: $full"
}

function Assert-NoReparsePath {
    param([string]$Path)
    $cursor = [System.IO.Path]::GetFullPath($Path)
    while (-not [string]::IsNullOrEmpty($cursor)) {
        if (Test-Path -LiteralPath $cursor) {
            $item = Get-Item -LiteralPath $cursor -Force
            if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw "REPARSE_PATH_NOT_ALLOWED: $cursor"
            }
        }
        $parent = [System.IO.Path]::GetDirectoryName($cursor)
        if ($parent -eq $cursor) { break }
        $cursor = $parent
    }
}

function Assert-PlainTree {
    param([string]$Directory)
    Assert-NoReparsePath $Directory
    if (-not (Test-Path -LiteralPath $Directory -PathType Container)) { throw "DIRECTORY_MISSING: $Directory" }
    # Inspect directories before recursing; never follow a junction into an unrelated tree.
    $queue = New-Object 'System.Collections.Generic.Queue[string]'
    $queue.Enqueue($Directory)
    while ($queue.Count -gt 0) {
        foreach ($item in Get-ChildItem -LiteralPath $queue.Dequeue() -Force) {
            if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw "REPARSE_ENTRY_NOT_ALLOWED: $($item.FullName)"
            }
            if ($item.PSIsContainer) { $queue.Enqueue($item.FullName) }
        }
    }
}

function Assert-NewPortableOutput {
    param([string]$OutputDirectory, [string]$RepositoryRoot, [string[]]$Inputs = @())
    $allowed = Join-Path $RepositoryRoot 'dist\portable'
    $full = Assert-PathUnderRoot $OutputDirectory $allowed
    Assert-NoReparsePath $full
    foreach ($inputPath in $Inputs) {
        $inputFull = Get-LocalFullPath $inputPath
        if ($full.Equals($inputFull, [StringComparison]::OrdinalIgnoreCase) -or
            $inputFull.StartsWith($full + '\', [StringComparison]::OrdinalIgnoreCase) -or
            $full.StartsWith($inputFull + '\', [StringComparison]::OrdinalIgnoreCase)) {
            throw 'OUTPUT_OVERLAPS_INPUT'
        }
    }
    if (Test-Path -LiteralPath $full) { throw "OUTPUT_ALREADY_EXISTS: choose a new output directory; existing files are never deleted: $full" }
    return $full
}

function Assert-RunId {
    param([string]$RunId)
    if ($RunId -notmatch '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$') { throw 'INVALID_RUN_ID' }
}

function Assert-OfficialUri {
    param([string]$Url, [string[]]$AllowedHosts)
    $uri = $null
    if (-not [Uri]::TryCreate($Url, [UriKind]::Absolute, [ref]$uri) -or
        $uri.Scheme -cne 'https' -or $uri.Port -ne 443 -or $uri.UserInfo -or $uri.Fragment -or
        $AllowedHosts -notcontains $uri.DnsSafeHost.ToLowerInvariant()) {
        throw "UNAPPROVED_DOWNLOAD_URL: $Url"
    }
    return $uri
}

function Save-OfficialDownload {
    param([string]$Url, [string]$Destination, [string[]]$AllowedHosts, [int]$TimeoutSeconds = 300)
    Add-Type -AssemblyName System.Net.Http
    $handler = New-Object System.Net.Http.HttpClientHandler
    $handler.AllowAutoRedirect = $false
    $client = New-Object System.Net.Http.HttpClient($handler)
    $client.Timeout = [TimeSpan]::FromSeconds($TimeoutSeconds)
    $current = Assert-OfficialUri $Url $AllowedHosts
    $partial = $Destination + '.partial-' + [Guid]::NewGuid().ToString('N')
    try {
        for ($redirect = 0; $redirect -le 5; $redirect++) {
            $response = $client.GetAsync($current, [Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
            try {
                $status = [int]$response.StatusCode
                if ($status -ge 300 -and $status -lt 400) {
                    if ($null -eq $response.Headers.Location) { throw 'REDIRECT_WITHOUT_LOCATION' }
                    $next = [Uri]::new($current, $response.Headers.Location)
                    $current = Assert-OfficialUri $next.AbsoluteUri $AllowedHosts
                    continue
                }
                [void]$response.EnsureSuccessStatusCode()
                $stream = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
                $target = [IO.File]::Open($partial, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
                try { $stream.CopyTo($target) } finally { $target.Dispose(); $stream.Dispose() }
                # Destination is task-generated cache, not an arbitrary user file.
                if (Test-Path -LiteralPath $Destination) { throw "DOWNLOAD_DESTINATION_EXISTS: $Destination" }
                Move-Item -LiteralPath $partial -Destination $Destination
                return [pscustomobject]@{ finalUrl = $current.AbsoluteUri; downloadedAtUtc = [DateTime]::UtcNow.ToString('o') }
            } finally { $response.Dispose() }
        }
        throw 'TOO_MANY_REDIRECTS'
    } finally {
        $client.Dispose(); $handler.Dispose()
        # A failed partial download stays in the tool cache for diagnosis; never delete an input tree.
    }
}

function Find-DotnetSdkArchive {
    param($ChannelMetadata, [string]$Version)
    $sdkMatches = @()
    foreach ($release in @(Get-JsonValue $ChannelMetadata 'releases')) {
        $sdks = @()
        $primary = Get-JsonValue $release 'sdk'
        if ($null -ne $primary) { $sdks += $primary }
        $sdks += @(Get-JsonValue $release 'sdks')
        foreach ($sdk in $sdks) {
            if ((Get-JsonValue $sdk 'version') -cne $Version) { continue }
            $files = @(Get-JsonValue $sdk 'files') + @(Get-JsonValue $sdk 'sdk-files')
            foreach ($file in $files) {
                if ((Get-JsonValue $file 'rid') -cne 'win-x64') { continue }
                $url = [string](Get-JsonValue $file 'url')
                if ($url -notmatch '\.zip$') { continue }
                $hash = [string](Get-JsonValue $file 'hash')
                if ($hash -notmatch '^[0-9A-Fa-f]{128}$') { throw 'SDK_METADATA_SHA512_INVALID' }
                $sdkMatches += [pscustomobject]@{ version = $Version; url = $url; sha512 = $hash.ToLowerInvariant() }
            }
        }
    }
    $distinct = @($sdkMatches | Sort-Object url, sha512 -Unique)
    if ($distinct.Count -ne 1) { throw "SDK_ARCHIVE_NOT_UNIQUE: exact win-x64 ZIP for $Version; found $($distinct.Count)." }
    return $distinct[0]
}

function Get-PeMachine {
    param([string]$FilePath)
    $stream = [IO.File]::OpenRead($FilePath)
    $reader = New-Object IO.BinaryReader($stream)
    try {
        if ($stream.Length -lt 64 -or $reader.ReadUInt16() -ne 0x5A4D) { throw 'PE_DOS_HEADER_INVALID' }
        [void]$stream.Seek(0x3C, [IO.SeekOrigin]::Begin)
        $offset = $reader.ReadInt32()
        if ($offset -lt 64 -or $offset -gt $stream.Length - 6) { throw 'PE_OFFSET_INVALID' }
        [void]$stream.Seek($offset, [IO.SeekOrigin]::Begin)
        if ($reader.ReadUInt32() -ne 0x00004550) { throw 'PE_SIGNATURE_INVALID' }
        return [int]$reader.ReadUInt16()
    } finally { $reader.Dispose(); $stream.Dispose() }
}

function Assert-ExactRuntimeVersion {
    param([string]$Actual, [string]$Expected)
    if ($Actual -notmatch '^\d+\.\d+\.\d+\.\d+$' -or $Expected -notmatch '^\d+\.\d+\.\d+\.\d+$' -or
        [Version]::Parse($Actual) -ne [Version]::Parse($Expected)) {
        throw "RUNTIME_VERSION_MISMATCH: actual=$Actual expected=$Expected"
    }
}

function Get-TreeFileIndex {
    param([string]$Directory, [string[]]$Exclude = @())
    Assert-PlainTree $Directory
    $root = Get-LocalFullPath $Directory
    $items = @()
    foreach ($file in Get-ChildItem -LiteralPath $Directory -Recurse -File -Force | Sort-Object FullName) {
        $relative = $file.FullName.Substring($root.Length + 1).Replace('\', '/')
        if ($Exclude -contains $relative) { continue }
        $items += [pscustomobject]@{ path = $relative; byteLength = $file.Length; sha256 = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
    }
    return $items
}

function Get-LicenseIndex {
    param([string]$Directory)
    return @(Get-TreeFileIndex $Directory | Where-Object { [IO.Path]::GetFileName($_.path) -match '(?i)(license|licence|notice|credits|eula|third.?party)' })
}

function Assert-FileIndex {
    param([string]$Directory, $Index)
    $entries = @($Index)
    if ($entries.Count -eq 0) { throw 'FILE_INDEX_EMPTY' }
    $seen = @{}
    foreach ($entry in $entries) {
        if ($entry.path -match '(^/|\\|:|(^|/)\.\.(/|$))' -or [string]::IsNullOrWhiteSpace($entry.path)) { throw 'FILE_INDEX_PATH_INVALID' }
        $full = Assert-PathUnderRoot (Join-Path $Directory $entry.path) $Directory
        $key = $entry.path.ToLowerInvariant()
        if ($seen.ContainsKey($key)) { throw 'FILE_INDEX_DUPLICATE' }
        $seen[$key] = $true
        Assert-NoReparsePath $full
        if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { throw "INDEXED_FILE_MISSING: $($entry.path)" }
        if ((Get-Item -LiteralPath $full).Length -ne $entry.byteLength -or
            (Get-FileHash -LiteralPath $full -Algorithm SHA256).Hash -ine $entry.sha256) { throw "INDEXED_FILE_CHANGED: $($entry.path)" }
    }
}

function Assert-FixedRuntime {
    param([string]$RuntimeDirectory, [string]$Version)
    Assert-PlainTree $RuntimeDirectory
    $exe = Join-Path $RuntimeDirectory 'msedgewebview2.exe'
    if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'FIXED_RUNTIME_EXE_MISSING' }
    if ((Get-PeMachine $exe) -ne 0x8664) { throw 'FIXED_RUNTIME_NOT_X64' }
    $info = (Get-Item -LiteralPath $exe).VersionInfo
    $actual = '{0}.{1}.{2}.{3}' -f $info.FileMajorPart, $info.FileMinorPart, $info.FileBuildPart, $info.FilePrivatePart
    Assert-ExactRuntimeVersion $actual $Version
    $signature = Get-AuthenticodeSignature -LiteralPath $exe
    $subject = if ($null -ne $signature.SignerCertificate) { $signature.SignerCertificate.Subject } else { '' }
    if ($signature.Status -ne 'Valid' -or $subject -notmatch '(^|,\s*)O=Microsoft Corporation(,|$)') { throw 'FIXED_RUNTIME_MICROSOFT_SIGNATURE_NOT_CONFIRMED' }
    $licenses = @(Get-LicenseIndex $RuntimeDirectory)
    if ($licenses.Count -eq 0) { throw 'FIXED_RUNTIME_LICENSES_MISSING' }
    return [pscustomobject]@{ actualFileVersion = $actual; actualPeMachine = '0x8664'; authenticodeStatus = 'Valid'; signer = $subject; signerThumbprint = $signature.SignerCertificate.Thumbprint; licenseFiles = $licenses }
}

function Get-PinnedDotnet {
    param([string]$RepositoryRoot, [string]$DotnetPath = '')
    $versions = Get-NativeVersions $RepositoryRoot
    if (-not $DotnetPath) { $DotnetPath = Join-Path $RepositoryRoot '.tools\dotnet\dotnet.exe' }
    $DotnetPath = Get-LocalFullPath $DotnetPath
    Assert-NoReparsePath $DotnetPath
    if (-not (Test-Path -LiteralPath $DotnetPath -PathType Leaf)) { throw 'SDK_NOT_READY: run scripts/setup-dotnet.ps1; no arbitrary PATH SDK fallback.' }
    Push-Location $RepositoryRoot
    try {
        $actual = (& $DotnetPath --version 2>&1 | Out-String).Trim()
        if ($LASTEXITCODE -ne 0 -or $actual -cne $versions.sdk.version) { throw "SDK_VERSION_MISMATCH: expected=$($versions.sdk.version), observed=$actual" }
    } finally { Pop-Location }
    return [IO.Path]::GetFullPath($DotnetPath)
}

function Initialize-NativeBuildEnvironment {
    param([string]$RepositoryRoot)
    $tools = Join-Path $RepositoryRoot '.tools'
    foreach ($name in @('temp', 'dotnet-home', 'appdata', 'nuget-http-cache', 'nuget-scratch')) {
        $path = Join-Path $tools $name
        Assert-NoReparsePath $path
        New-Item -ItemType Directory -Force -Path $path | Out-Null
    }
    # These variables affect only this build process and its children, never machine settings.
    $env:TEMP = Join-Path $tools 'temp'
    $env:TMP = $env:TEMP
    $env:APPDATA = Join-Path $tools 'appdata'
    $env:DOTNET_CLI_HOME = Join-Path $tools 'dotnet-home'
    $env:NUGET_HTTP_CACHE_PATH = Join-Path $tools 'nuget-http-cache'
    $env:NUGET_SCRATCH = Join-Path $tools 'nuget-scratch'
    $env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
    $env:DOTNET_SKIP_FIRST_TIME_EXPERIENCE = '1'
    $env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = 'false'
    $env:DOTNET_GENERATE_ASPNET_CERTIFICATE = 'false'
}

function Assert-RealPackageLock {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw "DEPENDENCY_LOCK_MISSING: $Path; generate once with dotnet restore --use-lock-file, review, then use --locked-mode." }
    $lock = Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json
    $dependencies = Get-JsonValue $lock 'dependencies'
    if ($null -eq $dependencies -or @($dependencies.PSObject.Properties).Count -eq 0) { throw 'DEPENDENCY_LOCK_EMPTY' }
    foreach ($target in $dependencies.PSObject.Properties) {
        foreach ($package in $target.Value.PSObject.Properties) {
            if ((Get-JsonValue $package.Value 'type') -eq 'Project') { continue }
            $hash = [string](Get-JsonValue $package.Value 'contentHash')
            try { $bytes = [Convert]::FromBase64String($hash) } catch { throw "DEPENDENCY_LOCK_HASH_INVALID: $($package.Name)" }
            if ($bytes.Length -ne 64) { throw "DEPENDENCY_LOCK_HASH_INVALID: $($package.Name)" }
        }
    }
}
