namespace GenomeWallpaper.Host.Domain;

/// <summary>与 docs/interface-contracts.md §3 一致的 NavigationCommand。</summary>
public sealed class NavigationCommand
{
    public int NavCommandSeq { get; set; }
    public string DatasetRevision { get; set; } = G0Fixture.DatasetRevision;
    public string RecordId { get; set; } = "probe";
    public int FocusBp { get; set; }
    public string? SelectedFeatureId { get; set; }
    public string? SelectedRestrictionId { get; set; }
    public bool PauseTravel { get; set; }
}

/// <summary>与 docs/interface-contracts.md §8 一致的 BridgeState。</summary>
public sealed class BridgeState
{
    public int SchemaVersion { get; set; } = 1;
    public string BridgeInstanceId { get; set; } = "";
    public int StateRevision { get; set; }
    public string? DatasetId { get; set; }
    public string? DatasetRevision { get; set; }
    public NavigationCommand? Navigation { get; set; }
    public string Status { get; set; } = "ready";
}
