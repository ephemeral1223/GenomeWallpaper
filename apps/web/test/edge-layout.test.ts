import assert from 'node:assert/strict';
import {test} from 'vitest';
import {computeLayout} from '../src/layout/layout.ts';

test('wallpaper fills the top and both sides while retaining its previous bottom gap',()=>{
 for(const [width,height] of [[1920,1080],[2560,1440],[3840,2160],[3440,1440],[1280,1024]] as const){
  const prior=computeLayout({width,height});
  const l=computeLayout({width,height},{edgeToEdge:true});
  assert.equal(l.regions.PAGE.x,0);assert.equal(l.regions.PAGE.y,0);
  assert.ok(Math.abs(l.regions.PAGE.width-width)<1e-8);
  assert.ok(Math.abs(l.regions.PAGE.height-(height-38*prior.s))<1e-8);
  assert.equal(l.s,prior.s,'Text and molecule scale must not be zoomed to crop margins');
  for(const r of Object.values(l.regions)){
   assert.ok(r.x>=-1e-8&&r.y>=-1e-8);
   assert.ok(r.x+r.width<=width+1e-8);
   assert.ok(r.y+r.height<=l.regions.PAGE.height+1e-8);
  }
 }
});

test('a taller bottom taskbar excludes actual content without clipping or changing science scale',()=>{
 const l=computeLayout({width:2560,height:1440},{edgeToEdge:true,bottomInsetRatio:96/1440});
 assert.equal(l.regions.PAGE.height,1344);
 assert.equal(l.s,4/3);
 assert.ok(Math.abs(l.regions.LOWER_DETAIL.y+l.regions.LOWER_DETAIL.height-1344)<1e-8);
 assert.equal(l.regions.HEADER.x,0);assert.equal(l.regions.HEADER.y,0);
 assert.ok(Math.abs(l.regions.HEADER.width-2560)<1e-8);
 const normal=computeLayout({width:2560,height:1440},{edgeToEdge:true,bottomInsetRatio:48/1440});
 assert.ok(Math.abs(normal.regions.PAGE.height-1389.3333333333333)<1e-8,'A small taskbar must not remove the existing bottom clearance');
});

test('invalid host inset data cannot expand content beneath the bottom reserve or collapse the viewport',()=>{
 const baseline=computeLayout({width:1920,height:1080},{edgeToEdge:true});
 for(const value of [NaN,Infinity,-1,1,100]){
  const l=computeLayout({width:1920,height:1080},{edgeToEdge:true,bottomInsetRatio:value});
  assert.deepEqual(l.regions,baseline.regions);
 }
});
