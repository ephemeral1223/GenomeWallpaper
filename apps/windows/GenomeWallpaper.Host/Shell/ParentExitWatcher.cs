using System.Diagnostics;

namespace GenomeWallpaper.Host.Shell;

public sealed class ParentExitWatcher : IDisposable
{
    private readonly Process _parent;
    private readonly CancellationTokenSource _stop = new();
    public ParentExitWatcher(int pid)
    {
        try { _parent = Process.GetProcessById(pid); }
        catch (ArgumentException) { throw new HostFailure(ExitCode.BadArguments, "PARENT_NOT_RUNNING"); }
        var expected = Environment.GetEnvironmentVariable("GENOME_WALLPAPER_PARENT_STARTED");
        if (_parent.HasExited || (expected != null && expected != _parent.StartTime.ToUniversalTime().Ticks.ToString()))
            throw new HostFailure(ExitCode.BadArguments, "PARENT_NOT_RUNNING");
    }
    public void Start(Action onParentExit) => _ = WatchAsync(onParentExit);
    private async Task WatchAsync(Action callback)
    {
        try { await _parent.WaitForExitAsync(_stop.Token); if (!_stop.IsCancellationRequested) callback(); }
        catch (OperationCanceledException) { }
    }
    public void Dispose() { _stop.Cancel(); _parent.Dispose(); _stop.Dispose(); }
}
