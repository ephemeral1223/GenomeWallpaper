import { Application } from '../src/client/application.ts';
import { IndexedDBStore } from '../src/store/indexed-db.ts';
import { WorkerClient } from '../src/client/worker-client.ts';
import { DEMO_GENBANK } from '../src/data/demo-genbank.ts';
const results: Array<{check:string;passed:boolean}> = [];
const check = (name: string, passed: boolean) => { results.push({check:name,passed}); if (!passed) throw Error(name); };
const bytes = (text:string) => new TextEncoder().encode(text).buffer as ArrayBuffer;
async function run(): Promise<void> {
  const name = 'browser-integration-' + Date.now();
  const store = new IndexedDBStore({dbName:name});
  let transport: Worker;
  let recover!:()=>void;
  const recovered = new Promise<void>(resolve=>{recover=resolve;});
  const factory = () => { transport = new Worker('./assets/science-worker.js'); return transport; };
  const app = new Application(store, factory, code=>{if(code==='WORKER_RECOVERED')recover();});
  await app.import([{sourceFileId:'demo-pbr322',displayName:'pbr322.gb',bytes:bytes(DEMO_GENBANK)}]);
  const first = await app.view({focusBp:99});
  check('classic Worker -> parse -> IDB commit -> attach -> snapshot -> HUD model', first.presentation.lengthBp===4361 && first.presentation.datasetRevision===first.state.datasetRevision && first.detail.sequence.length===56);
  try { await app.import([{sourceFileId:'broken',displayName:'broken.gb',bytes:bytes('LOCUS X 1 bp DNA\n//')}]); } catch {}
  check('failed import retains committed snapshot and active IDB pointer',app.snapshot===first && (await store.readActiveDataset())?.datasetRevision===first.state.datasetRevision);
  app.dispose(); store.close();
  const reopened = new IndexedDBStore({dbName:name});
  const second = new Application(reopened,factory,code=>{if(code==='WORKER_RECOVERED')recover();});
  check('real IndexedDB reopen and reattach',await second.restore());
  await second.view({focusBp:120});
  transport!.terminate(); transport!.dispatchEvent(new Event('error'));
  await recovered;
  check('terminated transport + injected error event reconstructs Worker from IDB',second.snapshot?.state.focusBp===120 && second.snapshot?.presentation.focusBase.position1===121);
  const client = second.client;
  let requested = false;
  const originalReceive = client.scheduler.receive.bind(client.scheduler);
  let cancelReply: Promise<unknown> | undefined;
  let targetId = -1;
  client.scheduler.receive = reply => {
    originalReceive(reply);
    if(reply.status==='progress' && !requested){requested=true;targetId=reply.requestId;setTimeout(()=>{cancelReply=client.cancel(targetId);},200);}
  };
  const pending = client.parse([{sourceFileId:'large',displayName:'cancel-20mb.fasta',bytes:bytes('>cancel\n'+'ACGT'.repeat(5_000_000)+'\n')}],{datasetRevision:'cancel-pending',viewRevision:100});
  const cancelled = await pending;
  const accepted = await cancelReply as {payload?:{accepted?:boolean}};
  check('20 Mb parse cancellation produces cancelled and no success commit',cancelled.status==='cancelled' && accepted?.payload?.accepted===true && (await reopened.readActiveDataset())?.datasetRevision===first.state.datasetRevision);
  client.scheduler.receive = originalReceive;
  const completed = await client.call('analyse',{kind:'probe',buffer:new ArrayBuffer(8)},{datasetRevision:first.state.datasetRevision,viewRevision:101});
  const late = await client.cancel(completed.requestId);
  check('cancel after terminal success returns accepted=false',(late.payload as {accepted:boolean}).accepted===false);
  second.dispose();reopened.close();
}
void run().then(()=>finish(null),error=>finish(String(error)));
async function finish(error:string|null):Promise<void>{
  const result={schemaVersion:1,results,error,passed:!error&&results.every(r=>r.passed)};
  document.body.textContent=JSON.stringify(result,null,2);
  document.documentElement.setAttribute('data-integration-complete','true');
  await fetch('/__capture?stem=integration',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(result)});
}
