# 公共接口契约 v1（执行澄清版 2026-10-31）

2026-11-04用户修订：WE与独立版分别独立使用；WE直接File API导入、数据本机缓存，真实WE选择器/缓存恢复待实测。本轮帧率与默认游览修订见§4；§8桥保留为原生内部/诊断接口，WE产品流程不再依赖它。历史任务状态以最新交付为准。

本文件是跨模块字段、版本、数据通道和测试入口的唯一真源。实现时生成对应TypeScript类型；其他文档中的示意代码不得形成第二套DTO。科学细节见[科学契约](scientific-contract.md)，视觉参数见[视觉规范](visual-spec.md)。

本轮只修订文档。类型定义是实施目标，不表示现有源码已符合；任务00仍未放行。新增字段和消息由其所属任务实施，禁止把既有包003当成此版接口的验收证据。

## 1. 通用约定

- `schemaVersion: 1`为数据结构版本；后续不兼容修改必须升版。
- `datasetRevision`为不可变数据快照ID；更换序列、导入注释或数据层语义后产生新值。ORF等独立分析参数使用analysisRevision，不重写原数据快照。
- `viewRevision`为当前页面的递增整数；改变record、focus、窗口、选择时增加。
- `navCommandSeq`为同一bridgeInstanceId内控制窗口发出的递增导航命令序号。轮询同一状态不能反复重设游标；跨宿主重启规则见本机桥章节。
- ID是不透明字符串，不能解析成磁盘路径或用用户显示名称充当唯一键。
- 序列为大写IUPAC ASCII，一字节一个符号；不含空白，不默默把U变T。
- 所有序列区间为0-based半开；所有UI坐标另行格式化成1-based包含端点。
- JSON无法计算值用`null`加原因；不能用NaN、Infinity、-1或空字符串冒充有效值。
- 单位写入字段名或显式元数据；禁止含义不明的`position`和`value`。
- 大整数规模在v1安全整数范围内；计数不使用可能溢出的16位整数。

## 2. 标准数据类型

以下是最低必需结构。实现允许增加内部索引，不允许修改这些语义。

```ts
type Topology = 'linear' | 'circular' | 'unknown';
type Strand = '+' | '-' | '.' | '?';
type EvidenceKind = 'imported' | 'computed' | 'candidate';

interface Interval { start: number; end: number } // 0 <= start < end <= N
interface Diagnostic {
  code: string;
  severity: 'info' | 'warning' | 'error';
  message: string;
  sourceFileId?: string;
  line?: number;
  recordId?: string;
  featureId?: string;
  details?: Record<string, string | number | boolean | null>;
}
interface SourceFile {
  id: string;
  displayName: string; // 不保存完整个人绝对路径到公开数据包
  format: 'fasta' | 'genbank' | 'gff3';
  byteLength: number;
  sha256: string;
}
interface RecordSummary {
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
interface DatasetManifest {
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
```

### Location与feature

```ts
type LocationNode =
  | { kind: 'range'; start: number; end: number;
      startFuzz: 'exact' | 'before' | 'after' | 'unknown';
      endFuzz: 'exact' | 'before' | 'after' | 'unknown' }
  | { kind: 'between'; boundary: number; raw: string }
  | { kind: 'join' | 'order'; children: LocationNode[] }
  | { kind: 'complement'; child: LocationNode }
  | { kind: 'remote'; accession: string; child: LocationNode | null }
  | { kind: 'unsupported'; raw: string; reasonCode: string };

interface SourceFeaturePart {
  id: string;
  partIndices: number[]; // 引用Feature.parts；同一原始GFF3行跨原点可引用两段
  phase: 0 | 1 | 2 | null; // 原始CDS片段唯一phase来源
  sourceFileId: string;
  sourceLine: number | null;
}
interface FeaturePart extends Interval {
  sourcePartId: string | null;
  strand: Strand;
  phase: 0 | 1 | 2 | null; // 兼容绘图字段；显示拆段不能据此逐段裁切
  partialStart: boolean;
  partialEnd: boolean;
}
interface Feature {
  id: string;
  recordId: string;
  type: string;
  label: string;
  parentIds: string[];
  location: LocationNode;
  rawLocation: string | null;
  parts: FeaturePart[];             // 用于绘图和索引
  sourceParts: SourceFeaturePart[];  // 原始片段与显示片段的关联；非GFF3可为空
  biologicalPartOrder: number[] | null; // 引用parts索引；未知时不猜
  strand: Strand;
  qualifiers: Record<string, string[]>;
  evidence: EvidenceKind;
  sourceFileIds: string[];
  extractionStatus: 'exact' | 'partial' | 'unsupported';
  diagnosticCodes: string[];
}
```

AST可以保存超出首版可计算范围的结构。不能因`parts`存在就认为远程/模糊/`order`位置可精确提取。GFF3无需伪造原始GenBank位置字符串；保留原始行与标准结构，`rawLocation=null`可接受。

strandedness必须按源字段保留：double可亮双链；single只把参考链画为已知链，补链若展示则灰色虚线并标“COMPUTED COMPLEMENT”；unknown采用参考链＋计算补链，并显示“STRANDEDNESS UNKNOWN”。不能根据名字含plasmid或为了画面效果擅自改成double。topology unknown采用未闭合概览线和“TOPOLOGY UNKNOWN”，不宣称已知linear。

统一label优先级：显式`label`→`gene`→`Name`→`locus_tag`→原始ID→`type + UI坐标`。取第一个非空文本值，保留其他原始字段；不要把数据库记录的显示名当唯一ID。抗性候选展示规则须保留命中的原字段和原文，不能把名称匹配改写成已证实耐药。

### 解析器统一出口（任务02）

```ts
interface ParsedRecord {
  summary: RecordSummary;
  sequence: Uint8Array;
  features: Feature[];
  rawMetadata: Record<string, string[]>; // description/organism等原字段；没有则省略key
}
interface ParsedDataset {
  manifest: DatasetManifest;
  records: ParsedRecord[];
  diagnostics: Diagnostic[];
}
type ImportResult =
  | { status: 'success'; dataset: ParsedDataset; diagnostics: Diagnostic[] }
  | { status: 'error' | 'cancelled'; dataset: null; diagnostics: Diagnostic[] };
```

manifest.records与records逐ID对应且不重复；sequence.byteLength等于lengthBp。所有必要校验失败时返回error，不能把一半可读记录提交为成功。可保真的unsupported位置可带warning成功，但其派生能力必须不可用。警告与dataset.diagnostics一致，不静默丢弃。此类型是内存/Worker传输结果，不直接JSON序列化Uint8Array后写进manifest；持久化按第6节分离条目。

GFF3原始CDS一行拆两个绘图片段时，两段sourcePartId相同，由一个SourceFeaturePart关联，phase只应用一次。未拆段时phase可以镜像到FeaturePart.phase；拆段时镜像字段为null，以sourceParts为准。GenBank按location树/codon_start处理，不伪造GFF3 phase。sourcePart关联用于保真，1,000,000片段护栏仍计规范化location片段，不改为原始行数。

### 序列与统计

```ts
interface SequenceWindow {
  datasetRevision: string;
  recordId: string;
  intervals: Interval[]; // 跨原点时两个区间，顺序与显示一致
  sequence: Uint8Array; // ASCII
}
interface BaseCounts {
  lengthBp: number;
  a: number; c: number; g: number; t: number;
  ambiguous: number;
}
interface DerivedNumber {
  value: number | null;
  reasonCode: string | null;
}
interface WindowStatistics {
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
```

`counts`求和必须等于`lengthBp`。A/T/G/C/AMBIG条形图分母为总长；`gcFraction`分母为ACGT总数，UI必须明确区分。

统计基础bin为256bp，level L对应`256 * 4^L`bp。每个tile保存最多256个连续bin；最后一bin保留实际长度。聚合counts，派生比值查询时计算；不得平均GC百分比。

```ts
interface StatisticsTile {
  schemaVersion: 1;
  datasetRevision: string;
  recordId: string;
  level: number;
  tileIndex: number;
  binSizeBp: number;
  bins: Array<{ start: number; end: number; counts: BaseCounts }>;
}
interface FeaturePage {
  schemaVersion: 1;
  datasetRevision: string;
  recordId: string;
  total: number;
  offset: number;
  limit: number;
  items: Feature[];
}
```

tile首个bin全局编号为tileIndex×256，start=编号×binSizeBp，end=min(N,start+binSizeBp)。不生成start>=N的bin；请求超出最后tile返回404。level/tileIndex必须非负安全整数，level上限为足以用一个bin覆盖本record的最小层级。每bin的counts.lengthBp=end-start。

### 扩展统计、注释与翻译出口（任务01/03）

```ts
type IupacBase = 'A'|'C'|'G'|'T'|'R'|'Y'|'S'|'W'|'K'|'M'|'B'|'D'|'H'|'V'|'N';
type SymbolCounts = Record<IupacBase, number>;
interface KmerCounts {
  k: 2 | 3;
  counts: Record<string, number>; // 固定ACGT字典序的16/64个key，包括0
  validItems: number;
  skippedAmbiguousItems: number;
}
interface CompositionStatistics {
  counts: BaseCounts;
  symbolCounts: SymbolCounts;
  gcFraction: DerivedNumber;
  atFraction: DerivedNumber;
  gcSkew: DerivedNumber;
  atSkew: DerivedNumber;
  shannonBitsPerBase: DerivedNumber;
  kmers: KmerCounts[];
}
interface AnnotationSummary {
  annotationStatus: RecordSummary['annotationStatus'];
  featureCount: number | null;
  geneCount: number | null;
  cdsCount: number | null;
  countsByType: Record<string, number> | null;
}
interface CdsTranslationResult {
  datasetRevision: string;
  recordId: string;
  unitId: string; // 派生翻译单位ID，不是来源feature ID
  featureIds: string[]; // 参与本单位的来源CDS feature ID，去重且顺序稳定
  parentId: string | null; // 按Parent聚合时为该Parent ID；独立CDS为null
  importedProtein: string | null;
  derivedProtein: string | null; // 产品值不带单个末端stop；不抹掉内部stop
  derivedStatus: 'ready' | 'unavailable';
  tableId: number | null;
  isPartial: boolean;
  reasonCode: string | null;
  diagnosticCodes: string[];
}
interface ResistanceAnnotationLink {
  featureId: string;
  sourceFileIds: string[];
  qualifierKey: string;
  originalText: string;
  basis: 'sourceAnnotation' | 'nameMatch';
}
```

CompositionStatistics不重复携带区间，由调用方的明确scope或SequenceWindow给定；统计分母和k-mer边界以科学契约为准。AnnotationSummary在notProvided时计数为null；provided的已提供集合可以为0；partial的数只统计已提供条目并必须带partial提示。ResistanceAnnotationLink仅定位原文，不添加抗性表型或置信百分数。模糊密码子未定义可靠派生时返回unavailable及`AMBIGUOUS_CODON`，保留importedProtein，不随机展开也不擅自输出X。

CdsTranslationResult按翻译单位返回：同一record内一个Parent下多个CDS实体聚合为一个单位；多Parent的CDS分别参与各Parent单位。独立CDS的parentId=null、featureIds为该CDS；共享ID多行已归并成一个来源feature，不按行重复列ID。unitId是稳定的派生单位身份，不能填入来源Feature.id或作为新Feature回写；featureIds及parentId必须能追溯真实来源。翻译单位数与gene/CDS实体数分别计数。

同一单位若存在多个导入protein来源，按科学契约只归一空白及单个末端stop后比较；相同值可以作为importedProtein，冲突时importedProtein=null并记录`IMPORTED_TRANSLATION_CONFLICT`诊断。不得任取一个、拼接成一个蛋白或覆盖原qualifier；各来源feature/字段/原文保留在ParsedRecord.features与诊断证据中。本地derivedProtein仍按独立提取、phase和密码表规则计算，不能借导入值冲突猜测或修复阅读框。

### 酶切

```ts
interface RestrictionEnzyme {
  id: string;
  name: string;
  recognitionIupac: string;
  topCutOffset: number;
  bottomCutOffset: number;
  source: string;
  sourceVersion: string;
}
interface RestrictionHit {
  id: string;
  recordId: string;
  enzymeId: string;
  recognitionStart: number;  // [0,N)，按参考链坐标
  recognitionLengthBp: number;
  orientation: '+' | '-';
  certainty: 'definite' | 'possible';
  topCutBoundary: number;   // 线性可在[0,N]之外，此时标注outOfBounds
  bottomCutBoundary: number;
  outOfBounds: boolean;
}
```

“top”始终指导入参考链，不随feature方向换含义。环状cut规范化到`[0,N)`；线性保留外部原值并标记。反向motif偏移映射及端点显示见科学契约。

### ORF候选分析

v1提供计算入口，默认关闭，位于控制窗口的分析选项，不作为已知基因。这里的默认密码表是显式分析预设，不是物种推断。

```ts
interface AnalysisOptions {
  orfEnabled: boolean;       // default false
  orfTableId: 1 | 11;        // default 11，用户可切1
  orfMinLengthNt: 90;        // v1固定；包括起始和终止密码子
}
interface OrfCandidate {
  id: string;
  recordId: string;
  strand: '+' | '-';
  frame: 0 | 1 | 2;
  intervals: Interval[];     // 5′→3′片段顺序；负链每段各RC后拼接
  lengthNt: number;
  tableId: 1 | 11;
  startCodon: string;
  stopCodon: string;
  evidence: 'candidate';
}
interface OrfResult {
  datasetRevision: string;
  analysisRevision: string;
  recordId: string;
  status: 'disabled' | 'ready' | 'error';
  candidates: OrfCandidate[];
  reasonCode: string | null;
}
```

analysisRevision由输入datasetRevision、分析参数和算法版本生成。切换ORF不重写原序列快照；旧分析结果不能覆盖新参数结果。候选不混入gene/CDS数，默认不挤占导入注释标签。算法及环状/模糊规则见科学契约。

## 3. ViewState与控制命令

```ts
interface ViewState {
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
interface NavigationCommand {
  navCommandSeq: number;
  datasetRevision: string;
  recordId: string;
  focusBp: number;
  selectedFeatureId: string | null;
  selectedRestrictionId: string | null;
  pauseTravel: boolean;
}
```

默认16:9细节窗口56bp、固定模式允许8–112bp；实际长度夹到record长度，窗口不重复覆盖同一短分子。大于112bp的基因/选区通过context轨道和统计LOD表示，不把大量bp压成112根假“单碱基”横杆。逐碱基rung上限112，不能由执行AI擅自提高。

`detailSizing='auto'`时，实际数量为`min(N,112,max(8,round(56*(viewportWidth/viewportHeight)/(16/9))))`；16:9为56、3440×1440为75、5120×1440为112。fixed时使用设置中的detailWindowBp并夹到N。ViewState保存实际数量。测试harness显式detailWindowBp覆盖auto；超宽适配截图另记录auto求值场景。

focus为细节窗口的中心参考坐标；左端采用`focusBp - floor((actualDetailBp-1)/2)`。线性窗口平移至合法范围；环状窗口按需拆两段。主/补链标签使用同一规范，不在不同面板各取不同中心。

2026-11-05补充：视觉层可在已提交窗口上以小数bp连续平移，但不能把小数写入科学focus、增加科学位置或伪造查询。刻度和分子共用同一实际绘制帧与位移时钟；整数提交扣除已移动的距离，不重启150ms后停止的动画。手动定位重置游览余数，暂停/恢复保留当前位移且不追赶暂停时间；线性端点和短记录完整窗口不得漂移。该内部呈现量不新增公共DTO字段；窗口点击按显示偏移映射回合法整数位置。

仅相机旋转不增加viewRevision，不请求科学重算。游览每≤100ms提交最新整数focus并增加viewRevision；各图表使用最后完整快照。点击feature等明确导航命令默认暂停游览。

### 完整视图快照与交互出口（任务04/07）

```ts
type Computation<T> =
  | { status: 'ready'; value: T; reasonCode: null }
  | { status: 'pending' | 'unavailable' | 'error'; value: null; reasonCode: string };
interface RecordAnalysisSummary {
  composition: CompositionStatistics;
  annotations: AnnotationSummary;
  restrictionCount: number;
  enzymeCatalogVersion: string;
}
interface ViewSnapshot {
  schemaVersion: 1;
  state: ViewState;
  record: RecordSummary;
  detail: SequenceWindow;
  contextIntervals: Interval[];
  detailStatistics: WindowStatistics;
  contextStatistics: WindowStatistics;
  contextComposition: CompositionStatistics;
  contextFeatures: FeaturePage;
  contextRestrictions: { total: number; offset: number; limit: number; items: RestrictionHit[] };
  statisticsTiles: StatisticsTile[];
  selectedFeature: Feature | null;
  selectedRestriction: RestrictionHit | null;
  selectedTranslations: Computation<CdsTranslationResult[]>;
  globalAnalysis: Computation<RecordAnalysisSummary>;
  orfs: Computation<OrfResult>;
}
type ViewAction =
  | { type: 'selectRecord'; recordId: string }
  | { type: 'navigate'; command: NavigationCommand }
  | { type: 'seek'; focusBp: number }
  | { type: 'selectFeature'; featureId: string }
  | { type: 'selectRestriction'; restrictionId: string }
  | { type: 'setWindows'; detailWindowBp: number; contextWindowBp: number }
  | { type: 'setPlaying'; playing: boolean }
  | { type: 'travelTick'; elapsedSeconds: number };
```

- Snapshot是一次提交单位。state、sequence、统计、feature、hit和tile必须属于同一datasetRevision/record，并分别符合其声明的detail/context/tile或全局范围；不同范围不要求区间相同。viewRevision从请求原样返回。数据未齐时保留上个完整快照并显示loading，不能拼接新DNA和旧标签。globalAnalysis/orfs允许显式pending，该字段没有数值时UI不造0；它们完成后发布同一视图身份的新完整快照，不局部绕过提交入口。
- FeaturePage/酶分页的total表示完整命中数，items只是明确分页；面板不能用items.length冒充总数。不同面板需要额外页时由同一查询协调器合并，不各自保留另一套游标。
- selectedTranslations返回选中feature参与的全部翻译单位：选中CDS时匹配featureIds，选中Parent时匹配parentId；multiParent不能只返回第一个单位。没有选择或无相应单位时为ready的空数组；有单位但不可派生时保留该单位的unavailable结果，不以空数组冒充无单位。此字段中的每个结果必须属于当前datasetRevision/record。
- selectRecord从focus0开始、清除选择并暂停；seek、selectFeature、selectRestriction、手动拖动和navigate默认暂停，navigate明确pauseTravel=false时可保留游览。setWindows保留当前playing状态。setPlaying和设置变化进入同一reducer；实际科学视野/选择改变才递增viewRevision。
- selectFeature定位到biologicalPartOrder首个可绘片段的5′首碱基（负链end-1，正链start）。未知顺序时取可绘片段最小start，标明不能确定生物起点；没有可绘片段只展开详情，不编造坐标。selectRestriction定位recognitionStart，切口另画，不混同起点。query返回的selected对象按ID完整取得，不限于当前分页。
- travelTick累计小数bp，按≤10Hz更新整数focus；linear/unknown到N-1时停止，circular才取模。相机旋转和hover不进入此action，也不增加科学revision。外部navigate先按bridge实例/seq去重，再交reducer；reducer本身不猜网络状态。
- 开关ORF是AnalysisOptions/analysisRevision通道；不改变datasetRevision。单独global分析工作不能让已提交用户数据被演示替换。

## 4. 设置及优先级

```ts
interface WallpaperSettings {
  schemaVersion: 1;
  locale: 'en' | 'zh-CN';
  autoTravel: boolean;
  travelBpPerSecond: number;
  rotationDegPerSecond: number;
  detailSizing: 'auto' | 'fixed';
  detailWindowBp: number;
  contextWindowBp: number;
  targetFps: 15 | 30 | 60 | 90 | 120 | 144 | 165 | 180 | 240;
  quality: 'low' | 'medium' | 'high';
  primaryColor: string; // #RRGGBB
  labelDensity: 'low' | 'standard' | 'high';
  showGenes: boolean;
  showResistanceAnnotations: boolean;
  showRestrictionSites: boolean;
  uiScale: number;
}
```

默认具名设置：

```ts
const defaultSettings: WallpaperSettings = {
  schemaVersion: 1, locale: 'en', autoTravel: true,
  travelBpPerSecond: 2, rotationDegPerSecond: 24,
  detailSizing: 'auto', detailWindowBp: 56, contextWindowBp: 2048,
  targetFps: 60, quality: 'medium', primaryColor: '#70D0F0',
  labelDensity: 'standard', showGenes: true,
  showResistanceAnnotations: true, showRestrictionSites: true, uiScale: 1,
};
```

范围：游览0–1000bp/s，旋转-90–90°/s，detail8–112，context256–65536，uiScale0.75–1.5。小record窗口取实际长度；数据量不为设置上限扩张。非法设置报告并回退该项缺省；0/false合法。

优先级按宿主划分：

- WE：缺省→WE持久属性→当前仪表盘有效patch；仪表盘设置用于本次运行，长期保存请用WE属性。独立控制窗口不参与WE的数据选择、设置或导航。
- 独立版：缺省→该显示器已保存设置→当前窗口有效patch。
- 浏览器：缺省→明确保存的预览设置；与WE设置完全独立。
- 测试构建：测试场景的显式值覆盖以上设置，不写入用户配置。

WE全局fps进一步约束targetFps。暂停不等于把用户autoTravel永久改成false；恢复按暂停前状态继续并重设时钟。

WE属性key固定为`locale,autotravel,travelspeed,rotationspeed,detailsizing,detailbp,contextbp,targetfps,quality,primarycolor,labeldensity,showgenes,showresistance,showrestriction,uiscale`。旧datasource/bridgeurl不再解析，旧持久属性不能自动启动桥。属性映射集中在WE adapter，core不认识这些key。targetfps的combo值为十进制整数字符串，兼容旧数值；只接受列举档位。detailbp只在fixed模式控制实际窗口，设置界面须说明。

### WE适配的准确形态（任务00/08）

WE项目先恢复该项目本机缓存，无缓存则离线演示。仪表盘使用标准File API直接选择GenBank/FASTA/FASTA+GFF3，同一共享Worker解析和事务commit。使用独立的IndexedDB `genome-wallpaper-we`；启动探测不可用时明确显示“仅本次运行”，演示与内存导入仍可用。已选持久后提交失败不得静默转内存或报告保存成功，旧数据继续有效。WE实际CEF选文件、重启持久化须单列验证，不能以Edge代替。官方file属性只记录图片/视频，不假设支持DNA扩展名。用户原始文件不进入Workshop项目。

保留显式诊断`?bridge=`及原生内部协议；诊断地址仅接受原文规范形态`http://127.0.0.1:<1024..65535>/v1/<64个小写hex>/`，不接受用户信息、query、fragment、localhost、编码路径变体或其它主机。该接口不再出现在WE标准属性或用户使用步骤中。

早注册适配器的最小示例（示意边界，不将此段直接当完整应用）：

```js
const early = [];
let dispatch = null;
const deliver = (kind, value) => dispatch ? dispatch(kind, value) : early.push([kind, value]);
window.wallpaperPropertyListener = {
  applyUserProperties(patch) { deliver('properties', patch); },
  applyGeneralProperties(patch) { deliver('general', patch); },
  setPaused(paused) { deliver('pause', paused); }
};
// DOM、状态和adapter准备好后：
dispatch = applyHostEvent; // 应用自己的集中适配入口
for (const [kind, value] of early.splice(0)) dispatch(kind, value);
```

applyUserProperties收到的是`{travelspeed:{value:0},autotravel:{value:false}}`等包装对象。仅对patch自有key解包并校验，保留其它已有设置；不要用`value || default`。WE颜色值是空格分隔的0..1 RGB字符串，adapter验证三分量后转成公共#RRGGBB；不能直接把WE值作为CSS或用公共hex反向假定WE发送hex。general.fps是宿主上限，实际draw≤min(targetFps,hostFps)，必须跳过绘制而非只改FPS文字。setPaused/隐藏/手动/锁屏等原因用独立原因集合，移除一个原因不能解除其它原因。恢复重设时间基准，autoTravel的用户偏好不被暂停改写。

uiScale只改变文字、图标与交互盒尺寸，不再乘整屏布局/锚线/DNA模型。字号遵守用户2026-11-02修订：中文HUD正文及右下图表12px最低值，独立详情浮层14px；右下主画面与顶部组成caption同号；容量不足用省略、减少可见行和详情，不把布局挤出面板。布局计算和其它字号仍以视觉规范为准。

## 5. Worker协议

```ts
interface WorkerRequest<T> {
  schemaVersion: 1;
  requestId: number;
  datasetRevision: string;
  viewRevision: number;
  operation: 'parse' | 'analyse' | 'queryWindow' | 'buildTiles' | 'cancel';
  payload: T;
}
interface WorkerReply<T> {
  schemaVersion: 1;
  requestId: number;
  datasetRevision: string;
  viewRevision: number;
  status: 'progress' | 'success' | 'error' | 'cancelled';
  payload?: T;
  error?: { code: string; message: string };
}
```

- requestId唯一递增，取消作用于指定requestId。
- parse尚无正式revision时使用临时import ID，成功后提交新datasetRevision，不能覆盖现有快照。
- 序列ArrayBuffer使用transfer，发送方不能继续读取已转移buffer；必要的源副本归属必须明确。
- 新revision使旧请求无效；取消与过期是正常结果，不能弹成损坏数据。
- Worker不能直接改DOM或用户持久设置。
- G0先验证经典Worker URL；若失败，只能使用G0验证过并记录的替代构建，不允许弱AI自动切架构。

2026-11-04实现说明：上述类型仍是dispatcher、WorkerClient/WorkerLike和调度器之间的逻辑协议，queryWindow的消费者始终收到完整ViewSnapshot。浏览器专用传输适配器内部以`snapshot-v1`复用不可变全局数据，在进入调度器前恢复原WorkerReply；该载体不是新增公共操作/DTO或宿主桥消息。先解码所有包（包括过期包）再做原有revision过滤；按数据/记录核验base，缺base进入Worker恢复，不能把差量对象交给消费者。未编码的测试transport继续使用原协议。

### Worker操作的payload与所有权（唯一映射）

```ts
interface ParsePayload {
  files: Array<{ sourceFileId: string; displayName: string; bytes: ArrayBuffer }>;
}
interface QueryWindowPayload {
  state: ViewState;
  analysisOptions: AnalysisOptions;
  analysisRevision: string;
  enzymeCatalogVersion: string;
  featureOffset: number;
  featureLimit: number; // 默认200，最多1000
  restrictionOffset: number;
  restrictionLimit: number; // 同分页边界
}
type AnalysePayload =
  | { kind: 'probe'; buffer: ArrayBuffer }
  | { kind: 'attachDataset'; dataset: ParsedDataset }
  | { kind: 'record'; recordId: string; options: AnalysisOptions;
      analysisRevision: string; enzymeCatalogVersion: string };
type AnalyseResult =
  | { kind: 'probe'; buffer: ArrayBuffer; length: number; checksum: number; elapsedMs: number }
  | { kind: 'attachDataset'; datasetRevision: string }
  | { kind: 'record'; recordId: string; analysisRevision: string;
      summary: RecordAnalysisSummary; orfs: OrfResult };
interface BuildTilesPayload { recordId: string }
interface BuildTilesResult { recordId: string; tiles: StatisticsTile[] }
interface CancelPayload { targetRequestId: number }
interface WorkerProgress { stage: string; completed: number; total: number | null }
```

| operation | payload | success payload | 所有权与失败 |
|---|---|---|---|
| parse | ParsePayload | ImportResult | 成功ParsedDataset.sequence的buffer转交主线程导入协调器；失败不改变旧数据 |
| analyse | AnalysePayload | AnalyseResult | probe仅G0；attachDataset转交驻留序列给Worker；record从驻留数据计算 |
| queryWindow | QueryWindowPayload | ViewSnapshot | 返回小窗口/分页结果的新buffer；不detach驻留参考序列 |
| buildTiles | BuildTilesPayload | BuildTilesResult | 从驻留记录生成；tile条目分批progress传输，success确认结果；不得为查询复制20Mb |
| cancel | CancelPayload | `{targetRequestId:number,accepted:boolean}` | cancel请求自有新requestId，payload指原请求；原请求结束status=cancelled |

进度统一status=progress/payload=WorkerProgress；buildTiles若分批返回tile，用progress的payload `{stage,completed,total,tiles:StatisticsTile[]}`（tiles扩展只限buildTiles）。已返回的tile在完整成功前不可激活。取消已完成请求accepted=false，不回滚已提交快照；若Worker已拥有原请求buffer，cancelled必须在payload返还该buffer或明确由Worker释放，不能读取detached旧引用。解析错误可用success外壳承载ImportResult.status=error（预期输入错误）；Worker自身异常才用外壳error，客户端都必须处理。

2026-11-01审核消歧：CancelPayload的目标字段统一为targetRequestId；此前类型块的requestId与上表/正文含义冲突。外壳requestId仍是本次cancel请求自己的新ID。这是规格笔误修正，不把已有targetRequestId实现列为执行缺陷。

parse→导入协调器验证/保存→原子commit→analyse attachDataset移交驻留是唯一初始所有权路径。协调器写盘尚未完成时不能先把sequence transfer走；提交后主线程只留manifest、摘要和窗口，Worker崩溃时从已提交仓库分块重载。G0沿用已实现的`analyse payload:{buffer}`及不带kind的结果作为probe兼容形式；正式任务04按kind显式区分，不把G0兼容payload用于record分析。

G0摘要固定FNV-1a32：从2166136261开始，对每个byte执行`hash=Math.imul(hash ^ byte,16777619)`，末尾`hash>>>0`。请求和响应都把buffer列入transfer list；主线程发送后byteLength=0，收回后校验实际字节、length/checksum/requestId/datasetRevision/viewRevision。大小只要求非空确定性输入，没有10MB最低要求。返还buffer是本澄清版固定的往返口径，旧文档只明确单向转移及摘要，不能据此追溯声称旧要求早已齐全。

WE分析不新增HTTP端点：按manifest→sequence（每次≤65536bp）读取当前记录，由同一共享Worker计算k-mer、全局酶/ORF及可派生translation。先满足窗口，再按record缓存全局结果，缓存键含datasetRevision/recordId/参数/算法和酶目录版本。未齐为pending，取消/切record不能提交旧结果。源translation从features取得；面板不在主线程重写科学算法。sourceParts等新字段属于任务02，G0无feature不补造生物注释。

## 6. `.dnawall`数据包

采用ZIP容器，浏览器侧使用锁定版本的本地打包ZIP库。没有任意代码、外链脚本或可执行资产。

```text
manifest.json
diagnostics.json
records/<opaque-record-id>/sequence.bin
records/<opaque-record-id>/features.json
records/<opaque-record-id>/metadata.json
indices/<opaque-record-id>/...      可重建、带算法版本
sources/<opaque-source-id>.txt      可选，不含个人路径
```

容器中的manifest.json采用下面的PackageManifest，HTTP GET manifest返回其中dataset，不能将两种清单shape混用：

```ts
interface PackageManifest {
  schemaVersion: 1;
  packageFormat: 'dnawall';
  dataset: DatasetManifest;
  entries: Array<{
    path: string;
    role: 'sequence' | 'features' | 'metadata' | 'index' | 'source' | 'diagnostics';
    byteLength: number;
    sha256: string;
  }>;
}
```

entries列出除manifest.json自身以外所有条目的字节数、角色与SHA-256；禁止存在未登记条目。整个ZIP的SHA-256在导出报告中记录，不写回自身。源码文件原文可选，解析后的原始qualifiers及来源不可丢。

导入数据包时拒绝绝对路径、`..`、重复归一化路径、符号链接和超限解压；限定归一化后的目标只能在当前数据集目录内。最大解压总量512MiB；上限变化必须报审。序列、feature数仍受产品上限约束。

原生保存位置默认为当前用户`%LocalAppData%/GenomeWallpaper/`，支持测试`--data-dir`隔离；数据包不写入WE Workshop目录。提交到临时目录验证后原子切换活动manifest，失败保留旧版本。个人序列不进入默认分享包。

浏览器预览使用IndexedDB适配器；独立原生存储是便携版持久化依据。按2026-11-04用户修订，WE使用其项目origin下独立IndexedDB缓存；WE重启保留能力须实测，清缓存/移动项目可能需要重新导入。原文件是用户备份依据。

## 7. 原生写入与网页通信边界

通过WebView2 WebMessage提供窄接口；控制窗口与renderer分别授权。

允许的控制窗口操作：选择文件、保存设置、开始暂存、写入受限块、提交或取消导入、选择数据集、发导航命令。renderer只接收状态、pause和pointer，不能导入或写磁盘。

消息外壳：`{schemaVersion:1,id:string,type:string,payload:object}`；回复含相同id与`ok`、`result`或`error`。

文件对话框在WebMessageReceived回调返回后调度打开，避免同步模态重入。只接受精确应用origin；不接受外部网页消息。静态虚拟主机仅映射应用资产。

分块写入必须使用原生发出的importSessionId和预登记条目ID，不能传任意路径；单块≤1MiB，次序/累计字节数校验，结束时验证哈希与上限。失败/取消只清理本session。明确不暴露shell、执行命令、任意URL加载或任意文件读写。

G0只需最小报告和状态通道，正式持久化在任务04实施。

### 消息外壳与G0往返的准确示例

```ts
interface NativeRequest<T> { schemaVersion: 1; id: string; type: string; payload: T }
type NativeReply<T> =
  | { schemaVersion: 1; id: string; ok: true; result: T }
  | { schemaVersion: 1; id: string; ok: false; error: { code: string; message: string } };
```

```json
{"schemaVersion":1,"id":"web-1","type":"probeReport","payload":{"schemaVersion":1,"task":"00","generatedAtUtc":"2026-10-31T00:00:00Z","environment":{"scope":"web-observations"},"overall":"INCOMPLETE","checks":[]}}
{"schemaVersion":1,"id":"web-1","ok":true,"result":{"accepted":true}}
{"schemaVersion":1,"id":"host-1","type":"pause","payload":{"isPaused":true,"reason":"manual"}}
{"schemaVersion":1,"id":"host-1","ok":true,"result":{"accepted":true}}
```

JSON中的checks空数组只演示消息shape，不能交作验收总报告。传对象，WebView2用PostWebMessageAsJson；兼容旧发送者时至多解包一次JSON字符串，禁止递归解包。id为1–80个`[A-Za-z0-9_-]`，每请求唯一且回复原样关联，3秒无回复显示超时（提交操作按下述状态核对，不盲重做）。对回复不再回复，避免ack回环；pointer的ack不当非法请求刷日志。

实际e.Source必须是`https://genome-wallpaper.invalid:443/`或`/index.html`，允许该页面合法query含bridge；验证scheme/host/port/userinfo和path，不与不含query的字符串作全URL相等。拒绝外部frame/导航/弹窗/下载/未知权限。输入按UTF-8计最多256KiB、深度≤32，验证payload与角色白名单；不会把消息当脚本/路径/shell命令。G0 host只接probeReport及对已发event的ack；host event为pause、pointer、hostState，具体payload见任务00§6.2。只有receipt不等于平台兼容通过。

### 正式控制窗口IPC（任务04/08）

下表全部复用NativeRequest/NativeReply，不另造HTTP写接口。角色controller允许操作；renderer拒绝这些操作，浏览器使用File API/IndexedDB适配相同数据仓库行为。

```ts
interface SelectedSource {
  sourceFileId: string; displayName: string; byteLength: number;
}
interface ImportEntryRegistration { entryId: string; path: string }
interface NativeOperations {
  selectFiles: { request: {}; result: { selectionId: string | null; files: SelectedSource[] } };
  readSourceChunk: { request: { selectionId: string; sourceFileId: string; offset: number; length: number };
    result: { offset: number; bytesBase64: string; eof: boolean } };
  releaseSelection: { request: { selectionId: string }; result: { released: boolean } };
  beginImport: { request: { manifest: PackageManifest };
    result: { importSessionId: string; entries: ImportEntryRegistration[] } };
  writeImportChunk: { request: { importSessionId: string; entryId: string; offset: number; bytesBase64: string };
    result: { acceptedBytes: number; nextOffset: number } };
  commitImport: { request: { importSessionId: string };
    result: { status: 'committed'; datasetId: string; datasetRevision: string } };
  cancelImport: { request: { importSessionId: string };
    result: { status: 'cancelled' | 'alreadyCommitted'; datasetRevision: string | null } };
  selectDataset: { request: { datasetId: string }; result: BridgeState };
  saveSettings: { request: { displayId: string; patch: Partial<WallpaperSettings> }; result: WallpaperSettings };
  navigate: { request: Omit<NavigationCommand, 'navCommandSeq'>; result: NavigationCommand };
}
```

- 文件选择取消返回selectionId=null/files=[]，不是错误；本地完整路径只由native登记，不传页面或报告。readSourceChunk仅可读该选择会话预登记ID/范围，无任意路径，按原文件字节读取，再由共享TS解析。
- 包含base64的IPC每块**解码后最多128KiB**，满足既有≤1MiB写入上限且连同外壳保持256KiB消息限制；不得一次把100MiB塞WebMessage。Base64、offset和nextOffset精确核对，重复offset重试只在上一块内容hash一致时幂等接受，否则报错。HTTP序列≤65536bp是另一条通道，不能混用限制。
- beginImport的条目路径必须通过第6节ZIP路径/白名单/大小与数量校验；native只为manifest登记条目生成entryId，后续块不再接路径。manifest本身由native保存，不作为自索引条目。commit前逐文件长度/hash/必需结构全验证，成功后只原子切活动指针；C#不重算科学结果。
- commit开始后有明确事务状态，3秒UI无回复属于等待状态，不能自动再beginImport。原请求id会话内重复返回同一已知结果；失联后重连读取BridgeState/manifest并核对目标datasetRevision，未知结果先显示恢复中。cancel与commit竞争时以原子提交点判定：已提交返回alreadyCommitted，不谎称撤销。
- selection只释放native登记的文件句柄；cancel只清本importSession临时目录，已提交dataset不由cancel删除。shutdown清理当前会话。保存设置只用于独立显示器，不能覆盖WE视觉属性。错误使用稳定code与安全message，不回传本机路径/堆栈/token。
- 模态文件选择在WebMessage回调返回后调度。超过本机文件读取/磁盘条件的阻塞不在UI线程同步等待，.Result/.Wait不得卡住STA消息循环。

## 8. WE只读本机桥

Base：`http://127.0.0.1:<port>/v1/<token>/`。

- token由32字节加密随机值生成，持久到重新配对，不放进Workshop。
- 端口首次可从17853开始找空闲端口并保存，后续冲突明确报告，不能悄悄让旧连接失效。
- 只绑定IPv4 loopback，检查Host；没有局域网访问、cookie或HTTP上传。
- 无Origin的本机CLI可验证token后读取；默认允许精确应用origin。
- WE实际Origin必须在G0记录；若为`null`，只有显式兼容选项并实测后允许，token仍必需。
- `credentials:'omit'`；不得使用`no-cors`或关闭安全限制。
- 请求ID查登记表，不拼磁盘路径。服务器日志不记录token路径。

### 端点

| 端点 | 查询 | 返回 |
|---|---|---|
| GET manifest | 无 | DatasetManifest |
| GET sequence | datasetRevision,recordId,start,end | ASCII二进制，单次最多65536bp |
| GET features | datasetRevision,recordId,start,end,offset,limit | 命中feature的分页JSON |
| GET tiles | datasetRevision,recordId,level,tileIndex | 计数JSON，最多256bins |
| GET state | 无 | BridgeState |
| OPTIONS | 上述只读端点 | 对应CORS预检 |

sequence仅接受不跨原点的合法连续区间；客户端拆成两次读取并按显示顺序拼接。`start=end`返回空窗口可接受，但统计层应有明确空值。features的limit默认200、最大1000，按首个绘图区段start再按id稳定排序，返回`total,offset,limit,items`；同一逻辑feature只出现一次。跨原点查询拆两段并按id去重。

features/tiles正式接口在任务04完成。G0能力为false时可以返回501，不能返回伪造成功空数据。

所有数据响应带`X-DNAWALL-Dataset-Revision`。sequence额外带`X-DNAWALL-Record-Id`、`X-DNAWALL-Start`、`X-DNAWALL-End`，CORS暴露必要响应头。控制响应禁止缓存；不可变版本数据可内部缓存，但客户端仍校验revision。

错误：400参数错误、401token无效、404未知资源、409过期revision、413超限请求、501未实现能力、503当前无已提交数据。JSON错误外壳`{schemaVersion:1,error:{code,message}}`，不泄漏内部路径。

```ts
interface BridgeState {
  schemaVersion: 1;
  bridgeInstanceId: string;
  stateRevision: number;
  datasetId: string | null;
  datasetRevision: string | null;
  navigation: NavigationCommand | null;
  status: 'ready' | 'importing' | 'noDataset';
}
```

WE每500ms轮询state，收到更大的navCommandSeq才应用导航；自己的自动游览不依赖桥持续发送focus。切换datasetRevision先加载并验证新快照，再整体替换。

每次桥进程启动生成新的bridgeInstanceId（UUID），无需持久化导航计数。stateRevision和navCommandSeq仅在当前实例内递增。客户端以“连接地址＋bridgeInstanceId”为实例键：地址、token或实例改变时清除lastApplied导航序号、取消旧请求、重新验证manifest，然后才应用新实例导航。宿主如恢复上次所选数据，在ready时发出seq=1的初始导航；没有数据时navigation=null。切换数据集也要增加导航序号。不能仅重置服务器计数却让WE保留旧lastApplied而永久拒收新命令。

单请求超时3s；失败后1/2/5s重试，之后保持5s。断连立即标注保留快照；停止需要新增窗口数据的游览，不把示例当用户数据替换。用户明确切回演示才加载演示。

## 9. G0固定探针数据与报告

G0只有人工合成fixture，不冒充pBR322：

- datasetId=`compat-fixture`，datasetRevision=`probe-v1`。
- recordId=`probe`，序列`ACGTRYSWKMBDHVNACGTACGT`，23bp，linear。
- recordId=`render56`，序列为`ACGTTGCA`精确重复7次，56bp，linear。
- 无生物注释，界面明确`SYNTHETIC CAPABILITY PROBE`。

报告结构：

```ts
type CheckStatus = 'PASS' | 'FAIL' | 'NOT_TESTED' | 'BLOCKED' | 'NOT_APPLICABLE';
interface CompatibilityReport {
  schemaVersion: 1;
  task: '00';
  generatedAtUtc: string;
  environment: Record<string, unknown>;
  overall: 'PASS' | 'FAIL' | 'INCOMPLETE';
  checks: Array<{
    id: string;
    required: boolean;
    status: CheckStatus;
    expected: string;
    observed: string | null;
    evidenceFiles: string[];
    errorCode: string | null;
  }>;
}
```

任一required FAIL→overall FAIL；无FAIL但有必需未测/阻塞→INCOMPLETE；全部必需PASS才PASS。可选N/A必须说明理由；不能把必需项改成可选规避检查。审核者结论与机器报告分开。

### G0报告汇总规则

1. `reports/task-00/runs/<run>/native-report.json`是唯一40项必需检查总报告，ID与required=true取任务00第9节原表；顶层副本不是另一份真源。不能从文件名或单元测试数量推导平台PASS。
2. 桥/网页观察可另存各自细项；需要CompatibilityReport格式时同样用本类型，并在environment声明scope。只记录本次确实观察到的内容，不把未执行项假填PASS；网页观察用自身ID/required=false，整体保持INCOMPLETE，不能据此宣称40项全通过。桥的40项模板只更新bridge.protocol，其它未测保留。
3. 总报告的某个PASS必须关联真实存在且支持该结论的证据：build日志可支持build.native，不能支持desktop.attachment。网页GL调用mock不能支持实际WebGL画面；CLI HTTP可支持协议断言，不能支持WE CEF的实际Origin/LNA通道。
4. 内存中观察成功但没有已保存证据时，UI可显示即时结果，导出check标NOT_TESTED并在observed保留观察值和缺证据原因。保存工件后由汇总者审核映射，不自动升级。
5. required FAIL→FAIL；无必需FAIL而有NOT_TESTED/BLOCKED→INCOMPLETE；全部40项必需PASS才PASS。没有required checks的子报告也不自动得PASS。用户/主审核的ACCEPT结论单独记录。

## 10. 视觉测试入口

仅测试构建暴露`window.__DNAWALL_TEST__`，正式包不暴露调试注入入口。

```ts
interface TestScenario {
  fixtureId: string;
  recordId: string;
  focusBp: number;
  detailWindowBp: number;
  contextWindowBp: number;
  cameraPreset: 'front' | 'side' | 'oblique';
  cameraAngleRad: number;
  timeMs: number;
  seed: number;
  locale: 'en' | 'zh-CN';
  viewport: { width: number; height: number; deviceScaleFactor: number };
}
interface VisualCaptureState {
  schemaVersion: 1;
  scenario: TestScenario;
  state: ViewState;
  layoutRects: Record<string, { x: number; y: number; width: number; height: number }>;
  panels: Array<{ panelId: string; datasetRevision: string; viewRevision: number;
    recordId: string; focusBp: number; scope: 'global' | 'context' | 'detail' | 'selection';
    intervals: Interval[]; status: 'ready' | 'pending' | 'unavailable' }>;
  render: { cssWidth: number; cssHeight: number; renderWidth: number; renderHeight: number;
    deviceScaleFactor: number; effectiveFps: number; drawCount: number };
  versions: Record<string, string>;
  diagnosticCodes: string[];
}
interface VisualHarness {
  setScenario(scenario: TestScenario): Promise<void>;
  awaitReady(): Promise<{datasetRevision: string; viewRevision: number}>;
  captureState(): VisualCaptureState;
}
```

任务05起固定场景：fixtureId=`pbr322-j01749.1`，recordId由fixture manifest登记，focusBp=99，detail=56，context=2048，camera front/angle0，timeMs=0，seed1701，DPR1。其他视角仅修改相机；截图前等待字体、数据、GPU首帧完成。

截图旁存JSON：上述场景、实际版本、主链与面板矩形、每面板数据revision、帧统计。录屏用显式模拟时钟或记录的真实时间轴，不能用不可复现随机时间。

awaitReady必须等待目标scenario的最新完整快照、本地字体及GPU首帧；旧场景完成不满足新场景等待。captureState输出与截图同一提交，不能截图后再推进时间。布局rect是实际CSS视口坐标；unknown缺值用状态/诊断表达。测试入口仅测试构建启用，不向正式包提供任意代码执行。

## 11. 构建入口与未实现行为

后续工程统一使用：

```text
pnpm dev:probe             G0浏览器探针
pnpm typecheck
pnpm test:probe
pnpm test:core
pnpm test:import
pnpm test:enzymes
pnpm test:e2e
pnpm capture:reference
pnpm build:we
pnpm build:preview         静态浏览器预览产物dist/preview
pnpm build:portable
pnpm release:verify
```

每个命令在对应任务首次实现。尚未实现的命令不要伪装成功；如预留入口，必须输出NOT_IMPLEMENTED并非零退出。命令是分任务实施目标；当前已有部分入口，实际状态见docs/STATUS.md与交付记录。此次修文档不实现缺失命令。build:preview最晚任务09交付，预览须由本地HTTP打开，file://不被当Worker普遍保证。
