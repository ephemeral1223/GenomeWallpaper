// build:portable — run scripts/publish-portable.ps1 (real dotnet publish + portable layout).
import { spawn } from 'node:child_process';
import { dirname, join, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const ps1 = join(repoRoot, 'scripts', 'publish-portable.ps1');
const candidates = process.platform === 'win32' ? ['pwsh', 'powershell'] : ['pwsh'];
if (process.argv.slice(2).some(a => a === '--help' || a === '-h')) {
  console.log('Usage: npm run build:portable -- [-RunId ID] [-RuntimeDirectory PATH] [-AssetsDirectory PATH] [-OutputDirectory PATH] [-DotnetPath PATH]\nDefaults use the exact SDK and verified Fixed Runtime registered in .tools. Existing output directories are never replaced.');
  process.exit(0);
}
// Process-only policy permits this locally authored script on Windows PowerShell 5.1.
const args = ['-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', ps1, ...process.argv.slice(2)];
function run(idx) {
  if (idx >= candidates.length) { console.error('[build:portable] No PowerShell (pwsh/powershell) available.'); process.exit(1); }
  const env = { ...process.env };
  if (candidates[idx] === 'powershell') env.PSModulePath = [join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules'), join(env.ProgramFiles, 'WindowsPowerShell', 'Modules')].join(delimiter);
  const cmd = spawn(candidates[idx], args, { stdio: 'inherit', cwd: repoRoot, env });
  cmd.on('error', error => {
    if (error.code === 'ENOENT') run(idx + 1);
    else { console.error(error.message); process.exit(1); }
  });
  cmd.on('exit', (code, signal) => {
    if (signal) console.error('[build:portable] PowerShell ended with signal ' + signal);
    process.exit(code == null ? 1 : code);
  });
}
run(0);
