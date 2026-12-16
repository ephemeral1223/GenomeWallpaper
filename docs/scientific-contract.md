# 科学数据与计算契约（v1）

本文是任务 01—09 的共同验收依据。`docs/architecture.md` 决定宿主、传输、持久化和目录组织，`docs/interface-contracts.md` 是跨模块接口的唯一真源，本文决定序列、注释、坐标和计算结果的含义。实现出现冲突时先停止并提交问题，禁止自行修改契约以让测试通过。本文是待实现规范，不表示任何功能或测试已经完成。

## 1. 真实性与首版边界

- 展示的是**用户导入文件中的序列和注释**，以及有明确方法的计算值。导入注释不等于已经独立实验验证。所有信息可追溯到来源文件、记录、原始字段或算法版本。
- 不从序列随机生成基因名、抗性、表达量、变异、测序深度或三维结构。FASTA 未带注释时显示“未提供注释”；不能用“基因数 0”暗示已经证明无基因。
- 首版一次导入数据集累计最多 **20,000,000 bp、64 条记录、104,857,600 原始字节（100 MiB）、200,000 个逻辑 feature**。这些是产品范围而非生物学极限；超过限制拒绝本次导入并保留之前的数据，不截断。多个输入文件共同计入限制。
- GFF3 同一合法 ID 的多行归为一个逻辑 feature；无 ID 的各行各为一个 feature。为限制多段数据的内存开销，首版最多 1,000,000 个规范化 location 片段；超限同样拒绝。原始输入字节在解码前累计。
- 首版支持 GenBank/GBFF（`.gb/.gbk/.genbank/.gbff`）、DNA FASTA（`.fa/.fasta/.fna`）、GFF3（外配或内嵌 FASTA）。**原生 SnapGene `.dna` 为后续增强，不在任务 01—09 的首版实现范围**；首版安全识别后提示在 SnapGene 中导出 GenBank 再导入。格式识别以内容签名为准，扩展名只辅助；不支持的格式给出可操作诊断。
- 支持质粒、细菌级序列和限制内的其他 DNA 数据；超范围真核完整基因组不在首版交付范围。不把多个 contig 拼成一条假想染色体。
- DNA 序列支持 IUPAC `ACGTRYSWKMBDHVN`。小写可归一为大写参与计算，原始文件保留。RNA `U`、蛋白、FASTA 中的数字、`-`、`?` 等不得静默修复成 DNA。GenBank ORIGIN 的行号和布局空白属于格式，可按规范剥离。
- `strandedness=double`才按已知双链示意；`single`展示真实单链，若保留互补辅助线必须用明显虚线/弱化样式并标“COMPUTED COMPLEMENT”；`unknown`只能称参考链+计算补链，不能宣称原分子已知双链。计算互补不证明样本具有第二链；这个区别必须出现在图中或紧邻说明。
- 原始序列、来源文件和解析结果留在本机。内置样本和 Workshop 分享包不得包含用户导入数据；本地文件缺失时显示缺失，不自动换成示例冒充原序列。

## 2. 公共类型的生物语义

**所有正式TypeScript/JSON shape只在`docs/interface-contracts.md`定义**。本文不复制第二套DTO；以下是实现主类型时必须保留的含义。

| 主类型 | 生物语义与不可省略的区别 |
|---|---|
| `RecordSummary` | 一条真实独立参考序列；topology含unknown、topologySource区分导入/用户设置；strandedness不能由美观猜测 |
| `Feature` / `LocationNode` | 原始位置树、可绘制parts、biologicalPartOrder、未知/模糊/远程语义和原始qualifier均保留；可绘图不等于可精确提取 |
| `FeaturePart` / `SourceFeaturePart` | 绘图区段与原始CDS片段分开；用sourcePart关联原phase，跨原点显示拆段不产生新生物片段；不是一段独立完整基因 |
| `Diagnostic` | 稳定code、severity、来源文件/行/record/feature与原因；不得只给总失败布尔值 |
| `BaseCounts` / `DerivedNumber` | 真实整数计数；不可计算以null+原因，0仍是有效数值 |
| `RestrictionHit` | 识别区段与top/bottom切口不同；线性越界切口仍保留原整数并置outOfBounds |
| `DatasetManifest` | 不可变revision、文件hash、来源、算法版本和真实能力，不用文件名代替唯一身份 |
| `ViewState` / `NavigationCommand` | 科学游标/视野/选择和明确导航命令；不是相机角度或装饰动画时间 |

共享类型、解析器和纯科学实现集中在`packages/core`；运行时/Worker/UI在`apps/web`；Windows I/O/窗口宿主在`apps/windows`。宿主不得另写一套科学算法。大序列和索引不能塞进每帧UI状态。

必须区分：**有注释且对应feature数为0**、**没有提供注释**、**注释加载中**、**解析失败**。主模型annotationStatus与运行时状态分别表达这些含义，不能都写成空数组或数字0。

`start/end`都是安全整数。普通区段须满足`0 <= start < end <= record.lengthBp`；碱基间位置独立建模，不能靠`start===end`猜测含义。空查询可以按桥协议返回空序列，但不进入普通feature索引。

## 3. 坐标、方向和环状原点

### 3.1 外部坐标转换

- GenBank / GFF3 普通 `s..e` 是 **1-based 两端包含**：内部 `[s-1,e)`；显示时 `[start+1,end]`。单碱基 `7` 或 GFF3 `start=7,end=7` 通常是 `[6,7)`，不是零长度。
- GFF3 中插入位点等真正零长度对象须依据其类型/规范语义处理，不能把每个 `start=end` 都当插入。无法确定的类型按一个碱基范围保留并记录原字段。
- 切口是边界：`0` 为第一个碱基之前，`N` 为末碱基之后；UI 可显示 `5|6`。环状边界 `N` 与 `0` 为同一位置，规范化为 `0`，UI 显示 `N|1`。
- GenBank `n^n+1` / 圆环 `N^1` 不变成普通一碱基 feature。
- FASTA 没有通用可靠的拓扑字段。默认 `unknown`，不因名字含 plasmid 就认定圆环；允许用户设置拓扑，明确保存为 `topologySource=userOverride`，不改原文件。
- 只有 `circular` 才允许取模和跨原点搜索；`linear/unknown` 均不得自动连接首尾。

### 3.2 多段与负链

保留位置树和原始表达式。`Feature.parts` 允许按参考链坐标排序用于画图；**提取序列必须执行 location 树**，不能把排序后的片段当转录顺序。

```text
extract(range [s,e)) = reference.slice(s,e)
extract(join(children)) = concat(children.map(extract))
extract(complement(child)) = reverseComplement(extract(child))
extract(order / remote / unsupported / fuzzy-exactness-required) = unavailable
```

`order` 表示片段顺序但不保证可拼接；远程 accession 不在本地时不发起隐蔽联网、不拿本地同名位置替代。保留这些 feature 的可绘制本地片段，派生结果给出不可计算原因。嵌套结构按规范处理，无法完整理解的结构不能展平成 min/max 区间。

环状 GenBank `join(950..1000,1..50)` 规范化为 `[949,1000)` 和 `[0,50)`，仍是一个 feature。GFF3 长度 1000 的 `950..1050` 等价拆分；必须先确认 circular 和序列长度，再拆分。超出一整圈、线性越界、负数/非整数坐标均报错，不能反复取模掩盖错误。

环状窗口长度最多 N，每个碱基最多计一次。窗口状态用 `start + length` 表示，跨原点输出最多两段；不能仅以 `start/end` 且 `start>end` 的隐含规则在各模块自行解释。

### 3.3 IUPAC

互补映射必须完整：`A↔T, C↔G, R↔Y, K↔M, B↔V, D↔H, S↔S, W↔W, N↔N`。反向互补是**先反序再互补**。模糊符号保留为模糊符号，不能随机展开成确定碱基以美化图像。

## 4. 导入规则与来源保真

- FASTA：支持 BOM、CRLF/LF、行折叠、大小写、多记录；ASCII 布局空白可忽略。头部和描述保留为文本。重复有效 seqid、空序列、非法字符报错；不能悄悄删除一个记录或追加编号让 GFF3 对上。
- GenBank：多记录、LOCUS 声明长度与实际序列校验、折行 qualifier、重复 qualifier、多段位置、负链、局部不精确位置均须测试。无 ORIGIN 但仅 CONTIG 指令不能伪造 DNA；首版给出 `SEQUENCE_UNAVAILABLE` 并拒绝整次导入。
- GFF3：先解析结构再解码属性，避免先 `%3B` 解码导致误分列；`ID`、`Parent`、`Name` 大小写敏感。同 ID 的多行按合法不连续 feature 合并，类型/seqid/链方向冲突报错。保留多 Parent；父节点可以晚于子节点出现，文件结束后检查缺失父节点及父子环。
- GFF3 与 FASTA 按精确 seqid 对接，不自动去掉 `.1`、`chr` 或改大小写。内嵌 `##FASTA` 后只读 FASTA。缺序列、越界、CDS phase 缺失或不是 `0/1/2` 报错；明确未支持的行型须诊断，不能当 gene。
- `.dna` 首版：检查扩展名/已知 magic 后返回稳定的 `FORMAT_DEFERRED` 诊断，指导先导出 GenBank；不尝试按 FASTA 解码。后续原生适配器须按二进制分包读取、验证包边界、禁止 XML DTD/外部实体，独立核验 feature/primer、负链和跨原点坐标；未通过与 SnapGene 导出文件对照时不启用。克隆历史、色谱和全部编辑对象的无损还原不自动成为承诺。
- 所有注释均使用文本节点渲染。用户提供颜色需解析成受限颜色值；不把任意 CSS、URL 或 HTML 从输入带入 UI。
- 成功替换数据是一个事务：所有必需校验与核心索引完成后再切换 active dataset；失败/取消不改变当前壁纸。警告不静默丢失，应在导入报告及信息面板可见。

## 5. 统计、注释与密码子

### 5.1 碱基统计

默认统计导入的**参考链**；UI 标明“参考链组成”。对双链一起统计会强制 A=T、G=C，不能用该结果代替参考链数据。所有结果附作用域（整条记录/当前窗口/所选 feature）及实际参与碱基数。

```text
canonical = count(A)+count(C)+count(G)+count(T)
ambiguous = total - canonical
GC% = 100 * (G+C) / canonical          # canonical==0 => unavailable
AT% = 100 * (A+T) / canonical
GC skew = (G-C) / (G+C)               # G+C==0 => unavailable
AT skew = (A-T) / (A+T)               # A+T==0 => unavailable
每种字母占比 = 100 * count(letter) / total
```

组成饼图若展示所有 IUPAC 字母，分母为 total，总和应为 100%；若仅显示 A/C/G/T，须额外显示“模糊 x%”，不能把模糊碱基偷偷平摊给四种碱基。分母 0、缺数据和 0% 分开处理，拒绝 NaN/Infinity 进入 DTO。

默认局部 GC 等统计的窗口长度由统一 ViewState 的detail/context提供并标明；曲线采样桶必须包含真实计数和实际覆盖范围。LOD 合并必须**先合并计数后算比例**，不能平均多个百分数。末桶按实际长度计算。k-mer / 密码子遇模糊碱基跳过该项并报告有效项数，不跨 contig。

首版k-mer固定k=2/3、步长1、按参考链统计，不做反向互补canonical合并。linear/unknown只计完整落入记录的窗口；circular在N≥k时每个起点恰计一次，允许跨原点，N<k不跨多圈。包含非ACGT的k-mer不计入频率分母。序列复杂度固定为参考链ACGT的Shannon熵`H=-Σp*log2(p)`，单位bits/base、范围0..2；canonical=0为unavailable。不要把该熵宣称为生物学功能或唯一复杂度定义。密码子统计仅按可提取CDS的真实阅读框，每3bp一项，不能拿无注释全基因组每三位分组当编码密码子偏好。

### 5.2 注释数与标签

- gene、CDS、转录本、exon、其他 feature 分开计数。一个 gene 及其一个 CDS 不能算成两个 gene；同 ID 多段不能重复计数。
- 全长 `source/region` 仍保存用于来源信息，但默认不占普通基因标签轨道和“最近 feature”列表。
- 展示名称按显式 `label`、`gene`、`Name`、`locus_tag`、原始 ID 的规则确定；固定优先级为`label → gene → Name → locus_tag → 原始ID → type+UI坐标`；集中配置并测试，不能每个面板自行猜测。无名 feature 用类型及坐标，不发明名称。
- 抗性第一版展示**来源明确的抗性相关注释原文**；可设用户标注，但标记来源。`ampR`、名称含 `kan` 等字符串不是抗性事实，`ampR` 在某些语境可为调节蛋白；禁止单词匹配自动宣布某抗生素耐药。
- 第一版不运行 AMR 生物信息学预测。未来接 AMRFinderPlus 等，必须保存工具版本、数据库版本、方法、覆盖率/一致性和命中来源，并与 imported 分开展示；基因型命中不能写成已验证的药敏表型。

### 5.3 CDS 与翻译

第一版可靠显示导入 `/translation` 及其来源。本地派生翻译固定只支持遗传密码表1、11；其他表保留元数据并显示“本地翻译暂不支持该表”，不套用表1。遗传密码表数据固定版本，不能运行时抓取改变结果。

GenBank：按 location 树提取后，只在拼接结果开头应用 `codon_start - 1`。遵守 `/transl_table`；缺失时按INSDC默认表1并在方法元数据中记录。完整普通CDS要求支持的起始、同框终止、无内部stop且长度可整除3；通过时起始密码子按对应NCBI Starts表译为M，包括替代起始，内部同一个密码子仍按普通氨基酸表翻译。表1允许ATG/TTG/CTG起始；表11允许ATG/GTG/TTG/CTG/ATT/ATC/ATA；两表终止为TAA/TAG/TGA。

partial CDS只翻译可确定的完整密码子，末端不足3bp不补碱基；只有明确完整的5′起始端才应用起始M规则，缺失5′端时不能把第一个可见内部密码子强行译成M。partial标记、codon_start/phase及方法随结果保留。pseudo、transl_except、ribosomal_slippage、复杂overlap等本版不支持的例外返回派生unavailable，原始translation照常展示。完整CDS若不满足起止/内部stop规则则报告诊断，不假装修正为正常蛋白。

模糊端点先按strand映射到生物学5′/3′：负链的较大参考坐标端是5′，不能永远把较小坐标端当起始。例：缺失5′端的partial `TTGCTG`普通密码子翻译为`LL`，不能强制首位M。

开发期逐密码子金标准可保留末尾`*`用于核对；产品蛋白字符串去掉一个末端stop、不删除内部stop。比较导入translation与本地值时仅归一空白和单个末端`*`，不改氨基酸；不一致保留双方与诊断，不能覆盖来源值。

**GFF3 phase 不是每段要丢弃的前缀。** 它描述从该 CDS 片段生物学 5′ 端到下一个完整密码子起点的偏移；后续片段开头的 1 或 2 个碱基可能用于完成前一个片段的密码子，不能逐段删除。

GFF3派生翻译单位先按合法共享CDS ID归并多行；同一个转录本Parent下多个CDS实体（包括无ID行）再组成该转录本的编码序列，不能逐行当完整CDS翻译。多Parent的CDS参与各自转录本单位，原Feature身份和gene/CDS实体计数不重复增加；翻译单位数与CDS实体数分别解释。没有ID也没有Parent时不猜邻近行应拼接，只能对可确定的单段做相应受限派生并记录能力限制。原Feature不被派生分组改写。

翻译单位使用公共CdsTranslationResult的unitId、featureIds、parentId追溯：unitId是派生身份，不冒充来源feature；独立CDS的parentId=null。一个选中CDS可能属于多个单位，必须全部返回，不能任取首个Parent。单位内多个导入translation若归一空白/单个末端stop后仍冲突，保留各来源字段与`IMPORTED_TRANSLATION_CONFLICT`诊断，importedProtein=null；不挑选或拼接来源值，本地派生另按规则判断。

```text
parts = 按转录 5′→3′ 排列的同一 CDS 的片段
每段先取参考序列，负链各段反向互补
p0 = 第一段 phase
joined = 第一段序列.slice(p0)
for 每个后续片段 i:
    expectedPhase = (3 - (joined.length % 3)) % 3
    若 phase[i] != expectedPhase: 报 PHASE_INCONSISTENT；不输出可信派生蛋白
    joined += 完整片段序列        # 不剥除 phase[i]
按选定密码表翻译 joined 的完整密码子；末尾不足 3bp 标为 partial，不补碱基
```

phase 与每个原始 CDS 片段对应。跨原点分成两个**显示**片段后，不能为新显示片段凭空复制原 phase。存在复杂 overlap/程序性移码时保留来源，不用上述普通路径制造假蛋白。ORF候选入口是首版必做且默认关闭，具体规则见下节；不得把六阅读框中的长片段标为已知基因。

### 5.4 六阅读框ORF候选（必须实现、默认关闭）

- 分析开关使用独立`AnalysisOptions`，不放在视觉设置中；默认`orfEnabled=false`，表11，最短90nt。表11是用户可改的分析假设，不能据此推断物种。仅允许表1/11，minLengthNt=90在v1固定。
- 在正参考链与其反向互补链各扫frame0/1/2。frame相对该分析链原点定义，不随相机或当前窗口改变；负链frame不是直接取参考start%3。
- 仅返回完整start→同框首个stop候选；长度包含start和stop，须≥90nt；最短候选实际蛋白29aa（终止不算氨基酸）。起始/终止集与5.3固定表一致。模糊密码子中断候选，不猜测是start/stop，不跨过它继续凑完整ORF。
- 对每一个同框stop块，只保留到该stop之前**最早合法start**产生的最长候选，不列出同一块全部嵌套起始。遇stop后清空候选start；无start、无终止、被边界/模糊密码子截断的partial ORF不输出。UI不能把未输出解释为没有基因。
- linear/unknown只扫本记录；circular可用两份序列的有界视图处理跨原点，但start必须落在原始`[0,N)`且候选跨度≤N，不跨两圈。对每frame维护当前stop块的start队列；到stop时丢弃会使跨度>N的start，取剩余最早start。两份序列扫描后，按record+strand+物理stop起点(mod N)保留最长候选，再按参考起点/长度去重，避免同一stop先得到不跨原点的短候选、后得到跨原点长候选而两者都留下。长度相同按参考起点稳定排序。不必复制两份原始存储，可用模N读取。
- 候选区段按生物学5′→3′顺序输出，负链各段反向互补后拼接；跨原点最多两段。其evidence=`candidate`，与已导入gene/CDS及其计数分开；不回写Feature或声称有基因功能/抗性。
- 结果用`datasetRevision + analysisRevision`关联；切换开关/表只改分析revision，不改原始dataset。单次候选>200,000时本次ORF分析返回`ANALYSIS_LIMIT_EXCEEDED`且不输出截断结果；原数据集与其他分析继续可用。

ORF金标准：`ATG + GCT×28 + TAA`长度90，表1正frame0有一个跨度90的完整候选，起始M、蛋白共29aa；`TTG + GCT×28 + TAA`作为完整候选首位M，内部TTG仍为L；将前例前12nt移动到末尾得圆环，指定候选参考起点78、区段`[78,90),[0,78)`、长度90；相同线性记录不返回该跨端候选。`ATG+GCT×27+TAA`完整但只有87nt，须不输出该候选。无stop、含NNN中断、需超过一整圈才到stop均不输出对应候选。负链用整个90nt例子的反向互补作参考，结果必须映回相同参考跨度并标strand='-'。另需N%3≠0的circle fixture与同一物理stop嵌套起点fixture验证最长去重规则。

两项圆环边界的固定构造：

| 构造 | 指定expected候选 |
|---|---|
| `O90=ATG+GCT×28+TAA`，`S91=O90+C`，将S91前12nt移到末尾，circular N91 | 正链start79、frame1、span90，intervals`[79,91),[0,78)`；linear不输出该跨端候选 |
| `S177=ATG+GCT×28+ATG+GCT×28+TAA`，前12nt移到末尾，circular N177 | 同物理stop保留start165、span177、intervals`[165,177),[0,165)`；必须移除同stop的start75/span90短候选 |

这些断言针对指定链/stop的候选，不靠其他frame是否偶然产生候选来间接判断。实现时同时校验各interval实际提取后确实以相应start/stop开始结束。

## 6. 限制酶识别与切口

第一版使用有来源、有版本的常用酶目录；目录规模不能替代准确性。至少涵盖回文、非回文 Type IIS、简并 motif、平端及突出端。首批必验 EcoRI、EcoRV、BamHI、HindIII、BsaI、BsmBI；后续目录扩充逐项走同一合同。目录许可证和来源记录进入发布清单。

正式字段使用接口契约的`RestrictionEnzyme`与`RestrictionHit`。这里的t/b分别对应`topCutOffset/bottomCutOffset`；命中切口使用`topCutBoundary/bottomCutBoundary`，线性越界原值仍为整数，并设置`outOfBounds=true`，不要用null丢掉原始计算位置。

偏移定义必须与目录原始字段转换区分。Biopython 等库的 `fst3` 不一定就是本文 bottomCut，禁止直接复制字段名。示例：EcoRI motif `GAATTC`，本文偏移 `top=1,bottom=5`；EcoRV `GATATC` 为 `3,3`；BsaI `GGTCTC` 为 `7,11`。

识别匹配伪算法：

1. 将参考碱基与 motif 字符编码为 4-bit 集合。每一位 `referenceMask & motifMask` 为零则不匹配；每一位均满足 `referenceMask` 是 `motifMask` 子集才是 definite，其余非空交集为 possible。
2. 搜索正向 motif 和 reverseComplement(motif)。回文 motif 只搜索一次；允许重叠命中。possible 与 definite 分开存储、过滤和计数，UI 不把 possible 画成已确认位置。
3. 线性/unknown 扫描起点 `0..N-m`。环状每个起点 `0..N-1` 最多一次；可追加首部 `m-1` 碱基但不能把扩展副本再统计为新起点。若 `m>N`，首版不跨多圈凑 motif，返回“不适用该短序列”。
4. 正向命中 s：切口 `s+t,s+b`。反向命中 s、motif 长度 m：参考上链切口 `s+(m-b)`，参考下链切口 `s+(m-t)`。上下链角色不能漏交换。
5. circular：两个边界各自 mod N，规范化为 `[0,N)`。linear/unknown：切口只要任一不在 `[0,N]`，保留motif命中并设置`outOfBounds=true`；两个切口仍保留原整数（如BsaI短记录为7/11），不转null、不取模。
6. 回文重复命中按酶+起点去重，非回文反向和正向若恰重合需保留方向及切口语义，不凭一对坐标混合为一条伪命中。

识别位点显示为“理论识别/切割位点”。缺乏甲基化、实验条件信息时不宣称真实消化一定发生；不从 `.dna` 的有限属性猜测全序列实际甲基化状态。首版不做临床或实验成功率判断。

`strandedness=single/unknown`时，常规双链限制酶分析须标为“假设形成双链时的理论位点”或等价明确说明；不能以计算补链证明导入的单链分子会按该位点实际双链切割。

整条记录的限制酶统计在输入/酶集合改变时由 Worker 计算并缓存，不随每帧旋转重扫。切口很多时绘图 LOD 可以聚合，原始命中数量和结果不可截掉；命中表分页查询。

## 7. 动态同步、尺度和缺失注释的显示

正式状态使用接口契约中的`ViewState`，含`datasetRevision/viewRevision/recordId/focusBp/detailWindowBp/contextWindowBp`及选择/播放信息；外部明确定位使用`NavigationCommand.navCommandSeq`，同一轮询命令只应用一次。默认细节窗56bp、允许8–112bp；context默认2048bp。focus为窗口中心，端点推导按接口公式统一执行。

螺旋自转角、相机、粒子时间单独保存为视觉状态；**只旋转视角不会改变所处基因**。轴向自动游览、拖拽定位、选 feature 等行为才改变 focusBp。所有本地信息、图谱指针、碱基窗、GC 曲线和“当前基因”从同一个 ViewState 派生；不能各自开随机计时器。

异步请求带 requestId、datasetRevision、recordId 和视野版本；旧结果不得覆盖新数据。快速拖动允许取消/合并请求，但 focusBp 与用于显示的数据必须一致，等待时保持旧快照并标明加载，而非混合半新半旧内容。

右手 B-DNA 仅作结构示意，配对应 A-T/C-G，互补链反平行，5′/3′标记与参考链及负链feature方向正确。v1不新增整体视图orientation开关。可读碱基级LOD中一根横杆对应一对真实碱基；缩小时切换真实区段或统计显示，不让一根代表万bp的横杆仍标一个随机A。示意动画不宣称是导入分子的实测结构或物理模拟。

FASTA 无注释时仍能填充：来源/长度/拓扑、参考链组成、全局及局部 GC/AT skew、窗口统计、二/三核苷酸分布、序列复杂度、理论酶位点、坐标与碱基窗。基因/抗性区域明确给出缺失状态或换成这些有依据的信息；填满屏幕不能成为假造科学数据的理由。

## 8. 最小金标准与不变量

以下 fixture 必须手写 expected 值，不能在测试中调用被测函数生成 expected。另用固定版本 Biopython 做独立对照；同一解析库的两层封装互相比对不算独立 oracle。

| ID | 输入 | 必须得到的结果 |
|---|---|---|
| C01 | UI `1..1`、`1..N`、`N..N` | 内部 `[0,1)`、`[0,N)`、`[N-1,N)`；往返无偏移 |
| C02 | `ACGTRYN` | 反向互补 `NRYACGT`；A/C/G/T 各 1、模糊 3、GC=50%、模糊比例 3/7 |
| C03 | 全 N / 全 A | 全 N 的 canonical GC unavailable；全 A 的 GC=0；两者 GC skew unavailable |
| C04 | 序列 `ACGTTGCAACGT`，`complement(join(2..4,9..12))` | 提取 `ACGTACG`；不可用包围区间代替 |
| C05 | circular N=1000，`join(950..1000,1..50)` | 一个 feature，两显示段 `[949,1000)`、`[0,50)`，长度 101 |
| C06 | GFF3 circular N=1000，start=950,end=1050 | 与 C05 一致；相同 linear 输入报越界 |
| C07 | `AAAAGAATTCTTTT` + EcoRI | motif `[4,10)`，UI `5..10`，切口边界 top=5,bottom=9 |
| C08 | `AATTCAAAAG` + EcoRI | circular 唯一起点 9、切口 `0,4`；linear 无命中 |
| C09 | `GGTCTCAAAAAA` + BsaI | 正向起点 0，top=7,bottom=11；反向互补 `TTTTTTGAGACC` 的反向命中起点 6、top=1,bottom=5 |
| C10 | linear `GGTCTC` + BsaI | motif 命中，但两个切口都越界；不能取模显示为正常切口 |
| C11 | 参考 `R` 对 motif `A` / 参考 `A` 对 motif `R` / `N` 对 `N` | 依次 possible / definite / definite；`Y` 对 `R` 不匹配 |
| C12 | 两段 CDS `ATGA` 和 `AATTTTAA`，正链 phase `0,2` | 拼接 `ATGAAATTTTAA`，表1翻译 `MKF*`；不能删掉第二段头部 AA |
| C13 | C12 的片段各存为负链参考 `TCAT`、`TTAAAATT`，按转录顺序 phase `0,2` | 反向互补后仍得 `ATGAAATTTTAA`；按基因组升序拼接会错 |
| C14 | 第一段 `AATG` phase=1，下一段 `AAATTTTAA` phase=0 | 仅第一段开头跳过 1，得 `ATGAAATTTTAA`；中途 phase 违反规则报错 |
| C15 | 记录 A 末尾 `GAA`，记录 B 开头 `TTC` | 两记录不可拼成 EcoRI 位点 |
| C16 | 两个统计桶：1bp G、9bp A | 合并 GC=10%，不能平均成50% |

补充k-mer/熵金标准：linear `AAA`的AA计数2，circular `AAA`的AA计数3；N<k不绕多圈；`ANAA`的有效二联体只有末尾AA一次。`AAAA`熵0、`ACGT`熵2 bits/base、全N熵unavailable。

另须覆盖：反向互补两次回到原序列；圆环旋转原点后全局统计不变、位点数不变；分块与整段酶搜索完全相同；窗口从 N-1 推进到 0 仅 circular 环绕；unknown/linear 到末端停止轴向游览、相机可继续旋转，不折返、不擅自连接。

## 9. 必须停止并交回负责人的情况

- 任务 00 的宿主/loopback/Worker 验证未获得对应 gate 通过，不扩建正式宿主依赖；允许做其下游无宿主依赖的纯函数，但必须按负责人确认的执行顺序。
- 主渲染器需要把错误序列、随机标签或伪造统计写入正式数据接口才能匹配参考视频。
- 任意坐标 fixture、GFF3 phase、反向 Type IIS 切口出现无法解释的差异。
- 后续 `.dna` oracle 与解析器不一致，尤其 primer、负链、多段和环状跨原点；不把未过验证的适配器接入正式导入路径，也不在首版任务中提前实现。
- 超限需截断、所有合法输入需先上传服务器、C# 被要求重复实现科学算法、发生来源数据向 Workshop 包泄露风险。

交回时提供输入 fixture、实际/预期结果、最小复现、使用的规范链接和未决问题；不得只写“基本完成”或“效果正常”。

## 10. 实施消歧与可观察断言

本节把前文已接受的规则转成实现时可直接判断的边界，不扩展格式、算法或产品支持范围。公共字段及返回结构继续只定义在[公共接口契约](interface-contracts.md)；任务单中的输入/输出表仅描述行为。当前任务00尚未放行，修订本文不授权实施任务01—09。

### 10.1 分母、单位和空值

| 数据 | 计数或分母 | 必须观察到的区别 |
|---|---|---|
| A/C/G/T及每个IUPAC字母组成 | 实际窗口的全部字节数total | `ACGTRYN`的A占比为1/7，模糊占比3/7；不能各取25%后再加模糊 |
| GC、AT | 仅A+C+G+T | 同一输入GC=1/2、AT=1/2；`gcFraction`保存0.5，显示为50%，不把50写入fraction |
| GC/AT skew | 分别G+C、A+T | 数值0是有效值；分母0为null+原因，不是0 |
| k-mer频率 | 实际有效、全ACGT的k-mer项数 | `ANAA`有效二联体只有AA一次，AA频率1；不是1/3 |
| Shannon熵 | A/C/G/T总数 | `ACGT`为2 bits/base；全N不可计算；不用包含模糊字母的total稀释p |
| 合并窗口/桶 | 先逐项加整数计数，再计算各自分母 | 1bp G和9bp A合并GC=0.1；不平均为0.5 |

合法空窗口的计数为0，比例不可计算。导入的空记录仍按格式规则拒绝；缺失数据也不能伪装为一份已取得的空窗口。所有数值按同一份实际区间计算，不能计数来自detail、GC分母却来自context。内部保留精度，仅显示层舍入；断言比较数值或明确误差，不比较经过舍入的显示文字。

`WindowStatistics.counts`是公共聚合计数，不足以代表逐IUPAC明细时，使用唯一接口契约定义的分析结果，不给BaseCounts临时塞入任意别名。统计作用于参考链；派生蛋白、互补链或多record的总和必须显式标出作用域，不能悄悄替换参考链组成。

### 10.2 位置树、phase和派生能力

| 输入语义 | 保留/绘图 | 精确提取与翻译 |
|---|---|---|
| 精确range/join/complement | 树与本地区段均保留 | 递归执行树；可精确提取 |
| `complement(join(A,B))` | 画图parts可升序 | `RC(A+B)`，不能实现成`RC(A)+RC(B)` |
| `join(complement(A),complement(B))` | 不重写输入树 | `RC(A)+RC(B)`，与上一行通常不同 |
| order/未取得的remote/不支持结构 | 保存raw、支持的本地parts和原因 | 不给出假精确拼接序列；不联网补齐 |
| 模糊端点/partial CDS | 保存端点信息 | 不冒充完整CDS；只允许5.3明确支持的受限派生 |
| GFF3一行跨原点拆为两个显示part | 同一个原始CDS片段及同一个phase来源 | 先重建原始片段，再按转录方向处理；不把显示拆段当两个独立CDS |

固定区分例：参考`ACGTTGCAACGT`，`complement(join(2..4,9..12))`得`ACGTACG`；`join(complement(2..4),complement(9..12))`得`ACGACGT`。两者均合法，禁止为了统一排序改成相同输出。

phase输入通过语法校验不等于派生翻译通过。任务02仅保留和验证0/1/2；任务03才按完整转录单位检查相邻phase。C12中第一段4bp已提供下一密码子的第一个A，第二段开头AA必须保留才能组成AAA。后续phase2是对阅读框的一项约束，不能执行slice(2)。负链同样先按生物学方向排列，片段各RC，再检查长度和phase。GenBank的codon_start只在完整location提取结果的开头应用一次，不与GFF3 phase叠加。

普通无Parent的独立feature合法；有Parent属性但引用不存在的父节点才属于缺失父引用。CDS没有ID也没有Parent时，不据距离猜测拼接单位。父子分组不改变原Feature身份，多个转录单位共享一个CDS不能把gene/CDS实体数增加一倍。

### 10.3 Type IIS与环状边界

识别区段、上链切口、下链切口是三种不同对象。匹配完整motif后才计算切口；motif外切口合法存在，不能用“切口不在motif内”否定Type IIS识别。top始终指参考链，不随着orientation翻转名称。

| 对象 | linear/unknown | circular |
|---|---|---|
| motif搜索起点 | 仅完整落在本记录内的0..N-m | 原始0..N-1，最多一圈；m>N不拼多圈 |
| 切口边界N | 末端有效边界N | 与0相同，存0 |
| 切口小于0或大于N | 保存原整数，outOfBounds=true | 分别规范化到[0,N)，不是对整个双切口区段取模 |
| 未命中/possible/outOfBounds | 三者不得合并为“无酶切” | 同样分别保留certainty及边界语义 |

附加可手算边界：同一个`GGTCTC`，linear时BsaI命中start0、切口7/11、outOfBounds=true；circular N6时切口1/5、outOfBounds=false。该圆环例只验证已有取模规则，不构成对极短分子真实消化的保证。反向Type IIS必须使用`s+m-b`与`s+m-t`，不能仅在正向公式上改变orientation。两记录末端拼出motif仍不构成命中。

### 10.4 来源、证据与缺失信息

- `imported`表示文件确实提供了该字段；不能提升为“实验验证”或任意百分比置信度。保留文件、record、feature、原字段和原文，展示名称不替代来源。
- `computed`必须能追溯输入revision、方法/参数及版本；计算值与来源注释并列，不覆盖来源。`candidate`是分析候选，不能混入已导入gene/CDS计数。
- 抗性相关信息可展示明确的来源注释原文和用户标记；仅凭label为ampR、kan或任意正则命中，只能说明名称匹配，不能添加抗生素、耐药表型或虚构功能。
- `annotationStatus=notProvided`时gene/cds等“已知注释数量”不可计算；provided且确实没有该类feature时才可显示0。partial须同时显示不完整来源，不能以0暗示全记录无该类注释。
- 不增加“可信度90%”等没有定义、校准和来源的指标。信息密度由已有可计算项目填充；未知信息以明确缺失状态展示。

### 10.5 金标准的使用方式

每个任务单将既有C编号映射到实际用例；expected、构造输入和人工推导随fixture保存。允许一个fixture覆盖多个断言，不要求重复造文件。来源样本固定内容与许可，独立oracle只作对照，不在运行期联网，也不能以oracle现算结果生成同一次测试的expected。

复用已接受且文件未变的证据。只有实现/契约变化、输出矛盾或证据不足时重跑相应用例；不要求每次交回重新下载样本、重算全量基准或全面复现上游任务。无法运行的检查保留未测及原因。科学结果完成意味着输出和上述断言一致，不是仅返回结构合法的JSON。
