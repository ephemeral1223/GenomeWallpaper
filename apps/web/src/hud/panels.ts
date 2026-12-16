/**
 * Panel binding model (task 05). Describes every named HUD region, what it
 * displays, which DTO/fields drive its numbers, and its fill status for V1.
 * This is the "已填面板/缺失面板清单" the reviewer can audit; it is pure and
 * node-testable (no DOM). One binding per layout region, so the list and
 * `REGION_IDS` cannot drift.
 */
import type { RegionId } from '../layout/layout.ts';

export type PanelStatus = 'filled' | 'placeholder' | 'hidden';

export interface PanelBinding {
  /** Panel identity (matches the named layout region where applicable). */
  id: string;
  /** Layout region it is clipped/anchored to. */
  region: RegionId;
  /** Human/spec title of the panel. */
  title: string;
  /** DTO fields that drive every number shown (empty for purely decorative). */
  bindings: string[];
  /** V1 fill status. */
  status: PanelStatus;
  /** Why the panel is placeholder/hidden, if so. */
  note?: string;
}

export const PANEL_BINDINGS: PanelBinding[] = [
  { id: 'page-frame', region: 'PAGE', title: '页面安全区边框', bindings: [], status: 'filled', note: 'frame + corner marks only' },
  { id: 'header-row', region: 'HEADER', title: '标题区容器', bindings: [], status: 'filled', note: 'container of brand row and tabs' },
  { id: 'header-main', region: 'HEADER_MAIN', title: 'Brand & menu row', bindings: ['recordName', 'accession', 'version', 'demoLabel'], status: 'filled' },
  { id: 'header-tabs', region: 'HEADER_TABS', title: '功能标签', bindings: [], status: 'filled', note: 'labels only; navigation is task 07+' },
  { id: 'mini-gc', region: 'MINI_GC', title: '全局 GC 曲线', bindings: ['globalBins.gcFraction', 'CompositionStatistics.gcFraction'], status: 'filled' },
  { id: 'mini-dinucl', region: 'MINI_DINUCL', title: '二核苷酸频率点阵', bindings: ['dinucleotide.counts', 'dinucleotide.validItems'], status: 'filled' },
  { id: 'top-metrics', region: 'TOP_METRICS', title: '全局/窗口组成', bindings: ['CompositionStatistics', 'context.counts', 'lengthBp', 'featureCount'], status: 'filled' },
  { id: 'record-info', region: 'RECORD_INFO', title: '记录信息与注释列表', bindings: ['RecordSummary', 'AnnotationSummary', 'currentFeature', 'enzymes', 'resistance'], status: 'filled' },
  { id: 'main-window', region: 'MAIN', title: '主 DNA 窗口容器', bindings: [], status: 'filled', note: 'container of title/ruler/scene/strip/footer' },
  { id: 'main-title', region: 'MAIN_TITLE', title: '当前窗口名与坐标', bindings: ['recordName', 'focusBase', 'detail.lengthBp'], status: 'filled' },
  { id: 'main-ruler', region: 'MAIN_RULER', title: '真实序列坐标尺', bindings: ['detail.start', 'detail.lengthBp', 'focusBase.position1'], status: 'filled' },
  {
    id: 'main-scene',
    region: 'MAIN_SCENE',
    title: '主链可视区',
    bindings: ['detail.lengthBp', 'focusBase', 'topology'],
    status: 'filled',
    note: 'task06 idealized B-DNA; one rung per committed bp; independent visual time',
  },
  { id: 'main-sequence', region: 'MAIN_SEQUENCE', title: '逐碱基序列', bindings: ['detail.sequence', 'detail.start'], status: 'filled' },
  { id: 'main-footer', region: 'MAIN_FOOTER', title: '窗口/比例说明', bindings: ['detail', 'context', 'topology', 'datasetRevision'], status: 'filled' },
  { id: 'lower-left', region: 'LOWER_LEFT', title: '双竖链（正链与互补链）', bindings: ['detail.sequence', 'detail.complement'], status: 'filled', note: 'two strands of the SAME window; no invented comparison sample' },
  { id: 'lower-maps', region: 'LOWER_MAPS', title: '全局环图与局部轨道', bindings: ['features', 'restrictions', 'contextFeatures', 'context.start'], status: 'filled' },
  { id: 'lower-stats', region: 'LOWER_STATS', title: '窄统计曲线', bindings: ['contextBins.gcFraction', 'contextBins.gcSkew', 'contextBins.atSkew', 'contextBins.featureCount'], status: 'filled' },
  { id: 'lower-detail', region: 'LOWER_DETAIL', title: '酶切表/CDS/抗性/序列详情', bindings: ['enzymes', 'restrictions', 'cds', 'resistance', 'detail'], status: 'filled' },
];

export function panelsByRegion(region: RegionId): PanelBinding[] {
  return PANEL_BINDINGS.filter((p) => p.region === region);
}

export function panelIds(): string[] {
  return PANEL_BINDINGS.map((p) => p.id);
}

export function countByStatus(status: PanelStatus): number {
  return PANEL_BINDINGS.filter((p) => p.status === status).length;
}
