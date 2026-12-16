import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {repo,newOutput} from './release-files.mjs';
const args=process.argv.slice(2),id=args[args.indexOf('--id')+1];
if(!args.includes('--id')||!/^[a-z0-9-]{1,64}$/.test(id))throw Error('Use --id candidate-id');
const web=newOutput(join(repo,'.tools/release-builds',id),join(repo,'.tools/release-builds'));
const we=newOutput(join(repo,'dist/release',id,'we'),join(repo,'dist/release'));
newOutput(join(repo,'dist/portable',id),join(repo,'dist/portable'));newOutput(join(repo,'dist/preview'),join(repo,'dist'));
const env={...process.env,DNAWALL_WEB_BUILD_ROOT:web,DNAWALL_WEB_PACKAGE_ROOT:we};
for(const [script,scriptArgs]of [['build-web.mjs',[]],['build-we.mjs',[]],['build-preview.mjs',[]],['build-portable.mjs',['-RunId',id,'-AssetsDirectory',we]],['finalize-release.mjs',['--id',id]]]){
 const result=spawnSync(process.execPath,[join(repo,'scripts',script),...scriptArgs],{cwd:repo,env,stdio:'inherit'});
 if(result.error||result.status!==0){console.error('Failed: '+script);process.exit(result.status||1);}
}
console.log('Candidate built. Run release checks and release:verify; no publication performed.');
