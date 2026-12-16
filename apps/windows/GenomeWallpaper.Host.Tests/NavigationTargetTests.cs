using GenomeWallpaper.Host.Controller;
using GenomeWallpaper.Host.Domain;
using Xunit;

namespace GenomeWallpaper.Host.Tests;

/// <summary>The controller's navigation button must follow the committed dataset, never a fixture record.</summary>
public class NavigationTargetTests
{
    private static BridgeDataset Dataset(params string[] ids) => new()
    {
        DatasetId = "compat-fixture",
        DatasetRevision = "probe-v1",
        ManifestJson = "{}",
        Capabilities = new BridgeCapabilities(Sequence: true, Features: false, StatisticsTiles: false),
        Records = ids.Select((id, index) => new BridgeRecord
        {
            Id = id,
            LengthBp = id == "probe" ? 23 : 56,
            Sequence = new byte[id == "probe" ? 23 : 56],
            Features = Array.Empty<BridgeFeature>(),
            TilesJson = new Dictionary<string, string>(),
        }).ToArray(),
    };

    private static NavigationCommand Navigation(string recordId, int focusBp) => new()
    {
        NavCommandSeq = 1,
        DatasetRevision = "probe-v1",
        RecordId = recordId,
        FocusBp = focusBp,
        PauseTravel = false,
    };

    [Fact]
    public void NoCommittedDatasetHasNoTarget()
    {
        Assert.False(NavigationTarget.TryResolve(null, null, out string recordId, out int focusBp));
        Assert.Equal(string.Empty, recordId);
        Assert.Equal(0, focusBp);
    }

    [Fact]
    public void WithoutNavigationTheFirstCommittedRecordIsUsed()
    {
        Assert.True(NavigationTarget.TryResolve(Dataset("probe", "render56"), null, out string recordId, out int focusBp));
        Assert.Equal("probe", recordId);
        Assert.Equal(0, focusBp);
    }

    [Fact]
    public void CurrentRecordKeepsItsFocus()
    {
        Assert.True(NavigationTarget.TryResolve(Dataset("probe", "render56"), Navigation("render56", 40), out string recordId, out int focusBp));
        Assert.Equal("render56", recordId);
        Assert.Equal(40, focusBp);
    }

    [Fact]
    public void FocusIsClampedToTheRecordAndUnknownRecordsFallBack()
    {
        Assert.True(NavigationTarget.TryResolve(Dataset("probe"), Navigation("probe", 900), out string recordId, out int focusBp));
        Assert.Equal("probe", recordId);
        Assert.Equal(22, focusBp);

        Assert.True(NavigationTarget.TryResolve(Dataset("probe", "render56"), Navigation("gone", 12), out string fallbackId, out int fallbackFocus));
        Assert.Equal("probe", fallbackId);
        Assert.Equal(0, fallbackFocus);
    }

    [Fact]
    public void EmptyDatasetHasNoTarget()
    {
        Assert.False(NavigationTarget.TryResolve(Dataset(), Navigation("probe", 3), out _, out _));
    }
}
