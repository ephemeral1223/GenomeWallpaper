import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { resolve, join, extname, sep } from 'node:path';
import { spawn } from 'node:child_process';
const root = resolve(import.meta.dirname, '../.tools/web-js');
const evidence = resolve(import.meta.dirname, '../reports/visual-revision-2026-11-02/browser');
const port = Number(process.argv[2] ?? 18743);
mkdirSync(evidence, { recursive: true });
const mime = { '.html':'text/html; charset=utf-8', '.js':'text/javascript', '.css':'text/css', '.woff2':'font/woff2', '.json':'application/json' };
createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'POST' && url.pathname === '/__capture') {
    const stem = url.searchParams.get('stem') ?? '';
    if (!/^[a-zA-Z0-9._-]{1,100}$/.test(stem)) { res.writeHead(400).end(); return; }
    let body = ''; req.on('data', chunk => { body += chunk; });
    req.on('end', () => { try { const value = JSON.parse(body); writeFileSync(join(evidence, stem + (url.searchParams.has('failed') ? '.failed' : '') + '.json'), JSON.stringify(value, null, 2)); res.writeHead(204).end(); } catch { res.writeHead(400).end(); } });
    return;
  }
  const file = resolve(root, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
  if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': mime[extname(file)] ?? 'application/octet-stream', 'cache-control':'no-store' });
  createReadStream(file).pipe(res);
}).on('error', error => { console.error('Preview server failed: ' + error.code); process.exitCode = 1; }).listen(port, '127.0.0.1', () => {
  const url = 'http://127.0.0.1:' + port + '/index.html';
  console.log('Ordinary web preview: ' + url + '\nStop: Ctrl+C. No desktop wallpaper changes.');
  if (process.argv.includes('--open')) {
    // Only the generated loopback URL is passed to the OS browser opener.
    const opener = process.platform === 'win32' ? spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true, stdio: 'ignore' }) : null;
    opener?.on('error', () => console.error('Browser did not open; use the loopback URL above.'));
  }
});
