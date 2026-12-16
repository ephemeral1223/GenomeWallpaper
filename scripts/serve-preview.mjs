/** Standalone preview server. Requires Node.js >=22; never serves outside this folder. */
import { createServer } from 'node:http';
import { createReadStream,existsSync,lstatSync } from 'node:fs';
import { resolve,sep,extname } from 'node:path';
import { spawn } from 'node:child_process';
const root=resolve(import.meta.dirname),port=Number(process.argv.find(a=>/^\d+$/.test(a))??18744);
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.json':'application/json','.woff2':'font/woff2','.png':'image/png','.gb':'text/plain; charset=utf-8'};
createServer((req,res)=>{
  if(req.method!=='GET'&&req.method!=='HEAD')return res.writeHead(405).end();
  let file;try{file=resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname==='/'?'/index.html':new URL(req.url,'http://localhost').pathname));}catch{return res.writeHead(400).end();}
  if(!file.startsWith(root+sep)||!existsSync(file)||!lstatSync(file).isFile())return res.writeHead(404).end();
  for(let part=root;part.length<file.length;){const rest=file.slice(part.length+1).split(sep)[0];part=resolve(part,rest);if(lstatSync(part).isSymbolicLink())return res.writeHead(404).end();}
  res.writeHead(200,{'content-type':mime[extname(file)]??'application/octet-stream','cache-control':'no-store'});
  if(req.method==='HEAD')return res.end();createReadStream(file).pipe(res);
}).on('error',error=>{console.error('Preview server: '+error.message);process.exitCode=1;}).listen(port,'127.0.0.1',()=>{
  const url=`http://127.0.0.1:${port}/index.html`;console.log(url+'\nStop: Ctrl+C. Browser preview; no desktop changes.');
  if(process.argv.includes('--open')&&process.platform==='win32')spawn('rundll32.exe',['url.dll,FileProtocolHandler',url],{stdio:'ignore',windowsHide:true}).on('error',()=>{});
});
