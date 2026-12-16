// @vitest-environment jsdom
import { afterEach,expect,test,vi } from 'vitest';
import * as THREE from 'three';
import type { ViewSnapshot } from '@genome-wallpaper/core';
import { HelixRenderer } from '../src/helix/renderer.ts';
import { HelixExperience } from '../src/helix/experience.ts';
import { computeLayout } from '../src/layout/layout.ts';

afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();document.body.replaceChildren();});
function view(focus:number):ViewSnapshot{
 return {state:{datasetRevision:'r1',viewRevision:focus,recordId:'r',focusBp:focus,detailWindowBp:8,selectedFeatureId:null,selectedRestrictionId:null},
 record:{id:'r',lengthBp:1000,topology:'circular',strandedness:'double'},detail:{datasetRevision:'r1',recordId:'r',sequence:new TextEncoder().encode('ACGTACGT'),intervals:[{start:focus-4,end:focus+4}]},
 contextFeatures:{items:[]},contextRestrictions:{items:[]},selectedFeature:null,selectedRestriction:null} as unknown as ViewSnapshot;
}
function setup(){
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
 const root=document.createElement('div');root.innerHTML='<div data-helix-view="main"></div>';document.body.append(root);
 vi.spyOn(root.firstElementChild!,'getBoundingClientRect').mockReturnValue({x:0,y:0,width:1000,height:400,left:0,top:0,right:1000,bottom:400,toJSON(){}});
 const renderer=new HelixRenderer(),layout=computeLayout({width:1920,height:1080});
 renderer.bind(root,view(100),layout,'en');return{root,renderer,layout};
}
test('scientific snapshot commits never expose newly unpositioned overlays',()=>{
 const {root,renderer,layout}=setup();
 renderer.setTravelOffset(.95);renderer.bind(root,view(101),layout,'en');
 const hits=[...root.querySelectorAll('.helix-hit')];expect(hits.length).toBe(8);
 expect(hits.every(n=>n.hasAttribute('cx')&&Number.isFinite(Number(n.getAttribute('cx'))))).toBe(true);
 renderer.dispose();
});
test('reference and computed strands share theme colors for tube, highlight, halo, braids and particles',()=>{
 const {root,renderer,layout}=setup(),snapshot=view(100);snapshot.record.strandedness='unknown';
 renderer.setOptions({primaryColor:'#ed769b'});renderer.bind(root,snapshot,layout,'en');
 const group=(renderer as unknown as {group:THREE.Group}).group,decoration=(renderer as unknown as {decoration:THREE.Group}).decoration;
 const tubes=group.children.filter((o):o is THREE.Mesh<THREE.TubeGeometry,THREE.ShaderMaterial>=>o instanceof THREE.Mesh&&o.geometry instanceof THREE.TubeGeometry);
 const halos=decoration.children.filter((o):o is THREE.Mesh<THREE.TubeGeometry,THREE.ShaderMaterial>=>o instanceof THREE.Mesh&&o.geometry instanceof THREE.TubeGeometry);
 for(const meshes of [tubes,halos])for(const uniform of ['color','highlight'])expect(meshes[0]!.material.uniforms[uniform]!.value.toArray()).toEqual(meshes[1]!.material.uniforms[uniform]!.value.toArray());
 const braids=decoration.children.filter((o):o is THREE.LineSegments<THREE.BufferGeometry,THREE.LineBasicMaterial>=>o instanceof THREE.LineSegments&&o.userData.strand!==undefined);
 expect(braids).toHaveLength(2);expect(braids[0]!.material.color.toArray()).toEqual(braids[1]!.material.color.toArray());
 const particles=(renderer as unknown as {particleMaterial:THREE.ShaderMaterial}).particleMaterial;
 expect(particles.fragmentShader).not.toContain('vec3(.55,.60,.62)');
 expect(particles.uniforms.highlight).toBeDefined();
 // The hypothetical chain still has its structural cue; connectors stay subtle gray.
 expect(tubes[1]!.material.uniforms.dashed!.value).toBe(1);
 expect((renderer.capture().pairing as {opacity:number}).opacity).toBe(.18);renderer.dispose();
});
test('decorative grain does not snap backwards when a new integer window consumes the travel phase',()=>{
 const {root,renderer,layout}=setup();
 const decoration=(renderer as unknown as {decoration:THREE.Group}).decoration;
 const materialPoint=()=>{renderer.capture();return decoration.localToWorld(new THREE.Vector3(1,.5,.25));};
 renderer.setTravelOffset(.95);const before=materialPoint();
 renderer.setTravelOffset(.05);renderer.bind(root,view(101),layout,'en');const after=materialPoint();
 expect(after.distanceTo(before)).toBeLessThan(1e-8);
 // Scientific points still move; only the decorative material is stationary.
 renderer.dispose();
});
test('both strands use matching lit tubes and mirrored particles, while computed surfaces retain a distinct dashed style',()=>{
 const {root,renderer,layout}=setup(),snapshot=view(100);snapshot.record.strandedness='unknown';renderer.bind(root,snapshot,layout,'en');
 const group=(renderer as unknown as {group:THREE.Group}).group;
 const tubes=group.children.filter((o):o is THREE.Mesh<THREE.TubeGeometry,THREE.ShaderMaterial>=>o instanceof THREE.Mesh&&o.geometry instanceof THREE.TubeGeometry);
 expect(tubes).toHaveLength(2);expect(tubes.map(t=>t.geometry.parameters.radius)).toEqual([.036,.036]);
 expect(tubes.map(t=>t.material.uniforms.dashed!.value)).toEqual([0,1]);
 const decoration=(renderer as unknown as {decoration:THREE.Group}).decoration;
 const particles=decoration.children.find((o):o is THREE.Points=>o instanceof THREE.Points)!;
 const positions=particles.geometry.getAttribute('position'),computed=particles.geometry.getAttribute('computed');
 expect(positions.count).toBe(snapshot.detail.sequence.length*160*2);
 expect(computed).toBeDefined();
 for(let i=0;i<positions.count;i+=2){expect(computed.getX(i)).toBe(0);expect(computed.getX(i+1)).toBe(1);expect(positions.getX(i)).toBeCloseTo(positions.getX(i+1),7);expect(positions.getY(i)).toBeCloseTo(-positions.getY(i+1),7);expect(positions.getZ(i)).toBeCloseTo(-positions.getZ(i+1),7);}
 renderer.setOptions({showComputedComplement:false});renderer.draw(.3,100);
 const hidden=(renderer as unknown as {group:THREE.Group}).group.children.find(o=>o.userData.computedComplement&&o instanceof THREE.Mesh&&o.geometry instanceof THREE.TubeGeometry)!;
 expect(hidden.visible).toBe(false);
 const material=(renderer as unknown as {particleMaterial:THREE.ShaderMaterial}).particleMaterial;expect(material.uniforms.showComputed!.value).toBe(0);
 renderer.dispose();
});

test('the experience applies the consumed phase before positioning a new snapshot overlay',()=>{
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
 vi.stubGlobal('matchMedia',()=>({addEventListener(){},removeEventListener(){}}));
 vi.stubGlobal('requestAnimationFrame',()=>1);vi.stubGlobal('cancelAnimationFrame',()=>{});
 const observed:number[]=[];
 vi.spyOn(HelixRenderer.prototype,'bind').mockImplementation(function(this:HelixRenderer){observed.push((this as unknown as {travelOffsetBp:number}).travelOffsetBp);});
 const experience=new HelixExperience(async()=>{},()=>{}),root=document.createElement('div'),layout=computeLayout({width:1920,height:1080});
 experience.bind(root,view(100),layout,'en');
 (experience as unknown as {travelOffset:{advance(s:number,speed:number,playing:boolean):void}}).travelOffset.advance(1.05,1,true);
 experience.renderer.setTravelOffset(.95);experience.bind(root,view(101),layout,'en');
 expect(observed.at(-1)).toBeCloseTo(.05);
 (experience as unknown as {travelOffset:{advance(s:number,speed:number,playing:boolean):void}}).travelOffset.advance(.1,120,true);
 experience.bind(root,view(101),layout,'en');
 expect(observed.at(-1)).toBeCloseTo(12.05);
 experience.dispose();
});

test('synchronized view binding batches geometry and font reads before projected overlay writes',()=>{
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
 const root=document.createElement('div');root.innerHTML=['main','front','side','small'].map(id=>`<div data-helix-view="${id}"></div>`).join('');document.body.append(root);
 const observer=new MutationObserver(()=>{});observer.observe(root,{attributes:true,childList:true,subtree:true});
 let layoutFlushes=0;const read=()=>{if(observer.takeRecords().length)layoutFlushes++;};
 for(const host of root.children)vi.spyOn(host,'getBoundingClientRect').mockImplementation(()=>{read();return{x:0,y:0,width:1000,height:400,left:0,top:0,right:1000,bottom:400,toJSON(){}};});
 const computed=window.getComputedStyle.bind(window);vi.spyOn(window,'getComputedStyle').mockImplementation((...args)=>{read();return computed(...args);});
 const renderer=new HelixRenderer();renderer.bind(root,view(100),computeLayout({width:1920,height:1080}),'en');
 expect(root.querySelectorAll('.helix-hit')).toHaveLength(8);
 expect(layoutFlushes).toBeLessThanOrEqual(2);
 observer.disconnect();renderer.dispose();
});

test('a delayed animation callback presents the current monotonic time instead of a stale frame timestamp',()=>{
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
 vi.stubGlobal('matchMedia',()=>({addEventListener(){},removeEventListener(){}}));
 let callback:FrameRequestCallback=()=>{};
 vi.stubGlobal('requestAnimationFrame',(next:FrameRequestCallback)=>{callback=next;return 1;});vi.stubGlobal('cancelAnimationFrame',()=>{});
 vi.spyOn(HelixRenderer.prototype,'bind').mockImplementation(()=>{});vi.spyOn(HelixRenderer.prototype,'draw').mockImplementation(()=>{});
 const now=vi.spyOn(performance,'now').mockReturnValue(0),ticks:number[]=[];
 const experience=new HelixExperience(async()=>{},()=>{},seconds=>ticks.push(seconds));
 experience.bind(document.createElement('div'),view(100),computeLayout({width:1920,height:1080}),'en');callback(0);
 now.mockReturnValue(30);callback(16.6667);
 expect(experience.clock.styleTimeMs).toBeCloseTo(30);expect(ticks.at(-1)).toBeCloseTo(.03);
 now.mockReturnValue(36);callback(33.3333);
 expect(experience.clock.styleTimeMs).toBeCloseTo(36);expect(ticks.at(-1)).toBeCloseTo(.006);
 experience.dispose();
});
