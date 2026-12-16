/**
 * Shared contract types — the single source of truth for the public TypeScript
 * shapes used across GenomeWallpaper. These mirror the shapes defined in
 * `docs/interface-contracts.md` §2 (the唯一真源). No parallel/second copy of
 * these types is to be created elsewhere; consumers import from here.
 */

export type Topology = 'linear' | 'circular' | 'unknown';
export type Strand = '+' | '-' | '.' | '?';
export type EvidenceKind = 'imported' | 'computed' | 'candidate';

/** 普通半开区间: 0 <= start < end <= N（安全整数）。 */
export interface Interval {
  start: number;
  end: number;
}

export interface Diagnostic {
  code: string;
  severity: 'info' | 'warning' | 'error';
  message: string;
  sourceFileId?: string;
  line?: number;
  recordId?: string;
  featureId?: string;
  details?: Record<string, string | number | boolean | null>;
}

export interface SourceFile {
  id: string;
  displayName: string; // 不保存完整个人绝对路径到公开数据包
  format: 'fasta' | 'genbank' | 'gff3';
  byteLength: number;
  sha256: string;
}

export interface RecordSummary {
  id: string;
  name: string;
  accession: string | null;
  lengthBp: number;
  molecule: 'DNA';
  topology: Topology;
  topologySource: 'imported' | 'userOverride' | 'unknown';
  strandedness: 'single' | 'double' | 'unknown';
  annotationStatus: 'provided' | 'notProvided' | 'partial';
  sourceFileIds: string[];
}

export interface DatasetManifest {
  schemaVersion: 1;
  datasetId: string;
  datasetRevision: string;
  createdAtUtc: string;
  title: string;
  sourceFiles: SourceFile[];
  records: RecordSummary[];
  importerVersion: string;
  algorithmVersions: Record<string, string>;
  diagnosticSummary: { info: number; warning: number; error: number };
  capabilities: {
    sequence: boolean;
    features: boolean;
    statisticsTiles: boolean;
    navigationState: boolean;
  };
}

/* ---- Location 与 feature ---- */

export type FuzzKind = 'exact' | 'before' | 'after' | 'unknown';

export type LocationNode =
  | {
      kind: 'range';
      start: number;
      end: number;
      startFuzz: FuzzKind;
      endFuzz: FuzzKind;
    }
  | { kind: 'between'; boundary: number; raw: string }
  | { kind: 'join' | 'order'; children: LocationNode[] }
  | { kind: 'complement'; child: LocationNode }
  | { kind: 'remote'; accession: string; child: LocationNode | null }
  | { kind: 'unsupported'; raw: string; reasonCode: string };

export interface SourceFeaturePart {
  id: string;
  partIndices: number[]; // 引用Feature.parts；同一原始GFF3行跨原点可引用两段
  phase: 0 | 1 | 2 | null; // 原始CDS片段唯一phase来源
  sourceFileId: string;
  sourceLine: number | null;
}

export interface FeaturePart extends Interval {
  sourcePartId: string | null;
  strand: Strand;
  phase: 0 | 1 | 2 | null;
  partialStart: boolean;
  partialEnd: boolean;
}

export interface Feature {
  id: string;
  recordId: string;
  type: string;
  label: string;
  parentIds: string[];
  location: LocationNode;
  rawLocation: string | null;
  parts: FeaturePart[]; // 用于绘图和索引
  sourceParts: SourceFeaturePart[]; // 原始片段与显示片段的关联；非GFF3可为空
  biologicalPartOrder: number[] | null; // 引用parts索引；未知时不猜
  strand: Strand;
  qualifiers: Record<string, string[]>;
  evidence: EvidenceKind;
  sourceFileIds: string[];
  extractionStatus: 'exact' | 'partial' | 'unsupported';
  diagnosticCodes: string[];
}

/* ---- 序列与统计 ---- */

export interface SequenceWindow {
  datasetRevision: string;
  recordId: string;
  intervals: Interval[]; // 跨原点时两个区间，顺序与显示一致
  sequence: Uint8Array; // ASCII
}

export interface BaseCounts {
  lengthBp: number;
  a: number;
  c: number;
  g: number;
  t: number;
  ambiguous: number;
}

export interface DerivedNumber {
  value: number | null;
  reasonCode: string | null;
}

export interface WindowStatistics {
  datasetRevision: string;
  recordId: string;
  intervals: Interval[];
  counts: BaseCounts;
  gcFraction: DerivedNumber;
  gcSkew: DerivedNumber;
  atSkew: DerivedNumber;
  annotationStatus: RecordSummary['annotationStatus'];
  geneCount: number | null;
  cdsCount: number | null;
}

export interface StatisticsTile {
  schemaVersion: 1;
  datasetRevision: string;
  recordId: string;
  level: number;
  tileIndex: number;
  binSizeBp: number;
  bins: Array<{ start: number; end: number; counts: BaseCounts }>;
}

export interface FeaturePage {
  schemaVersion: 1;
  datasetRevision: string;
  recordId: string;
  total: number;
  offset: number;
  limit: number;
  items: Feature[];
}

/* ---- 酶切 ---- */

export interface RestrictionEnzyme {
  id: string;
  name: string;
  recognitionIupac: string;
  topCutOffset: number;
  bottomCutOffset: number;
  source: string;
  sourceVersion: string;
}

export interface RestrictionHit {
  id: string;
  recordId: string;
  enzymeId: string;
  recognitionStart: number; // [0,N)，按参考链坐标
  recognitionLengthBp: number;
  orientation: '+' | '-';
  certainty: 'definite' | 'possible';
  topCutBoundary: number; // 线性可在[0,N]之外，此时标注outOfBounds
  bottomCutBoundary: number;
  outOfBounds: boolean;
}

/* ---- ORF 候选分析 ---- */

export interface AnalysisOptions {
  orfEnabled: boolean; // default false
  orfTableId: 1 | 11; // default 11
  orfMinLengthNt: 90; // v1 固定
}

export interface OrfCandidate {
  id: string;
  recordId: string;
  strand: '+' | '-';
  frame: 0 | 1 | 2;
  intervals: Interval[]; // 5′→3′ 片段顺序
  lengthNt: number;
  tableId: 1 | 11;
  startCodon: string;
  stopCodon: string;
  evidence: 'candidate';
}

export interface OrfResult {
  datasetRevision: string;
  analysisRevision: string;
  recordId: string;
  status: 'disabled' | 'ready' | 'error';
  candidates: OrfCandidate[];
  reasonCode: string | null;
}

/* ---- ViewState 与控制命令 ---- */

export interface ViewState {
  datasetRevision: string;
  viewRevision: number;
  recordId: string;
  focusBp: number;
  detailWindowBp: number;
  contextWindowBp: number;
  selectedFeatureId: string | null;
  selectedRestrictionId: string | null;
  playing: boolean;
  travelBpPerSecond: number;
}

export interface NavigationCommand {
  navCommandSeq: number;
  datasetRevision: string;
  recordId: string;
  focusBp: number;
  selectedFeatureId: string | null;
  selectedRestrictionId: string | null;
  pauseTravel: boolean;
}

/**
 * Read-only state the native host exposes on GET /state
 * (`docs/interface-contracts.md` §8). The renderer polls it; it never writes.
 */
export interface BridgeState {
  schemaVersion: 1;
  bridgeInstanceId: string;
  stateRevision: number;
  datasetId: string | null;
  datasetRevision: string | null;
  navigation: NavigationCommand | null;
  status: 'ready' | 'importing' | 'noDataset';
}

/* ---- 导入统一出口（任务02） ---- */

export interface ParsedRecord {
  summary: RecordSummary;
  sequence: Uint8Array;
  features: Feature[];
  rawMetadata: Record<string, string[]>; // description/organism等原字段；没有则省略key
}

export interface ParsedDataset {
  manifest: DatasetManifest;
  records: ParsedRecord[];
  diagnostics: Diagnostic[];
}

export type ImportResult =
  | { status: 'success'; dataset: ParsedDataset; diagnostics: Diagnostic[] }
  | { status: 'error' | 'cancelled'; dataset: null; diagnostics: Diagnostic[] };

/* ---- 任务03：扩展统计、注释、翻译、抗性链接 ---- */

export type IupacBase =
  | 'A' | 'C' | 'G' | 'T' | 'R' | 'Y' | 'S' | 'W' | 'K' | 'M' | 'B' | 'D' | 'H' | 'V' | 'N';
export type SymbolCounts = Record<IupacBase, number>;

/** 契约版 k-mer 统计：所有 ACGT 字典序 key（含 0）。 */
export interface KmerCounts {
  k: 2 | 3;
  counts: Record<string, number>;
  validItems: number;
  skippedAmbiguousItems: number;
}

export interface CompositionStatistics {
  counts: BaseCounts;
  symbolCounts: SymbolCounts;
  gcFraction: DerivedNumber;
  atFraction: DerivedNumber;
  gcSkew: DerivedNumber;
  atSkew: DerivedNumber;
  shannonBitsPerBase: DerivedNumber;
  kmers: KmerCounts[];
}

export interface AnnotationSummary {
  annotationStatus: RecordSummary['annotationStatus'];
  featureCount: number | null;
  geneCount: number | null;
  cdsCount: number | null;
  countsByType: Record<string, number> | null;
}

export interface CdsTranslationResult {
  datasetRevision: string;
  recordId: string;
  unitId: string;
  featureIds: string[];
  parentId: string | null;
  importedProtein: string | null;
  derivedProtein: string | null;
  derivedStatus: 'ready' | 'unavailable';
  tableId: number | null;
  isPartial: boolean;
  reasonCode: string | null;
  diagnosticCodes: string[];
}

export interface ResistanceAnnotationLink {
  featureId: string;
  sourceFileIds: string[];
  qualifierKey: string;
  originalText: string;
  basis: 'sourceAnnotation' | 'nameMatch';
}
/* ---- 完整视图快照（任务04/07） ---- */

/**
 * A derived value that may legitimately be missing. Consumers must branch on
 * `status` and never substitute 0 for an absent value
 * (`docs/interface-contracts.md:408`).
 */
export type Computation<T> =
  | { status: 'ready'; value: T; reasonCode: null }
  | { status: 'pending' | 'unavailable' | 'error'; value: null; reasonCode: string };

export interface RecordAnalysisSummary {
  composition: CompositionStatistics;
  annotations: AnnotationSummary;
  restrictionCount: number;
  enzymeCatalogVersion: string;
}

/** Per-record restriction page: `total` counts every hit, `items` only this page. */
export interface RestrictionPage {
  total: number;
  offset: number;
  limit: number;
  items: RestrictionHit[];
}

/**
 * One committed view (`docs/interface-contracts.md:379-396`). Everything in a
 * snapshot belongs to the same datasetRevision/record; fields that cannot be
 * computed yet stay explicitly `pending` rather than carrying fabricated zeros.
 */
export interface ViewSnapshot {
  schemaVersion: 1;
  state: ViewState;
  record: RecordSummary;
  detail: SequenceWindow;
  contextIntervals: Interval[];
  detailStatistics: WindowStatistics;
  contextStatistics: WindowStatistics;
  contextComposition: CompositionStatistics;
  contextFeatures: FeaturePage;
  contextRestrictions: RestrictionPage;
  statisticsTiles: StatisticsTile[];
  selectedFeature: Feature | null;
  selectedRestriction: RestrictionHit | null;
  selectedTranslations: Computation<CdsTranslationResult[]>;
  globalAnalysis: Computation<RecordAnalysisSummary>;
  orfs: Computation<OrfResult>;
}

