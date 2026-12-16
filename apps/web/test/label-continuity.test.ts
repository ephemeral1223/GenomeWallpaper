// @vitest-environment jsdom
import {afterEach,expect,test,vi} from 'vitest';
import type {ViewSnapshot} from '@genome-wallpaper/core';
import {HelixRenderer} from '../src/helix/renderer.ts';
import {computeLayout} from '../src/layout/layout.ts';

afterEach(()=>{vi.restoreAllMocks();document.body.replaceChildren();});
function view(focus:number):ViewSnapshot{
 const start=(focus-28+1000)%1000,end=start+56;
 return {state:{datasetRevision:'r1',viewRevision:focus,recordId:'r',focusBp:focus,detailWindowBp:56,selectedFeatureId:null,selectedRestrictionId:null},record:{id:'r',lengthBp:1000,topology:'circular',strandedness:'double'},detail:{datasetRevision:'r1',recordId:'r',sequence:new TextEncoder().encode(Array.from({length:56},(_,i)=>'ACGT'[((start+i)%1000)%4]).join('')),intervals:end>1000?[{start,end:1000},{start:0,end:end-1000}]:[{start,end}]},contextFeatures:{items:[]},contextRestrictions:{items:[]},selectedFeature:null,selectedRestriction:null} as unknown as ViewSnapshot;
}
function setup(){
 const context=new Proxy({measureText:(text:string)=>({width:text.length*5})},{get:(target,key)=>Reflect.get(target,key)??(()=>{})});
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D);
 const root=document.createElement('div');root.innerHTML='<div data-helix-view="main"></div>';document.body.append(root);
 vi.spyOn(root.firstElementChild!,'getBoundingClientRect').mockReturnValue({x:0,y:0,width:1000,height:400,left:0,top:0,right:1000,bottom:400,toJSON(){}});
 const renderer=new HelixRenderer(),layout=computeLayout({width:1920,height:1080});
 const bind=(focus:number,phase:number)=>{renderer.setTravelOffset(phase);renderer.bind(root,view(focus),layout,'en');};
 const cards=()=>[...root.querySelectorAll<SVGGElement>('.helix-callout:not(.helix-callout--focus)')].map(c=>({bp:Number(c.dataset.bp),x:Number(c.querySelector('text')!.getAttribute('x')),y:Number(c.querySelector('text')!.getAttribute('y'))}));
 return{root,renderer,bind,cards};
}
test('all information readouts stay fixed while bases pass their sampling positions and windows rebase',()=>{
 const {renderer,bind,cards}=setup();bind(100,.05);const before=cards();
 bind(100,1.05);const passing=cards();
 expect(passing.map(c=>c.bp)).toEqual([82,119]);
 for(let i=0;i<before.length;i++){expect(passing[i]!.x).toBeCloseTo(before[i]!.x,8);expect(passing[i]!.y).toBeCloseTo(before[i]!.y,8);}
 bind(101,.05);expect(cards()).toEqual(passing);renderer.dispose();
});
test('the focus readout stays in its screen position while its exact scientific target changes',()=>{
 const {root,renderer,bind}=setup();bind(100,1.05);
 const x=()=>Number(root.querySelector('.helix-callout--focus text')!.getAttribute('x'));
 const before=x();bind(101,.05);expect(x()).toBeCloseTo(before,8);
 expect(root.querySelector<SVGGElement>('.helix-callout--focus')!.dataset.bp).toBe('101');
 expect(root.querySelector('.helix-callout--focus text')!.textContent).toContain('102');renderer.dispose();
});
test('sparse base letters use stable bp identities rather than resampling every local window index',()=>{
 const {root,renderer,bind}=setup();const bps=()=>[...root.querySelectorAll<SVGTextElement>('.helix-label--base')].map(c=>Number(c.dataset.bp));
 bind(100,1.05);const before=bps();expect(before.every(Number.isFinite)).toBe(true);
 bind(101,.05);expect(bps()).toEqual(before.filter(bp=>bp>=73));renderer.dispose();
});
test('production main helix leaves direction markers off the molecule across integer rebases',()=>{
 const {root,renderer,bind}=setup();
 const positions=()=>[...root.querySelectorAll<SVGTextElement>('.helix-label')].filter(c=>/[53]′/.test(c.textContent??'')).map(c=>({x:Number(c.getAttribute('x')),y:Number(c.getAttribute('y'))}));
 bind(100,1.05);const before=positions();bind(101,.05);const after=positions();
 expect(before).toHaveLength(0);expect(after).toHaveLength(0);renderer.dispose();
});
test('station content updates during a presentation frame without waiting for another scientific window',()=>{
 const {root,renderer,bind,cards}=setup();bind(100,0);const before=cards();
 renderer.setTravelOffset(.6);renderer.draw(0,120);
 const after=cards();expect(after.map(c=>c.bp)).toEqual([82,119]);
 expect(after.map(c=>({x:c.x,y:c.y}))).toEqual(before.map(c=>({x:c.x,y:c.y})));
 const left=root.querySelector<SVGGElement>('.helix-callout:not(.helix-callout--focus)')!;
 expect(left.dataset.pair).toBe('G–C');expect(left.dataset.hydrogenBonds).toBe('3');
 expect(left.querySelector('text')!.textContent).toBe('BP 83 · G–C');renderer.dispose();
});
test('each fixed readout reports the actual nearest displayed bp at its sampling point',()=>{
 const {root,renderer,bind}=setup();bind(100,0);
 const elements=()=>[...root.querySelectorAll<SVGGElement>('.helix-callout:not(.helix-callout--focus)')];
 const stationX=elements().map(c=>Number(c.querySelector('circle')!.getAttribute('cx')));
 for(const phase of [.2,.7,1.1,1.7]){
  renderer.setTravelOffset(phase);renderer.draw(0,phase*200);
  const tips=[...root.querySelectorAll<SVGCircleElement>('.helix-hit')];
  elements().forEach((card,i)=>{const closest=tips.reduce((a,b)=>Math.abs(Number(a.getAttribute('cx'))-stationX[i]!)<Math.abs(Number(b.getAttribute('cx'))-stationX[i]!)?a:b);expect(card.dataset.bp).toBe(closest.dataset.bp);});
 }
 renderer.dispose();
});
test('fixed stations keep their positions and valid sampled bp identities across the circular origin',()=>{
 const {renderer,bind,cards}=setup();bind(999,.05);const before=cards();bind(0,.05);const after=cards();
 expect(after.map(c=>c.bp)).toEqual([981,18]);
 for(let i=0;i<before.length;i++){expect(after[i]!.x).toBeCloseTo(before[i]!.x,8);expect(after[i]!.y).toBeCloseTo(before[i]!.y,8);}renderer.dispose();
});
test('explicit navigation resets retained annotation choices even if the committed object is reused',()=>{
 const {root,renderer,bind}=setup();bind(100,0);
 const snapshot=view(101),layout=computeLayout({width:1920,height:1080});renderer.bind(root,snapshot,layout,'en');
 renderer.resetAnnotations();renderer.bind(root,snapshot,layout,'en');
 const bps=[...root.querySelectorAll<SVGGElement>('.helix-callout:not(.helix-callout--focus)')].map(c=>Number(c.dataset.bp));
 expect(bps).toEqual([82,119]);renderer.dispose();
});
test('readout text leaves a clear corridor for the complete helix halo at small Chinese font sizes',()=>{
 const {root,renderer}=setup();
 vi.spyOn(root.firstElementChild!,'getBoundingClientRect').mockReturnValue({x:0,y:0,width:794,height:178,left:0,top:0,right:794,bottom:178,toJSON(){}});
 vi.spyOn(window,'getComputedStyle').mockReturnValue({fontSize:'12.15px',fontFamily:'sans-serif',letterSpacing:'0px'} as CSSStyleDeclaration);
 renderer.bind(root,view(100),computeLayout({width:1034,height:624}),'zh');
 expect(root.querySelector('.helix-callout')!.querySelectorAll('text')).toHaveLength(2);
 const textY=(focus:boolean)=>[...root.querySelectorAll<SVGTextElement>(`.helix-callout${focus?'--focus':':not(.helix-callout--focus)'} text`)].map(t=>Number(t.getAttribute('y')));
 for(let angle=0;angle<Math.PI*2;angle+=.3){
  renderer.draw(angle,angle*100);
  const tips=[...root.querySelectorAll<SVGCircleElement>('.helix-hit')].map(t=>Number(t.getAttribute('cy')));
  expect(Math.max(...tips)-Math.min(...tips)).toBeGreaterThan(80);
  expect(Math.max(...textY(false))+4).toBeLessThan(Math.min(...tips)-5);
  expect(Math.min(...textY(true))-13).toBeGreaterThan(Math.max(...tips)+5);
 }
 expect(Math.max(...textY(true))+4).toBeLessThan(178);renderer.dispose();
});
test('fixed readouts centre their lines and use actual GenBank gene qualifiers without direction or bond-count text',()=>{
 const {root,renderer}=setup(),snapshot=view(100);
 const part={start:0,end:1000,strand:'+'};
 snapshot.contextFeatures.items=[
  {id:'a-misc',type:'misc_feature',label:'generated annotation id',qualifiers:{},parts:[part]},
  {id:'b-gene',type:'gene',label:'display label',qualifiers:{gene:['LytC']},parts:[part]},
  {id:'c-cds',type:'CDS',label:'protein product',qualifiers:{gene:['LytC']},parts:[part]},
 ] as unknown as ViewSnapshot['contextFeatures']['items'];
 renderer.bind(root,snapshot,computeLayout({width:1920,height:1080}),'zh');
 for(const card of root.querySelectorAll('.helix-callout')){
  const texts=[...card.querySelectorAll('text')];expect(texts).toHaveLength(2);
  expect(texts[1]!.textContent).toBe('LytC');
  expect(texts.map(t=>t.textContent).join(' ')).not.toMatch(/正链|反链|氢键|H-BONDS|FORWARD|REVERSE|generated/);
  texts.forEach(t=>expect(t.getAttribute('text-anchor')).toBe('middle'));
  expect(texts[0]!.getAttribute('x')).toBe(texts[1]!.getAttribute('x'));
 }
 renderer.dispose();
});
test('a position outside a named gene leaves its gene line empty instead of inventing a feature name',()=>{
 const {root,renderer,bind}=setup();bind(100,0);
 for(const card of root.querySelectorAll('.helix-callout'))expect(card.querySelectorAll('text')[1]!.textContent).toBe('');renderer.dispose();
});
test('only ATCG letters float on the main helix even when real feature and restriction sites overlap',()=>{
 const {root,renderer}=setup(),snapshot=view(100);
 snapshot.contextFeatures.items=[{id:'f',type:'gene',label:'LytC',qualifiers:{gene:['LytC']},parts:[{start:100,end:120,strand:'+'}],biologicalPartOrder:[0],strand:'+'}] as unknown as ViewSnapshot['contextFeatures']['items'];
 snapshot.contextRestrictions.items=[{id:'cut',enzymeId:'EcoRI',recognitionStart:99,recognitionLengthBp:6,certainty:'definite'}] as unknown as ViewSnapshot['contextRestrictions']['items'];
 renderer.bind(root,snapshot,computeLayout({width:1920,height:1080}),'en');
 const labels=[...root.querySelectorAll('.helix-label')];expect(labels.length).toBeGreaterThan(0);labels.forEach(label=>expect(label.textContent).toMatch(/^[ATCG]$/));
 expect(root.querySelectorAll('.helix-callout')).toHaveLength(3);renderer.dispose();
});
