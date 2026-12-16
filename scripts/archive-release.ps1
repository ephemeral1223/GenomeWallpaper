param([Parameter(Mandatory=$true)][ValidatePattern('^[a-z0-9-]{1,64}$')][string]$Id,
 [ValidateSet('we','preview','portable')][string[]]$Hosts=@('we','preview','portable'))
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'native-build-common.ps1')
$repo=Get-LocalFullPath (Split-Path -Parent $PSScriptRoot)
$root=Assert-PathUnderRoot (Join-Path $repo "dist/release/$Id") (Join-Path $repo 'dist/release')
$manifest=Get-Content -LiteralPath (Join-Path $root 'release-manifest.json') -Raw | ConvertFrom-Json
if($manifest.candidate -cne $Id){throw 'CANDIDATE_MISMATCH'}
$out=Join-Path $root 'archives'
if(Test-Path -LiteralPath $out){throw 'ARCHIVES_ALREADY_EXIST: preserve old archives before rebuilding'}
New-Item -ItemType Directory -Path $out | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem
$entries=@()
foreach($name in $Hosts){
 $artifact=$manifest.artifacts.$name
 $source=Assert-PathUnderRoot (Join-Path $repo $artifact.root) (Join-Path $repo 'dist')
 Assert-PlainTree $source
 $zip=Join-Path $out ("GenomeWallpaper-$Id-$name.zip")
 [IO.Compression.ZipFile]::CreateFromDirectory($source,$zip,[IO.Compression.CompressionLevel]::Optimal,$false)
 $archive=[IO.Compression.ZipFile]::OpenRead($zip)
 try{$files=@($archive.Entries | Where-Object { -not $_.FullName.EndsWith('/') } | ForEach-Object {
  $stream=$_.Open();$algorithm=[Security.Cryptography.SHA256]::Create()
  try{$hash=([BitConverter]::ToString($algorithm.ComputeHash($stream))).Replace('-','').ToLowerInvariant()}finally{$stream.Dispose();$algorithm.Dispose()}
  [pscustomobject]@{path=$_.FullName.Replace('\','/');bytes=$_.Length;sha256=$hash}
 })}finally{$archive.Dispose()}
 if($files.Count -ne @($artifact.fileIndex).Count){throw 'ZIP_FILE_COUNT_MISMATCH'}
 foreach($f in $artifact.fileIndex){$match=@($files | Where-Object { $_.path -ceq $f.path });if($match.Count -ne 1 -or $match[0].sha256 -cne $f.sha256){throw "ZIP_FILE_HASH_MISMATCH: $name/$($f.path)"}}
 $entries += [pscustomobject]@{host=$name;path="archives/$(Split-Path -Leaf $zip)";bytes=(Get-Item -LiteralPath $zip).Length;sha256=(Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant();entries=$files}
}
[pscustomobject]@{candidate=$Id;status='LOCAL_CANDIDATE_NOT_PUBLISHED';archives=$entries} | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath (Join-Path $root 'archives.json') -Encoding UTF8
($entries | ForEach-Object {$_.sha256+'  '+(Split-Path -Leaf $_.path)}) | Set-Content -LiteralPath (Join-Path $out 'SHA256SUMS.txt') -Encoding ASCII
Write-Host "$($entries.Count) candidate ZIP(s) created and every decompressed entry verified. Acceptance status is separate."
