/** Data-bound HUD graphics. Geometry encodes existing model values only. */
import type { HudModel } from '../data/hud-model.ts';
import { el, svg } from '../ui/dom.ts';
import type { HudStrings } from './i18n.ts';
import { n, panelHead, svgBox, typeTone } from './render-kit.ts';

export const BASE_COLORS: Record<string, string> = { A: '#71cce0', T: '#426b9b', G: '#b5eef1', C: '#549caa' };
const baseColor = (base: string) => BASE_COLORS[base.toUpperCase()] ?? '#89749b';
const tip = (text: string) => svg('title', { text });
const line = (x1: number, y1: number, x2: number, y2: number, cls = 'viz__grid') =>
  svg('path', { class: cls, attrs: { d: `M${x1} ${y1}L${x2} ${y2}` } });
const label = (x: number, y: number, text: string, anchor = 'start') =>
  svg('text', { class: 'viz__label mono', attrs: { x, y, 'text-anchor': anchor }, text });

function restrictionGraphic(model: HudModel): SVGElement {
  const w = 340, h = 176, x0 = 122, x1 = 274;
  const span=Math.min(model.lengthBp,Math.max(128,model.detail.lengthBp*4)),half=Math.floor(span/2),focus=model.focusBase.position1-1,circular=model.topology==='circular';
  const start=circular?((focus-half)%model.lengthBp+model.lengthBp)%model.lengthBp:Math.max(0,Math.min(model.lengthBp-span,focus-half));
  const guard=model.detail.lengthBp,marks:SVGElement[]=[];
  const delta=(bp:number)=>circular?((bp-focus+model.lengthBp/2)%model.lengthBp+model.lengthBp)%model.lengthBp-model.lengthBp/2:bp-focus;
  const offset=(bp:number)=>{let d=circular?(bp-start+model.lengthBp)%model.lengthBp:bp-start;if(circular&&d>span+guard&&d>=model.lengthBp-guard)d-=model.lengthBp;return d;};
  const nodes: SVGElement[] = [];
  for (let i = 0; i <= 8; i++) nodes.push(line(x0 + i / 8 * (x1 - x0), 2, x0 + i / 8 * (x1 - x0), 157));
  model.enzymes.forEach((enzyme, i) => {
    const y = 14 + i * 25;
    const hits = model.restrictions.filter(hit => hit.enzymeId === enzyme.id);
    const nearest=hits.reduce<(typeof hits)[number]|null>((best,hit)=>best===null||Math.abs(delta(hit.recognitionStart))<Math.abs(delta(best.recognitionStart))?hit:best,null);
    const row = svg('g', { class: 'viz-enzyme', attrs: { 'data-enzyme': enzyme.id }, children: [
      tip(`${enzyme.name} · ${enzyme.recognition} · ${enzyme.siteCount} sites · cut offsets ${enzyme.topCutOffset}/${enzyme.bottomCutOffset}`),
      label(1, y + 3, enzyme.name), line(x0, y, x1, y, 'viz__rail'),
      ...Array.from(enzyme.recognition).map((base, j) => svg('rect', {
        attrs: { x: 65 + j * 6, y: y - 5, width: 4, height: 10, fill: baseColor(base), opacity: .8 },
      })),
      label(339, y + 3, nearest?`${delta(nearest.recognitionStart)>0?'+':''}${delta(nearest.recognitionStart)}`:'—', 'end'),
    ] });
    for(const hit of hits){
      const d=offset(hit.recognitionStart);if(d< -guard||d>span+guard)continue;
      marks.push(svg('g', { class: `viz-hit${hit.certainty === 'possible' ? ' viz-hit--possible' : ''}`, attrs: { 'data-position': hit.recognitionStart,'data-window-offset':d,'data-restriction-id':hit.id,'data-enzyme':enzyme.id }, children: [
        tip(`${enzyme.name} · recognition ${n(hit.recognitionStart + 1)} · cut boundaries ${hit.topCutBoundary}/${hit.bottomCutBoundary} · ${hit.certainty}${hit.outOfBounds ? ' · out of bounds' : ''}`),
        line(d/span*(x1-x0), y - 7, d/span*(x1-x0), y + 7, 'viz__hit'),
      ] }));
    }
    row.setAttribute('data-nearest-distance',nearest?String(delta(nearest.recognitionStart)):'');
    row.setAttribute('data-nearest-position',nearest?String(nearest.recognitionStart):'');
    nodes.push(row);
  });
  nodes.push(svg('svg',{class:'restriction__viewport',attrs:{x:x0,y:0,width:x1-x0,height:158,viewBox:`0 0 ${x1-x0} 158`,overflow:'hidden',preserveAspectRatio:'none'},children:[svg('g',{class:'restriction__marks',children:marks})]}));
  nodes.push(label(x0,173,n(start+1)),label(x1,173,n((start+span-1)%model.lengthBp+1),'end'),label(339,173,'Δ bp','end'));
  const focusOffset=circular?(focus-start+model.lengthBp)%model.lengthBp:focus-start;
  nodes.push(line(x0+focusOffset/span*(x1-x0),1,x0+focusOffset/span*(x1-x0),157,'viz__focus restriction__focus'));
  const graphic=svgBox(w,h,'viz-svg restriction-graphic',nodes);
  for(const [key,value]of Object.entries({windowStart:start,windowLength:span,focusBp:focus,trackWidth:x1-x0,recordLength:model.lengthBp,circular:String(circular)}))graphic.dataset[key]=String(value);
  return graphic;
}

function sequenceGraphic(model: HudModel, t: HudStrings): SVGElement {
  const sequence = Array.from(model.detail.sequence);
  const cols = Math.ceil(sequence.length / 2), step = 318 / Math.max(cols, 1);
  const nodes: SVGElement[] = [];
  sequence.forEach((base, i) => {
    const pair = model.detail.complement[i] ?? 'N';
    const row = Math.floor(i / cols), x = 18 + i % cols * step, y = 22 + row * 48;
    const position = (model.detail.start + i) % model.lengthBp + 1;
    const focus = position === model.focusBase.position1;
    nodes.push(svg('g', { class: 'viz-base-pair', attrs: { 'data-position': position, 'data-base': base, 'data-complement': pair }, children: [
      tip(`${n(position)} · 5′ ${base} / 3′ ${pair}`),
      svg('rect', { attrs: { x, y, width: Math.max(1, step - 2), height: 12, fill: baseColor(base), opacity: focus ? 1 : .8 } }),
      line(x + step / 2 - 1, y + 15, x + step / 2 - 1, y + 21, model.strandedness !== 'double' ? 'viz__computed-link' : focus ? 'viz__hit' : 'viz__rail'),
      svg('rect', { class: model.strandedness !== 'double' ? 'viz-computed-base' : '', attrs: { x, y: y + 24, width: Math.max(1, step - 2), height: 8, fill: baseColor(pair), opacity: .55 } }),
      ...(focus ? [svg('rect', { class: 'viz__selection', attrs: { x: x - 1, y: y - 3, width: step, height: 38 } })] : []),
    ] }));
  });
  nodes.push(label(1, 32, '5′'), label(1, 54, '3′'));
  nodes.push(label(18, 13, `${n(model.detail.start + 1)} →`), label(337, 13, `${n(model.detail.lengthBp)} bp`, 'end'));
  return svgBox(340, 108, 'viz-svg sequence-graphic', nodes);
}

function compositionGraphic(model: HudModel): SVGElement {
  const keys = ['a', 't', 'g', 'c', 'ambiguous'] as const;
  const nodes: SVGElement[] = [];
  [model.composition.counts, model.context.counts].forEach((counts, row) => {
    let x = 24;
    const y = 5 + row * 22;
    nodes.push(label(1, y + 9, row ? 'C' : 'G'));
    for (const key of keys) {
      const width = counts.lengthBp ? counts[key] / counts.lengthBp * 312 : 0;
      nodes.push(svg('rect', { class: 'viz-composition', attrs: { x, y, width, height: 13, fill: baseColor(key === 'ambiguous' ? 'N' : key), opacity: row ? .55 : .9 }, children: [tip(`${row ? 'CONTEXT' : 'GLOBAL'} · ${key.toUpperCase()} · ${counts[key]} / ${counts.lengthBp}`)] }));
      x += width;
    }
  });
  ['A', 'T', 'G', 'C', 'N'].forEach((base, i) => {
    nodes.push(svg('rect', { attrs: { x: 25 + i * 63, y: 52, width: 10, height: 6, fill: baseColor(base) } }), label(40 + i * 63, 59, base));
  });
  return svgBox(340, 66, 'viz-svg composition-graphic', nodes);
}

function codonGraphic(model: HudModel, t: HudStrings): SVGElement {
  const cds = model.cds;
  if (!cds || !cds.topCodons.length) return emptyGraphic(t.notProvided, 128);
  const max = Math.max(...cds.topCodons.map(c => c.count), 1);
  const nodes: SVGElement[] = [];
  for (let i = 0; i <= 4; i++) nodes.push(line(0, 10 + i * 24, 334, 10 + i * 24));
  const cell = 334 / cds.topCodons.length;
  cds.topCodons.forEach((codon, i) => {
    const height = codon.count / max * 76, x = i * cell + cell * .25, width = cell * .5;
    nodes.push(svg('g', { class: 'viz-codon', attrs: { 'data-codon': codon.codon, 'data-count': codon.count }, children: [
      tip(`${codon.codon} → ${codon.aminoAcid} · ${codon.count} / ${cds.codonCount} codons`),
      svg('rect', { class: 'viz__bar-shadow', attrs: { x, y: 26, width, height: 76 } }),
      svg('rect', { class: 'viz__bar', attrs: { x, y: 102 - height, width, height } }),
      line(x, 102 - height, x + width, 102 - height, 'viz__hit'),
      label(i * cell + cell / 2, 121, codon.codon, 'middle'),
      label(i * cell + cell / 2, 18, String(codon.count), 'middle'),
    ] }));
  });
  return svgBox(340, 130, 'viz-svg codon-graphic', nodes);
}

function proteinGraphic(model: HudModel, t: HudStrings): SVGElement {
  const protein = model.cds?.proteinPreview ?? '';
  if (!protein) return emptyGraphic(t.notProvided, 63);
  // Residue categories are visual grouping, not a prediction of protein folding.
  const color = (aa: string) => 'KRH'.includes(aa) ? '#9ce2ed' : 'DE'.includes(aa) ? '#8b7cad' : 'STNQ'.includes(aa) ? '#5a9da6' : 'GPC'.includes(aa) ? '#c0d6c5' : 'AVILMFWY'.includes(aa) ? '#426d97' : '#666475';
  return svgBox(340, 63, 'viz-svg protein-graphic', Array.from(protein).map((aa, i) => {
    const x = 2 + i % 24 * 14, y = 3 + Math.floor(i / 24) * 29;
    return svg('g', { class: 'viz-residue', children: [
      tip(`Protein preview · residue ${i + 1} · ${aa}${model.cds?.matchesImported === false ? ' · imported/computed mismatch' : ''}`),
      svg('rect', { attrs: { x, y, width: 11, height: 22, fill: color(aa), opacity: .75 } }),
    ] });
  }));
}

function resistanceGraphic(model: HudModel, t: HudStrings): SVGElement {
  const ids = [...new Set(model.resistance.map(link => link.featureId))];
  const features = ids.map(id => model.features.find(feature => feature.id === id)).filter(feature => !!feature);
  if (!features.length) return emptyGraphic(t.notProvided, 75);
  const nodes: SVGElement[] = [];
  const step = Math.min(28, 75 / features.length);
  features.forEach((feature, i) => {
    const y = 12 + i * step;
    nodes.push(label(0, y, feature.label.length > 10 ? feature.label.slice(0, 9) + '…' : feature.label));
    nodes.push(line(91, y - 4, 334, y - 4, 'viz__rail'));
    for (const part of feature.parts) nodes.push(svg('rect', { class: 'viz-resistance', attrs: { x: 91 + part.start / model.lengthBp * 243, y: y - 9, width: Math.max(1, (part.end - part.start) / model.lengthBp * 243), height: 10 }, children: [
      tip(`${feature.label} · ${n(part.start + 1)}–${n(part.end)} · ${model.resistance.filter(link => link.featureId === feature.id).map(link => link.text).join('; ')} · ${t.resistanceNote}`),
    ] }));
  });
  return svgBox(340, 82, 'viz-svg resistance-graphic', nodes);
}

function emptyGraphic(text: string, height: number): SVGElement {
  return svgBox(340, height, 'viz-svg viz-empty', [
    ...Array.from({ length: 10 }, (_, i) => line(i * 36, 6, i * 36, height - 19)),
    line(1, height / 2, 338, height / 2, 'viz__rail'),
    label(170, height - 4, text, 'middle'),
  ]);
}

function card(title: string, scope: string, graphic: SVGElement, extra: HTMLElement[] = []): HTMLDivElement {
  return el('div', { class: 'viz-card' }, [panelHead(title, scope), ...extra, graphic]);
}

export function detailVisuals(model: HudModel, t: HudStrings, showDetails: () => void): HTMLDivElement {
  const cds = model.cds;
  const button = el('button', { class: 'viz-details mono', text: t.details, attrs: { type: 'button' } });
  button.addEventListener('click', showDetails);
  return el('div', { class: 'detail-visuals' }, [
    el('div', { class: 'viz-column viz-column--a' }, [
      card(t.enzymes, t.scopeContext, restrictionGraphic(model)),
      el('div', { class: 'viz-card' }, [panelHead(t.sequenceDetail, model.strandedness === 'double' ? t.scopeDetail : `${t.scopeDetail} · ${t.computedComplement}`), el('div', { class: 'helix-host helix-host--small', data: { helixView: 'small' } })]),
      card(t.composition, `${t.scopeGlobal} + ${t.scopeContext}`, compositionGraphic(model)),
    ]),
    el('div', { class: 'viz-column viz-column--b' }, [
      card(t.cdsPanel, cds ? `${cds.codonCount}` : t.scopeDetail, codonGraphic(model, t), [
        el('div', { class: 'viz__metadata mono', text: cds ? `${cds.gene} · ${cds.strand} · ${n(cds.start1)}–${n(cds.end1)} · ${t.table} ${cds.tableId}` : t.notProvided, title: cds?.product ?? t.notProvided }),
      ]),
      card(t.protein, t.residuePreview, proteinGraphic(model, t), [
        el('div', { class: 'viz__metadata', text: cds?.product ?? t.notProvided, title: cds ? `${t.importedMatch}: ${cds.matchesImported === null ? '—' : cds.matchesImported ? 'YES' : 'NO'} · ${cds.diagnosticCodes.join(', ')}${cds.reasonCode ? ' · ' + cds.reasonCode : ''}` : t.notProvided }),
      ]),
      card(t.resistance, t.importedOnly, resistanceGraphic(model, t)),
      el('div', { class: 'viz__footer' }, [el('span', { class: 'viz__caution', text: t.theoretical, title: `${t.theoretical} · ${t.resistanceNote}` }), button]),
    ]),
  ]);
}

/** Compact type histogram; lengths encode feature counts, not sequence coverage. */
export function annotationHistogram(model: HudModel, maxRows = 7): SVGElement {
  const all = Object.entries(model.annotation.countsByType ?? {}).filter(([type]) => type !== 'source').sort((a,b) => b[1] - a[1]);
  const counts = all.length <= maxRows ? all : [...all.slice(0, maxRows - 1), ['OTHER TYPES', all.slice(maxRows - 1).reduce((sum, [, count]) => sum + count, 0)] as [string, number]];
  const max = Math.max(1, ...counts.map(([, count]) => count));
  return svgBox(322, counts.length * 17 + 4, 'annotation-graphic', counts.flatMap(([type, count], i) => [
    label(1, 13 + i * 17, type),
    svg('rect', { class: `viz-annotation ${typeTone(type)}`, attrs: { x: 123, y: 5 + i * 17, width: count / max * 167, height: 6 }, children: [tip(type === 'OTHER TYPES' ? all.slice(maxRows - 1).map(([key, value]) => `${key}: ${value}`).join(' · ') : `${type} · ${count} features`)] }),
    label(320, 13 + i * 17, n(count), 'end'),
  ]));
}
