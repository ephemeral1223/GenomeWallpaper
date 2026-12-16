using GenomeWallpaper.Host.Bridge;
using Xunit;

namespace GenomeWallpaper.Host.Tests;

public class BridgeModelTests
{
    [Fact]
    public void PollingAndRepeatedInitializationDoNotIssueCommands()
    {
        var model = new BridgeModel();
        model.SetInitialNavigation();
        var first = model.GetSnapshot();
        model.SetInitialNavigation();
        var second = model.GetSnapshot();
        Assert.Equal(1, first.Navigation!.NavCommandSeq);
        Assert.Equal(first.StateRevision, second.StateRevision);
        Assert.Equal(first.Navigation.NavCommandSeq, second.Navigation!.NavCommandSeq);
        model.IssueNavigation("render56", 55, true);
        var command = model.GetSnapshot();
        Assert.Equal(2, command.Navigation!.NavCommandSeq);
        Assert.Equal("render56", command.Navigation.RecordId);
        Assert.Equal(55, command.Navigation.FocusBp);
        Assert.True(command.Navigation.PauseTravel);
        Assert.Equal(0, first.Navigation.FocusBp);
    }

    [Fact]
    public void SnapshotsCannotMutateServerStateAndInstancesHaveDistinctIds()
    {
        var model = new BridgeModel();
        model.SetInitialNavigation();
        var snapshot = model.GetSnapshot();
        snapshot.Navigation!.NavCommandSeq = 999;
        snapshot.Navigation.RecordId = "invalid";
        snapshot.StateRevision = 999;
        Assert.Equal(1, model.GetSnapshot().Navigation!.NavCommandSeq);
        Assert.Equal("probe", model.GetSnapshot().Navigation!.RecordId);
        Assert.NotEqual(model.BridgeInstanceId, new BridgeModel().BridgeInstanceId);
        Assert.True(Guid.TryParse(model.BridgeInstanceId, out _));
    }

    [Fact]
    public void ConcurrentCommandsAndReadsReturnOneAtomicSnapshot()
    {
        var model = new BridgeModel();
        model.SetInitialNavigation();
        Parallel.For(0, 1000, i =>
        {
            model.IssueNavigation("probe", i % 23, false);
            var snapshot = model.GetSnapshot();
            Assert.Equal(snapshot.StateRevision, snapshot.Navigation!.NavCommandSeq);
            Assert.Equal("probe-v1", snapshot.Navigation.DatasetRevision);
        });
        Assert.Equal(1001, model.GetSnapshot().StateRevision);
    }

    [Fact]
    public void InvalidNavigationLeavesStateUntouched()
    {
        var model = new BridgeModel();
        model.SetInitialNavigation();
        Assert.Throws<ArgumentException>(() => model.IssueNavigation("missing", 0, false));
        Assert.Throws<ArgumentOutOfRangeException>(() => model.IssueNavigation("probe", 23, false));
        Assert.Throws<ArgumentException>(() => model.IssueNavigation("probe", 0, false, "old"));
        Assert.Equal(1, model.GetSnapshot().StateRevision);
    }
}
