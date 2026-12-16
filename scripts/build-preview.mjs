import { packageWe } from './build-we.mjs';
import { newOutput,repo } from './release-files.mjs';
import { resolve,join } from 'node:path';
import { cpSync } from 'node:fs';
try{
  const out=newOutput(process.env.DNAWALL_PREVIEW_OUT??join(repo,'dist/preview'),join(repo,'dist'));
  packageWe(out,process.env.DNAWALL_WEB_BUILD_ROOT??join(repo,'.tools/web-js'),'browser');
  cpSync(join(repo,'scripts/serve-preview.mjs'),join(out,'serve-preview.mjs'));
  cpSync(join(repo,'scripts/start-preview.cmd'),join(out,'start-preview.cmd'));
}catch(error){console.error('[build:preview] '+error.message);process.exitCode=1;}
