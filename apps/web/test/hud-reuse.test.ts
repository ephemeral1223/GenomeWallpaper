// @vitest-environment jsdom
import {afterEach,expect,test,vi} from 'vitest';
import {buildHudModel} from '../src/data/hud-model.ts';
import {DEMO_GENBANK} from '../src/data/demo-genbank.ts';
import {REFERENCE_SCENARIO} from '../src/harness/scenario.ts';
import {computeLayout,renderHud} from '../src/hud/render-hud.ts';
afterEach(()=>{vi.restoreAllMocks();document.body.replaceChildren();});
function fixture(){
 let measurements=0;const selector='.enzyme, .type-list__item, .record__meta .kv, .feature__product';
 vi.spyOn(HTMLElement.prototype,'clientHeight','get').mockImplementation(function(this:HTMLElement){return this.classList.contains('record')?100:0;});
 vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(300);
 vi.spyOn(HTMLElement.prototype,'scrollHeight','get').mockImplementation(function(this:HTMLElement){if(!this.classList.contains('record'))return 0;measurements++;return this.querySelectorAll(selector).length*10+(this.querySelector('.capacity-more')?10:0);});
 const host=document.createElement('div');document.body.append(host);
 const model=buildHudModel(DEMO_GENBANK,REFERENCE_SCENARIO),layout=computeLayout({width:1920,height:1080});
 return{host,model,layout,measurements:()=>measurements};
}
test('unchanged fitted record panels survive playback without more synchronous capacity reads',()=>{
 const f=fixture();renderHud(f.host,{model:f.model,layout:f.layout,locale:'en'});
 const before=f.measurements(),button=f.host.querySelector('.capacity-more');expect(button).not.toBeNull();
 renderHud(f.host,{model:f.model,layout:f.layout,locale:'en'});
 expect(f.measurements()).toBe(before);expect(f.host.querySelector('.capacity-more')).toBe(button);
});
test('a layout or locale change remeasures retained panels',()=>{
 const f=fixture();renderHud(f.host,{model:f.model,layout:f.layout,locale:'en'});const before=f.measurements();
 renderHud(f.host,{model:f.model,layout:computeLayout({width:1280,height:720}),locale:'zh'});
 expect(f.measurements()).toBeGreaterThan(before);expect(f.host.querySelector('.capacity-more')?.textContent).toContain('详情');
});
test('retained panels still receive the current scientific snapshot identity',()=>{
 const f=fixture();renderHud(f.host,{model:f.model,layout:f.layout,locale:'en'});
 const next={...f.model,focusBase:{...f.model.focusBase,position1:111}};
 renderHud(f.host,{model:next,layout:f.layout,locale:'en'});
 for(const region of f.host.querySelectorAll<HTMLElement>('[data-region]'))expect(region.dataset.focusBp).toBe('110');
});
test('changed record content replaces the full accessible details rather than retaining an old clone',()=>{
 const f=fixture();renderHud(f.host,{model:f.model,layout:f.layout,locale:'en'});
 renderHud(f.host,{model:{...f.model,recordName:'UPDATED_PUBLIC_RECORD'},layout:f.layout,locale:'en'});
 (f.host.querySelector('.capacity-more') as HTMLButtonElement).click();
 expect(document.querySelector('.capacity-dialog .record__name')?.textContent).toBe('UPDATED_PUBLIC_RECORD');
});
