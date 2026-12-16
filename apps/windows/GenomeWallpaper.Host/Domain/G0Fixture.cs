using System;
using System.Collections.Generic;
using System.Text.Json;

namespace GenomeWallpaper.Host.Domain;

/// <summary>
/// G0 只读桥的固定合成数据（唯一真源）。禁止为上限测试新增第三条公共记录。
/// </summary>
public static class G0Fixture
{
    public const string DatasetId = "compat-fixture";
    public const string DatasetRevision = "probe-v1";
    public static readonly string CreatedAtUtc = System.DateTime.UtcNow.ToString("O");

    public static readonly string ProbeSequence = "ACGTRYSWKMBDHVNACGTACGT"; // 23bp linear
    public static readonly string Render56Sequence = Repeat("ACGTTGCA", 7); // 56bp linear

    /// <summary>byte-per-base 的 ASCII 大写序列。</summary>
    public static byte[] ProbeBytes => System.Text.Encoding.ASCII.GetBytes(ProbeSequence);
    public static byte[] Render56Bytes => System.Text.Encoding.ASCII.GetBytes(Render56Sequence);

    public static RecordSummary ProbeRecord() => new()
    {
        Id = "probe",
        Name = "probe",
        Accession = null,
        LengthBp = ProbeSequence.Length,
        Molecule = "DNA",
        Topology = "linear",
        TopologySource = "userOverride", // 人工合成fixture显式指定，并非从文件导入。
        Strandedness = "unknown",
        AnnotationStatus = "notProvided",
        SourceFileIds = new List<string>(),
    };

    public static RecordSummary Render56Record() => new()
    {
        Id = "render56",
        Name = "render56",
        Accession = null,
        LengthBp = Render56Sequence.Length,
        Molecule = "DNA",
        Topology = "linear",
        TopologySource = "userOverride",
        Strandedness = "unknown",
        AnnotationStatus = "notProvided",
        SourceFileIds = new List<string>(),
    };

    /// <summary>按 recordId 取原始字节序列；未知返回 null。</summary>
    public static byte[]? SequenceOrNull(string recordId)
    {
        return recordId switch
        {
            "probe" => ProbeBytes,
            "render56" => Render56Bytes,
            _ => null,
        };
    }

    public static int? LengthOrNull(string recordId) => recordId switch
    {
        "probe" => ProbeSequence.Length,
        "render56" => Render56Sequence.Length,
        _ => null,
    };

    /// <summary>G0 只读桥的数据集快照：真实导入链路接入前，桥读它而不是内联 fixture。</summary>
    public static BridgeDataset DefaultDataset => DefaultDatasetLazy.Value;

    private static readonly Lazy<BridgeDataset> DefaultDatasetLazy = new(CreateDataset);

    public static BridgeDataset CreateDataset()
    {
        var manifest = new DatasetManifest();
        string json = JsonSerializer.Serialize(manifest, new JsonSerializerOptions(JsonSerializerDefaults.Web));
        return new BridgeDataset
        {
            DatasetId = DatasetId,
            DatasetRevision = DatasetRevision,
            ManifestJson = json,
            Capabilities = new BridgeCapabilities(Sequence: true, Features: false, StatisticsTiles: false),
            Records = new[]
            {
                new BridgeRecord
                {
                    Id = "probe",
                    LengthBp = ProbeBytes.Length,
                    Sequence = ProbeBytes,
                    Features = Array.Empty<BridgeFeature>(),
                    TilesJson = new Dictionary<string, string>(),
                },
                new BridgeRecord
                {
                    Id = "render56",
                    LengthBp = Render56Bytes.Length,
                    Sequence = Render56Bytes,
                    Features = Array.Empty<BridgeFeature>(),
                    TilesJson = new Dictionary<string, string>(),
                },
            },
        };
    }

    private static string Repeat(string s, int n)
    {
        var sb = new System.Text.StringBuilder(s.Length * n);
        for (int i = 0; i < n; i++) sb.Append(s);
        return sb.ToString();
    }
}
