/**
 * Interactive HUD panels (task 07).
 *
 * Everything here is a pure function of the committed model plus the pending UI
 * state: controls only carry data-* hooks, and the interaction layer decides
 * which public ViewAction each gesture becomes. No value is invented here —
 * coordinates, parts, qualifiers, hits and ORF candidates are printed as the
 * core produced them, and missing data stays visible as "not provided" instead
 * of a zero.
 */
import type { Feature, OrfCandidate, RestrictionHit } from '../../../../packages/core/src/index.ts';
import { dinucleotideCells, type HudModel } from '../data/hud-model.ts';
import { el, svg } from '../ui/dom.ts';
import type { HudStrings } from './i18n.ts';
import { featureRange, n, panelHead, strandGlyph, svgBox, typeTone } from './render-kit.ts';
import { UI_LIMITS, type HudUiState } from './ui-state.ts';
import { SETTINGS_LIMITS, TARGET_FPS_OPTIONS, type WallpaperSettings } from '../settings/settings.ts';
import { featureOverview } from './feature-lod.ts';
import { overviewTickStep, ringPoint, rulerTicks } from './view-model.ts';

const FEATURE_ROWS = 9;
const ORF_ROWS = 8;

function row(label: string, value: string, cls = ''): HTMLDivElement {
  return el('div', { class: ('ctl-row ' + cls).trim() }, [
    el('span', { class: 'ctl-row__k mono', text: label }),
    el('span', { class: 'ctl-row__v mono', text: value }),
  ]);
}

function field(label: string, control: HTMLElement): HTMLLabelElement {
  return el('label', { class: 'ctl-field' }, [el('span', { class: 'ctl-field__label mono', text: label }), control]);
}

function numberInput(control: string, value: number, min: number, max: number, step = 1): HTMLInputElement {
  return el('input', {
    class: 'ctl-field__input mono',
    attrs: {
      type: 'number',
      inputmode: 'numeric',
      min: String(min),
      max: String(max),
      step: String(step),
      value: String(value),
      'data-control': control,
    },
  });
}

/** Record picker, position jump and the two scientific windows (task 07 §2). */
export function renderRecordControls(model: HudModel, t: HudStrings, ui: HudUiState): HTMLDivElement {
  const select = el('select', { class: 'ctl-field__select mono', attrs: { 'data-control': 'record', 'aria-label': t.recordSelect } });
  for (const record of ui.records) {
    const option = el('option', { text: record.name + (record.accession ? ' · ' + record.accession : '') + ' · ' + n(record.lengthBp) + ' bp' });
    option.value = record.id;
    if (record.id === ui.recordId) option.selected = true;
    select.append(option);
  }
  const focusMax = Math.max(1, model.lengthBp);
  const playingState = ui.loading ? t.loading : ui.playing ? t.playing : t.paused;
  const controls = el('div', { class: 'controls' }, [
    el('div', { class: 'controls__row' }, [field(t.recordSelect + ' · ' + ui.records.length, select)]),
    el('div', { class: 'controls__row' }, [
      field(t.positionLabel + ' 1–' + n(focusMax), numberInput('focus', ui.focusBp + 1, 1, focusMax)),
      el('button', { class: 'ctl-field__go mono', attrs: { type: 'button', 'data-control': 'focus-go' }, text: t.go }),
      el('span', { class: 'controls__state mono' + (ui.playing ? ' controls__state--on' : ''), data: { state: 'playing' }, text: playingState }),
    ]),
    el('div', { class: 'controls__row' }, [
      field(t.detailBp, numberInput('detail', ui.detailWindowBp, UI_LIMITS.detailMin, UI_LIMITS.detailMax)),
      field(t.contextBp, numberInput('context', ui.contextWindowBp, UI_LIMITS.contextMin, UI_LIMITS.contextMax)),
    ]),
    el('div', { class: 'controls__row' }, [
      field(t.travelSpeed, numberInput('travel-speed', ui.travelBpPerSecond, UI_LIMITS.travelMin, UI_LIMITS.travelMax)),
      field(t.rotationSpeed, numberInput('rotation-speed', ui.rotationDegPerSecond, UI_LIMITS.rotationMin, UI_LIMITS.rotationMax)),
    ]),
  ]);
  const scope = String(model.datasetRevision).slice(0, 10);
  return el('div', { class: 'controls-block' }, [panelHead(t.analysisParams, t.scopeGlobal, 'rev ' + scope), controls]);
}

function partText(feature: Feature, index: number): string {
  const part = feature.parts[index];
  if (!part) return '—';
  const left = part.partialStart ? '<' : '';
  const right = part.partialEnd ? '>' : '';
  const phase = part.phase === null ? '' : ' · phase ' + part.phase;
  return String(index + 1) + ': ' + left + n(part.start + 1) + '–' + n(part.end) + right + ' ' + strandGlyph(part.strand) + phase;
}

/** List rows are the click targets for selectFeature. */
export function renderNearbyFeatures(model: HudModel, t: HudStrings, ui: HudUiState): HTMLDivElement {
  const sorted = [...model.contextFeatures].sort((a, b) => featureRange(a).start - featureRange(b).start);
  const visible = sorted.slice(0, FEATURE_ROWS);
  const selectedFeature = model.features.find(feature => feature.id === ui.selectedFeatureId);
  if (selectedFeature && !visible.some(feature => feature.id === selectedFeature.id)) visible.unshift(selectedFeature);
  const rows = visible.map((feature) => {
    const range = featureRange(feature);
    const selected = feature.id === ui.selectedFeatureId;
    return el('div', {
      class: ('feature-row ' + typeTone(feature.type) + (selected ? ' feature-row--selected' : '')).trim(),
      data: { featureId: feature.id },
      title: feature.type + ' · ' + feature.label,
    }, [
      el('span', { class: 'feature-row__type mono', text: feature.type }),
      el('span', { class: 'feature-row__label', text: feature.label }),
      el('span', { class: 'feature-row__pos mono', text: n(range.start + 1) + '–' + n(range.end) + ' ' + strandGlyph(feature.strand) }),
      el('button', {
        class: 'feature-row__more mono',
        attrs: { type: 'button', 'data-control': 'feature-expand', 'data-feature-id': feature.id, title: t.originalAnnotation },
        text: 'i',
      }),
    ]);
  });
  const head = panelHead(t.nearbyFeatures, t.scopeContext, String(visible.length) + '/' + String(model.contextFeatureTotal ?? sorted.length));
  const shown = ui.expandedFeatureId ? model.features.find((f) => f.id === ui.expandedFeatureId) : null;
  return el('div', { class: 'feature-list' }, [
    head,
    ...(rows.length > 0 ? rows : [el('div', { class: 'note', text: t.noAnnotation })]),
    shown ? renderFeatureDetail(shown, t) : null,
  ]);
}

/** Original annotation, printed as text; never markup from the imported file. */
export function renderFeatureDetail(feature: Feature, t: HudStrings): HTMLDivElement {
  const order = feature.biologicalPartOrder;
  const qualifiers = Object.entries(feature.qualifiers)
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([key, values]) => values.map((value) => row('/' + key, value)));
  const parts = feature.parts.map((_, i) => partText(feature, i)).join('  ') || t.noDrawablePart;
  const orderText = order === null ? t.unknownOrder : order.map((i) => String(i + 1)).join(' -> ');
  return el('div', { class: 'feature-detail', data: { featureDetail: feature.id } }, [
    el('div', { class: 'feature-detail__head' }, [
      el('span', { class: 'feature-detail__name ' + typeTone(feature.type), text: feature.label }),
      el('span', { class: 'feature-detail__type mono', text: feature.type + ' · ' + strandGlyph(feature.strand) }),
    ]),
    row('ID', feature.id),
    row(t.parts, parts),
    row(t.parents, feature.parentIds.length > 0 ? feature.parentIds.join(', ') : '—'),
    row(t.originalLocation, orderText),
    row('RAW', feature.location.kind + ': ' + (feature.rawLocation || '—')),
    row('EVIDENCE', feature.evidence + ' · ' + feature.extractionStatus),
    row(t.qualifiers, String(Object.keys(feature.qualifiers).length)),
    ...qualifiers,
    ...(feature.diagnosticCodes.length > 0 ? [row('DIAGNOSTICS', feature.diagnosticCodes.join(', '), 'ctl-row--warn')] : []),
  ]);
}

/** Global overview for linear/unknown topologies: a circle would lie about ends. */
export function renderGlobalOverviewLinear(model: HudModel, t: HudStrings, width: number, height: number, ui?: HudUiState): SVGElement {
  const lengthBp = Math.max(1, model.lengthBp);
  const axisY = height - 12;
  const lanes = 3;
  const laneHeight = Math.max(4, (axisY - 4) / lanes);
  const annotated = model.features.filter((feature) => feature.type !== 'source');
  const lod = featureOverview(annotated, lengthBp, ui?.selectedFeatureId);
  const ticks = rulerTicks(0, lengthBp, overviewTickStep(lengthBp, width), lengthBp);
  const focusX = ((model.focusBase.position1 - 1) / lengthBp) * width;
  const overview = svgBox(width, height, 'overview', [
    svg('path', { class: 'overview__axis', attrs: { d: 'M0 ' + axisY + 'H' + width } }),
    ...ticks.map((tick) =>
      svg('text', {
        class: 'overview__tick mono',
        attrs: { x: (tick.x * width).toFixed(2), y: height - 3, 'text-anchor': tick.x > 0.85 ? 'end' : tick.x < 0.15 ? 'start' : 'middle' },
        text: n(tick.label),
      }),
    ),
    ...lod.bins.map(bin => svg('rect', { class: 'overview__feature', attrs: { x: bin.start / lengthBp * width, y: 2, width: Math.max(1, (bin.end - bin.start) / lengthBp * width), height: Math.min(axisY - 4, 3 + Math.log2(bin.count + 1) * 3), 'data-feature-count': bin.count }, children: [svg('title', { text: `${bin.count} feature starts · ${n(Math.floor(bin.start) + 1)}–${n(Math.ceil(bin.end))}` })] })),
    ...lod.features.flatMap((feature) =>
      feature.parts.map((part) => {
        const lane = feature.type === 'gene' ? 0 : feature.type === 'CDS' ? 1 : 2;
        const x0 = (part.start / lengthBp) * width;
        const x1 = (part.end / lengthBp) * width;
        return svg('rect', {
          class: 'overview__feature ' + typeTone(feature.type) + (feature.strand === '-' ? ' overview__feature--minus' : ''),
          attrs: {
            x: x0.toFixed(2),
            y: (lane * laneHeight + 1).toFixed(2),
            width: Math.max(1, x1 - x0).toFixed(2),
            height: Math.max(2, laneHeight - 2).toFixed(2),
            'data-feature-id': feature.id,
          },
          children: [svg('title', { text: feature.label + ' · ' + feature.type + ' · ' + n(part.start + 1) + '–' + n(part.end) + ' ' + strandGlyph(feature.strand) })],
        });
      }),
    ),
    ...model.restrictions.map((hit) =>
      svg('path', {
        class: 'overview__cut' + (hit.certainty === 'possible' ? ' overview__cut--possible' : ''),
        attrs: {
          d: 'M' + ((hit.recognitionStart / lengthBp) * width).toFixed(2) + ' ' + (axisY - 2) + 'V' + (axisY + 2),
          'data-restriction-id': hit.id,
        },
      }),
    ),
    svg('path', { class: 'overview__focus', attrs: { d: 'M' + focusX.toFixed(2) + ' 0V' + axisY } }),
  ]);
  overview.setAttribute('data-bp-map', 'linear');
  overview.setAttribute('data-feature-total', String(lod.total));
  overview.setAttribute('data-feature-without-location', String(lod.withoutLocation));
  overview.setAttribute('data-record-length', String(lengthBp));
  overview.setAttribute('data-window-start', '0');
  overview.setAttribute('data-window-length', String(lengthBp));
  overview.setAttribute('aria-label', t.linearOverview);
  return overview;
}

function orfCandidateRow(candidate: OrfCandidate, t: HudStrings): HTMLDivElement {
  return el('div', { class: 'orf-row mono' }, [
    el('span', { class: 'orf-row__strand', text: strandGlyph(candidate.strand) }),
    el('span', { text: 'f' + candidate.frame }),
    el('span', { class: 'orf-row__len', text: n(candidate.lengthNt) + ' nt' }),
    el('span', { class: 'dim', text: candidate.intervals.map((iv) => n(iv.start + 1) + '–' + n(iv.end)).join(' ') }),
    el('span', { class: 'dim', text: (candidate.startCodon ?? '—') + ' > ' + (candidate.stopCodon ?? '—') }),
    el('span', { class: 'orf-row__tag', text: t.candidateLabel, title: 'evidence: candidate' }),
  ]);
}

/** Expert ORF controls; candidates stay candidates and never join gene counts. */
export function renderOrfPanel(model: HudModel, t: HudStrings, ui: HudUiState): HTMLDivElement {
  const orfs = model.orfs;
  const enabled = ui.orf.orfEnabled;
  const toggle = el('input', { attrs: { type: 'checkbox', 'data-control': 'orf-enabled', 'aria-label': t.orfEnable } });
  toggle.checked = enabled;
  const table = el('select', { class: 'ctl-field__select mono', attrs: { 'data-control': 'orf-table', 'aria-label': t.orfTable } });
  for (const id of [11, 1]) {
    const option = el('option', { text: t.table + ' ' + id });
    option.value = String(id);
    if (String(ui.orf.orfTableId) === String(id)) option.selected = true;
    table.append(option);
  }
  const status = !enabled ? t.paused : orfs === null ? t.orfPending : orfs.status;
  const controls = el('div', { class: 'orf-controls' }, [
    el('label', { class: 'ctl-field ctl-field--check' }, [toggle, el('span', { class: 'ctl-field__label mono', text: t.orfEnable })]),
    field(t.orfTable, table),
    field(t.orfMinLength, (() => { const min = numberInput('orf-min-length', ui.orf.orfMinLengthNt, UI_LIMITS.orfMinLengthMin, UI_LIMITS.orfMinLengthMax, 3); min.disabled = true; min.title = 'v1 fixed'; return min; })()),
  ]);

  const body: HTMLElement[] = [];
  if (!enabled) {
    body.push(el('div', { class: 'note', text: t.orfOff }));
  } else if (orfs === null) {
    body.push(el('div', { class: 'note', text: t.orfPending }));
  } else if (orfs.status === 'ready') {
    const candidates = [...orfs.value.candidates].sort((a, b) => b.lengthNt - a.lengthNt).slice(0, ORF_ROWS);
    body.push(row(t.orfCandidates, String(orfs.value.candidates.length)));
    body.push(...(candidates.length > 0 ? candidates.map((c) => orfCandidateRow(c, t)) : [el('div', { class: 'note', text: t.orfNone })]));
  } else {
    body.push(row(t.orfUnavailable, orfs.reasonCode, 'ctl-row--warn'));
  }
  return el('div', { class: 'orf' }, [panelHead(t.orf, t.scopeDetail, status), controls, ...body]);
}

/** k-mer / complexity summary — all values come from compositionStatistics. */
export function renderSequenceFeatures(model: HudModel, t: HudStrings): HTMLDivElement {
  const complexity = model.composition.shannonBitsPerBase;
  const cells = [...dinucleotideCells(model.dinucleotide)].sort((a, b) => b.fraction - a.fraction).slice(0, 3);
  const canonical = model.composition.counts.a + model.composition.counts.c + model.composition.counts.g + model.composition.counts.t;
  const ambiguous = model.composition.counts.ambiguous;
  return el('div', { class: 'seq-features' }, [
    panelHead(t.sequenceFeatures, t.scopeGlobal, n(model.lengthBp) + ' bp'),
    row(t.complexity, complexity.value === null ? t.unclear : complexity.value.toFixed(3) + ' ' + t.bitsPerBase),
    row(t.kmerLabel, cells.map((c) => c.key + ' ' + (c.fraction * 100).toFixed(1) + '%').join(' · ') || t.unclear),
    row('ACGT / N', n(canonical) + ' / ' + n(ambiguous)),
    row(t.features, n(model.featureCount)),
  ]);
}

/** Enzyme rows shared by the record panel: global plus local (context) counts. */
export function enzymeRows(model: HudModel, t: HudStrings, ui?: HudUiState): HTMLDivElement[] {
  if (ui && !ui.showRestrictionSites) return [];
  const local = new Map<string, RestrictionHit[]>();
  for (const hit of model.contextRestrictions) {
    const list = local.get(hit.enzymeId) ?? [];
    list.push(hit);
    local.set(hit.enzymeId, list);
  }
  return model.enzymes.map((enzyme) => {
    const nearest = enzyme.nearest;
    const selected = nearest !== null && nearest.id === (ui?.selectedRestrictionId ?? null);
    const localHits = local.get(enzyme.id) ?? [];
    const sites = el('span', { class: 'enzyme__sites mono', title: t.scopeGlobal + ' ' + n(enzyme.siteCount) + ' · ' + t.localSites + ' ' + n(localHits.length) }, [
      el('span', { text: n(enzyme.siteCount) }),
      el('span', { class: 'dim', text: ' · ' + n(localHits.length) }),
    ]);
    return el('div', {
      class: ('enzyme enzyme-row mono' + (selected ? ' enzyme-row--selected' : '')).trim(),
      data: { enzyme: enzyme.id, ...(nearest ? { restrictionId: nearest.id } : {}) },
    }, [
      el('span', { class: 'enzyme__name', text: enzyme.name }),
      el('span', { class: 'enzyme__motif', text: enzyme.recognition }),
      sites,
      el('span', {
        class: 'enzyme__cut',
        text: nearest
          ? n(nearest.recognitionStart + 1) + ' ' + nearest.orientation + ' · ' + nearest.topCutBoundary + '/' + nearest.bottomCutBoundary
          : '—',
        title: nearest ? t.nearest + ' ' + n(nearest.recognitionStart + 1) + ' · ' + nearest.certainty : t.cut,
      }),
    ]);
  });
}

function enzymeTable(model: HudModel, t: HudStrings, ui: HudUiState): HTMLDivElement {
  const local = new Map<string, number>();
  for (const hit of model.contextRestrictions) local.set(hit.enzymeId, (local.get(hit.enzymeId) ?? 0) + 1);
  const head = el('div', { class: 'enz-table__head mono' }, [
    el('span', { text: 'ENZ' }),
    el('span', { text: 'MOTIF' }),
    el('span', { text: t.scopeGlobal }),
    el('span', { text: t.localSites }),
    el('span', { text: t.nearest }),
    el('span', { text: t.certainty }),
  ]);
  const rows = model.enzymes.map((enzyme) => {
    const nearest = enzyme.nearest;
    const selected = nearest !== null && nearest.id === ui.selectedRestrictionId;
    return el('div', {
      class: ('enz-table__row mono' + (selected ? ' enz-table__row--selected' : '')).trim(),
      data: { enzyme: enzyme.id, ...(nearest ? { restrictionId: nearest.id } : {}) },
      title: nearest ? nearest.id : '',
    }, [
      el('span', { text: enzyme.name }),
      el('span', { text: enzyme.recognition }),
      el('span', { text: n(enzyme.siteCount) }),
      el('span', { text: n(local.get(enzyme.id) ?? 0) }),
      el('span', { text: nearest ? n(nearest.recognitionStart + 1) + ' ' + nearest.orientation + ' · ' + nearest.topCutBoundary + '/' + nearest.bottomCutBoundary : '—' }),
      el('span', { text: nearest ? (nearest.certainty === 'definite' ? t.definite : t.possible) : '—' }),
    ]);
  });
  return el('div', { class: 'enz-table' }, [
    el('div', { class: 'console__section' }, [panelHead(t.enzymes, t.scopeGlobal, t.catalog + ' ' + model.enzymeCatalogVersion)]),
    el('div', { class: 'cut-note', text: t.theoretical }),
    head,
    ...rows,
  ]);
}

function settingSelect(key: keyof WallpaperSettings, value: string, options: Array<{ value: string; label: string }>): HTMLSelectElement {
  const select = el('select', { class: 'ctl-field__select mono', data: { setting: key } });
  for (const option of options) {
    const node = el('option', { text: option.label });
    node.value = option.value;
    if (option.value === value) node.selected = true;
    select.append(node);
  }
  return select;
}

function settingNumber(key: keyof WallpaperSettings, value: number, min: number, max: number, step = 1): HTMLInputElement {
  return el('input', {
    class: 'ctl-field__input mono',
    data: { setting: key },
    attrs: { type: 'number', inputmode: 'numeric', min: String(min), max: String(max), step: String(step) },
  });
}

function settingCheck(key: keyof WallpaperSettings, label: string, checked: boolean): HTMLLabelElement {
  const input = el('input', { data: { setting: key }, attrs: { type: 'checkbox' } });
  input.checked = checked;
  return el('label', { class: 'ctl-field ctl-field--check' }, [input, el('span', { class: 'ctl-field__label mono', text: label })]);
}

/** Settings and import are one entry point; the host remains the persistence authority. */
function renderSettings(t: HudStrings, ui: HudUiState): HTMLDivElement {
  const s = ui.settings;
  const browser=ui.hostRole==='browser'||ui.hostRole==='we';
  const disabled = !ui.nativeAvailable&&!browser || ui.importFeedback?.state === 'pending';
  const hint=browser?(s.locale==='zh-CN'?'选择本地 GenBank、FASTA 或 FASTA + GFF3':'LOCAL GENBANK, FASTA OR FASTA + GFF3'):disabled?t.nativeUnavailable:t.importHint;
  const importButton = el('button', {
    class: 'ctl-field__go mono',
    title: hint,
    data: { control: 'import-files' },
    attrs: { type: 'button', ...(disabled ? { disabled: '' } : {}) },
    text: t.importData,
  });
  const number = (label: string, key: keyof WallpaperSettings, value: number, min: number, max: number, step = 1): HTMLElement => {
    const input = settingNumber(key, value, min, max, step);
    input.value = String(value);
    return field(label, input);
  };
  const feedback = ui.importFeedback;
  const zh = s.locale === 'zh-CN';
  const feedbackText = !feedback ? '' : feedback.state === 'success'
    ? `${zh ? '已导入' : 'IMPORTED'} ${feedback.fileNames.join(' + ')} · ${feedback.recordCount} ${zh ? '条记录' : feedback.recordCount === 1 ? 'record' : 'records'} · ${feedback.totalBp.toLocaleString('en-US')} bp`
    : feedback.state === 'pending' ? (zh ? '正在导入…' : 'Importing…') : (zh ? '导入未完成，请查看上方错误信息。' : 'Import did not finish. See the error above.');
  return el('div', { class: 'controls', data: { section: 'settings' } }, [
    el('div', { class: 'controls__row' }, [
      el('span', { class: 'controls__state mono', text: t.settings }),
      importButton,
      el('span', { class: 'ctl-field__label mono', text: hint }),
      el('span', { class: 'ctl-field__label mono', text: t.host + ' · ' + ui.hostRole }),
    ]),
    feedback ? el('div', { class: 'controls__row import-feedback mono', data: { importStatus: feedback.state }, attrs: { role: 'status', 'aria-live': 'polite' }, text: feedbackText }) : null,
    el('div', { class: 'controls__row' }, [
      field(t.language, settingSelect('locale', s.locale, [{ value: 'en', label: 'English' }, { value: 'zh-CN', label: '中文' }])),
      field(t.detailSizing, settingSelect('detailSizing', s.detailSizing, [{ value: 'auto', label: t.detailAuto }, { value: 'fixed', label: t.detailFixed }])),
      field(t.targetFps, settingSelect('targetFps', String(s.targetFps), TARGET_FPS_OPTIONS.map(fps => ({ value: String(fps), label: String(fps) })))),
      field(t.quality, settingSelect('quality', s.quality, [{ value: 'low', label: 'low' }, { value: 'medium', label: 'medium' }, { value: 'high', label: 'high' }])),
      field(t.labelDensity, settingSelect('labelDensity', s.labelDensity, [{ value: 'low', label: 'low' }, { value: 'standard', label: 'standard' }, { value: 'high', label: 'high' }])),
    ]),
    el('div', { class: 'controls__row' }, [
      settingCheck('autoTravel', t.autoTravel, s.autoTravel),
      settingCheck('showGenes', t.genes, s.showGenes),
      settingCheck('showResistanceAnnotations', t.resistance, s.showResistanceAnnotations),
      settingCheck('showRestrictionSites', t.showRestrictionSites, s.showRestrictionSites),
    ]),
    el('div', { class: 'controls__row' }, [
      number(t.travelSpeed, 'travelBpPerSecond', s.travelBpPerSecond, SETTINGS_LIMITS.travelMin, SETTINGS_LIMITS.travelMax),
      number(t.rotationSpeed, 'rotationDegPerSecond', s.rotationDegPerSecond, SETTINGS_LIMITS.rotationMin, SETTINGS_LIMITS.rotationMax),
      number(t.detailBp, 'detailWindowBp', s.detailWindowBp, SETTINGS_LIMITS.detailMin, SETTINGS_LIMITS.detailMax),
      number(t.contextBp, 'contextWindowBp', s.contextWindowBp, SETTINGS_LIMITS.contextMin, SETTINGS_LIMITS.contextMax),
      number(t.uiScale, 'uiScale', s.uiScale, SETTINGS_LIMITS.uiScaleMin, SETTINGS_LIMITS.uiScaleMax, 0.05),
      field(t.primaryColor, el('input', { class: 'ctl-field__input mono', data: { setting: 'primaryColor' }, attrs: { type: 'color', value: s.primaryColor } })),
    ]),
  ]);
}

/**
 * The control console: one implemented surface for every control and for the
 * panels that do not fit the fixed wallpaper regions. It is a dialog for the
 * same reason the product has a separate control window — the renderer keeps
 * its approved picture and the console owns the state.
 */
export function renderConsole(model: HudModel, t: HudStrings, ui: HudUiState): HTMLDivElement {
  const dialog = el('div', { class: 'hud-console', data: { console: 'main' }, attrs: { role: 'dialog', 'aria-label': t.analysisParams, hidden: '' } });
  const close = el('button', { class: 'hud-console__close mono', attrs: { type: 'button', 'data-control': 'console-close' }, text: t.scopeDetail === '细节' ? '关闭' : 'Close' });
  const status = el('div', { class: 'console__status' }, [
    row(t.record, model.recordName),
    row(t.revision, model.datasetRevision),
    row('VIEW', ui.viewRevision + ' · ' + (ui.loading ? t.loading : ui.playing ? t.playing : t.paused)),
    el('div', { class: 'ctl-row mono' }, [el('span', {class:'ctl-row__k',text:t.scopeDetail === '细节' ? '实际绘制FPS' : 'ACTUAL FPS'}),el('span',{class:'ctl-row__v',data:{renderFps:''},text:'…'})]),
    row(t.strandedness, model.strandedness + ' · ' + model.topology + ' · ' + model.topologySource),
    row(t.annotation, model.annotation.annotationStatus),
    ui.errorCode ? row('ERROR', ui.errorCode, 'ctl-row--warn') : null,
    ui.hostRole === 'bridge' ? row('BRIDGE', ui.disconnected ? t.disconnected : 'connected') : null,
    ui.hostRole === 'we' ? row(t.scopeDetail === '细节' ? 'WE帧率上限' : 'WE FPS LIMIT', ui.hostFps ? String(ui.hostFps) : (t.scopeDetail === '细节' ? '等待WE报告' : 'Waiting for WE')) : null,
    ui.hostRole === 'we' ? row(t.scopeDetail === '细节' ? '文件存储' : 'FILE STORAGE', ui.weStorage === 'local' ? (t.scopeDetail === '细节' ? '本机缓存' : 'Local cache') : ui.weStorage === 'session' ? (t.scopeDetail === '细节' ? '仅本次运行；重启需重新导入' : 'Session only; reimport after restart') : '…') : null,
    row(t.host, ui.hostRole + (ui.nativeAvailable ? ' · native' : '')),
  ]);
  dialog.append(
    close,
    el('div', { class: 'console__head' }, [panelHead(t.analysisParams, 'CONTROL', 'v' + ui.viewRevision)]),
    status,
    renderMotionControls(t, ui),
    renderSettings(t, ui),
    renderRecordControls(model, t, ui),
    renderNearbyFeatures(model, t, ui),
    renderOrfPanel(model, t, ui),
    renderSequenceFeatures(model, t),
    enzymeTable(model, t, ui),
  );
  return dialog;
}

function renderMotionControls(t: HudStrings, ui: HudUiState): HTMLDivElement {
  const zh = t.scopeDetail === '细节';
  return el('div', { class: 'helix-controls mono' }, (['rotation', 'travel', 'decorations', 'complement', 'pause'] as const).map((kind, i) => el('button', {
    text: (zh ? ['旋转', '游览', '粒子', '计算补链', '暂停全部'] : ['ROTATE', 'TRAVEL', 'PARTICLES', 'COMPLEMENT', 'PAUSE ALL'])[i]!,
    data: { motion: kind }, attrs: { type: 'button', 'aria-pressed': String(kind === 'travel' ? ui.playing : kind === 'rotation' ? ui.rotationDegPerSecond !== 0 : kind !== 'pause') },
  })));
}

/** Ring geometry is shared so the overview and the ring draw the same bases. */
export function overviewFocusAngle(model: HudModel): { x: number; y: number } {
  return ringPoint(model.focusBase.position1 - 1, Math.max(1, model.lengthBp));
}
