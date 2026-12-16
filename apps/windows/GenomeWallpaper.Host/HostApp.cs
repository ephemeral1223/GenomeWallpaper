using System.Security.Cryptography;
using System.Text;
using GenomeWallpaper.Host.Bridge;
using GenomeWallpaper.Host.Cli;
using GenomeWallpaper.Host.Controller;
using GenomeWallpaper.Host.Domain;
using Microsoft.Extensions.Logging;

namespace GenomeWallpaper.Host;

public sealed class HostApp : IDisposable
{
    private readonly CliOptions _options;
    private readonly string _dataDir;
    private readonly ILoggerFactory _logging;
    private BridgeServer? _server;
    private Pairing? _pairing;
    private readonly BridgeModel _model;
    private readonly DatasetStore _store;
    private readonly ImportSessionManager _imports;
    private readonly SelectionRegistry _selections;
    private readonly NativeOperations _native;
    private readonly SettingsStore _settings;
    public HostApp(CliOptions options)
    {
        _options = options;
        _dataDir = DataDir.Resolve(options);
        _store = new DatasetStore(_dataDir);
        _model = new BridgeModel(() => _store.Current);
        _imports = new ImportSessionManager(_dataDir, _store);
        _selections = new SelectionRegistry();
        _settings = new SettingsStore(_dataDir);
        _native = new NativeOperations(NativeOperations.ControllerRole, _model, _store, _selections, _imports, _settings);
        _model.Importing = () => _imports.Importing;
        _logging = LoggerFactory.Create(b => b.AddProvider(new HostLogProvider(Path.Combine(_dataDir, "logs", options.Renderer ? "host-renderer-" + options.Screen + ".log" : "host-controller.log"))));
    }

    public int Run()
    {
        if (_options.Renderer) return Shell.RendererWindow.Run(_options, _dataDir, _logging);
        string key = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(Path.GetFullPath(_dataDir).ToUpperInvariant())))[..24];
        using var instance = new Mutex(true, @"Local\GenomeWallpaper-" + key, out bool first);
        using var activate = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\GenomeWallpaper-Activate-" + key);
        if (!first)
        {
            if (_options.BridgeOnly) return ExitCode.BridgePortInUse;
            activate.Set();
            return ExitCode.Ok;
        }
        try
        {
            _pairing = PairingStore.LoadOrCreate(_dataDir, _options.Port);
            LoadCommittedDataset();
            _model.SetInitialNavigation();
            StartBridgeAsync(_pairing).GetAwaiter().GetResult();
            PairingStore.Save(_dataDir, _pairing);
            if (_options.BridgeOnly)
            {
                using var quit = new ManualResetEventSlim();
                ConsoleCancelEventHandler handler = (_, e) => { e.Cancel = true; quit.Set(); };
                Console.CancelKeyPress += handler;
                try { if (_options.ExitAfterSeconds is double seconds) quit.Wait(TimeSpan.FromSeconds(seconds)); else quit.Wait(); }
                finally { Console.CancelKeyPress -= handler; }
                return ExitCode.Ok;
            }
            var context = new ControllerContext(_model, _options, _dataDir, _server!.BaseUrl, activate, RepairAsync, _store, _selections, _native, _settings);
            return ControlWindow.Run(context, _logging, _options.StartWallpaper);
        }
        finally
        {
            if (_server != null) _server.DisposeAsync().AsTask().GetAwaiter().GetResult();
            instance.ReleaseMutex();
        }
    }
    private void LoadCommittedDataset()
    {
        try { _store.LoadCurrent(); }
        catch (PackageFormatException ex) { _logging.CreateLogger<HostApp>().LogWarning("committed dataset rejected ({Code}: {Message})", ex.Code, ex.Message); }
        catch (IOException) { _logging.CreateLogger<HostApp>().LogWarning("committed dataset unreadable"); }
    }
    private async Task StartBridgeAsync(Pairing pairing)
    {
        var server = new BridgeServer(_model, () => _store.Current, pairing.Token, pairing.Port, _options.AllowNullOrigin, _logging);
        try { await server.StartAsync(CancellationToken.None); _server = server; }
        catch (IOException) { await server.DisposeAsync(); throw new HostFailure(ExitCode.BridgePortInUse, "BRIDGE_PORT_IN_USE"); }
    }
    private async Task<string> RepairAsync()
    {
        var previous = _pairing!;
        await _server!.DisposeAsync();
        var updated = previous with { Token = PairingStore.NewToken() };
        try { await StartBridgeAsync(updated); PairingStore.Save(_dataDir, updated); _pairing = updated; }
        catch { await StartBridgeAsync(previous); throw; }
        return _server!.BaseUrl;
    }
    public void Dispose()
    {
        _native.Shutdown();
        _logging.Dispose();
    }
}
