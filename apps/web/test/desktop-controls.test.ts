// @vitest-environment jsdom
import {afterEach,expect,test,vi} from 'vitest';
import * as host from '../src/host/native-host.ts';
afterEach(()=>{vi.restoreAllMocks();document.body.replaceChildren();});
test('desktop button geometry is reported only when layout changes, never on every scientific paint',()=>{
 const Reporter=(host as unknown as {DesktopControlsReporter:new(send:(regions:unknown[])=>void)=>{update(root:HTMLElement,key:string,width:number,height:number):void}}).DesktopControlsReporter;
 expect(typeof Reporter).toBe('function');
 const root=document.createElement('div');root.innerHTML='<button data-control="console-open"></button><button data-control="locale-toggle"></button>';document.body.append(root);
 let reads=0;[...root.children].forEach((button,i)=>vi.spyOn(button,'getBoundingClientRect').mockImplementation(()=>{reads++;return{x:800+i*100,y:30,width:80,height:30,left:800+i*100,top:30,right:880+i*100,bottom:60,toJSON(){}};}));
 const reports:unknown[][]=[],reporter=new Reporter(regions=>reports.push(regions));
 reporter.update(root,'en:1:1000x600',1000,600);for(let i=0;i<100;i++)reporter.update(root,'en:1:1000x600',1000,600);
 expect(reads).toBe(2);expect(reports).toEqual([[{control:'dashboard',x:.8,y:.05,width:.08,height:.05},{control:'locale-toggle',x:.9,y:.05,width:.08,height:.05}]]);
 reporter.update(root,'zh:1:1000x600',1000,600);expect(reads).toBe(4);expect(reports).toHaveLength(2);
});
