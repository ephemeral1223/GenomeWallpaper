using GenomeWallpaper.Host.Bridge;
using GenomeWallpaper.Host.Cli;
using GenomeWallpaper.Host.Domain;

namespace GenomeWallpaper.Host.Controller;

public sealed class ControllerContext(BridgeModel bridge, CliOptions options, string dataDir, string baseUrl, EventWaitHandle activate, Func<Task<string>> repair, DatasetStore store, SelectionRegistry selections, NativeOperations native, SettingsStore settings)
{
    public BridgeModel Bridge { get; } = bridge;
    public CliOptions Options { get; } = options;
    public string DataDir { get; } = dataDir;
    public string BridgeBaseUrl { get; set; } = baseUrl;
    public EventWaitHandle Activate { get; } = activate;
    public Func<Task<string>> Repair { get; } = repair;
    public DatasetStore Store { get; } = store;
    public SelectionRegistry Selections { get; } = selections;
    public NativeOperations Native { get; } = native;
    public SettingsStore Settings { get; } = settings;
}
