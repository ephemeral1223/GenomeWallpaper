import { test, expect } from 'vitest';
import { importFile, type ViewSnapshot } from '@genome-wallpaper/core';
import { Coordinator } from '../worker/coordinator.ts';
import { buildHelix, backbonePoint, seededRandom } from './geometry.ts';
import { MotionClock, travelFocus } from './motion.ts';
import { canonicalHydrogenBonds, buildPairingGlyphs } from './pairing.ts';

async function fixture(sequence: string, topology: 'linear' | 'circular'='linear', focusBp=0, detailWindowBp=sequence.length): Promise<ViewSnapshot> {
  const source=`LOCUS       TEST ${sequence.length} bp ds-DNA ${topology}\nDEFINITION  Synthetic geometry golden fixture.\nFEATURES             Location/Qualifiers\n     misc_feature    complement(2..4)\n                     /label="negative test feature"\nORIGIN\n        1 ${sequence.toLowerCase()}\n//\n`;
  const result=importFile(new TextEncoder().encode(source),'synthetic.gb','test');
  if(result.status!=='success')throw Error(JSON.stringify(result.diagnostics));
  const dataset=result.dataset,coordinator=new Coordinator({datasetRevision:dataset.manifest.datasetRevision});coordinator.attach(dataset);
  const state={datasetRevision:dataset.manifest.datasetRevision,viewRevision:7,recordId:dataset.manifest.records[0]!.id,focusBp,detailWindowBp,contextWindowBp:sequence.length,selectedFeatureId:null,selectedRestrictionId:null,playing:false,travelBpPerSecond:12};
  for await(const reply of coordinator.queryWindow({state,analysisOptions:{orfEnabled:false,orfTableId:11,orfMinLengthNt:90},analysisRevision:'a1',enzymeCatalogVersion:'fixed',featureOffset:0,featureLimit:200,restrictionOffset:0,restrictionLimit:200},{requestId:1,isCancelled:()=>false}))if(reply.status==='success')return reply.payload as ViewSnapshot;
  throw Error('NO_SNAPSHOT');
}
test('ACGTRYN maps seven actual instances to coordinates and TGCAYRN; never reverse the model',async()=>{
  const snapshot=await fixture('ACGTRYN');const model=buildHelix(snapshot);
  expect(model.bases.map(b=>b.bp)).toEqual([0,1,2,3,4,5,6]);
  expect(model.bases.map(b=>b.reference).join('')).toBe('ACGTRYN');
  expect(model.bases.map(b=>b.complement).join('')).toBe('TGCAYRN');
  expect(model.bases.map(b=>b.instance)).toEqual([0,1,2,3,4,5,6]);
  expect(snapshot.detail.sequence).toEqual(new TextEncoder().encode('ACGTRYN'));
});
test('56 bp has 18.7 nm endpoint spacing; positive right handed winding and antipodal backbones',async()=>{
  const model=buildHelix(await fixture('ACGTTGCA'.repeat(7)));
  expect(model.bases[0]!.referencePoint[0]).toBeCloseTo(-9.35,12);
  expect(model.bases[55]!.referencePoint[0]).toBeCloseTo(9.35,12);
  for(const b of model.bases){const a=b.referencePoint,c=b.complementPoint;expect(a[0]).toBe(c[0]);expect(a[1]+c[1]).toBeCloseTo(0,12);expect(a[2]+c[2]).toBeCloseTo(0,12);expect(Math.hypot(a[1],a[2])).toBeCloseTo(1,12);}
  const p=backbonePoint(0,56,0),q=backbonePoint(1,56,0);
  expect(q[0]-p[0]).toBeCloseTo(.34,12);expect(p[1]*q[2]-p[2]*q[1]).toBeGreaterThan(0);
  expect(Math.atan2(q[2],q[1])).toBeCloseTo(2*Math.PI/10.5,12);
});
test('one connector per canonical bp uses subtle width for 2/3 counts; ambiguous pairs stay unresolved',async()=>{
  const model=buildHelix(await fixture('ACGTRYSWKMBDHVN'));
  const glyphs=buildPairingGlyphs(model);
  expect(glyphs.map(g=>g.count)).toEqual([2,3,3,2,...Array(11).fill(null)]);
  expect(glyphs.slice(0,4).map(g=>g.radiusNm)).toEqual([.012,.030,.030,.012]);
  // At the native preview's ~41px/nm, the two widths must differ by >1px.
  expect(2*41*(glyphs[1]!.radiusNm-glyphs[0]!.radiusNm)).toBeGreaterThan(1);
  expect(canonicalHydrogenBonds('A','C')).toBeNull();
  for(const glyph of glyphs){
    expect(glyph.basis).toBe(glyph.count===null?'unresolved':'canonical-schematic');
    const base=model.bases[glyph.instance]!;
    if(glyph.count!==null)expect(glyph.segments).toEqual([[base.referencePoint,base.complementPoint]]);
    else{expect(glyph.segments).toHaveLength(6);expect(glyph.radiusNm).toBeLessThan(.014);}
    for(const [a,b]of glyph.segments){
      expect(a[0]).toBe(base.referencePoint[0]);
      expect(b[0]).toBe(a[0]);
    }
  }
  for(const strandedness of ['single','unknown'] as const){
    const s=await fixture('ATCGN');s.record.strandedness=strandedness;
    const calculated=buildPairingGlyphs(buildHelix(s));
    expect(calculated.map(g=>g.basis)).toEqual([...Array(4).fill('hypothetical-complement'),'unresolved']);
    expect(calculated.every(g=>g.computed)).toBe(true);
    expect(calculated.every(g=>g.segments.length===6)).toBe(true);
  }
});
test('circular order follows actual split intervals; linear end never wraps',async()=>{
  const circular=buildHelix(await fixture('AATTCAAAAG','circular',0,4));
  expect(circular.bases.map(b=>b.bp)).toEqual([9,0,1,2]);
  expect(circular.bases.map(b=>b.reference).join('')).toBe('GAAT');
  const linear=buildHelix(await fixture('AATTCAAAAG','linear',9,4));
  expect(linear.bases.map(b=>b.bp)).toEqual([6,7,8,9]);
  expect(linear.bases.map(b=>b.reference).join('')).toBe('AAAG');
});
test('chain semantics are preserved; selected negative feature marks all and only its real bases',async()=>{
  const snapshot=await fixture('ACGTRYN');const feature=snapshot.contextFeatures.items.find(f=>f.type==='misc_feature')!;
  snapshot.selectedFeature=feature;snapshot.state.selectedFeatureId=feature.id;
  for(const strandedness of ['single','unknown','double'] as const){snapshot.record.strandedness=strandedness;const model=buildHelix(snapshot);expect(model.computedComplement).toBe(strandedness!=='double');expect(model.strandedness).toBe(strandedness);expect(model.bases.filter(b=>b.featureIds.includes(feature.id)).map(b=>b.bp)).toEqual([1,2,3]);}
});
test('limits and mismatched interval ownership fail, decoration seeds do not affect bases',async()=>{
  const s=await fixture('ACGTRYN');s.detail.intervals=[{start:0,end:3},{start:1,end:5}];expect(()=>buildHelix(s)).toThrow('HELIX_WINDOW_INTERVALS');
  const a=seededRandom(1701),b=seededRandom(1701);expect(Array.from({length:20},()=>a())).toEqual(Array.from({length:20},()=>b()));
});
test('30/60/144 Hz integrate exactly one turn and 180 bp over 15 seconds',()=>{
  for(const hz of [30,60,144]){const clock=new MotionClock();let steps=0;for(let i=0;i<=15*hz;i++)steps+=clock.tick(i*1000/hz);expect(clock.angleRad).toBeCloseTo(2*Math.PI,10);expect(clock.styleTimeMs).toBeCloseTo(15000,8);expect(steps).toBe(180);}
});
test('multiple pause reasons preserve preferences and discard the entire paused interval',()=>{
  const c=new MotionClock();c.tick(0);expect(c.tick(1000)).toBe(12);c.pause('manual',true);c.pause('host',true);c.tick(100000);c.pause('manual',false);expect(c.tick(101000)).toBe(0);expect(c.angleRad).toBeCloseTo(24*Math.PI/180);c.pause('host',false);expect(c.tick(200000)).toBe(0);expect(c.tick(201000)).toBe(12);expect(c.angleRad).toBeCloseTo(48*Math.PI/180);expect(c.travelling).toBe(true);
});
test('rotation and travel are independent, only circular travels across N-1',()=>{
  const c=new MotionClock();c.travelling=false;c.tick(0);expect(c.tick(15000)).toBe(0);expect(c.angleRad).toBeCloseTo(2*Math.PI);c.rotating=false;c.travelling=true;c.tick(16000);expect(c.angleRad).toBeCloseTo(2*Math.PI);
  expect(travelFocus(9,2,10,'circular')).toEqual({focusBp:1,stopped:false});for(const topology of ['linear','unknown'] as const)expect(travelFocus(9,2,10,topology)).toEqual({focusBp:9,stopped:true});
});
