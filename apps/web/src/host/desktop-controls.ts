export interface DesktopControlRegion {control:'dashboard'|'locale-toggle';x:number;y:number;width:number;height:number}

/** Read two button rectangles only after a real layout/locale/font change. */
export class DesktopControlsReporter {
  private root:HTMLElement|null=null;
  private key='';
  constructor(private readonly send:(regions:DesktopControlRegion[])=>void){}
  update(root:HTMLElement,key:string,width:number,height:number):void{
    if(this.root===root&&this.key===key)return;
    this.root=root;this.key=key;
    const regions:DesktopControlRegion[]=[];
    for(const [selector,control]of [['console-open','dashboard'],['locale-toggle','locale-toggle']] as const){
      const button=root.querySelector<HTMLElement>(`[data-control="${selector}"]`);if(!button)continue;
      const rect=button.getBoundingClientRect();
      if(width>0&&height>0&&rect.width>0&&rect.height>0)regions.push({control,x:rect.left/width,y:rect.top/height,width:rect.width/width,height:rect.height/height});
    }
    this.send(regions);
  }
}
