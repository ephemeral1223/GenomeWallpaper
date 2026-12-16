/** One palette transform for CSS, SVG, WebGL and the Canvas2D fallback. */
export const DEFAULT_PRIMARY = '#70d0f0';
type Hsl = { h:number; s:number; l:number };
function rgb(hex:string): number[] { return [0,2,4].map(i=>parseInt(hex.slice(i,i+2),16)/255); }
function hsl(hex:string): Hsl {
  const [r,g,b]=rgb(hex) as [number,number,number],max=Math.max(r,g,b),min=Math.min(r,g,b),d=max-min,l=(max+min)/2;
  const h=d===0?0:max===r?((g-b)/d+6)%6:max===g?(b-r)/d+2:(r-g)/d+4;
  return {h:h/6,s:d===0?0:d/(1-Math.abs(2*l-1)),l};
}
function hex({h,s,l}:Hsl):string {
  const c=(1-Math.abs(2*l-1))*s,x=c*(1-Math.abs((h*6)%2-1)),m=l-c/2;
  const parts=h<1/6?[c,x,0]:h<2/6?[x,c,0]:h<3/6?[0,c,x]:h<4/6?[0,x,c]:h<5/6?[x,0,c]:[c,0,x];
  return '#'+parts.map(n=>Math.round((n+m)*255).toString(16).padStart(2,'0')).join('');
}
const base=hsl(DEFAULT_PRIMARY.slice(1));
/** Retain tonal hierarchy and neutral scientific uncertainty indicators. */
export function themeColor(source:string,primary=DEFAULT_PRIMARY):string {
  if(primary.toLowerCase()===DEFAULT_PRIMARY)return source;
  const value=source.replace('#','');
  if(!/^[0-9a-f]{6}$/i.test(value))return source;
  const original=hsl(value),target=hsl(primary.slice(1));
  if(original.s<.18)return source;
  const lightness=Math.max(.58,Math.min(.78,target.l));
  const l=original.l<=base.l?original.l*lightness/base.l:lightness+(original.l-base.l)*(1-lightness)/(1-base.l);
  return hex({h:(original.h+target.h-base.h+1)%1,s:Math.min(1,original.s*target.s/base.s),l});
}

const sources=new Map<string,{color:string;alpha:string}>();
const prepared=new WeakSet<CSSStyleSheet>();
let current=DEFAULT_PRIMARY;
const literals=/#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})\b|rgba?\(\s*[\d.]+\s*[, ]\s*[\d.]+\s*[, ]\s*[\d.]+(?:\s*[,/]\s*[\d.]+)?\s*\)/gi;
function parseLiteral(value:string): {color:string;alpha:string} {
  if(value.startsWith('#')) {
    let digits=value.slice(1).toLowerCase();
    if(digits.length<5)digits=[...digits].map(c=>c+c).join('');
    return {color:'#'+digits.slice(0,6),alpha:digits.slice(6)||'ff'};
  }
  const numbers=value.match(/[\d.]+/g)!.map(Number);
  return {color:'#'+numbers.slice(0,3).map(n=>Math.round(n).toString(16).padStart(2,'0')).join(''),alpha:Math.round((numbers[3]??1)*255).toString(16).padStart(2,'0')};
}
function write(key:string,source:{color:string;alpha:string}):void {
  document.documentElement.style.setProperty(key,themeColor(source.color,current)+source.alpha);
}
/** Register palette literals without touching dimensions, paths, or imported text. */
export function themedCss(value:string):string {
  return value.replace(literals,literal=>{
    const source=parseLiteral(literal),key='--theme-'+source.color.slice(1)+source.alpha;
    if(!sources.has(key)){sources.set(key,source);if(typeof document!=='undefined')write(key,source);}
    return `var(${key})`;
  });
}
function prepareRules(rules:CSSRuleList):void {
  for(const rule of rules) {
    if('style' in rule) {
      const style=(rule as CSSStyleRule).style;
      for(const name of Array.from(style)) {
        const value=style.getPropertyValue(name),next=themedCss(value);
        if(value!==next)style.setProperty(name,next,style.getPropertyPriority(name));
      }
    }
    if('cssRules' in rule)prepareRules((rule as CSSGroupingRule).cssRules);
  }
}
export function applyColorTheme(primary:string):void {
  current=primary.toLowerCase();
  for(const sheet of Array.from(document.styleSheets)) {
    if(prepared.has(sheet))continue;
    prepareRules(sheet.cssRules);prepared.add(sheet);
  }
  for(const [key,source]of sources)write(key,source);
}
