import { showPageDialog } from '../ui/page-dialog.ts';
/** Keep fixed panel bounds and font floors; expose omitted rows in a local dialog. */
const originals = new WeakMap<HTMLElement, HTMLElement>();
const chartFit = new WeakMap<SVGGraphicsElement, { key: string; fontSize: string; transform: string }>();
const ellipsisStyle = new WeakMap<HTMLElement, { key: string; ellipsis: boolean }>();
// Playback replaces panel nodes, so a WeakMap keyed by the old element cannot
// retain its fit. Exact markup + layout/font inputs keep this bounded plan safe.
const capacityPlans = new Map<string, number>();
function retained(node:Element,preserved?:ReadonlySet<Element>):boolean{const region=node.closest('[data-region]');return !!region&&!!preserved?.has(region);}
export function resetPanelCapacity(root:HTMLElement,preserved?:ReadonlySet<Element>):void{
  for(const panel of root.querySelectorAll<HTMLElement>('.record,.detail__col--a,.detail__col--b,.lower-left'))if(!retained(panel,preserved))originals.delete(panel);
}

function fitRows(nodes: HTMLElement[], overflowing: () => boolean, updateLabel: (count: number) => void, cached?: number): number {
  const anchors = nodes.map(node => { const anchor=document.createComment('row');node.before(anchor);return anchor; });
  const remove = (count: number) => {
    updateLabel(count);
    nodes.forEach((node,i)=>{
      if(i<count)node.remove();
      else if(node.previousSibling!==anchors[i])anchors[i]!.after(node);
    });
  };
  try {
    if(cached!==undefined&&cached<=nodes.length){remove(cached);if(!overflowing())return cached;}
    // Every query flushes layout. Search batches of omissions instead of
    // removing one row and measuring again for every omitted item.
    let low=0,high=nodes.length;remove(high);
    if(overflowing())return high;
    while(high-low>1){const middle=Math.floor((low+high)/2);remove(middle);if(overflowing())low=middle;else high=middle;}
    remove(high);return high;
  } finally {for(const anchor of anchors)anchor.remove();}
}
/** Flexible chart bodies have different aspect ratios. Match their painted
 * glyphs to the top caption in screen pixels, rather than scaling text with
 * the chart's stretched viewBox. Geometry keeps its data-driven transform. */
function fitChartCaptions(root: HTMLElement, preserved?:ReadonlySet<Element>): void {
  const labels=Array.from(root.querySelectorAll<SVGGraphicsElement>('.detail-visuals svg text, .paired-ladder text, .annotation-graphic text')).filter(text=>!retained(text,preserved));
  if(!labels.length)return;
  const caption = root.querySelector<HTMLElement>('.top-metrics__caption');
  if (!caption) return;
  const target = parseFloat(getComputedStyle(caption).fontSize);
  if (!Number.isFinite(target)) return;
  const frameKey=`${target}:${root.style.cssText}:${innerWidth}:${innerHeight}:${document.fonts?.status}`;
  for (const text of labels) {
    const chart=text.closest('svg')!;
    const key=`${frameKey}:${chart.getAttribute('viewBox')}:${text.textContent}:${text.getAttribute('x')}:${text.getAttribute('y')}:${text.getAttribute('text-anchor')}`;
    const cached=chartFit.get(text);
    if(cached?.key===key){text.style.fontSize=cached.fontSize;text.setAttribute('transform',cached.transform);continue;}
    text.removeAttribute('transform');
    const matrix = text.getScreenCTM?.();
    if (!matrix) continue;
    const sx = Math.hypot(matrix.a, matrix.b), sy = Math.hypot(matrix.c, matrix.d);
    if (!sx || !sy) continue;
    text.style.fontSize = `${target / sy}px`;
    const x = Number(text.getAttribute('x') ?? 0), y = Number(text.getAttribute('y') ?? 0);
    const transform = `translate(${x} ${y}) scale(${sy / sx} 1) translate(${-x} ${-y})`;
    text.setAttribute('transform', transform);
    // Keep the now fixed-size glyphs inside the flexible chart at every uiScale.
    const bounds = text.closest('svg')!.getBoundingClientRect(), box = text.getBoundingClientRect();
    const dx = box.left < bounds.left + 1 ? bounds.left + 1 - box.left : box.right > bounds.right - 1 ? bounds.right - 1 - box.right : 0;
    const dy = box.top < bounds.top + 1 ? bounds.top + 1 - box.top : box.bottom > bounds.bottom - 1 ? bounds.bottom - 1 - box.bottom : 0;
    if (dx || dy) text.setAttribute('transform', `translate(${dx / sx} ${dy / sy}) ${transform}`);
    chartFit.set(text,{key,fontSize:text.style.fontSize,transform:text.getAttribute('transform')??''});
  }
}
function fitTrackTicks(root:HTMLElement,preserved?:ReadonlySet<Element>):void {
  for(const chart of root.querySelectorAll<SVGSVGElement>('.tracks')) {
    if(retained(chart,preserved))continue;
    const ticks=Array.from(chart.querySelectorAll<SVGTextElement>('.tracks__tick'));
    let right=-Infinity;
    const last=ticks.at(-1)?.getBoundingClientRect();
    for(const [i,tick] of ticks.entries()) {
      tick.style.visibility='';
      const box=tick.getBoundingClientRect();
      const fits=box.left>=right+6 && (i===ticks.length-1||!last||box.right+6<last.left);
      if(!fits&&i!==0&&i!==ticks.length-1)tick.style.visibility='hidden';
      else right=box.right;
    }
  }
}
export function fitPanelCapacity(root: HTMLElement, locale: string, preserved?:ReadonlySet<Element>): void {
  const metrics = root.querySelector<HTMLElement>('.top-metrics');
  if (metrics && !retained(metrics,preserved) && metrics.scrollHeight > metrics.clientHeight + 1) {
    // At large text scale the redundant mini bars yield to the exact numbers;
    // both composition bands remain visible in the lower-right graphics.
    for (const bars of metrics.querySelectorAll<HTMLElement>('.metric__bars')) bars.hidden = true;
  }
  const groups: Array<[string,string]> = [
    ['.record', '.enzyme, .type-list__item, .record__meta .kv, .feature__product'],
    ['.detail__col--a', '.cut-table__row, .seq-detail__line'],
    ['.detail__col--b', '.resistance__item, .codon, .cds__protein, .cds__row'],
    ['.lower-left', '.ladder__row'],
  ];
  for (const [selector, candidates] of groups) {
    const panel = root.querySelector<HTMLElement>(selector);
    if (!panel || retained(panel,preserved) || panel.clientHeight === 0) continue;
    if (!originals.has(panel)) originals.set(panel, panel.cloneNode(true) as HTMLElement);
    const original=originals.get(panel)!;
    const full = original.cloneNode(true) as HTMLElement;
    const button = document.createElement('button');
    button.className = 'capacity-more';
    let removed = Number(panel.dataset.omittedItems ?? 0);
    const label = (count=removed) => locale === 'zh' ? `详情 · 另 ${count} 项` : `Details · ${count} more`;
    const overflowing = () => panel.scrollHeight > panel.clientHeight + 1;
    if (!overflowing()) continue;
    const key=removed===0?`${locale}:${root.style.cssText}:${panel.className}:${panel.style.cssText}:${panel.clientWidth}:${panel.clientHeight}:${innerWidth}:${innerHeight}:${document.fonts?.status}:${getComputedStyle(panel).font}:${original.innerHTML}`:null;
    panel.querySelector('.capacity-more')?.remove();
    button.textContent = label();
    panel.append(button);
    // Stable DOM order, removing the least urgent rows from each repeated group.
    const nodes = Array.from(new Set(candidates.split(',').flatMap(s => Array.from(panel.querySelectorAll<HTMLElement>(s.trim())).reverse())));
    const omitted=fitRows(nodes,overflowing,count=>{button.textContent=label(removed+count);},key===null?undefined:capacityPlans.get(key));
    removed+=omitted;
    if(key!==null){capacityPlans.set(key,omitted);if(capacityPlans.size>64)capacityPlans.delete(capacityPlans.keys().next().value!);}
    if (removed === 0) { button.remove(); continue; }
    button.textContent = label(); button.title = full.textContent ?? '';
    panel.dataset.omittedItems = String(removed);
    button.addEventListener('click', () => {
      const dialog = document.createElement('div');
      dialog.className = 'capacity-dialog'; dialog.lang = locale === 'zh' ? 'zh-CN' : 'en';
      const close = document.createElement('button'); close.textContent = locale === 'zh' ? '关闭' : 'Close';
      full.removeAttribute('style'); full.className = 'capacity-dialog__content';
      dialog.append(close, full);
      const dismiss = showPageDialog(dialog, document.body);
      close.addEventListener('click', dismiss);
    });
  }
  for (const node of root.querySelectorAll<HTMLElement>('*')) {
    if(node.children.length || !node.textContent?.trim())continue;
    if(retained(node,preserved))continue;
    const key=`${node.getAttribute('class')}:${innerWidth}:${innerHeight}`;
    let cached=ellipsisStyle.get(node);
    if(cached?.key!==key){cached={key,ellipsis:getComputedStyle(node).textOverflow==='ellipsis'};ellipsisStyle.set(node,cached);}
    if(cached.ellipsis)node.title ||= node.textContent;
  }
  fitChartCaptions(root,preserved);
  fitTrackTicks(root,preserved);
}
