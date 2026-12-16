import * as THREE from 'three';
import type { ViewSnapshot } from '@genome-wallpaper/core';
import type { Layout } from '../layout/layout.ts';
import { el, svg } from '../ui/dom.ts';
import { palette } from '../theme/tokens.ts';
import { themeColor } from '../theme/color-theme.ts';
import { HELIX, backbonePoint, buildHelix, seededRandom, type HelixGeometry, type Point3 } from './geometry.ts';
import { allowsPriorityAtDensity, labelDensityWidth, type LabelDensity } from './label-density.ts';
import { buildPairingGlyphs, type PairingGlyph } from './pairing.ts';

export type Quality = 'low' | 'medium' | 'high';
export interface HelixOptions { decorations: boolean; debug: boolean; quality: Quality; seed: number; showComputedComplement: boolean; labelDensity: LabelDensity; primaryColor: string }
interface Callout { element: SVGElement; leader: SVGElement; point: Point3; bp: number; lines: string[]; bottom: boolean; focus: boolean; computed: boolean; width: number; font: number; station?: number }
interface Label { element: SVGElement; point: Point3; offsetY: number; priority: number; width: number; windowEdge?: { index: number; strand: 0 | 1 } }
interface Viewport { id: string; host: HTMLElement; rect: DOMRect; vertical: boolean; angle: number; camera: THREE.OrthographicCamera; overlay: SVGElement; labels: Label[]; tips: Array<{ element: SVGElement; point: Point3 }>; callouts: Callout[]; focus?: { element: SVGElement; point: Point3 } }
const vec = (p: Point3) => new THREE.Vector3(...p);

/** One WebGL2 context, four scissored views, one immutable scientific geometry. */
export class HelixRenderer {
  private color(source: string): string { return themeColor(source, this.options.primaryColor); }
  private readonly resources = new Set<THREE.BufferGeometry | THREE.Material>();
  private track<T extends THREE.BufferGeometry | THREE.Material>(resource: T): T { this.resources.add(resource); return resource; }
  readonly canvas = el('canvas', { class: 'helix-canvas', attrs: { 'aria-label': 'Sequence-linked idealized B-DNA' } });
  private fallback = el('canvas', { class: 'helix-canvas helix-canvas--fallback' });
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private group = new THREE.Group();
  private decoration = new THREE.Group();
  private views: Viewport[] = [];
  private model: HelixGeometry | null = null;
  private snapshot: ViewSnapshot | null = null;
  private rungs: THREE.InstancedMesh | null = null;
  private pairings: PairingGlyph[] = [];
  private hydrogenMesh: THREE.InstancedMesh | null = null;
  private cuffs: THREE.InstancedMesh | null = null;
  private hydrogenMapping: Array<{ instance: number; bp: number; dash: number }> = [];
  private particleMaterial: THREE.ShaderMaterial | null = null;
  private readonly surfaceMaterials: THREE.ShaderMaterial[] = [];
  private filamentCount = 0;
  private junctionCount = 0;
  private dead = false;
  private lost = false;
  private fallbackReason: string | null = null;
  private geometryKey = '';
  private locale: 'en' | 'zh' = 'en';
  private layout: Layout | null = null;
  private root: HTMLElement | null = null;
  private angle = 0;
  private timeMs = 0;
  private drawn = 0;
  private particleCount = 0;
  private nodeCount = 0;
  private rebuilds = 0;
  private disposedResources = 0;
  private samples: number[] = [];
  private lastDraw: number | null = null;
  private travelOffsetBp = 0;
  private lastFpsNotice = 0;
  private labelScale = '';
  private readonly textSizes = new Map<string, number>();
  private readonly measureContext = document.createElement('canvas').getContext('2d');
  private readonly projectionVector = new THREE.Vector3();
  private readonly projectionResult = { x:0, y:0, front:false };
  private annotationsDirty = false;
  options: HelixOptions = { decorations: true, debug: false, quality: 'medium', seed: 1701, showComputedComplement: true, labelDensity: 'standard', primaryColor: '#70d0f0' };

  constructor() {
    this.scene.add(this.group);
    this.canvas.addEventListener('webglcontextlost', this.onLost);
    this.canvas.addEventListener('webglcontextrestored', this.onRestored);
    document.body.append(this.canvas, this.fallback);
    this.initialise();
  }
  private initialise(): void {
    try {
      if (typeof WebGL2RenderingContext === 'undefined') throw Error('WEBGL2_UNAVAILABLE');
      this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, alpha: true, antialias: true, powerPreference: 'low-power', preserveDrawingBuffer: true });
      this.renderer.setClearColor(0x000000, 0);
      this.renderer.autoClear = false;
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.fallbackReason = null;
    } catch { this.fallbackReason = 'WEBGL2_UNAVAILABLE'; }
    this.fallback.hidden = this.fallbackReason === null;
    this.canvas.hidden = this.fallbackReason !== null;
  }
  private onLost = (event: Event): void => {
    event.preventDefault(); this.lost = true; this.fallbackReason = 'WEBGL_CONTEXT_LOST';
    this.fallback.hidden = false; this.canvas.hidden = true;
  };
  private onRestored = (): void => {
    if (this.dead) return;
    this.lost = false; this.fallbackReason = null; this.canvas.hidden = false; this.fallback.hidden = true;
    // Three restores its own context state. Rebuild from the retained committed view.
    this.geometryKey = '';
    if (this.root && this.snapshot && this.layout) this.bind(this.root, this.snapshot, this.layout, this.locale);
  };

  bind(root: HTMLElement, snapshot: ViewSnapshot, layout: Layout, locale: 'en' | 'zh'): void {
    if (this.dead) return;
    const labelScale=root.style.getPropertyValue('--ui');
    if (!this.annotationsDirty && this.geometryKey && this.root === root && this.snapshot === snapshot && this.layout?.s === layout.s && this.layout?.width === layout.width && this.layout?.height === layout.height && this.locale === locale && this.labelScale === labelScale && this.views.length && this.views.every(view=>view.overlay.isConnected)) return;
    this.labelScale=labelScale;
    this.root = root; this.snapshot = snapshot; this.layout = layout; this.locale = locale;
    const model = buildHelix(snapshot);
    const key = [model.bases.length, model.computedComplement, this.options.quality, this.options.seed, this.options.primaryColor].join(':');
    if (key !== this.geometryKey) {
      this.clearGeometry();
      this.model = model;
      this.createGeometry(this.model);
      this.geometryKey = key;
    }
    else {
      this.model = model;
      this.writePairingGlyphs(model);
      for (const base of model.bases) {
        this.rungs?.setColorAt(base.instance, new THREE.Color(this.color(base.selected ? '#e0ffff' : '#65b6d1')));
        const sides = model.computedComplement ? 1 : 2;
        for (let side = 0; side < sides; side++) this.cuffs?.setColorAt(base.instance * sides + side, new THREE.Color(this.color(base.selected ? palette['text.strong'] : /[GC]/.test(base.reference) ? palette['cyan.core'] : palette['line.mid'])));
      }
      if (this.rungs?.instanceColor) this.rungs.instanceColor.needsUpdate = true;
      if (this.cuffs?.instanceColor) this.cuffs.instanceColor.needsUpdate = true;
    }
    this.views = [];
    // Read all viewport geometry before replacing any overlays. Alternating
    // writes and geometry reads flushed the whole HUD once for each view.
    const hosts=Array.from(root.querySelectorAll<HTMLElement>('[data-helix-view]')).map(host=>({host,rect:host.getBoundingClientRect()}));
    for (const {host,rect} of hosts) {
      host.replaceChildren();
      const id = host.dataset.helixView!;
      const overlay = svg('svg', { class: 'helix-labels' });
      host.append(overlay);
      overlay.setAttribute('viewBox', `0 0 ${rect.width} ${rect.height}`);
      const view: Viewport = { id, host, rect, vertical: id === 'front' || id === 'side', angle: id === 'side' ? Math.PI / 2 : 0, camera: new THREE.OrthographicCamera(), overlay, labels: [], tips: [], callouts: [] };
      host.dataset.datasetRevision = this.model!.datasetRevision;
      host.dataset.recordId = this.model!.recordId;
      host.dataset.viewRevision = String(this.model!.viewRevision);
      host.dataset.labelDensity = this.options.labelDensity;
      this.makeLabels(view);
      this.views.push(view);
    }
    this.annotationsDirty=false;
    this.resize(false);
    // Read text styles together after constructing all overlays. Animation
    // frames project cached text metrics and perform no layout measurements.
    for(const view of this.views){
      for(const label of view.labels){
        const style=getComputedStyle(label.element);
        label.width=this.measureText(label.element.textContent??'',parseFloat(style.fontSize)||9,style.fontFamily,parseFloat(style.letterSpacing)||0);
      }
      for(const card of view.callouts){
        const texts=[...card.element.querySelectorAll<SVGTextElement>('text')];
        card.font=Math.max(...texts.map(text=>parseFloat(getComputedStyle(text).fontSize)||9));
        card.width=Math.max(105*layout.s,...texts.map(text=>{const style=getComputedStyle(text);return this.measureText(text.textContent??'',parseFloat(style.fontSize)||9,style.fontFamily,parseFloat(style.letterSpacing)||0); }))+12*layout.s;
      }
    }
    // Finish every font read before projecting any overlay. The overlays are
    // absolutely positioned, so their children do not resize the view hosts.
    for(const view of this.views){
      // Position a new overlay before the next budgeted GPU frame.
      this.configure(view,this.angle);
      this.drawLabels(view);
    }
  }

  setOptions(patch: Partial<HelixOptions>): void {
    if (Object.entries(patch).every(([key, value]) => this.options[key as keyof HelixOptions] === value)) return;
    this.options = { ...this.options, ...patch };
    if (this.root && this.snapshot && this.layout) { const snapshot=this.snapshot; this.snapshot=null; this.bind(this.root, snapshot, this.layout, this.locale); }
  }
  private clearGeometry(): void {
    this.group.traverse(object => { if (object instanceof THREE.InstancedMesh) object.dispose(); });
    this.group.clear();
    for (const resource of this.resources) { resource.dispose(); this.disposedResources++; }
    this.resources.clear(); this.particleMaterial = null; this.surfaceMaterials.length = 0;
    this.filamentCount = 0; this.junctionCount = 0;
    this.decoration = new THREE.Group(); this.rungs = null;
    this.pairings = []; this.hydrogenMesh = null; this.hydrogenMapping = []; this.cuffs = null;
  }
  private strandMaterial(color: string, span: number, opacity: number, glow = false, dashed = false): THREE.ShaderMaterial {
    const material = this.track(new THREE.ShaderMaterial({
      transparent: true, depthWrite: !glow, blending: glow ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: { color:{value:new THREE.Color(this.color(color))},highlight:{value:new THREE.Color(this.color('#a8e6ff')).convertLinearToSRGB()},span:{value:Math.max(span,.34)},opacity:{value:opacity},time:{value:0},glow:{value:glow?1:0},dashed:{value:dashed?1:0} },
      vertexShader: `varying vec3 vNormal; varying vec3 vView; varying float vX;
        void main(){vec4 mv=modelViewMatrix*vec4(position,1.);vNormal=normalize(normalMatrix*normal);vView=mv.xyz;vX=position.x;gl_Position=projectionMatrix*mv;}`,
      fragmentShader: `uniform vec3 color; uniform vec3 highlight; uniform float span; uniform float opacity; uniform float time; uniform float glow; uniform float dashed;
        varying vec3 vNormal; varying vec3 vView; varying float vX;
        void main(){if(dashed>.5&&fract(vX*2./.34)>.62)discard;vec3 n=normalize(vNormal);float depth=smoothstep(-1.1,1.1,vView.z+30.);
          float key=max(0.,dot(n,normalize(vec3(-.25,.65,1.))));
          float rim=pow(1.-abs(n.z),2.);float spec=pow(max(0.,dot(reflect(-normalize(vec3(-.3,.7,1.)),n),vec3(0.,0.,1.))),22.);
          float grain=.5+.5*sin(vX*420.+n.y*19.)*sin(vX*137.-n.z*17.);
          float pulse=pow(.5+.5*sin(vX*1.7-time*.9),16.);
          float shade=(.34+.52*key+.18*rim+.07*grain+.12*pulse)*mix(.48,1.,depth);
          vec3 lit=color*shade+highlight*spec*.3;
          float edge=mix(.12,1.,smoothstep(0.,.075,.5-abs(vX)/span));
          gl_FragColor=vec4(mix(lit,color,glow),opacity*edge*mix(1.,.3+.7*rim,glow));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }));
    this.surfaceMaterials.push(material);
    return material;
  }
  private createGeometry(model: HelixGeometry): void {
    this.rebuilds++;
    const count = model.bases.length;
    const coreColor = this.color(palette['cyan.core']);
    for (const strand of [0, 1] as const) {
      const computed = strand === 1 && model.computedComplement;
      const points = Array.from({ length: Math.max(2, (count - 1) * 12 + 1) }, (_, j) => vec(backbonePoint(count === 1 ? 0 : j / 12, count, strand)));
      if (count > 1) {
        const curve = new THREE.CatmullRomCurve3(points);
        // The reference strand is present even when the complement is hypothetical.
        const tube = new THREE.Mesh(this.track(new THREE.TubeGeometry(curve, (count - 1) * 12, .036, 10, false)), this.strandMaterial(palette['cyan.core'], model.spanNm, .96,false,computed));
        tube.userData.computedComplement=computed;
        this.group.add(tube);
        const halo = new THREE.Mesh(this.track(new THREE.TubeGeometry(curve, (count - 1) * 12, .092, 8, false)), this.strandMaterial('#478ba3', model.spanNm, .1,true,computed));
        halo.userData.computedComplement=computed;
        // The halo belongs to decoration and can be removed independently of the core.
        this.decoration.add(halo);
      }
    }
    const cylinder = this.track(new THREE.CylinderGeometry(.016, .016, 1, 8));
    const material = this.track(new THREE.MeshBasicMaterial({ color: coreColor, transparent: true, opacity: .68 }));
    const rungs = new THREE.InstancedMesh(cylinder, material, count);
    const dummy = new THREE.Object3D(), direction = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    for (const base of model.bases) {
      const a = vec(base.referencePoint), b = vec(base.complementPoint);
      dummy.position.copy(a).add(b).multiplyScalar(.5);
      direction.subVectors(b, a); dummy.quaternion.setFromUnitVectors(up, direction.clone().normalize());
      dummy.scale.set(1, direction.length(), 1); dummy.updateMatrix();
      rungs.setMatrixAt(base.instance, dummy.matrix);
      rungs.setColorAt(base.instance, new THREE.Color(this.color(base.selected ? '#e0ffff' : '#65b6d1')));
    }
    rungs.instanceMatrix.needsUpdate = true;
    // Retain one actual instance matrix per bp as the attachment/mapping scaffold.
    // The visible glyph below replaces the old single rod; it never adds bp.
    rungs.visible = false;
    this.rungs = rungs; this.group.add(rungs);
    this.createPairingGlyphs(model);
    const beads = model.bases.flatMap(base => model.computedComplement ? [vec(base.referencePoint)] : [vec(base.referencePoint), vec(base.complementPoint)]);
    this.group.add(new THREE.Points(this.track(new THREE.BufferGeometry().setFromPoints(beads)), this.track(new THREE.PointsMaterial({ color: this.color('#b4eef8'), size: 2.4, sizeAttenuation: false }))));
    this.createJunctions(model);
    this.createDecorations(model);
    this.group.add(this.decoration);
  }
  private createPairingGlyphs(model: HelixGeometry): void {
    const computed = model.computedComplement;
    const material = this.track(new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: computed ? .18 : .50 }));
    const mesh = new THREE.InstancedMesh(this.track(new THREE.CylinderGeometry(1, 1, 1, 8)), material, model.bases.length * 6);
    mesh.userData.computedComplement=computed;this.hydrogenMesh=mesh;this.group.add(mesh);
    this.writePairingGlyphs(model);
  }
  private writePairingGlyphs(model: HelixGeometry): void {
    const mesh = this.hydrogenMesh!;
    const computed = model.computedComplement;
    this.pairings = buildPairingGlyphs(model);
    this.hydrogenMapping = [];
    const marker = new THREE.Object3D(), direction = new THREE.Vector3(), up = new THREE.Vector3(0,1,0);
    let instance = 0;
    for (const glyph of this.pairings) glyph.segments.forEach(([a,b], dash) => {
      direction.subVectors(vec(b),vec(a));marker.position.copy(vec(a)).add(vec(b)).multiplyScalar(.5);
      marker.quaternion.setFromUnitVectors(up,direction.clone().normalize());marker.scale.set(glyph.radiusNm,direction.length(),glyph.radiusNm);marker.updateMatrix();
      mesh.setMatrixAt(instance,marker.matrix);
      const base=model.bases[glyph.instance]!;
      mesh.setColorAt(instance,new THREE.Color(this.color(computed||glyph.count===null?'#819197':base.selected?'#c5e7ed':'#65b6d1')));
      this.hydrogenMapping.push({instance,bp:glyph.bp,dash});instance++;
    });
    mesh.count = instance;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }
  /** Schematic cuffs mark real bp attachment points; these are not atoms. */
  private createJunctions(model: HelixGeometry): void {
    const sides=model.computedComplement?1:2;
    const cuffs=new THREE.InstancedMesh(this.track(new THREE.TorusGeometry(.057,.009,4,10)),this.track(new THREE.MeshBasicMaterial({color:this.color(palette['text.strong']),transparent:true,opacity:.65})),model.bases.length*sides);
    const dummy=new THREE.Object3D(),tangent=new THREE.Vector3(),normal=new THREE.Vector3(0,0,1);
    for(const base of model.bases)for(let strand=0;strand<sides;strand++){
      const theta=2*Math.PI*base.instance/10.5+strand*Math.PI;
      dummy.position.set(...(strand?base.complementPoint:base.referencePoint));
      tangent.set(.34,-Math.sin(theta)*2*Math.PI/10.5,Math.cos(theta)*2*Math.PI/10.5).normalize();
      dummy.quaternion.setFromUnitVectors(normal,tangent);dummy.updateMatrix();
      cuffs.setMatrixAt(base.instance*sides+strand,dummy.matrix);
      cuffs.setColorAt(base.instance*sides+strand,new THREE.Color(this.color(base.selected?palette['text.strong']:base.reference==='G'||base.reference==='C'?palette['cyan.core']:palette['line.mid'])));
    }
    this.junctionCount=cuffs.count;this.cuffs=cuffs;this.group.add(cuffs);
  }
  private createDecorations(model: HelixGeometry): void {
    const random = seededRandom(this.options.seed);
    const perBp = this.options.quality === 'low' ? 28 : this.options.quality === 'high' ? 280 : 160;
    const strands = 2;
    this.particleCount = model.bases.length * perBp * strands;
    const positions = new Float32Array(this.particleCount * 3);
    const phases = new Float32Array(this.particleCount);
    const sizes = new Float32Array(this.particleCount);
    const computed = new Float32Array(this.particleCount),sides = new Float32Array(this.particleCount);
    const radial=new THREE.Vector3(),tangent=new THREE.Vector3(),binormal=new THREE.Vector3(),offset=new THREE.Vector3();
    for (let i = 0; i < this.particleCount; i+=2) {
      const strand = 0;
      const index=random()*Math.max(0,model.bases.length-1);
      const p = backbonePoint(index, model.bases.length, strand);
      const theta=2*Math.PI*index/10.5+strand*Math.PI;
      radial.set(0,Math.cos(theta),Math.sin(theta));
      tangent.set(.34,-Math.sin(theta)*2*Math.PI/10.5,Math.cos(theta)*2*Math.PI/10.5).normalize();
      binormal.crossVectors(tangent,radial);
      const radius = random()<.06?.12+random()*.12:.03+random()**1.8*.075, phi = random() * Math.PI * 2;
      offset.copy(radial).multiplyScalar(Math.cos(phi)*radius).addScaledVector(binormal,Math.sin(phi)*radius);
      positions.set([p[0]+offset.x,p[1]+offset.y,p[2]+offset.z], i * 3);
      positions.set([p[0]+offset.x,-p[1]-offset.y,-p[2]-offset.z],(i+1)*3);
      phases[i] = phases[i+1] = random() * Math.PI * 2;
      sizes[i]=sizes[i+1]=.55+random()**2*1.35;
      sides[i+1]=1;computed[i+1]=model.computedComplement?1:0;
    }
    const geometry = this.track(new THREE.BufferGeometry());
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('phase', new THREE.BufferAttribute(phases, 1));
    geometry.setAttribute('size', new THREE.BufferAttribute(sizes, 1));
    geometry.setAttribute('computed',new THREE.BufferAttribute(computed,1));
    geometry.setAttribute('strand',new THREE.BufferAttribute(sides,1));
    this.particleMaterial = this.track(new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { time: { value: 0 }, pointSize: { value: 2.6 }, color: { value: new THREE.Color(this.color(palette['cyan.core'])) },highlight:{value:new THREE.Color(this.color('#a8e6ff'))}, span: { value: Math.max(model.spanNm, .34) },showComputed:{value:this.options.showComputedComplement?1:0} },
      vertexShader: `attribute float phase; attribute float size; attribute float computed; attribute float strand; uniform float time; uniform float pointSize; uniform float span; uniform float showComputed; varying float opacity; varying float vComputed; void main(){vComputed=computed;vec3 p=position; p.y+=sin(time*.7+phase)*.003*(1.-2.*strand); vec4 mv=modelViewMatrix*vec4(p,1.); gl_Position=projectionMatrix*mv; gl_PointSize=pointSize*size; float fade=mix(.12,1.,smoothstep(0.,.075,.5-abs(position.x)/span));float front=smoothstep(-1.1,1.1,mv.z+30.);float pulse=pow(.5+.5*sin(position.x*1.7-time*.9),12.); opacity=fade*(.33+.4*front+.2*pulse)*(.65+.35*sin(phase))*(1.-computed*(1.-showComputed)); }`,
      fragmentShader: `uniform vec3 color; uniform vec3 highlight; varying float opacity; void main(){ float d=length(gl_PointCoord-.5)*2.; if(d>1.)discard; float core=exp(-d*d*6.);float halo=pow(1.-d,2.);gl_FragColor=vec4(mix(color,highlight,core*.4),opacity*(core*.7+halo*.3));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    }));
    this.decoration.add(new THREE.Points(geometry, this.particleMaterial));
    // Fine braids make the strand surface legible between actual bp junctions.
    const lanes=this.options.quality==='low'?3:8;
    const steps=Math.max(1,(model.bases.length-1)*16);
    for(let strand=0;strand<strands;strand++){
     const filaments:THREE.Vector3[]=[],computed=strand===1&&model.computedComplement;
     for(let lane=0;lane<lanes;lane++){
      let previous:THREE.Vector3|null=null;
      for(let j=0;j<=steps;j++){
        const index=(model.bases.length-1)*j/steps;
        const p=vec(backbonePoint(index,model.bases.length,strand as 0|1));
        const theta=2*Math.PI*index/10.5+strand*Math.PI;
        const radial=new THREE.Vector3(0,Math.cos(theta),Math.sin(theta));
        const tangent=new THREE.Vector3(.34,-Math.sin(theta)*2*Math.PI/10.5,Math.cos(theta)*2*Math.PI/10.5).normalize();
        const binormal=new THREE.Vector3().crossVectors(tangent,radial);
        const twist=lane*2*Math.PI/lanes+index*1.6;
        const radius=.043+lane/lanes*.038;
        p.addScaledVector(radial,Math.cos(twist)*radius).addScaledVector(binormal,Math.sin(twist)*radius);
        if(previous)filaments.push(previous,p);previous=p;
      }
     }
     const braid=new THREE.LineSegments(this.track(new THREE.BufferGeometry().setFromPoints(filaments)),this.track(new THREE.LineBasicMaterial({color:this.color(palette['cyan.secondary']),transparent:true,opacity:.28,depthWrite:false})));
     braid.userData.computedComplement=computed;braid.userData.strand=strand;this.decoration.add(braid);
    }
    this.filamentCount=lanes*strands;
    this.nodeCount = this.options.quality === 'low' ? 30 : 40;
    const nodes = Array.from({ length: this.nodeCount }, () => new THREE.Vector3((random() - .5) * Math.max(model.spanNm, 10), (random() - .5) * 4, -1.7 - random()));
    const links: THREE.Vector3[] = [];
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) if (nodes[i]!.distanceTo(nodes[j]!) < 2.8 && random() < .25) links.push(nodes[i]!, nodes[j]!);
    this.decoration.add(new THREE.LineSegments(this.track(new THREE.BufferGeometry().setFromPoints(links)), this.track(new THREE.LineBasicMaterial({ color: this.color('#29657c'), transparent: true, opacity: .12 }))));
    this.decoration.add(new THREE.Points(this.track(new THREE.BufferGeometry().setFromPoints(nodes)), this.track(new THREE.PointsMaterial({ color: this.color('#62a7bd'), size: 1.3, sizeAttenuation: false, transparent: true, opacity: .4 }))));
  }
  resize(measureViews=true): void {
    const scale = { low: .65, medium: 1, high: 1.5 }[this.options.quality];
    const dpr = Math.min(2, (window.devicePixelRatio || 1) * scale);
    const width = Math.floor(window.innerWidth * dpr), height = Math.floor(window.innerHeight * dpr);
    if (this.renderer && (this.canvas.width !== width || this.canvas.height !== height || this.renderer.getPixelRatio() !== dpr)) {
      this.renderer.setPixelRatio(dpr); this.renderer.setSize(window.innerWidth, window.innerHeight);
    }
    if (this.fallback.width !== width) this.fallback.width = width;
    if (this.fallback.height !== height) this.fallback.height = height;
    if(measureViews)for (const view of this.views) view.rect = view.host.getBoundingClientRect();
  }
  private configure(view: Viewport, angle: number): void {
    const { width, height } = view.rect;
    const scale = this.layout?.s ?? 1;
    const span = Math.max(this.model?.spanNm ?? 18.7, 18.7);
    const pxPerNm = view.vertical ? Math.max(1, (height - 28 * scale) / span) : Math.min(76 * scale, Math.max(1, (width - 70 * scale) / span));
    const axis = view.id === 'main' ? 157 * scale : height / 2;
    view.camera.left = -width / (2 * pxPerNm); view.camera.right = width / (2 * pxPerNm);
    view.camera.top = axis / pxPerNm; view.camera.bottom = -(height - axis) / pxPerNm;
    view.camera.near = .1; view.camera.far = 100; view.camera.position.set(0, 0, 30); view.camera.lookAt(0, 0, 0); view.camera.updateProjectionMatrix(); view.camera.updateMatrixWorld();
    this.group.position.set(view.vertical ? 0 : -this.travelOffsetBp * .34, view.vertical ? this.travelOffsetBp * .34 : 0, 0);
    this.group.rotation.set((view.id === 'main' || view.id === 'small' ? angle : view.angle) - this.travelOffsetBp * 2 * Math.PI / 10.5, 0, view.vertical ? -Math.PI / 2 : 0, 'ZXY');
    // Decoration has no bp identity. Cancelling only its sampling phase keeps
    // grain, braids and the background from rewinding at each integer commit.
    // The actual bp glyphs, hits and labels still follow the continuous phase.
    this.decoration.position.set(this.travelOffsetBp * .34,0,0);
    this.decoration.rotation.x = this.travelOffsetBp * 2 * Math.PI / 10.5;
    this.group.updateMatrixWorld(true);
  }
  private project(point: Point3, view: Viewport): { x: number; y: number; front: boolean } {
    const p = this.projectionVector.set(...point).applyMatrix4(this.group.matrixWorld);
    this.projectionResult.front = p.z >= -.12;
    p.project(view.camera);
    this.projectionResult.x = (p.x + 1) * view.rect.width / 2;
    this.projectionResult.y = (1 - p.y) * view.rect.height / 2;
    return this.projectionResult;
  }
  private makeLabels(view: Viewport): void {
    if (!this.model || !this.snapshot) return;
    const add = (text: string, point: Point3, offsetY: number, priority: number, cls = '', bp?: number, windowEdge?: Label['windowEdge']) => {
      const element = svg('text', { class: `helix-label mono ${cls}`, attrs: { 'text-anchor': 'middle' }, text });
      if(bp!==undefined)element.dataset.bp=String(bp);
      view.overlay.append(element); view.labels.push({ element, point, offsetY, priority, width: this.measureText(text, 9*(this.layout?.s??1)),windowEdge });
    };
    // These indicate the displayed window's orientation, not a particular bp.
    // Keep its boundaries steady while the sequence passes through them.
    if(view.id!=='main'){
      const first = this.model.bases[0]!, last = this.model.bases.at(-1)!;
      add('5′', first.referencePoint, -12, 0,'',undefined,{index:0,strand:0});
      add('3′', last.referencePoint, -12, 0,'',undefined,{index:this.model.bases.length-1,strand:0});
      add('3′', first.complementPoint, 14, 0, this.model.computedComplement ? 'helix-label--computed' : '',undefined,{index:0,strand:1});
      add('5′', last.complementPoint, 14, 0, this.model.computedComplement ? 'helix-label--computed' : '',undefined,{index:this.model.bases.length-1,strand:1});
    }
    if (view.vertical) {
      const base = this.model.bases.find(b => b.bp === this.model!.focusBp)!;
      const element = svg('g', { class:'helix-view-focus mono', attrs:{ 'data-focus-bp':base.bp }, children:[
        svg('line'), svg('circle', { attrs:{ r:2*(this.layout?.s??1) } }),
        svg('text', { attrs:{ 'text-anchor':'end' }, text:`BP ${base.bp+1}` }),
        svg('title', { text:`${this.locale==='zh'?'焦点':'FOCUS'} · ${base.bp+1} · ${base.reference} / ${base.complement}${this.model.computedComplement?' · COMPUTED COMPLEMENT':''}` }),
      ] });
      view.overlay.append(element); view.focus = { element,point:base.referencePoint };
    }
    if (view.id !== 'main') return;
    for (const base of this.model.bases) {
      const glyph=this.pairings[base.instance]!;
      const names=base.featureIds.map(id=>this.snapshot!.contextFeatures.items.find(f=>f.id===id)?.label).filter(Boolean);
      const info=`${base.bp + 1} · REF 5′→3′ ${base.reference} / COMP 3′→5′ ${base.complement} · ${glyph.count===null?'UNRESOLVED IUPAC PAIR':`${glyph.count} H-BONDS · WATSON–CRICK SCHEMATIC`}${this.model.computedComplement ? ' · HYPOTHETICAL PAIR / COMPUTED COMPLEMENT' : ''}${names.length?' · '+names.join(' / '):''}`;
      const hit = svg('circle', { class: 'helix-hit', attrs: { r: 8, fill: 'transparent', 'data-instance': base.instance, 'data-bp': base.bp }, children: [svg('title', { text: info })] });
      view.overlay.prepend(hit); view.tips.push({ element: hit, point: base.referencePoint });
      if (this.options.debug) {
        add(this.options.debug ? `${base.instance}→${base.bp + 1} ${base.reference}` : `${base.bp + 1} ${base.reference}`, base.referencePoint, -20 - (base.instance % 2) * 12, 1);
        add(base.complement, base.complementPoint, 22 + (base.instance % 2) * 12, 2, this.model.computedComplement ? 'helix-label--computed' : '');
      } else if(base.bp%7===3&&/^[ATCG]$/.test(base.reference)) {
        add(base.reference,base.referencePoint,-20,5,'helix-label--base',base.bp);
      }
    }
    if(!this.options.debug)this.makeCallouts(view);
  }
  private calloutInformation(index: number, isFocus: boolean) {
    const model=this.model!,snapshot=this.snapshot!,zh=this.locale==='zh';
    const base=model.bases[index]!,glyph=this.pairings[index]!;
    const features=base.featureIds.map(id=>snapshot.selectedFeature?.id===id?snapshot.selectedFeature:snapshot.contextFeatures.items.find(f=>f.id===id)).filter(f=>f!==undefined);
    const enzyme=base.restrictionIds.map(id=>snapshot.contextRestrictions.items.find(h=>h.id===id)).find(Boolean);
    const genes=[...new Set(features.flatMap(f=>f.qualifiers?.gene??[]).map(name=>name.trim()).filter(Boolean))];
    if(!genes.length)for(const feature of features.filter(f=>f.type==='gene'||f.type==='CDS')){
      const name=feature.qualifiers?.locus_tag?.[0]??(feature.type==='gene'&&feature.label!==feature.id?feature.label:null);
      if(name?.trim()&&!genes.includes(name.trim()))genes.push(name.trim());
    }
    const gene=genes.join(' / ');
    const lines=[`${zh?'位点':'BP'} ${base.bp+1}${isFocus?zh?' · 焦点':' · FOCUS':''} · ${glyph.pair}`,gene];
    const description=[...lines,glyph.count===null?(zh?'配对未确定':'UNRESOLVED'):`${glyph.count} ${zh?'条氢键':'H-BONDS'}`,enzyme?.enzymeId,
      glyph.computed?(zh?'假设形成互补配对时的经典氢键数':'Textbook count IF complementary pairing forms'):null].filter(Boolean).join(' · ');
    return {base,glyph,lines,description};
  }
  private updateCallout(card: Callout,index: number): void {
    const {base,glyph,lines,description}=this.calloutInformation(index,card.focus);
    card.bp=base.bp;card.point=base.referencePoint;card.lines=lines;card.computed=glyph.computed;
    for(const [key,value]of Object.entries({'data-bp':base.bp,'data-pair':glyph.pair,'data-hydrogen-bonds':glyph.count??'unresolved','data-basis':glyph.basis}))card.element.setAttribute(key,String(value));
    card.element.querySelectorAll('text').forEach((text,i)=>{text.textContent=lines[i]??'';});
    card.element.querySelector('title')!.textContent=description;
  }
  private makeCallouts(view: Viewport): void {
    const model=this.model!;
    const focus=model.bases.findIndex(b=>b.bp===model.focusBp);
    const positions=model.bases.length<16||this.options.labelDensity==='low'?[]:this.options.labelDensity==='high'?[.10,.30,.70,.90]:[.16,.84];
    const entries=[{station:undefined as number|undefined,index:focus,slot:-1},...positions.map((fraction,slot)=>{const station=Math.round((model.bases.length-1)*fraction);return{station,index:Math.min(model.bases.length-1,Math.max(0,Math.round(station+this.travelOffsetBp))),slot};})];
    entries.filter(item=>item.index>=0).sort((a,b)=>a.index-b.index).forEach(({index,slot,station})=>{
      const isFocus=slot===-1,{base,glyph,lines,description}=this.calloutInformation(index,isFocus);
      const element=svg('g',{class:`helix-callout mono${isFocus?' helix-callout--focus':''}${glyph.computed?' helix-callout--computed':''}`,attrs:{'data-bp':base.bp,'data-anchor-slot':slot,'data-pair':glyph.pair,'data-hydrogen-bonds':glyph.count??'unresolved','data-basis':glyph.basis}});
      const leader=svg('path',{class:'helix-callout__leader',attrs:{fill:'none'}});
      element.append(leader,svg('circle',{class:'helix-callout__anchor',attrs:{r:2}}),svg('path',{class:'helix-callout__rule'}));
      lines.forEach((line,i)=>element.append(svg('text',{class:`helix-callout__text helix-callout__text--${i}`,attrs:{'text-anchor':'middle'},text:line})));
      element.append(svg('title',{text:description}));
      view.overlay.append(element);
      const font=9*(this.layout?.s??1);
      view.callouts.push({element,leader,point:base.referencePoint,bp:base.bp,lines,bottom:isFocus||this.options.labelDensity==='high'&&slot%2===1,focus:isFocus,computed:glyph.computed,width:Math.max(105*(this.layout?.s??1),...lines.map(line=>this.measureText(line,font)))+12*(this.layout?.s??1),font,station});
    });
  }
  private drawLabels(view: Viewport): void {
    const occupied: Array<{ x: number; y: number; w: number; h: number }> = [];
    const scale=this.layout?.s??1;
    if (view.focus) {
      const { x,y } = this.project(view.focus.point,view);
      const line=view.focus.element.querySelector('line')!,dot=view.focus.element.querySelector('circle')!,text=view.focus.element.querySelector('text')!;
      line.setAttribute('x1',String(view.rect.width*.22)); line.setAttribute('x2',String(view.rect.width*.78));
      line.setAttribute('y1',String(y)); line.setAttribute('y2',String(y));
      dot.setAttribute('cx',String(x)); dot.setAttribute('cy',String(y));
      text.setAttribute('x',String(view.rect.width*.94)); text.setAttribute('y',String(Math.max(12*scale,y-6*scale)));
    }
    for(const card of view.callouts.slice().sort((a,b)=>Number(b.focus)-Number(a.focus))){
      // Each upper readout is a fixed sampling station. Refresh its contents
      // from the nearest actual displayed bp as fractional travel advances,
      // including frames between two worker replies.
      if(card.station!==undefined){
        const index=Math.min(this.model!.bases.length-1,Math.max(0,Math.round(card.station+this.travelOffsetBp)));
        if(card.bp!==this.model!.bases[index]!.bp)this.updateCallout(card,index);
      }
      const p={...this.project(card.point,view)};
      const stationX=card.station===undefined?view.rect.width/2:(((card.station-(this.model!.bases.length-1)/2)*HELIX.riseNm-view.camera.left)/(view.camera.right-view.camera.left))*view.rect.width;
      if(card.station!==undefined)card.element.dataset.stationX=String(stationX);
      const texts=Array.from(card.element.querySelectorAll<SVGTextElement>('text'));
      const font=card.font;
      const width=Math.min(view.rect.width-36*scale,Math.max(280*scale,28*font));
      const row=font+4*scale,height=2.3*font+4*scale;
      const x=Math.max(18*scale,Math.min(view.rect.width-width-18*scale,stationX-width/2));
      const y=card.bottom?view.rect.height-height-8*scale:4*scale;
      const box={x:x-5*scale,y:y-5*scale,w:width+10*scale,h:height+10*scale};
      const collides=occupied.some(b=>b.x<box.x+box.w&&box.x<b.x+b.w&&b.y<box.y+box.h&&box.y<b.y+b.h);
      const visible=(!card.computed||this.options.showComputedComplement)&&(!collides||card.focus);
      card.element.style.display=visible?'':'none';
      if(!visible)continue;
      const edge=card.bottom?y:y+height;
      const joinX=Math.max(x+8*scale,Math.min(x+width-8*scale,p.x));
      card.leader.setAttribute('d',`M${p.x},${p.y} L${p.x},${edge+(card.bottom?-12:12)*scale} L${joinX},${edge}`);
      card.leader.setAttribute('stroke-dasharray',p.front?'':'2 3');
      const dot=card.element.querySelector('circle')!;dot.setAttribute('cx',String(p.x));dot.setAttribute('cy',String(p.y));
      card.element.querySelector('.helix-callout__rule')!.setAttribute('d',`M${x},${edge} h${width}`);
      texts.forEach((text,i)=>{text.setAttribute('x',String(x+width/2));text.setAttribute('y',String(y+font+i*row));});
      occupied.push(box);
    }
    const size = 9*(this.layout?.s??1)*Number(this.labelScale||1);
    for (const label of view.labels.slice().sort((a,b) => a.priority - b.priority)) {
      const point=label.windowEdge?backbonePoint(label.windowEdge.index+this.travelOffsetBp,this.model!.bases.length,label.windowEdge.strand):label.point;
      const p = this.project(point, view);
      const measured = label.width || (label.element.textContent?.length ?? 0) * size * .62;
      const width = Math.max(measured + 4, measured * labelDensityWidth(this.options.labelDensity));
      const x = Math.max(width / 2 + 2, Math.min(view.rect.width - width / 2 - 2, p.x));
      const y = Math.max(size + 1, Math.min(view.rect.height - 3, p.y + label.offsetY * (this.layout?.s ?? 1)));
      const box = { x: x - width / 2, y: y - size, w: width, h: size + 3 };
      const collides = occupied.some(b => b.x < box.x + box.w && box.x < b.x + b.w && b.y < box.y + box.h && box.y < b.y + b.h);
      const visible = (p.front || label.priority === 0 || this.options.debug) && allowsPriorityAtDensity(label.priority, this.options.labelDensity) && !collides && (this.options.showComputedComplement || !label.element.classList.contains('helix-label--computed'));
      label.element.style.display = visible ? '' : 'none';
      label.element.setAttribute('x', String(x)); label.element.setAttribute('y', String(y));
      if (visible) occupied.push(box);
    }
    for (const tip of view.tips) { const p = this.project(tip.point, view); tip.element.setAttribute('cx',String(p.x)); tip.element.setAttribute('cy',String(p.y)); tip.element.style.pointerEvents=p.front?'auto':'none'; }
    view.host.dataset.backend = this.fallbackReason ? 'canvas2d' : 'webgl2';
    view.host.dataset.diagnostic = this.fallbackReason ?? '';
  }
  draw(angle: number, timeMs: number): void {
    if (this.dead || !this.model || !this.views.length) return;
    this.angle = angle; this.timeMs = timeMs; this.decoration.visible = this.options.decorations && !this.options.debug;
    for(const material of this.surfaceMaterials)material.uniforms.time!.value=this.options.decorations&&!this.options.debug?timeMs/1000:0;
    for(const object of this.group.children)if(object.userData.computedComplement)object.visible=this.options.showComputedComplement;
    for(const object of this.decoration.children)if(object.userData.computedComplement)object.visible=this.options.showComputedComplement;
    if (this.particleMaterial) { this.particleMaterial.uniforms.time!.value = timeMs / 1000; this.particleMaterial.uniforms.pointSize!.value = 2.6 * (this.layout?.s ?? 1) * Math.min(devicePixelRatio || 1, 2);this.particleMaterial.uniforms.showComputed!.value=this.options.showComputedComplement?1:0; }
    const now = performance.now();
    if (this.lastDraw !== null && now > this.lastDraw) { this.samples.push(now - this.lastDraw); if (this.samples.length > 1800) this.samples.shift(); }
    this.lastDraw = now;
    const renderer = this.renderer;
    if (renderer && !this.lost && !this.fallbackReason) {
      // WebGL context restoration resets GL clear state; keep the HUD visible through the canvas.
      renderer.setClearColor(0x000000, 0);
      renderer.setScissorTest(false); renderer.clear(); renderer.setScissorTest(true);
      for (const view of this.views) {
        this.configure(view, angle);
        const { x, y, width, height } = view.rect;
        renderer.setViewport(x, innerHeight - y - height, width, height); renderer.setScissor(x, innerHeight - y - height, width, height);
        this.decoration.visible = this.options.decorations && !this.options.debug && view.id === 'main';
        renderer.render(this.scene, view.camera); this.drawLabels(view);
      }
      renderer.setScissorTest(false);
    } else this.drawFallback(angle);
    this.drawn++;
    if(now-this.lastFpsNotice>=1000){
      this.lastFpsNotice=now;
      const recent=this.samples.slice(-120), fps=recent.length?1000*recent.length/recent.reduce((a,b)=>a+b,0):0;
      for(const node of this.root?.querySelectorAll<HTMLElement>('[data-render-fps]')??[])node.textContent=fps?fps.toFixed(1):'…';
    }
  }
  setTravelOffset(bp: number): void { this.travelOffsetBp=bp; }
  resetAnnotations(): void { this.annotationsDirty=true; }
  showPausedFps(): void { for(const node of this.root?.querySelectorAll<HTMLElement>('[data-render-fps]')??[])node.textContent='0'; }
  private measureText(text: string, size: number, family='"IBM Plex Mono", "Noto Sans SC", monospace', spacing=0): number {
    const key=`${size}:${family}:${spacing}:${text}`;
    let width=this.textSizes.get(key);
    if(width===undefined){
      if(this.measureContext)this.measureContext.font=`${size}px ${family}`;
      width=(this.measureContext?.measureText(text).width??text.length*size*.65)+Math.max(0,text.length-1)*spacing;
      if(this.textSizes.size>2048)this.textSizes.clear();
      this.textSizes.set(key,width);
    }
    return width;
  }
  private drawFallback(angle: number): void {
    const ctx = this.fallback.getContext('2d');
    if (!ctx || !this.model) return;
    const dpr = this.fallback.width / innerWidth;
    ctx.setTransform(dpr,0,0,dpr,0,0); ctx.clearRect(0,0,innerWidth,innerHeight);
    for (const view of this.views) {
      this.configure(view, angle); ctx.save(); ctx.beginPath(); ctx.rect(view.rect.x,view.rect.y,view.rect.width,view.rect.height); ctx.clip(); ctx.translate(view.rect.x,view.rect.y);
      for (const strand of [0,1] as const) {
        const computed = strand === 1 && this.model.computedComplement;
        if(computed&&!this.options.showComputedComplement)continue;
        ctx.strokeStyle = this.color(palette['cyan.core']); ctx.lineWidth = 2; ctx.setLineDash(computed ? [3,5] : []); ctx.beginPath();
        for (let j = 0; j <= (this.model.bases.length - 1) * 12; j++) { const p = this.project(backbonePoint(j / 12,this.model.bases.length,strand),view); if (j === 0) ctx.moveTo(p.x,p.y); else ctx.lineTo(p.x,p.y); }
        ctx.stroke();
      }
      if(!this.model.computedComplement||this.options.showComputedComplement)for (const base of this.model.bases) {
        const glyph=this.pairings[base.instance]!;
        ctx.globalAlpha=glyph.computed?.18:.50;
        ctx.strokeStyle=this.color(glyph.computed||glyph.count===null?'#819197':base.selected?'#c5e7ed':'#65b6d1');
        ctx.lineWidth=Math.max(.5,glyph.radiusNm*2*view.rect.width/(view.camera.right-view.camera.left));ctx.setLineDash([]);
        for(const [start,end]of glyph.segments){
          const a={...this.project(start,view)},b=this.project(end,view);ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();
        }
      }
      ctx.globalAlpha=1;ctx.setLineDash([]);ctx.font='10px monospace';ctx.fillStyle=this.color('#7999a6');ctx.fillText('2D FALLBACK · '+this.fallbackReason,8,view.rect.height-5);ctx.restore();this.drawLabels(view);
    }
  }
  capture(): Record<string, unknown> {
    const matrix = new THREE.Matrix4();
    const model = this.model;
    const views = this.views.map(view => { this.configure(view,this.angle); return { id: view.id, datasetRevision:model?.datasetRevision, recordId:model?.recordId, viewRevision:model?.viewRevision, rect: { x:view.rect.x,y:view.rect.y,width:view.rect.width,height:view.rect.height }, angleRad:view.id==='main'||view.id==='small'?this.angle:view.angle, scale:this.group.scale.toArray(), visibleLabels:view.labels.filter(l=>l.element.style.display!=='none').map(l=>l.element.textContent), callouts:view.callouts.map(c=>({bp:c.bp,lines:c.lines,visible:c.element.style.display!=='none',computed:c.computed,point:c.point})), projected:model?.bases.map(b=>({instance:b.instance,bp:b.bp,reference:{...this.project(b.referencePoint,view)},complement:{...this.project(b.complementPoint,view)}})) }; });
    return { backend:this.fallbackReason?'canvas2d':'webgl2', fallbackReason:this.fallbackReason, ready:!this.dead&&this.drawn>0, disposed:this.dead, cameraAngleRad:this.angle, styleTimeMs:this.timeMs,
      style:{version:'themed-strands-v6',coreRadiusNm:.036,haloRadiusNm:.092,filaments:this.filamentCount,junctions:this.junctionCount,particleStrands:2,particlesPerStrand:this.particleCount/2,computedComplement:'theme color with dashed lit tube; hypothetical pairing',strandColors:this.group.children.filter((o):o is THREE.Mesh<THREE.TubeGeometry,THREE.ShaderMaterial>=>o instanceof THREE.Mesh&&o.geometry instanceof THREE.TubeGeometry).map(o=>({color:o.material.uniforms.color!.value.getHexString(),highlight:o.material.uniforms.highlight!.value.getHexString(),dashed:o.material.uniforms.dashed!.value})),particleColor:this.particleMaterial?.uniforms.color!.value.getHexString()},
      pairing:{description:'One connector per bp; width encodes Watson–Crick count schematically, not measured bonds or atomic geometry',opacity:(this.hydrogenMesh?.material as THREE.MeshBasicMaterial|undefined)?.opacity,visible:!model?.computedComplement||this.options.showComputedComplement,glyphs:this.pairings,segmentCount:this.hydrogenMesh?.count??0,segments:this.hydrogenMapping.map(segment=>{this.hydrogenMesh?.getMatrixAt(segment.instance,matrix);return {...segment,matrix:matrix.toArray()};})},
      options:{...this.options}, geometry: model && { ...model, instanceCount:this.rungs?.count??0, mapping:model.bases.map(base=>{this.rungs?.getMatrixAt(base.instance,matrix);return {...base,rungMatrix:matrix.toArray()};}) },
      particles:!this.fallbackReason&&this.options.decorations&&!this.options.debug?this.particleCount:0, allocatedParticles:this.particleCount, backgroundNodes:!this.fallbackReason&&this.options.decorations&&!this.options.debug?this.nodeCount:0, views,
      renderTarget:{width:this.fallbackReason?this.fallback.width:this.canvas.width,height:this.fallbackReason?this.fallback.height:this.canvas.height,pixelRatio:this.renderer?.getPixelRatio()??this.fallback.width/innerWidth},
      resources:{live:this.resources.size,disposed:this.disposedResources,rebuilds:this.rebuilds,geometries:this.renderer?.info.memory.geometries??0,textures:this.renderer?.info.memory.textures??0,programs:this.renderer?.info.programs?.length??0},
      frames:{drawCount:this.drawn,samples:this.samples.length,averageFps:this.samples.length?1000*this.samples.length/this.samples.reduce((a,b)=>a+b,0):null,p95IntervalMs:this.samples.length?this.samples.slice().sort((a,b)=>a-b)[Math.floor(this.samples.length*.95)]:null},
      webgl:this.glInfo(),
    };
  }
  resetMetrics(): void { this.samples=[];this.lastDraw=null; }
  private glInfo(): Record<string,unknown>|null {
    if(!this.renderer||this.lost)return null;
    const gl=this.renderer.getContext(),debug=gl.getExtension('WEBGL_debug_renderer_info');
    return {version:gl.getParameter(gl.VERSION),renderer:gl.getParameter(gl.RENDERER),unmaskedRenderer:debug?gl.getParameter(debug.UNMASKED_RENDERER_WEBGL):null,clearColor:Array.from(gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array),alpha:gl.getContextAttributes()?.alpha};
  }
  dispose(): void {
    if(this.dead)return;this.dead=true;this.clearGeometry();this.renderer?.dispose();this.renderer?.forceContextLoss();this.renderer=null;
    this.canvas.removeEventListener('webglcontextlost',this.onLost);this.canvas.removeEventListener('webglcontextrestored',this.onRestored);
    this.canvas.remove();this.fallback.remove();this.views=[];this.root=null;
  }
}
