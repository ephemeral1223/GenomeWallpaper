// @vitest-environment jsdom
import {expect,test} from 'vitest';
import {DEMO_GENBANK} from '../src/data/demo-genbank.ts';
import {buildHudModel} from '../src/data/hud-model.ts';
import {REFERENCE_SCENARIO} from '../src/harness/scenario.ts';
import {computeLayout} from '../src/layout/layout.ts';
import {renderHud} from '../src/hud/render-hud.ts';
import {RulerTransition} from '../src/hud/ruler-transition.ts';
import type {ViewSnapshot} from '@genome-wallpaper/core';

test('restriction lanes follow a local window and share the ruler sub-base phase without moving the focus',()=>{
 const root=document.createElement('div'),model=buildHudModel(DEMO_GENBANK,REFERENCE_SCENARIO);document.body.append(root);
 renderHud(root,{model,layout:computeLayout({width:1920,height:1080}),locale:'en'});
 const graphic=root.querySelector<SVGSVGElement>('.restriction-graphic')!;
 expect(Number(graphic.dataset.windowLength)).toBe(model.detail.lengthBp*4);
 const marks=graphic.querySelector<SVGGElement>('.restriction__marks')!;expect(marks).not.toBeNull();
 const start=Number(graphic.dataset.windowStart),span=Number(graphic.dataset.windowLength);
 for(const hit of marks.querySelectorAll<SVGGElement>('.viz-hit')){
  const bp=Number(hit.dataset.position),offset=Number(hit.dataset.windowOffset);
  expect((start+offset+model.lengthBp)%model.lengthBp).toBe(bp);
 }
 const motion=new RulerTransition();motion.update(root,{} as ViewSnapshot,true);motion.frame(.4);
 const shift=Number(graphic.dataset.trackWidth)/span*.4;
 expect(marks.style.transform).toBe(`translateX(${-shift}px)`);
 expect(graphic.querySelector<SVGElement>('.restriction__focus')!.style.transform).toBe('translateX(0px)');
 expect(graphic.dataset.visualOffsetBp).toBe('0.4');motion.dispose();root.remove();
});
test('linear records at the start move the focus through the bounded window rather than wrapping cuts',()=>{
 const root=document.createElement('div'),model=buildHudModel(DEMO_GENBANK,{...REFERENCE_SCENARIO,focusBp:0});model.topology='linear';document.body.append(root);
 renderHud(root,{model,layout:computeLayout({width:1920,height:1080}),locale:'en'});
 const graphic=root.querySelector<SVGSVGElement>('.restriction-graphic')!,motion=new RulerTransition();
 motion.update(root,{} as ViewSnapshot,true);motion.frame(.5);
 expect(graphic.querySelector<SVGGElement>('.restriction__marks')!.style.transform).toBe('translateX(0px)');
 expect(graphic.querySelector<SVGElement>('.restriction__focus')!.style.transform).toBe(`translateX(${Number(graphic.dataset.trackWidth)/Number(graphic.dataset.windowLength)*.5}px)`);
 motion.dispose();root.remove();
});
