import type { ViewSnapshot } from '@genome-wallpaper/core';

/** Ruler and molecule share a budgeted frame and sub-base presentation phase. */
export class RulerTransition {
  private layer: SVGGElement | null = null;
  private ruler: SVGSVGElement | null = null;
  private pixelsPerBp = 0;
  private restriction: {graphic:SVGSVGElement;marks:SVGGElement;focus:SVGElement;pixelsPerBp:number;start:number;span:number;bp:number;length:number;circular:boolean}|null=null;
  update(root: HTMLElement, _view: ViewSnapshot, _active: boolean): void {
    this.ruler = root.querySelector<SVGSVGElement>('.ruler');
    this.layer = this.ruler?.querySelector<SVGGElement>('.ruler__marks') ?? null;
    this.pixelsPerBp = this.ruler ? (this.ruler.viewBox?.baseVal?.width??Number(this.ruler.getAttribute('viewBox')?.split(/[ ,]+/)[2])) / Number(this.ruler.dataset.windowLength) : 0;
    const graphic=root.querySelector<SVGSVGElement>('.restriction-graphic'),marks=graphic?.querySelector<SVGGElement>('.restriction__marks'),focus=graphic?.querySelector<SVGElement>('.restriction__focus');
    this.restriction=graphic&&marks&&focus?{graphic,marks,focus,pixelsPerBp:Number(graphic.dataset.trackWidth)/Number(graphic.dataset.windowLength),start:Number(graphic.dataset.windowStart),span:Number(graphic.dataset.windowLength),bp:Number(graphic.dataset.focusBp),length:Number(graphic.dataset.recordLength),circular:graphic.dataset.circular==='true'}:null;
  }
  frame(offsetBp: number): void {
    if(this.layer)this.layer.style.transform = `translateX(${-offsetBp * this.pixelsPerBp}px)`;
    if (this.ruler) this.ruler.dataset.visualOffsetBp = String(offsetBp);
    const lane=this.restriction;if(lane){
      const delta=lane.circular?offsetBp:Math.max(0,Math.min(lane.length-lane.span,lane.bp+offsetBp-Math.floor(lane.span/2)))-lane.start;
      lane.marks.style.transform=`translateX(${-delta*lane.pixelsPerBp}px)`;
      lane.focus.style.transform=`translateX(${(offsetBp-delta)*lane.pixelsPerBp}px)`;
      lane.graphic.dataset.visualOffsetBp=String(offsetBp);
    }
  }
  dispose(): void { this.frame(0); this.layer = null; this.ruler = null;this.restriction=null; }
}
