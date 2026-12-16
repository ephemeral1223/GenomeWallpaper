/**
 * HUD strings (task 05). English is the default (visual-spec §3); Chinese is a
 * full translation of the same keys, never a different layout. Biological data
 * labels (GC, bp, enzyme names, coordinates) stay language-neutral.
 */
export type Locale = 'en' | 'zh';

export interface HudStrings {
  brand: string;
  menu: string[];
  tabs: string[];
  scopeGlobal: string;
  scopeContext: string;
  scopeDetail: string;
  composition: string;
  globalGc: string;
  dinucleotide: string;
  record: string;
  annotation: string;
  currentFeature: string;
  enzymes: string;
  resistance: string;
  length: string;
  topology: string;
  molecule: string;
  strandedness: string;
  format: string;
  revision: string;
  source: string;
  features: string;
  genes: string;
  cds: string;
  transcripts: string;
  noAnnotation: string;
  importedOnly: string;
  resistanceNote: string;
  theoretical: string;
  sites: string;
  cut: string;
  nearest: string;
  mainChain: string;
  window: string;
  context: string;
  focus: string;
  scale: string;
  forward: string;
  reverse: string;
  syncViews: string;
  threeDNote: string;
  globalMap: string;
  localMap: string;
  narrowStats: string;
  gcShare: string;
  gcSkew: string;
  atSkew: string;
  featureDensity: string;
  cdsPanel: string;
  product: string;
  strand: string;
  codons: string;
  protein: string;
  importedMatch: string;
  table: string;
  sequenceDetail: string;
  plus: string;
  minus: string;
  demo: string;
  unclear: string;
  notProvided: string;
  codonStart: string;
  stops: string;
  computedComplement: string;
  residuePreview: string;
  details: string;
  recordSelect: string;
  positionLabel: string;
  go: string;
  detailBp: string;
  contextBp: string;
  travelSpeed: string;
  rotationSpeed: string;
  playing: string;
  paused: string;
  loading: string;
  disconnected: string;
  orf: string;
  orfEnable: string;
  orfTable: string;
  orfMinLength: string;
  orfOff: string;
  orfPending: string;
  orfUnavailable: string;
  orfCandidates: string;
  orfNone: string;
  candidateLabel: string;
  complexity: string;
  bitsPerBase: string;
  kmerLabel: string;
  parts: string;
  parents: string;
  originalAnnotation: string;
  originalLocation: string;
  qualifiers: string;
  resistanceNone: string;
  annotationProvided: string;
  linearOverview: string;
  orientation: string;
  certainty: string;
  definite: string;
  possible: string;
  localSites: string;
  unknownOrder: string;
  noDrawablePart: string;
  nearbyFeatures: string;
  catalog: string;
  sequenceFeatures: string;
  analysisParams: string;
  settings: string;
  importData: string;
  importHint: string;
  autoTravel: string;
  targetFps: string;
  quality: string;
  primaryColor: string;
  labelDensity: string;
  uiScale: string;
  language: string;
  detailSizing: string;
  detailAuto: string;
  detailFixed: string;
  showRestrictionSites: string;
  host: string;
  nativeUnavailable: string;
  saveFailed: string;
  importFailed: string;
}

export const STRINGS: Record<Locale, HudStrings> = {
  en: {
    brand: 'GENOME WALLPAPER',
    menu: ['DATA', 'RECORD', 'SEARCH', 'SETTINGS'],
    tabs: ['OVERVIEW', 'SEQUENCE', 'ANNOTATION', 'ENZYMES', 'CONTEXT'],
    scopeGlobal: 'GLOBAL',
    scopeContext: 'CONTEXT',
    scopeDetail: 'DETAIL',
    composition: 'COMPOSITION',
    globalGc: 'GLOBAL GC',
    dinucleotide: 'DINUCLEOTIDE',
    record: 'RECORD',
    annotation: 'ANNOTATION',
    currentFeature: 'CURRENT FEATURE',
    enzymes: 'RESTRICTION ENZYMES',
    resistance: 'ANTIBIOTIC-RESISTANCE ANNOTATION',
    length: 'LENGTH',
    topology: 'TOPOLOGY',
    molecule: 'MOLECULE',
    strandedness: 'STRANDEDNESS',
    format: 'SOURCE FORMAT',
    revision: 'REVISION',
    source: 'SOURCE',
    features: 'FEATURES',
    genes: 'GENES',
    cds: 'CDS',
    transcripts: 'TRANSCRIPTS',
    noAnnotation: 'No annotation provided',
    importedOnly: 'imported annotation only',
    resistanceNote: 'gene name is not proof of a resistance phenotype',
    theoretical: 'theoretical recognition / cut sites',
    sites: 'SITES',
    cut: 'CUT',
    nearest: 'NEAREST',
    mainChain: 'MAIN CHAIN · B-DNA VIEW',
    window: 'WINDOW',
    context: 'CONTEXT',
    focus: 'FOCUS',
    scale: 'SCALE',
    forward: 'FORWARD',
    reverse: 'REVERSE',
    syncViews: 'SYNC DNA VIEWS',
    threeDNote: 'Idealized sequence-linked schematic',
    globalMap: 'GLOBAL MAP',
    localMap: 'LOCAL MAP',
    narrowStats: 'NEIGHBOURHOOD STATISTICS',
    gcShare: 'GC SHARE',
    gcSkew: 'GC SKEW',
    atSkew: 'AT SKEW',
    featureDensity: 'FEATURE DENSITY',
    cdsPanel: 'CDS / CODON',
    product: 'PRODUCT',
    strand: 'STRAND',
    codons: 'CODONS',
    protein: 'PROTEIN',
    importedMatch: 'IMPORTED vs COMPUTED',
    table: 'TABLE',
    sequenceDetail: 'SEQUENCE DETAIL',
    plus: 'PLUS',
    minus: 'MINUS',
    demo: 'DEMO',
    unclear: 'not computable',
    notProvided: 'not provided',
    codonStart: 'CODON START',
    stops: 'STOPS',
    computedComplement: 'COMPUTED COMPLEMENT',
    residuePreview: 'RESIDUE PREVIEW · ≤48 aa',
    details: 'DETAILS ↗',
    recordSelect: 'SELECT RECORD',
    positionLabel: 'POSITION',
    go: 'GO',
    detailBp: 'DETAIL bp',
    contextBp: 'CONTEXT bp',
    travelSpeed: 'TRAVEL bp/s',
    rotationSpeed: 'ROTATE °/s',
    playing: 'PLAYING',
    paused: 'PAUSED',
    loading: 'LOADING',
    disconnected: 'BRIDGE DISCONNECTED',
    orf: 'ORF ANALYSIS',
    orfEnable: 'ORF',
    orfTable: 'TABLE',
    orfMinLength: 'MIN nt',
    orfOff: 'off · candidate ORFs never count as genes or CDS',
    orfPending: 'waiting for the analysis result',
    orfUnavailable: 'not available',
    orfCandidates: 'CANDIDATES',
    orfNone: 'no candidate above threshold',
    candidateLabel: 'candidate',
    complexity: 'COMPLEXITY',
    bitsPerBase: 'bits/base',
    kmerLabel: 'TOP DINUCLEOTIDE',
    parts: 'SEGMENTS',
    parents: 'PARENTS',
    originalAnnotation: 'ORIGINAL ANNOTATION',
    originalLocation: 'RAW LOCATION',
    qualifiers: 'QUALIFIERS',
    resistanceNone: 'no resistance-related annotation imported',
    annotationProvided: 'annotation provided',
    linearOverview: 'LINEAR OVERVIEW',
    orientation: 'ORIENT',
    certainty: 'CERT',
    definite: 'definite',
    possible: 'possible',
    localSites: 'LOCAL',
    unknownOrder: 'biological order not determinable from source',
    noDrawablePart: 'no drawable segment',
    nearbyFeatures: 'NEARBY FEATURES',
    catalog: 'CATALOG',
    sequenceFeatures: 'SEQUENCE FEATURES',
    analysisParams: 'PARAMETERS',
    settings: 'SETTINGS',
    importData: 'IMPORT DATA',
    importHint: 'NATIVE CONTROLLER ONLY',
    autoTravel: 'AUTO TRAVEL',
    targetFps: 'TARGET FPS',
    quality: 'QUALITY',
    primaryColor: 'THEME COLOUR',
    labelDensity: 'LABEL DENSITY',
    uiScale: 'UI SCALE',
    language: 'LANGUAGE',
    detailSizing: 'DETAIL SIZING',
    detailAuto: 'AUTO',
    detailFixed: 'FIXED',
    showRestrictionSites: 'RESTRICTION SITES',
    host: 'HOST',
    nativeUnavailable: 'Import is available in the desktop controller only.',
    saveFailed: 'SETTINGS NOT SAVED',
    importFailed: 'IMPORT FAILED',
  },
  zh: {
    brand: '基因组壁纸',
    menu: ['数据', '记录', '搜索', '设置'],
    tabs: ['概览', '序列', '注释', '酶切', '邻域'],
    scopeGlobal: '全局',
    scopeContext: '邻域',
    scopeDetail: '细节',
    composition: '碱基组成',
    globalGc: '全局 GC',
    dinucleotide: '二核苷酸',
    record: '记录',
    annotation: '注释',
    currentFeature: '当前特征',
    enzymes: '限制酶',
    resistance: '抗性相关注释',
    length: '长度',
    topology: '拓扑',
    molecule: '分子类型',
    strandedness: '链型',
    format: '来源格式',
    revision: '数据版本',
    source: '来源',
    features: '特征',
    genes: '基因',
    cds: 'CDS',
    transcripts: '转录本',
    noAnnotation: '未提供注释',
    importedOnly: '仅展示导入注释',
    resistanceNote: '基因名称不能证明耐药表型',
    theoretical: '理论识别／切割位点',
    sites: '位点数',
    cut: '切口',
    nearest: '最近',
    mainChain: '主链 · B-DNA 视图',
    window: '窗口',
    context: '邻域',
    focus: '焦点',
    scale: '比例',
    forward: '正向',
    reverse: '反向',
    syncViews: '同步 DNA 视图',
    threeDNote: '与序列关联的理想化结构示意',
    globalMap: '全局图谱',
    localMap: '局部图谱',
    narrowStats: '邻域统计',
    gcShare: 'GC 含量',
    gcSkew: 'GC skew',
    atSkew: 'AT skew',
    featureDensity: '特征密度',
    cdsPanel: 'CDS／密码子',
    product: '产物',
    strand: '方向',
    codons: '密码子数',
    protein: '蛋白',
    importedMatch: '导入 vs 本地',
    table: '密码表',
    sequenceDetail: '序列详情',
    plus: '正链',
    minus: '负链',
    demo: '演示数据',
    unclear: '不可计算',
    notProvided: '未提供',
    codonStart: '起始偏移',
    stops: '终止',
    computedComplement: '计算补链',
    residuePreview: '残基预览 · ≤48 aa',
    details: '详情 ↗',
    recordSelect: '选择记录',
    positionLabel: '位置',
    go: '前往',
    detailBp: '窗口长度（bp）',
    contextBp: '邻域 bp',
    travelSpeed: '游览 bp/s',
    rotationSpeed: '旋转 °/s',
    playing: '播放中',
    paused: '已暂停',
    loading: '加载中',
    disconnected: '桥已断连',
    orf: 'ORF 分析',
    orfEnable: 'ORF',
    orfTable: '密码表',
    orfMinLength: '最小 nt',
    orfOff: '关闭 · 候选 ORF 不计入基因或 CDS',
    orfPending: '等待分析结果',
    orfUnavailable: '不可用',
    orfCandidates: '候选',
    orfNone: '没有超过阈值的候选',
    candidateLabel: '候选',
    complexity: '复杂度',
    bitsPerBase: 'bit/碱基',
    kmerLabel: '高频二核苷酸',
    parts: '片段',
    parents: '父级',
    originalAnnotation: '原始注释',
    originalLocation: '原始位置',
    qualifiers: '限定符',
    resistanceNone: '未导入抗性相关注释',
    annotationProvided: '已提供注释',
    linearOverview: '线性概览',
    orientation: '方向',
    certainty: '确定性',
    definite: '确定',
    possible: '可能',
    localSites: '局部',
    unknownOrder: '无法从来源确定生物学顺序',
    noDrawablePart: '无可绘制片段',
    nearbyFeatures: '邻近特征',
    catalog: '目录',
    sequenceFeatures: '序列特征',
    analysisParams: '参数',
    settings: '设置',
    importData: '导入数据',
    importHint: '仅桌面控制窗口',
    autoTravel: '自动移窗',
    targetFps: '目标帧率',
    quality: '画质',
    primaryColor: '整体配色',
    labelDensity: '标签密度',
    uiScale: '界面缩放',
    language: '语言',
    detailSizing: '细节窗口',
    detailAuto: '自动',
    detailFixed: '固定',
    showRestrictionSites: '限制酶位点',
    host: '宿主',
    nativeUnavailable: '导入仅在桌面控制窗口中可用。',
    saveFailed: '设置未保存',
    importFailed: '导入失败',
  },
};

const LOCALE_ATTR: Record<Locale, string> = { en: 'en', zh: 'zh-CN' };

export function htmlLang(locale: Locale): string {
  return LOCALE_ATTR[locale];
}
