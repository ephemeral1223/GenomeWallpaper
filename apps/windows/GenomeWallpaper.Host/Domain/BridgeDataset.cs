using System;
using System.Collections.Generic;
using System.Linq;

namespace GenomeWallpaper.Host.Domain;

/// <summary>
/// 已提交数据集的内存快照。由 Bridge/PackageReader 从 .dnawall 包读出，
/// 桥只读它；导航状态另由 BridgeModel 持有。
/// </summary>
public sealed class BridgeDataset
{
    public required string DatasetId { get; init; }
    public required string DatasetRevision { get; init; }
    /// <summary>manifest.json 中 dataset 对象的原文，GET manifest 原样返回。</summary>
    public required string ManifestJson { get; init; }
    public required BridgeCapabilities Capabilities { get; init; }
    /// <summary>保持包内记录顺序；首条记录用于初始导航。</summary>
    public required IReadOnlyList<BridgeRecord> Records { get; init; }

    public BridgeRecord? FindRecord(string recordId) =>
        Records.FirstOrDefault(r => string.Equals(r.Id, recordId, StringComparison.Ordinal));

    public BridgeRecord? FirstRecord => Records.Count == 0 ? null : Records[0];
}

public readonly record struct BridgeCapabilities(bool Sequence, bool Features, bool StatisticsTiles);

public sealed class BridgeRecord
{
    public required string Id { get; init; }
    public required int LengthBp { get; init; }
    /// <summary>每碱基一字节的 ASCII 大写序列；capabilities.sequence 为 false 时为空。</summary>
    public required byte[] Sequence { get; init; }
    /// <summary>已按首个绘图区段 start、再按 id 排序。</summary>
    public required IReadOnlyList<BridgeFeature> Features { get; init; }
    /// <summary>键为 "level:tileIndex"，值为该统计瓦片的 JSON 原文。</summary>
    public required IReadOnlyDictionary<string, string> TilesJson { get; init; }
}

public sealed class BridgeFeature
{
    public required string Id { get; init; }
    /// <summary>首个绘图区段起点（0-based），用于稳定排序。</summary>
    public required long Start { get; init; }
    public required IReadOnlyList<BridgeInterval> Parts { get; init; }
    /// <summary>features.json 中的原文；桥不改写 feature 字段。</summary>
    public required string Json { get; init; }

    public bool Overlaps(long start, long end)
    {
        foreach (var part in Parts)
            if (part.Start < end && part.End > start) return true;
        return false;
    }
}

public readonly record struct BridgeInterval(long Start, long End);
