// @vitest-environment jsdom
import {afterEach,expect,test,vi} from 'vitest';
import {fitPanelCapacity} from '../src/hud/capacity.ts';

afterEach(()=>{vi.restoreAllMocks();document.body.replaceChildren();});
function panelFixture(tag:string,height=100,footerHeight=(count:number)=>10){
 const root=document.createElement('div');root.style.cssText='--ui:1';
 root.innerHTML=`<section class="record">${Array.from({length:200},(_,i)=>`<div class="enzyme">${tag} row ${i}</div>`).join('')}</section>`;
 document.body.append(root);const panel=root.firstElementChild as HTMLElement;let reads=0;
 Object.defineProperties(panel,{clientHeight:{get:()=>height},clientWidth:{get:()=>300},scrollHeight:{get:()=>{reads++;const button=panel.querySelector('.capacity-more');return panel.querySelectorAll('.enzyme').length*10+(button?footerHeight(Number(button.textContent?.match(/\d+/)?.[0]??0)):0);}}});
 return{root,panel,reads:()=>reads};
}

test('dense panels fit without one forced layout for every omitted row and retain all rows in details',()=>{
 const {root,panel,reads}=panelFixture('dense-capacity');fitPanelCapacity(root,'en');
 expect(panel.querySelectorAll('.enzyme')).toHaveLength(9);
 expect(panel.querySelector('.enzyme')?.textContent).toContain('row 0');
 expect(reads()).toBeLessThan(20);
 (panel.querySelector('.capacity-more') as HTMLButtonElement).click();
 expect(document.querySelectorAll('.capacity-dialog .enzyme')).toHaveLength(200);
});

test('identical playback panels reuse the measured fit instead of repeating overflow searches',()=>{
 const first=panelFixture('same-playback-panel');fitPanelCapacity(first.root,'en');
 const second=panelFixture('same-playback-panel');fitPanelCapacity(second.root,'en');
 expect(second.panel.querySelectorAll('.enzyme')).toHaveLength(9);
 expect(second.reads()).toBeLessThanOrEqual(3);
});

test('a resized panel recalculates capacity and keeps the new maximum number of rows',()=>{
 const first=panelFixture('resized-panel');fitPanelCapacity(first.root,'en');
 const resized=panelFixture('resized-panel',200);fitPanelCapacity(resized.root,'en');
 expect(resized.panel.querySelectorAll('.enzyme')).toHaveLength(19);
 expect(resized.panel.dataset.omittedItems).toBe('181');
});

test('the fitted capacity includes the final omission label height',()=>{
 const {root,panel}=panelFixture('footer-capacity',100,count=>count>=100?20:10);
 fitPanelCapacity(root,'en');
 expect(panel.querySelectorAll('.enzyme')).toHaveLength(8);
 expect(panel.scrollHeight).toBeLessThanOrEqual(panel.clientHeight+1);
});
