/**
 * Lower half of the HUD: synchronised sequence ladders, global ring / local
 * tracks, narrow statistics and the detail column (task 05).
 */
import type { Feature } from '../../../../packages/core/src/index.ts';
import type { BinPoint, HudModel } from '../data/hud-model.ts';
import type { Layout } from '../layout/layout.ts';
import { showPageDialog } from '../ui/page-dialog.ts';
import { el, svg } from '../ui/dom.ts';
import type { HudStrings } from './i18n.ts';
import { n, panelHead, regionBox, svgBox, typeTone } from './render-kit.ts';
import { laneCount, pct, ringPoint, rulerTicks, seriesPath, seriesRange, trackRows } from './view-model.ts';
import { BASE_COLORS, detailVisuals } from './render-detail-graphics.ts';
import { renderGlobalOverviewLinear } from './render-controls.ts';
import { featureVisible, type HudUiState } from './ui-state.ts';
import { featureOverview } from './feature-lod.ts';

const LADDER_ROWS = 26;

export function renderLowerLeft(layout: Layout, model: HudModel, t: HudStrings): HTMLDivElement {
  const zh = t.scopeDetail === '细节';
  return regionBox(layout, 'LOWER_LEFT', 'panel lower-left', [
    panelHead(t.syncViews, t.scopeDetail, `${model.detail.lengthBp} bp`),
    el('div', { class: 'helix-secondary' }, ['front', 'side'].map(id => el('div', { class: 'helix-secondary__column' }, [
      el('div', { class: 'helix-secondary__title mono', text: id === 'front' ? (zh ? '正视 · 固定 0°' : 'FRONT · FIXED 0°') : (zh ? '侧视 · 固定 90°' : 'SIDE · FIXED 90°'), attrs: { title: zh ? '同一序列窗口的固定观察方向；随游览更新坐标，不随主链旋转' : 'Fixed directions on the same sequence window; coordinates follow travel, independently of main-view rotation' } }),
      el('div', { class: 'helix-host helix-host--vertical', data: { helixView: id } }),
    ]))),
    el('div', { class: 'note mono', text: zh ? '同一窗口 · 参考链 5′→3′ / 补链 3′→5′' : 'SAME WINDOW · REF 5′→3′ / COMP 3′→5′' }),
    model.strandedness !== 'double' ? el('div', { class: 'note', text: `${t.computedComplement}${model.strandedness === 'unknown' ? (zh ? ' · 文件未标注链型' : ' · STRANDEDNESS NOT DECLARED') : ''}`, attrs: { title: zh ? '链型来自文件声明；仅写DNA并不声明单链或双链。另一侧按碱基互补规则计算。' : 'Strandedness follows the file declaration. DNA alone does not declare single or double strands; the other side is a computed complement.' } }) : null,
    svgBox(322, 62, `paired-ladder${model.strandedness !== 'double' ? ' paired-ladder--computed' : ''}`, [
      svg('text', { attrs: { x:0,y:9 }, text: zh ? '参考链 5′→3′' : 'REFERENCE 5′→3′' }),
      svg('text', { attrs: { x:0,y:38 }, text: model.strandedness !== 'double' ? t.computedComplement + ' 3′→5′' : (zh ? '补链 3′→5′' : 'COMPLEMENT 3′→5′') }),
      ...Array.from(model.detail.sequence).map((base,i) => svg('g', { class: 'viz-base-pair', attrs: { 'data-base': base, 'data-complement': model.detail.complement[i]!, 'data-position': (model.detail.start+i)%model.lengthBp+1 }, children: [
        svg('rect', { attrs: { x: i*322/model.detail.lengthBp, y: 14, width: Math.max(1,322/model.detail.lengthBp-1), height: 10, fill: BASE_COLORS[base]??'#89749b' }, children: [svg('title',{text:`${(model.detail.start+i)%model.lengthBp+1} ${base}`})] }),
        svg('rect', { class: 'paired-ladder__complement', attrs: { x:i*322/model.detail.lengthBp,y:44,width:Math.max(1,322/model.detail.lengthBp-1),height:8,fill:BASE_COLORS[model.detail.complement[i]!]??'#89749b' } }),
      ] })),
    ]),
  ]);
}

function arcPath(cx: number, cy: number, radius: number, startBp: number, endBp: number, lengthBp: number, span: number): string {
  const from = ringPoint(startBp, lengthBp);
  const to = ringPoint(startBp + span, lengthBp);
  const large = span > lengthBp / 2 ? 1 : 0;
  const x0 = cx + from.x * radius;
  const y0 = cy + from.y * radius;
  const x1 = cx + to.x * radius;
  const y1 = cy + to.y * radius;
  if (span >= lengthBp) {
    const mid = ringPoint(startBp + lengthBp / 2, lengthBp);
    return `M${x0} ${y0}A${radius} ${radius} 0 0 1 ${cx + mid.x * radius} ${cy + mid.y * radius}A${radius} ${radius} 0 0 1 ${x0} ${y0}`;
  }
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${radius.toFixed(2)} ${radius.toFixed(2)} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

function ringPanel(model: HudModel, t: HudStrings, width: number, height: number, ui?: HudUiState): SVGElement {
  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.min(width, height) / 2 - 24;
  const inner = radius - 7;
  const focus = ringPoint(model.focusBase.position1 - 1, model.lengthBp);
  const annotated = model.features.filter((feature) => feature.type !== 'source' && featureVisible(feature, ui ?? { showGenes: true }));
  const overview = featureOverview(annotated, model.lengthBp, ui?.selectedFeatureId);

  const ring = svgBox(width, height, 'ring', [
    svg('circle', { class: 'ring__track', attrs: { cx, cy, r: radius, fill: 'none' } }),
    svg('circle', { class: 'ring__track-inner', attrs: { cx, cy, r: inner, fill: 'none' } }),
    ...model.globalBins.filter(bin => bin.gcFraction !== null).map(bin => {
      const point = ringPoint(bin.centre, model.lengthBp);
      const r0 = radius - 42, r1 = r0 + bin.gcFraction! * 22;
      return svg('path', { class: 'ring__gc', attrs: { d: `M${cx + point.x * r0} ${cy + point.y * r0}L${cx + point.x * r1} ${cy + point.y * r1}` }, children: [svg('title', { text: `${n(bin.start + 1)}–${n(bin.end)} · GC ${(bin.gcFraction! * 100).toFixed(1)}%` })] });
    }),
    ...overview.bins.map(bin => svg('path', { class: 'ring__feature', attrs: { 'data-feature-count': bin.count, d: arcPath(cx, cy, radius - 15, bin.start, bin.end, model.lengthBp, bin.end - bin.start), 'stroke-width': Math.min(9, 2 + Math.log2(bin.count + 1)) }, children: [svg('title', { text: `${bin.count} feature starts · ${n(Math.floor(bin.start) + 1)}–${n(Math.ceil(bin.end))}` })] })),
    ...overview.features.flatMap((feature: Feature) =>
      feature.parts.map((part) => {
        const span = Math.max(1, part.end - part.start);
        const selected = ui?.selectedFeatureId === feature.id;
        return svg('path', {
          class: `ring__feature ${typeTone(feature.type)}${selected ? ' ring__feature--selected' : ''}`,
          attrs: {
            'data-feature-id': feature.id,
            d: arcPath(cx, cy, radius - (feature.type === 'gene' ? 3 : feature.type === 'CDS' ? 12 : 21), part.start, part.end, model.lengthBp, Math.min(span, model.lengthBp)) },
          children: [svg('title', { text: `${feature.label} · ${feature.type} · ${n(part.start + 1)}–${n(part.end)}` })],
        });
      }),
    ),
    ...model.restrictions.map((hit) => {
      const point = ringPoint(hit.recognitionStart, model.lengthBp);
      return svg('path', {
        class: `ring__cut${hit.certainty === 'possible' ? ' ring__cut--possible' : ''}${ui?.selectedRestrictionId === hit.id ? ' ring__cut--selected' : ''}`,
        attrs: {
          'data-restriction-id': hit.id,
          d: `M${(cx + point.x * (radius - 10)).toFixed(2)} ${(cy + point.y * (radius - 10)).toFixed(2)}L${(cx + point.x * (radius + 6)).toFixed(2)} ${(cy + point.y * (radius + 6)).toFixed(2)}`,
        },
      });
    }),
    svg('path', {
      class: 'ring__focus',
      attrs: { d: `M${cx} ${cy}L${(cx + focus.x * (radius + 10)).toFixed(2)} ${(cy + focus.y * (radius + 10)).toFixed(2)}` },
    }),
    svg('circle', { class: 'ring__focus-dot', attrs: { cx: cx + focus.x * radius, cy: cy + focus.y * radius, r: 2.5 } }),
    svg('text', { class: 'ring__title', attrs: { x: cx, y: cy - 8, 'text-anchor': 'middle' }, text: model.recordName }),
    svg('text', { class: 'ring__sub mono', attrs: { x: cx, y: cy + 8, 'text-anchor': 'middle' }, text: `${n(model.lengthBp)} bp` }),
    svg('text', { class: 'ring__sub mono', attrs: { x: cx, y: cy + 20, 'text-anchor': 'middle' }, text: model.topology.toUpperCase() }),
    svg('text', { class: 'ring__label mono', attrs: { x: cx, y: cy - radius - 2, 'text-anchor': 'middle' }, text: '1' }),
  ]);
  ring.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  ring.setAttribute('data-feature-total', String(overview.total));
  ring.setAttribute('data-feature-without-location', String(overview.withoutLocation));
  ring.setAttribute('data-bp-map', 'ring');
  ring.setAttribute('data-record-length', String(model.lengthBp));
  ring.setAttribute('data-window-start', '0');
  ring.setAttribute('data-window-length', String(model.lengthBp));
  return ring;
}

function trackPanel(model: HudModel, t: HudStrings, width: number, height: number, ui?: HudUiState): SVGElement {
  const allRows = trackRows(model.contextFeatures, model.context.start, model.context.lengthBp, model.topology === 'circular' ? model.lengthBp : undefined);
  const dense = laneCount(allRows) > 12;
  const occupancy = Array.from({ length: 48 }, (_, bin) => {
    const start = bin / 48, end = (bin + 1) / 48;
    return new Set(allRows.filter(row => row.left < end && row.left + row.width > start).map(row => row.id)).size;
  });
  const rows = dense ? allRows.filter(row => row.id === ui?.selectedFeatureId).map(row => ({ ...row, lane: 0 })) : allRows;
  const lanes = Math.max(1, laneCount(rows));
  const laneHeight = Math.max(7, Math.min(13, Math.floor((height - 18) / lanes)));
  const ticks = rulerTicks(model.context.start, model.context.lengthBp, 256, model.lengthBp);
  const tracks = svgBox(width, height, 'tracks', [
    svg('path', { class: 'tracks__axis', attrs: { d: `M0 ${height - 12}H${width}` } }),
    ...(dense ? occupancy.map((count, bin) => svg('rect', { class: 'track misc', attrs: { x: bin / 48 * width, y: height - 16 - Math.min(height - 25, 3 + Math.log2(count + 1) * 4), width: width / 48, height: Math.min(height - 25, 3 + Math.log2(count + 1) * 4), 'data-overlap-count': count }, children: [svg('title', { text: `${count} overlapping features in displayed page · ${model.contextFeatures.length}/${model.contextFeatureTotal ?? model.contextFeatures.length}` })] })) : []),
    ...ticks.map((tick) =>
      svg('text', {
        class: 'tracks__tick mono',
        attrs: { x: (tick.x * width).toFixed(2), y: height - 6, 'text-anchor': tick.x > 0.85 ? 'end' : tick.x < 0.15 ? 'start' : 'middle' },
        text: n(tick.label),
      }),
    ),
    ...rows.filter((row) => featureVisible(row, ui ?? { showGenes: true })).map((row) => {
      const x = row.left * width;
      const w = Math.max(1, row.width * width);
      const y = row.lane * laneHeight;
      const selected = ui?.selectedFeatureId === row.id;
      return svg('rect', {
        class: `track ${typeTone(row.type)}${row.partialLeft || row.partialRight ? ' track--partial' : ''}${selected ? ' track--selected' : ''}`,
        attrs: { 'data-feature-id': row.id, x: x.toFixed(2), y, width: w.toFixed(2), height: laneHeight - 3, rx: 1 },
      });
    }),
    svg('path', {
      class: 'tracks__focus',
      attrs: {
        d: `M${((((model.focusBase.position1 - 1 - model.context.start) % model.lengthBp + model.lengthBp) % model.lengthBp) / model.context.lengthBp * width).toFixed(2)} 0V${height - 12}`,
      },
    }),
  ]);
  tracks.setAttribute('data-bp-map', 'window');
  tracks.setAttribute('data-record-length', String(model.lengthBp));
  tracks.setAttribute('data-window-start', String(model.context.start));
  tracks.setAttribute('data-window-length', String(model.context.lengthBp));
  return tracks;
}

export function renderLowerMaps(layout: Layout, model: HudModel, t: HudStrings, ui?: HudUiState): HTMLDivElement {
  const region = layout.regions.LOWER_MAPS;
  const width = region.width / layout.s;
  const height = region.height / layout.s;
  const ringHeight = Math.min(width - 12, height * 0.55);
  return regionBox(layout, 'LOWER_MAPS', 'panel lower-maps', [
    panelHead(t.globalMap, t.scopeGlobal, model.topology.toUpperCase()),
    model.topology === 'circular' ? ringPanel(model, t, width - 12, ringHeight, ui) : renderGlobalOverviewLinear(model, t, width - 12, ringHeight, ui),
    panelHead(t.localMap, t.scopeContext, `${n(model.context.lengthBp)} bp`),
    // Reserve both headings, margins and padding at the supported maximum text
    // scale. SVG height is now scaled with the viewport, just like its width.
    trackPanel(model, t, width - 12, Math.max(40, height - ringHeight - 76), ui),
  ]);
}

function seriesPanel(
  model: HudModel,
  title: string,
  pick: (bin: BinPoint) => number | null,
  format: (value: number) => string,
  width: number,
  height: number,
  scope: string,
  t: HudStrings,
): HTMLDivElement {
  const bins = model.contextBins;
  const range = seriesRange(bins, pick);
  const path = seriesPath(bins, pick, width, height - 12, range);
  const head = bins[0];
  const tail = bins[bins.length - 1];
  const first = head ? pick(head) : null;
  const last = tail ? pick(tail) : null;
  const valid = bins.map(pick).filter((value): value is number => value !== null);
  const min = valid.length > 0 ? Math.min(...valid) : null;
  const max = valid.length > 0 ? Math.max(...valid) : null;
  return el('div', { class: 'series' }, [
    panelHead(title, scope, first === null ? null : format(first)),
    svgBox(width, height - 12, 'series__svg', [
      ...[.25, .5, .75].map(fraction => svg('path', { class: 'series__grid', attrs: { d: `M0 ${(height - 12) * fraction}H${width}` } })),
      svg('path', { class: 'series__axis', attrs: { d: `M0 ${height - 13}H${width}` } }),
      svg('path', { class: 'series__line', attrs: { d: path } }),
    ]),
    el('div', { class: 'series__range mono' }, [
      el('span', { text: min === null ? `${t.unclear}` : format(min) }),
      el('span', { class: 'dim', text: last === null ? '' : format(last) }),
      el('span', { text: max === null ? '' : format(max) }),
    ]),
  ]);
}

export function renderLowerStats(layout: Layout, model: HudModel, t: HudStrings): HTMLDivElement {
  const region = layout.regions.LOWER_STATS;
  const width = region.width / layout.s;
  const height = region.height / layout.s;
  const panelHeight = Math.floor((height - 16) / 4);
  return regionBox(layout, 'LOWER_STATS', 'panel lower-stats', [
    panelHead(t.narrowStats, t.scopeContext, `${n(model.context.lengthBp)} bp`),
    seriesPanel(model, t.gcShare, (bin) => bin.gcFraction, (value) => pct(value * 100), width - 12, panelHeight, t.scopeContext, t),
    seriesPanel(model, t.gcSkew, (bin) => bin.gcSkew, (value) => value.toFixed(3), width - 12, panelHeight, t.scopeContext, t),
    seriesPanel(model, t.atSkew, (bin) => bin.atSkew, (value) => value.toFixed(3), width - 12, panelHeight, t.scopeContext, t),
    seriesPanel(model, t.featureDensity, (bin) => model.annotation.annotationStatus === 'notProvided' ? null : bin.featureCount, (value) => value.toFixed(0), width - 12, panelHeight, t.scopeContext, t),
  ]);
}

function detailColumns(model: HudModel, t: HudStrings, width: number, ui?: HudUiState): HTMLDivElement {
  const cds = model.cds;
  const half = Math.ceil(model.detail.lengthBp / 2);
  const left = el('div', { class: 'detail__col detail__col--a', style: { width: '52%' } }, [
    ui?.showRestrictionSites === false ? false : panelHead(t.enzymes, t.scopeGlobal, t.theoretical),
    ui?.showRestrictionSites === false ? false : el('div', { class: 'cut-table' }, [
      el('div', { class: 'cut-table__head mono' }, [
        el('span', { text: 'ENZ' }),
        el('span', { text: 'MOTIF' }),
        el('span', { text: t.sites }),
        el('span', { text: t.cut }),
      ]),
      ...model.enzymes.map((enzyme) =>
        el('div', { class: 'cut-table__row mono' + (enzyme.nearest && enzyme.nearest.id === ui?.selectedRestrictionId ? ' cut-table__row--selected' : ''), data: { enzyme: enzyme.id, ...(enzyme.nearest ? { restrictionId: enzyme.nearest.id } : {}) } }, [
          el('span', { class: 'cut-table__enz', text: enzyme.name }),
          el('span', { text: enzyme.recognition }),
          el('span', { text: n(enzyme.siteCount) }),
          el('span', {
            class: 'cut-table__cut',
            text: enzyme.nearest
              ? `${n(enzyme.nearest.recognitionStart + 1)} · ${enzyme.nearest.topCutBoundary}/${enzyme.nearest.bottomCutBoundary}`
              : '—',
            title: enzyme.nearest ? `${t.nearest} ${n(enzyme.nearest.recognitionStart + 1)}` : t.cut,
          }),
        ]),
      ),
    ]),
    ui?.showRestrictionSites === false ? false : el('div', { class: 'cut-note', text: t.theoretical }),
    panelHead(t.sequenceDetail, t.scopeDetail, null),
    el('div', { class: 'seq-detail mono' }, [
      el('div', { class: 'seq-detail__line' }, [
        el('span', { class: 'seq-detail__tag', text: '5′' }),
        el('span', { class: 'seq-detail__bases', text: model.detail.sequence.slice(0, half) }),
      ]),
      el('div', { class: 'seq-detail__line' }, [
        el('span', { class: 'seq-detail__tag', text: '  ' }),
        el('span', { class: 'seq-detail__bases', text: model.detail.sequence.slice(half) }),
      ]),
      el('div', { class: 'seq-detail__line seq-detail__line--minus' }, [
        el('span', { class: 'seq-detail__tag', text: '3′' }),
        el('span', { class: 'seq-detail__bases', text: model.detail.complement.slice(0, half) }),
      ]),
      el('div', { class: 'seq-detail__line seq-detail__line--minus' }, [
        el('span', { class: 'seq-detail__tag', text: '  ' }),
        el('span', { class: 'seq-detail__bases', text: model.detail.complement.slice(half) }),
      ]),
    ]),
  ]);

  const right = el('div', { class: 'detail__col detail__col--b', style: { width: '46%' } }, [
    panelHead(t.cdsPanel, t.scopeDetail, cds ? `${cds.codonCount} ${t.codons}` : null),
    cds
      ? el('div', { class: 'cds' }, [
          el('div', { class: 'cds__name', text: cds.gene }),
          el('div', { class: 'cds__row mono' }, [
            el('span', { text: cds.strand }),
            el('span', { text: `${n(cds.start1)}–${n(cds.end1)}` }),
            el('span', { class: 'dim', text: `${n(cds.lengthBp)} bp` }),
            el('span', { class: 'dim', text: `${t.table} ${cds.tableId}` }),
          ]),
          el('div', { class: 'cds__product', text: cds.product ?? t.notProvided }),
          el('div', { class: 'cds__protein mono', text: cds.proteinPreview || '—' }),
          el('div', { class: 'cds__row mono' }, [
            el('span', { text: `${t.codonStart} ${cds.codonStart}` }),
            el('span', { text: `${t.stops} ${cds.stopCodons}` }),
            el('span', { text: `${t.codons} ${cds.codonCount}` }),
          ]),
          el('div', { class: 'cds__row mono' }, [
            el('span', {
              text:
                cds.matchesImported === null
                  ? `${t.importedMatch} —`
                  : `${t.importedMatch} ${cds.matchesImported ? 'YES' : 'NO'} (${cds.importedProteinLength ?? 0} aa)`,
              class: cds.matchesImported === false ? 'warn' : '',
            }),
          ]),
          el(
            'div',
            { class: 'codon-list mono' },
            cds.topCodons.map((codon) => el('span', { class: 'codon', title: codon.aminoAcid }, [el('span', { class: 'codon__t', text: codon.codon }), el('span', { class: 'codon__n', text: String(codon.count) })])),
          ),
        ])
      : el('div', { class: 'note', text: t.notProvided }),
    ui?.showResistanceAnnotations === false ? false : panelHead(t.resistance, t.scopeGlobal, t.importedOnly),
    ui?.showResistanceAnnotations === false ? false : model.resistance.length > 0
      ? el(
          'div',
          { class: 'resistance' },
          model.resistance.map((link) =>
            el('div', { class: 'resistance__item' }, [
              el('div', { class: 'resistance__name', text: link.label }),
              el('div', { class: 'resistance__text', text: link.text }),
            ]),
          ),
        )
      : el('div', { class: 'note', text: model.annotation.annotationStatus === 'notProvided' ? t.notProvided : t.resistanceNone }),
    ui?.showResistanceAnnotations === false ? false : el('div', { class: 'cut-note', text: t.resistanceNote }),
  ]);

  return el('div', { class: 'detail' }, [left, right]);
}

export function renderLowerDetail(layout: Layout, model: HudModel, t: HudStrings, ui?: HudUiState): HTMLDivElement {
  const region = layout.regions.LOWER_DETAIL;
  const width = region.width / layout.s;
  const showDetails = () => {
    const dialog = el('div', { class: 'capacity-dialog graphic-data-dialog' });
    const close = el('button', { text: t.scopeDetail === '细节' ? '关闭' : 'Close' });
    dialog.append(close, detailColumns(model, t, width - 12, ui));
    if (model.cds) dialog.append(el('p', { text: [model.cds.partial ? 'PARTIAL CDS' : '', model.cds.reasonCode, ...model.cds.diagnosticCodes].filter(Boolean).join(' · ') }));
    const dismiss = showPageDialog(dialog, document.body);
    close.addEventListener('click', dismiss);
  };
  return regionBox(layout, 'LOWER_DETAIL', 'panel lower-detail', [detailVisuals(model, t, showDetails)]);
}
