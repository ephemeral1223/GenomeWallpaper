import { existsSync,lstatSync,readdirSync,readFileSync } from 'node:fs';
import { resolve,relative,dirname,join,isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
export const repo=resolve(import.meta.dirname,'..');
export function inside(path,root){
  const full=resolve(path),rel=relative(resolve(root),full);
  if(!rel||rel.startsWith('..')||isAbsolute(rel))throw Error('OUTPUT_OUTSIDE_ROOT');
  for(let cursor=full;;cursor=dirname(cursor)){
    if(existsSync(cursor)&&lstatSync(cursor).isSymbolicLink())throw Error('LINK_NOT_ALLOWED');
    if(cursor===dirname(cursor))break;
  }
  return full;
}
export function newOutput(path,root){const full=inside(path,root);if(existsSync(full))throw Error('OUTPUT_ALREADY_EXISTS');return full;}
export function files(root){
  if(lstatSync(root).isSymbolicLink())throw Error('LINK_NOT_ALLOWED');
  return readdirSync(root,{withFileTypes:true}).flatMap(e=>{const full=join(root,e.name);if(e.isSymbolicLink())throw Error('LINK_NOT_ALLOWED');return e.isDirectory()?files(full):[full];}).sort();
}
export const sha=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
export function index(root,exclude=[]){return files(root).filter(p=>!exclude.includes(relative(root,p).replaceAll('\\','/'))).map(p=>({path:relative(root,p).replaceAll('\\','/'),bytes:lstatSync(p).size,sha256:sha(p)}));}
