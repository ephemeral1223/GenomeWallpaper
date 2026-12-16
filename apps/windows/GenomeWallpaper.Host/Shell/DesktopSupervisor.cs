using System.Diagnostics;
using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using GenomeWallpaper.Host.Controller;
using Microsoft.Extensions.Logging;

namespace GenomeWallpaper.Host.Shell;

/// <summary>The normal foreground controller owns renderers. It is never reparented.</summary>
public sealed class DesktopSupervisor : IDisposable
{
    private sealed class Child(int screen, Process process, NamedPipeServerStream pipe)
    {
        private int _closed;
        public int Screen { get; } = screen;
        public Process Process { get; } = process;
        public NamedPipeServerStream Pipe { get; } = pipe;
        public StreamWriter? Writer { get; set; }
        public readonly SemaphoreSlim WriteGate = new(1, 1);
        /// <summary>First caller wins; a stop racing a cancelled start must not close the pipe twice.</summary>
        public bool TryClose() => Interlocked.Exchange(ref _closed, 1) == 0;
    }
    private readonly ControllerContext _context;
    private readonly Control _ui;
    private readonly ILogger _log;
    private readonly Action<string> _status;
    private static readonly TimeSpan OperationStartTimeout = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan StopLockBudget = TimeSpan.FromSeconds(5);
    private readonly Dictionary<int, Child> _children = new();
    private readonly Queue<DateTimeOffset> _restarts = new();
    private readonly SemaphoreSlim _operations = new(1, 1);
    /// <summary>Guards _children so a bounded stop can clean up without the operations lock.</summary>
    private readonly object _gate = new();
    /// <summary>Replaced on every stop; cancelling it interrupts connecting or rebuilding renderers.</summary>
    private CancellationTokenSource _lifetime = new();
    private bool _enabled, _disposed, _paused;
    public bool Running => _enabled;
    public event Action<int, string>? ActionRequested;

    public DesktopSupervisor(ControllerContext context, Control ui, ILoggerFactory logging, Action<string> status)
    { _context = context; _ui = ui; _log = logging.CreateLogger<DesktopSupervisor>(); _status = status; _context.Settings.Changed += SettingsChanged; }

    private async void SettingsChanged(string displayId, System.Text.Json.Nodes.JsonObject settings)
    {
        try
        {
            await _operations.WaitAsync();
            try { foreach (var child in Snapshot()) if (displayId == "screen-" + child.Screen) await SendAsync(child, "settings", settings: settings); }
            finally { _operations.Release(); }
        }
        catch (Exception ex) { _log.LogWarning(ex, "renderer settings update failed"); }
    }

    public async Task StartAsync()
    {
        CancellationToken lifetime = _lifetime.Token;
        try { await _operations.WaitAsync(lifetime); }
        catch (OperationCanceledException) { return; }
        try
        {
            if (_disposed || _enabled) return;
            _enabled = true; _restarts.Clear();
            try { await StartChildrenAsync(lifetime); _status("桌面 renderer 已启动；实际层级、输入与呈现仍需实机检查。"); }
            catch (OperationCanceledException) { _enabled = false; await StopChildrenAsync(); }
            catch { _enabled = false; await StopChildrenAsync(); throw; }
        }
        finally { _operations.Release(); }
    }

    private int[] SelectedScreens()
    {
        var screens = Screen.AllScreens;
        if (_context.Options.Screen == "all") return Enumerable.Range(0, screens.Length).ToArray();
        if (_context.Options.Screen == "primary")
            return [Math.Max(0, Array.FindIndex(screens, s => s.Primary))];
        int index = int.Parse(_context.Options.Screen, System.Globalization.CultureInfo.InvariantCulture);
        if (index >= screens.Length) throw new HostFailure(ExitCode.DesktopAttachFailed, "SCREEN_NOT_FOUND");
        return [index];
    }

    private async Task StartChildrenAsync(CancellationToken lifetime)
    {
        foreach (int screen in SelectedScreens()) await StartChildAsync(screen, lifetime);
    }

    private async Task StartChildAsync(int screen, CancellationToken lifetime)
    {
        string name = "GenomeWallpaper-" + Guid.NewGuid().ToString("N");
        var pipe = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        string executable = Environment.ProcessPath ?? throw new InvalidOperationException("No executable path");
        var start = new ProcessStartInfo(executable) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true };
        if (Path.GetFileNameWithoutExtension(executable).Equals("dotnet", StringComparison.OrdinalIgnoreCase))
            start.ArgumentList.Add(typeof(HostApp).Assembly.Location);
        foreach (string arg in new[] { "--renderer", "--screen", screen.ToString(System.Globalization.CultureInfo.InvariantCulture), "--parent-pid", Environment.ProcessId.ToString(),
            "--assets", _context.Options.Assets, "--data-dir", _context.DataDir }) start.ArgumentList.Add(arg);
        if (_context.Options.Runtime is string runtime) { start.ArgumentList.Add("--runtime"); start.ArgumentList.Add(runtime); }
        if (_context.Options.AllowEvergreen) start.ArgumentList.Add("--allow-evergreen");
        // Private connection material never appears on the command line or in child status packets.
        start.Environment["GENOME_WALLPAPER_BRIDGE"] = _context.BridgeBaseUrl;
        start.Environment["GENOME_WALLPAPER_PIPE"] = name;
        using var parent = Process.GetCurrentProcess();
        start.Environment["GENOME_WALLPAPER_PARENT_STARTED"] = parent.StartTime.ToUniversalTime().Ticks.ToString();
        var process = new Process { StartInfo = start, EnableRaisingEvents = true };
        int errorLines = 0;
        process.ErrorDataReceived += (_, e) =>
        {
            if (e.Data is not string line || Interlocked.Increment(ref errorLines) > 16) return;
            _log.LogWarning("renderer diagnostic screen={Screen}: {Message}", screen,
                WebMessageProtocol.Redact(line.Length > 2048 ? line[..2048] : line));
        };
        var child = new Child(screen, process, pipe);
        lock (_gate) { _children.Add(screen, child); }
        process.Exited += (_, _) => ScheduleRecovery(child);
        try
        {
            if (!process.Start()) throw new HostFailure(ExitCode.DesktopAttachFailed, "RENDERER_START_FAILED");
            process.BeginErrorReadLine();
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(lifetime);
            timeout.CancelAfter(OperationStartTimeout);
            await pipe.WaitForConnectionAsync(timeout.Token);
            child.Writer = new StreamWriter(pipe, new UTF8Encoding(false), 1024, true) { AutoFlush = true };
            var reader = new StreamReader(pipe, Encoding.UTF8, false, 1024, true);
            string? ready = await reader.ReadLineAsync(timeout.Token);
            if (ready == null || ready.Length > 4096) throw new HostFailure(5, "RENDERER_START_FAILED");
            using var packet = JsonDocument.Parse(ready);
            if (!packet.RootElement.TryGetProperty("type", out var type) || type.GetString() != "attached")
                throw new HostFailure(5, "DESKTOP_ATTACH_FAILED");
            _log.LogInformation("renderer attached pid={Pid} screen={Screen}; not a visual acceptance result", process.Id, screen);
            await SendAsync(child, "pause", _paused);
            await SendAsync(child, "settings", settings: _context.Settings.Read("screen-" + child.Screen));
            _ = ReadChildAsync(child, reader);
        }
        catch
        {
            lock (_gate) { _children.Remove(screen); }
            await StopChildAsync(child);
            throw;
        }
    }

    private async Task ReadChildAsync(Child child, StreamReader reader)
    {
        try
        {
            while (!_disposed && child.Pipe.IsConnected)
            {
                string? line = await reader.ReadLineAsync();
                if (line == null) break;
                if (line.Length > 4096) break;
                using var document = JsonDocument.Parse(line);
                if (document.RootElement.TryGetProperty("type", out var type) && type.GetString() == "rebuild")
                { ScheduleRecovery(child); return; }
                if (document.RootElement.TryGetProperty("schemaVersion", out var schema) && schema.ValueKind == JsonValueKind.Number && schema.TryGetInt32(out int version) && version == 1 &&
                    document.RootElement.TryGetProperty("type", out type) && type.ValueKind == JsonValueKind.String && type.GetString() == "desktopAction" &&
                    document.RootElement.TryGetProperty("control", out var control) && control.ValueKind == JsonValueKind.String && DesktopControlLayout.IsAction(control.GetString()))
                {
                    string action = control.GetString()!;
                    if (!_ui.IsDisposed && _ui.IsHandleCreated && IsCurrent(child))
                        try { _ui.BeginInvoke((Action)(() => { if (!_disposed && _enabled && IsCurrent(child)) ActionRequested?.Invoke(child.Screen, action); })); }
                        catch (InvalidOperationException) { }
                }
            }
        }
        catch (Exception ex) when (ex is IOException or ObjectDisposedException or JsonException) { }
        finally { reader.Dispose(); }
        ScheduleRecovery(child);
    }

    private void ScheduleRecovery(Child child)
    {
        if (_disposed || !_enabled || _ui.IsDisposed || !_ui.IsHandleCreated) return;
        try { _ui.BeginInvoke((Action)(async () => await RecoverAsync(child))); }
        catch (InvalidOperationException) { }
    }

    private async Task RecoverAsync(Child child)
    {
        CancellationToken lifetime = _lifetime.Token;
        try { await _operations.WaitAsync(lifetime); }
        catch (OperationCanceledException) { return; }
        try
        {
            if (!_enabled || !IsCurrent(child)) return;
            var now = DateTimeOffset.UtcNow;
            while (_restarts.TryPeek(out var old) && now - old >= TimeSpan.FromSeconds(60)) _restarts.Dequeue();
            if (_restarts.Count >= 3)
            {
                _enabled = false; await StopChildrenAsync();
                _status("DESKTOP_RECOVERY_LIMIT: 60秒内重建3次后已停止；请查看本地日志。");
                _log.LogWarning("desktop recovery limit reached"); return;
            }
            _restarts.Enqueue(now);
            // A fresh enumeration also handles monitor removal, index changes and new monitors.
            await StopChildrenAsync();
            try { await StartChildrenAsync(lifetime); _status("桌面环境变化，已创建新的 renderer。"); }
            catch (OperationCanceledException) { _enabled = false; await StopChildrenAsync(); }
            catch (Exception ex)
            {
                _enabled = false; await StopChildrenAsync();
                _status("DESKTOP_RECOVERY_FAILED: " + ex.GetType().Name);
                _log.LogError(ex, "desktop recovery failed; stopped");
            }
        }
        finally { _operations.Release(); }
    }

    public async Task SetPausedAsync(bool paused)
    {
        CancellationToken lifetime = _lifetime.Token;
        try { await _operations.WaitAsync(lifetime); }
        catch (OperationCanceledException) { return; }
        try { _paused = paused; foreach (var child in Snapshot()) await SendAsync(child, "pause", paused); }
        finally { _operations.Release(); }
    }

    /// <summary>
    /// Bounded stop. Cancelling first is the point: a stop clicked while a renderer is still
    /// connecting must interrupt that start instead of queueing behind its 30 s attach wait.
    /// </summary>
    public async Task StopAsync()
    {
        _enabled = false;
        CancellationTokenSource previous;
        lock (_gate) { previous = _lifetime; _lifetime = new CancellationTokenSource(); }
        previous.Cancel();
        bool entered = await _operations.WaitAsync(StopLockBudget);
        try
        {
            // Reached without the lock too: the cancelled start unwinds on its own, and the
            // snapshot below is taken under _gate so no renderer is left mid-launch.
            await StopChildrenAsync();
        }
        finally
        {
            if (entered) _operations.Release();
            previous.Dispose();
        }
    }

    private Child[] Snapshot()
    {
        lock (_gate) return _children.Values.ToArray();
    }

    private bool IsCurrent(Child child)
    {
        lock (_gate) return _children.TryGetValue(child.Screen, out var actual) && ReferenceEquals(child, actual);
    }

    private async Task StopChildrenAsync()
    {
        Child[] children;
        lock (_gate) { children = _children.Values.ToArray(); _children.Clear(); }
        await Task.WhenAll(children.Select(StopChildAsync));
    }
    // A renderer that stops reading must never block shutdown: every command write is bounded.
    private static readonly TimeSpan CommandTimeout = TimeSpan.FromSeconds(2);
    private static async Task SendAsync(Child child, string type, bool paused = false, CancellationToken cancellationToken = default, System.Text.Json.Nodes.JsonObject? settings = null)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(CommandTimeout);
        try { await child.WriteGate.WaitAsync(timeout.Token); }
        catch (OperationCanceledException) { return; }
        try
        {
            if (child.Writer != null && child.Pipe.IsConnected)
                await child.Writer.WriteLineAsync(JsonSerializer.Serialize(new { schemaVersion = 1, type, isPaused = paused, settings }).AsMemory(), timeout.Token);
        }
        catch (Exception ex) when (ex is IOException or ObjectDisposedException or InvalidOperationException or OperationCanceledException) { }
        finally { child.WriteGate.Release(); }
    }
    private static async Task StopChildAsync(Child child)
    {
        if (!child.TryClose()) return;
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(2));
        await SendAsync(child, "quit", cancellationToken: deadline.Token);
        try
        {
            if (!child.Process.HasExited)
            {
                try { await child.Process.WaitForExitAsync(deadline.Token); }
                catch (OperationCanceledException)
                {
                    // Kill races the child's own exit; an unhandled throw here would fail the whole shutdown path.
                    try { if (!child.Process.HasExited) child.Process.Kill(true); }
                    catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception) { }
                }
            }
        }
        catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception) { }
        // Closing the pipe first unblocks a write the child never read; dropping the writer afterwards cannot hang.
        try { child.Pipe.Dispose(); } catch (Exception ex) when (ex is IOException or ObjectDisposedException) { }
        try { child.Writer?.Dispose(); } catch (Exception ex) when (ex is IOException or ObjectDisposedException) { }
        child.Process.Dispose();
    }
    public void Dispose()
    {
        _context.Settings.Changed -= SettingsChanged;
        _disposed = true; _enabled = false;
        try { _lifetime.Cancel(); } catch (ObjectDisposedException) { }
        // Normal UI shutdown has already awaited StopAsync. Unexpected shutdown drops pipes;
        // renderer also independently monitors the controller process handle.
        lock (_gate)
        {
            foreach (var child in _children.Values) { child.Pipe.Dispose(); child.Process.Dispose(); }
            _children.Clear();
        }
        _lifetime.Dispose();
    }
}
