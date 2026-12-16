import {importSources} from '../packages/core/src/index.ts';
import {buildHudModelFromDataset} from '../apps/web/src/data/hud-model.ts';
import {REFERENCE_SCENARIO} from '../apps/web/src/harness/scenario.ts';
const b=new TextEncoder().encode('>SYNTHETIC_20Mb\n'+'ACGT'.repeat(5000000));
console.time('parse');const r=importSources([{sourceFileId:'synthetic',displayName:'synthetic.fa',bytes:b}]);console.timeEnd('parse');
if(r.status!=='success')throw Error(r.status);
console.time('hud');const m=buildHudModelFromDataset(r.dataset,REFERENCE_SCENARIO);console.timeEnd('hud');console.log(m.lengthBp,m.composition.counts);
