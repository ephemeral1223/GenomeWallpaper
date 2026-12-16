import { expect, test } from 'vitest';
import type { ViewSnapshot } from '@genome-wallpaper/core';
import { TravelOffset } from '../src/helix/travel-offset.ts';

function view(focus=100, length=1000, topology='circular', start=focus-28): ViewSnapshot {
  return {state:{datasetRevision:'one',recordId:'r',focusBp:focus,selectedFeatureId:null,selectedRestrictionId:null},record:{id:'r',lengthBp:length,topology},detail:{sequence:new Uint8Array(56),intervals:[{start,end:Math.min(length,start+56)}]}} as ViewSnapshot;
}
test('low-speed travel preserves sub-base motion across integer scientific commits',()=>{
  const offset=new TravelOffset(); offset.bind(view(),true);
  offset.advance(.2,2,true); expect(offset.bp).toBeCloseTo(.4);
  offset.advance(.35,2,true); offset.bind(view(101),true); expect(offset.bp).toBeCloseTo(.1);
  offset.advance(.2,2,true); expect(offset.bp).toBeCloseTo(.5);
  offset.advance(20,2,false); expect(offset.bp).toBeCloseTo(.5);
  offset.bind(view(101),false);expect(offset.bp).toBeCloseTo(.5);
  offset.bind(view(101),true);offset.advance(.1,2,true);expect(offset.bp).toBeCloseTo(.7);
});
test('circular origin consumes the same distance and manual navigation resets phase',()=>{
  const offset=new TravelOffset(); offset.bind(view(999),true);offset.advance(.6,2,true);
  offset.bind(view(0),true);expect(offset.bp).toBeCloseTo(.2);
  offset.bind(view(400),false);expect(offset.bp).toBe(0);
});
test('clamped linear windows and records shorter than a window never drift',()=>{
  const offset=new TravelOffset();offset.bind(view(990,1000,'linear',944),true);offset.advance(2,2,true);expect(offset.bp).toBe(0);
  offset.bind(view(5,56,'circular',0),true);offset.advance(2,2,true);expect(offset.bp).toBe(0);
});
