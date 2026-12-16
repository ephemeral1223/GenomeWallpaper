using System.Collections.Generic;

namespace GenomeWallpaper.Host.Domain;

/// <summary>与 docs/interface-contracts.md §2 严格一致的 DatasetManifest DTO（序列化用）。</summary>
public sealed class DatasetManifest
{
    public int SchemaVersion { get; set; } = 1;
    public string DatasetId { get; set; } = G0Fixture.DatasetId;
    public string DatasetRevision { get; set; } = G0Fixture.DatasetRevision;
    public string CreatedAtUtc { get; set; } = G0Fixture.CreatedAtUtc;
    public string Title { get; set; } = "SYNTHETIC CAPABILITY PROBE";
    public List<SourceFile> SourceFiles { get; set; } = new();
    public List<RecordSummary> Records { get; set; } = new()
    {
        G0Fixture.ProbeRecord(),
        G0Fixture.Render56Record(),
    };
    public string ImporterVersion { get; set; } = "0.0.0-probe";
    public Dictionary<string, string> AlgorithmVersions { get; set; } = new();
    public DiagnosticSummary DiagnosticSummary { get; set; } = new();
    public Capabilities Capabilities { get; set; } = new();
}

public sealed class SourceFile
{
    public string Id { get; set; } = "";
    public string DisplayName { get; set; } = "";
    public string Format { get; set; } = "fasta";
    public long ByteLength { get; set; }
    public string Sha256 { get; set; } = "";
}

public sealed class RecordSummary
{
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
    public string? Accession { get; set; }
    public int LengthBp { get; set; }
    public string Molecule { get; set; } = "DNA";
    public string Topology { get; set; } = "linear";
    public string TopologySource { get; set; } = "imported";
    public string Strandedness { get; set; } = "single";
    public string AnnotationStatus { get; set; } = "notProvided";
    public List<string> SourceFileIds { get; set; } = new();
}

public sealed class DiagnosticSummary
{
    public int Info { get; set; }
    public int Warning { get; set; }
    public int Error { get; set; }
}

public sealed class Capabilities
{
    public bool Sequence { get; set; } = true;
    public bool Features { get; set; } = false;
    public bool StatisticsTiles { get; set; } = false;
    public bool NavigationState { get; set; } = true;
}
