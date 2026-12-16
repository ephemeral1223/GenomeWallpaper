import { spawnSync } from 'node:child_process';
import { dirname, resolve, join, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hosts = process.platform === 'win32' ? ['pwsh', 'powershell'] : ['pwsh'];
let tested = 0;
for (const host of hosts) {
  const env = { ...process.env };
  if (host === 'powershell') env.PSModulePath = [join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules'), join(env.ProgramFiles, 'WindowsPowerShell', 'Modules')].join(delimiter);
  const result = spawnSync(host, ['-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', resolve(root, 'scripts/test-build-tools.ps1')], { cwd: root, stdio: 'inherit', env });
  if (result.error?.code === 'ENOENT') continue;
  if (result.error || result.status !== 0) process.exit(result.status || 1);
  tested++;
}
if (!tested) { console.error('No PowerShell host available.'); process.exit(1); }
