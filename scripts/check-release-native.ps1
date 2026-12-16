param([ValidatePattern('^[a-z0-9-]{1,64}$')][string]$Id='rc-20261104-04',[string]$EvidenceOut='reports/task-09/evidence/native',[string]$ValidationRoot='')
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'native-build-common.ps1')
$repo=Get-LocalFullPath (Split-Path -Parent $PSScriptRoot)
$out=Assert-PathUnderRoot (Join-Path $repo $EvidenceOut) (Join-Path $repo 'reports')
New-Item -ItemType Directory -Path $out -Force | Out-Null
if(-not $ValidationRoot){$ValidationRoot=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'GenomeWallpaper/ReleaseValidation'}
$ValidationRoot=Get-LocalFullPath $ValidationRoot
Assert-NoReparsePath $ValidationRoot
# Exercise an ordinary extracted deployment. Managed development directories may
# impose execution restrictions that are absent from the distributed ZIP.
if($ValidationRoot.Equals($repo,[StringComparison]::OrdinalIgnoreCase) -or $ValidationRoot.StartsWith($repo+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'VALIDATION_ROOT_MUST_BE_OUTSIDE_WORKSPACE'}
$target=Assert-PathUnderRoot (Join-Path $ValidationRoot "$Id/中文 空格路径-03") $ValidationRoot
if(Test-Path -LiteralPath $target){throw 'VALIDATION_TARGET_EXISTS'}
$zip=Join-Path $repo "dist/release/$Id/archives/GenomeWallpaper-$Id-portable.zip"
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::ExtractToDirectory($zip,$target)
$exe=Join-Path $target 'GenomeWallpaper.Host.exe'
$help=Start-Process -FilePath $exe -ArgumentList '--help' -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $out 'help.txt') -RedirectStandardError (Join-Path $out 'help-stderr.txt')
$helpHandle=$help.Handle
if(-not $help.WaitForExit(10000)){Stop-Process -Id $help.Id -Force;throw 'HELP_EXIT_DEADLINE'}
$help.Refresh();$helpExit=$help.ExitCode
if($helpExit -ne 0){throw 'EXTRACTED_HELP_FAILED'}
$data=Join-Path $repo ".local/release-validation/$Id/isolated-data"
if(Test-Path -LiteralPath $data){throw 'VALIDATION_DATA_EXISTS'}
New-Item -ItemType Directory -Path (Join-Path $data 'dataset') -Force | Out-Null
$seed=Join-Path $repo '.tools/g0-data-batch02/dataset'
Copy-Item -LiteralPath (Join-Path $seed 'current.json') -Destination (Join-Path $data 'dataset/current.json')
Copy-Item -LiteralPath (Join-Path $seed 'packages') -Destination (Join-Path $data 'dataset/packages') -Recurse
# Explicit companion + hidden window. No desktop, no runtime fallback and no safety bypass.
$arguments=@('--companion','--data-dir',$data,'--exit-after','12')
$quoted=($arguments | ForEach-Object { '"'+$_.Replace('"','\"')+'"' }) -join ' '
$start=[DateTimeOffset]::UtcNow
$process=Start-Process -FilePath $exe -ArgumentList $quoted -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $out 'stdout.txt') -RedirectStandardError (Join-Path $out 'stderr.txt')
$handle=$process.Handle
$timedOut=-not $process.WaitForExit(32000)
if($timedOut){Stop-Process -Id $process.Id -Force;$process.WaitForExit(5000) | Out-Null}
$process.Refresh();$code=$process.ExitCode
$log=Join-Path $data 'logs/host-controller.log'
if(Test-Path -LiteralPath $log){Copy-Item -LiteralPath $log -Destination (Join-Path $out 'controller.log')}
$text=if(Test-Path -LiteralPath $log){Get-Content -LiteralPath $log -Raw}else{''}
$result=[pscustomobject]@{candidate=$Id;bundleSha256=(Get-FileHash -LiteralPath (Join-Path $target 'web/assets/app.js') -Algorithm SHA256).Hash.ToLowerInvariant();hostDllSha256=(Get-FileHash -LiteralPath (Join-Path $target 'GenomeWallpaper.Host.dll') -Algorithm SHA256).Hash.ToLowerInvariant();scope='Companion smoke with hidden startup requested; not visible HUD/WE/desktop acceptance';extractedChineseSpacePath=$true;helpExit=$helpExit;startedUtc=$start.ToString('O');endedUtc=[DateTimeOffset]::UtcNow.ToString('O');exitCode=$code;deadlineExceeded=$timedOut;runtimeSource='bundled fixed Runtime, no fallback';controllerReady=$text.Contains('controller-ready');navigationSucceeded=($text -match 'WebView2 navigation completed success=True');desktopRequested=$false}
$result | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $out 'result.json') -Encoding UTF8
if($timedOut -or $code -ne 0 -or -not $result.controllerReady -or -not $result.navigationSucceeded){exit 1}
exit 0
