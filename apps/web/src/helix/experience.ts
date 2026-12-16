import type { ViewSnapshot } from '@genome-wallpaper/core';
import type { Layout } from '../layout/layout.ts';
import { HelixRenderer, type HelixOptions } from './renderer.ts';
import { MotionClock, travelFocus } from './motion.ts';
import { FrameGate } from './frame-gate.ts';
import { TravelOffset } from './travel-offset.ts';

export class HelixExperience {
  readonly renderer = new HelixRenderer();
  readonly clock = new MotionClock();
  private raf: number | null = null;
  private snapshot: ViewSnapshot | null = null;
  private requestedFocus = 0;
  private inFlight = false;
  private readonly frameGate = new FrameGate();
  private readonly travelOffset = new TravelOffset();
  private previousQuery = -Infinity;
  private frozen = false;
  private disposed = false;
  private controls: HTMLElement | null = null;
  private readonly boundControls = new WeakSet<HTMLElement>();
  private dpiQuery: MediaQueryList | null = null;
  private dpiObserver: ResizeObserver | null = null;
  private lastDpr = window.devicePixelRatio || 1;
  constructor(private readonly onTravel: (focusBp: number) => Promise<void>, private readonly onError: (code: string) => void, private readonly onTravelTick?: (elapsedSeconds: number) => void, private readonly onPauseChange?: (reason: string, paused: boolean) => void, private readonly onPlayingChange?: (playing: boolean) => void, private readonly onPresentationFrame?: (offsetBp: number) => void) {
    document.addEventListener('visibilitychange',this.visibility);
    this.watchDpi();
    if(typeof ResizeObserver !== 'undefined'){
      this.dpiObserver=new ResizeObserver(()=>{if(this.lastDpr!==(window.devicePixelRatio||1))this.dpiChanged();});
      this.dpiObserver.observe(document.documentElement,{box:'device-pixel-content-box'});
    }
  }
  private watchDpi(): void {
    this.dpiQuery?.removeEventListener('change',this.dpiChanged);
    this.dpiQuery=window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    this.dpiQuery.addEventListener('change',this.dpiChanged);
  }
  private dpiChanged = (): void => {this.lastDpr=window.devicePixelRatio||1;this.watchDpi();this.renderer.resize();this.drawStill();};
  private visibility = () => this.pause('hidden',document.hidden);
  bind(root: HTMLElement, snapshot: ViewSnapshot, layout: Layout, locale: 'en' | 'zh'): void {
    const identityChanged = this.snapshot?.state.datasetRevision !== snapshot.state.datasetRevision || this.snapshot?.record.id !== snapshot.record.id;
    this.travelOffset.bind(snapshot, this.clock.travelling && !this.frozen);
    this.snapshot = snapshot;
    if (!this.inFlight || identityChanged) this.requestedFocus = snapshot.state.focusBp;
    this.renderer.setTravelOffset(this.travelOffset.bp);
    this.renderer.bind(root,snapshot,layout,locale);
    this.controls = root.querySelector<HTMLElement>('.helix-controls');
    if (this.controls && !this.boundControls.has(this.controls)) {
    this.boundControls.add(this.controls);
    this.controls.addEventListener('click', event => {
      const motion = (event.target as Element).closest<HTMLElement>('[data-motion]')?.dataset.motion;
      if (motion === 'rotation') this.clock.rotating = !this.clock.rotating;
      if (motion === 'travel') { this.setMotion({ playing: !this.clock.travelling }); this.onPlayingChange?.(this.clock.travelling); }
      if (motion === 'decorations') this.renderer.setOptions({ decorations: !this.renderer.options.decorations });
      if (motion === 'complement') this.renderer.setOptions({ showComputedComplement: !this.renderer.options.showComputedComplement });
      if (motion === 'pause') this.pause('manual', !this.clock.pauseReasons.has('manual'));
      this.syncControls();
    });
    }
    this.syncControls();
    this.renderer.setTravelOffset(this.travelOffset.bp);
    this.onPresentationFrame?.(this.travelOffset.bp);
    this.drawStill();
    this.start();
  }
  private syncControls(): void {
    for (const button of this.controls?.querySelectorAll<HTMLElement>('[data-motion]')??[]) {
      const enabled = button.dataset.motion==='rotation'?this.clock.rotating:button.dataset.motion==='travel'?this.clock.travelling:button.dataset.motion==='decorations'?this.renderer.options.decorations:button.dataset.motion==='complement'?this.renderer.options.showComputedComplement:this.clock.pauseReasons.has('manual');
      button.setAttribute('aria-pressed',String(enabled));
    }
  }
  freeze(angleRad: number,timeMs: number,seed: number): void {
    this.frozen=true;this.stop();this.travelOffset.reset();this.renderer.resetAnnotations();this.renderer.setTravelOffset(0);this.clock.reset(angleRad,timeMs);this.renderer.setOptions({seed});this.renderer.draw(angleRad,timeMs);
  }
  run(options: { rotation?: boolean; travel?: boolean }={}): void {
    this.frozen=false;this.clock.reset(this.clock.angleRad,this.clock.styleTimeMs);
    if(options.rotation!==undefined)this.clock.rotating=options.rotation;
    if(options.travel!==undefined)this.clock.travelling=options.travel;
    this.syncControls();this.start();
  }
  pause(reason: string,paused: boolean): void {
    if(this.clock.pauseReasons.has(reason)===paused)return;
    this.frameGate.reset();
    this.renderer.resetMetrics();
    this.clock.pause(reason,paused);
    if(this.clock.pauseReasons.size)this.renderer.showPausedFps();
    if(this.clock.pauseReasons.size)this.stop();else this.start();
    this.syncControls();
    this.onPauseChange?.(reason,paused);
  }
  /** The renderer draws at most at this rate; user target and WE host fps are resolved by the caller. */
  setFrameBudget(fps: number): void {
    if(!Number.isFinite(fps)||fps<=0)return;
    this.frameGate.setFps(fps);
  }
  configure(options: Partial<HelixOptions>): void {this.renderer.setOptions(options);this.drawStill();}
  private drawStill(): void {
    // Animated updates coalesce into the next budgeted RAF. Explicit still
    // captures and manual edits while paused can refresh once immediately.
    if (this.frozen || this.clock.pauseReasons.size === 1 && this.clock.pauseReasons.has('manual')) this.renderer.draw(this.clock.angleRad,this.clock.styleTimeMs);
  }
  setMotion(motion: { travelBpPerSecond?: number; rotationDegPerSecond?: number; playing?: boolean }): void {
    if(motion.travelBpPerSecond!==undefined)this.clock.travelBpPerSecond=motion.travelBpPerSecond;
    if(motion.rotationDegPerSecond!==undefined)this.clock.rotationDegPerSecond=motion.rotationDegPerSecond;
    if(motion.playing!==undefined)this.clock.travelling=motion.playing;
    this.syncControls();
    if(this.clock.pauseReasons.size)this.stop();else this.start();
  }
  motionState(): { playing: boolean; rotationDegPerSecond: number; travelBpPerSecond: number; paused: boolean } {
    return { playing: this.clock.travelling, rotationDegPerSecond: this.clock.rotationDegPerSecond, travelBpPerSecond: this.clock.travelBpPerSecond, paused: this.clock.pauseReasons.size>0 };
  }
  private start(): void {if(!this.frozen&&!this.disposed&&!this.clock.pauseReasons.size&&this.raf===null)this.raf=requestAnimationFrame(this.frame);}
  private stop(): void {if(this.raf!==null)cancelAnimationFrame(this.raf);this.raf=null;}
  private frame = (_frameTimestamp: number): void => {
    this.raf=null;
    if(this.disposed||this.frozen||this.clock.pauseReasons.size)return;
    // A callback can run well after its browser frame timestamp when a worker
    // reply updates the HUD first. Use actual presentation time for motion and
    // its frame budget so a late pose does not lag and then race to catch up.
    const now=performance.now();
    if(this.lastDpr!==(window.devicePixelRatio||1))this.dpiChanged();
    const before=this.clock.styleTimeMs;
    const steps=this.clock.tick(now);
    const elapsed=Math.max(0,(this.clock.styleTimeMs-before)/1000);
    this.travelOffset.advance(elapsed, this.clock.travelBpPerSecond, this.clock.travelling);
    if(this.onTravelTick){
      // Feed the same elapsed time to science and presentation. The controller
      // still caps queries at 10Hz and only publishes integer coordinates.
      if(this.clock.travelling&&elapsed>0)this.onTravelTick(elapsed);
    } else {
      if(this.snapshot&&steps){const next=travelFocus(this.requestedFocus,steps,this.snapshot.record.lengthBp,this.snapshot.record.topology);this.requestedFocus=next.focusBp;if(next.stopped){this.clock.travelling=false;this.syncControls();}}
      if(this.snapshot&&!this.inFlight&&now-this.previousQuery>=100&&this.requestedFocus!==this.snapshot.state.focusBp){
        this.inFlight=true;this.previousQuery=now;
        void this.onTravel(this.requestedFocus).catch(error=>this.onError(String(error.message??error))).finally(()=>{this.inFlight=false;});
      }
    }
    if(this.frameGate.consume(now)){
      const offset = this.travelOffset.bp;
      this.renderer.setTravelOffset(offset);
      this.onPresentationFrame?.(offset);
      this.renderer.draw(this.clock.angleRad,this.clock.styleTimeMs);
    }
    this.start();
  };
  resetTravelOffset(): void { this.travelOffset.reset(); this.renderer.resetAnnotations(); this.renderer.setTravelOffset(0); this.onPresentationFrame?.(0); }
  capture(): Record<string,unknown> {return {...this.renderer.capture(),motion:{frozen:this.frozen,rotation:this.clock.rotating,travel:this.clock.travelling,rotationDegPerSecond:this.clock.rotationDegPerSecond,travelBpPerSecond:this.clock.travelBpPerSecond,pauseReasons:[...this.clock.pauseReasons],rafScheduled:this.raf!==null,queryInFlight:this.inFlight}};}
  dispose(): void {this.disposed=true;this.stop();document.removeEventListener('visibilitychange',this.visibility);this.dpiQuery?.removeEventListener('change',this.dpiChanged);this.dpiObserver?.disconnect();this.renderer.dispose();}
}
