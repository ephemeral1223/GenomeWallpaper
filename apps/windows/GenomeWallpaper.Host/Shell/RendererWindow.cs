using System.Diagnostics;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using GenomeWallpaper.Host.Cli;
using GenomeWallpaper.Host.Controller;
using GenomeWallpaper.Host.Domain;
using Microsoft.Extensions.Logging;

namespace GenomeWallpaper.Host.Shell;

/// <summary>One non-activating desktop HWND per process. No mouse hooks or click forwarding.</summary>
public sealed class RendererWindow : Form
{
    private readonly CliOptions _options;
    private readonly string _dataDir, _bridge;
    private readonly int _screen;
    private readonly Rectangle _bounds;
    private readonly DesktopTarget _target;
    private readonly DesktopProbe _probe;
    private readonly ILogger _log;
    private readonly NamedPipeClientStream _pipe;
    private readonly StreamWriter _writer;
    private readonly SemaphoreSlim _writes = new(1, 1);
    private readonly System.Windows.Forms.Timer _tick = new() { Interval = 40 };
    private readonly Stopwatch _clock = Stopwatch.StartNew();
    private WebSurface? _surface;
    private DesktopActionOverlay? _actions;
    private bool _manual, _locked, _powerSuspended, _paused, _changingPause, _closing;
    private bool _lastInside;
    private long _lastSystemCheck;
    private double _bottomInsetRatio;
    private string _pauseReason = "manual";
    private int _exitCode;

    private RendererWindow(CliOptions options, string dataDir, string bridge, int screen, Rectangle bounds,
        DesktopTarget target, DesktopProbe probe, NamedPipeClientStream pipe, ILoggerFactory logging)
    {
        _options = options; _dataDir = dataDir; _bridge = bridge; _screen = screen; _bounds = bounds;
        _target = target; _probe = probe; _pipe = pipe; _log = logging.CreateLogger<RendererWindow>();
        _writer = new StreamWriter(pipe, new UTF8Encoding(false), 1024, true) { AutoFlush = true };
        FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false;
        AutoScaleMode = AutoScaleMode.None; StartPosition = FormStartPosition.Manual;
        Bounds = bounds; Text = "GenomeWallpaper renderer " + screen;
        BackColor = Color.Black;
        _tick.Tick += async (_, _) => await TickAsync();
        Shown += async (_, _) => await InitializeBrowserAsync();
    }
    protected override bool ShowWithoutActivation => true;
    protected override CreateParams CreateParams
    {
        get
        {
            var cp = base.CreateParams;
            // WinForms queries this virtual property from Control's base constructor,
            // before our constructor can assign the verified desktop target.
            if (_target is null) return cp;
            cp.Style = (cp.Style & unchecked((int)~0x80000000u)) | 0x40000000; // WS_CHILD, no WS_POPUP
            cp.ExStyle |= 0x08000000 | 0x00000080 | 0x00000020; // NOACTIVATE, TOOLWINDOW, TRANSPARENT
            cp.Parent = _target.Parent;
            return cp;
        }
    }

    public static int Run(CliOptions options, string dataDir, ILoggerFactory logging)
    {
        string? pipeName = Environment.GetEnvironmentVariable("GENOME_WALLPAPER_PIPE");
        string? bridge = Environment.GetEnvironmentVariable("GENOME_WALLPAPER_BRIDGE");
        if (pipeName == null || !pipeName.StartsWith("GenomeWallpaper-", StringComparison.Ordinal) || pipeName.Length > 80 ||
            !Uri.TryCreate(bridge, UriKind.Absolute, out var uri) || uri.Scheme != "http" || uri.Host != "127.0.0.1" || uri.UserInfo.Length != 0 ||
            uri.Port is < 1024 or > 65535 || uri.Query.Length != 0 || uri.Fragment.Length != 0 ||
            !System.Text.RegularExpressions.Regex.IsMatch(uri.AbsolutePath, "^/v1/[0-9a-f]{64}/$"))
            throw new HostFailure(ExitCode.BadArguments, "RENDERER_REQUIRES_CONTROLLER");
        using var watcher = new ParentExitWatcher(options.ParentPid!.Value);
        using var pipe = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        pipe.Connect(5000); // Before any UI message loop or WebView is created.
        var probe = new DesktopProbe(logging);
        var target = probe.FindTarget() ?? throw new HostFailure(5, "SHELL_LAYOUT_UNSUPPORTED");
        var log = logging.CreateLogger<RendererWindow>();
        log.LogInformation("renderer entering target DPI screen={Screen}", options.Screen);
        nint oldDpi = DesktopProbe.EnterTargetDpi(target);
        try
        {
            int screen = int.Parse(options.Screen, System.Globalization.CultureInfo.InvariantCulture);
            // Read physical monitor bounds in PMv2, then restore target-compatible context before HWND creation.
            nint targetDpi = SetThreadDpiAwarenessContext((nint)(-4));
            Rectangle[] screens;
            try { screens = Screen.AllScreens.Select(s => s.Bounds).ToArray(); }
            finally { if (targetDpi != 0) SetThreadDpiAwarenessContext(targetDpi); }
            if (screen >= screens.Length) throw new HostFailure(5, "SCREEN_NOT_FOUND");
            Application.EnableVisualStyles();
            log.LogInformation("renderer constructing form screen={Screen} bounds={Bounds}", screen, screens[screen]);
            using var window = new RendererWindow(options, dataDir, bridge!, screen, screens[screen], target, probe, pipe, logging);
            log.LogInformation("renderer creating desktop HWND screen={Screen}", screen);
            if (!probe.Attach(window.Handle, target, screens[screen])) return ExitCode.DesktopAttachFailed;
            watcher.Start(() => window.Post(() => window.Quit(false)));
            _ = window.ReadCommandsAsync();
            Application.Run(window);
            return window._exitCode;
        }
        catch (Exception ex)
        {
            log.LogError(ex, "renderer startup failed before or during the message loop");
            throw;
        }
        finally { DesktopProbe.RestoreDpi(oldDpi); }
    }

    private async Task InitializeBrowserAsync()
    {
        try
        {
            // Only now, after final attachment, is the first WebView2 object created.
            _surface = new WebSurface(_dataDir, "renderer-" + _screen, text => _log.LogInformation("{Status}", text), log: _log);
            _surface.View.Enabled = false; // Wallpaper is read-only input; the foreground controller handles interaction.
            _actions = new DesktopActionOverlay(action => _ = ReportActionAsync(action), DesktopInputAllowed);
            _surface.DesktopControlsReceived += regions =>
            {
                if (_closing || _surface.View.IsDisposed || _actions.IsDisposed) return;
                _actions.UpdateRegions(regions, _surface.View.RectangleToScreen(_surface.View.ClientRectangle));
            };
            _surface.BrowserFailed += () => Quit(true);
            Controls.Add(_surface.View);
            _bottomInsetRatio = ReadBottomInsetRatio();
            await _surface.InitializeAsync(_options, _bridge, new { mode = "renderer", role = "renderer", displayId = "screen-" + _screen, nativeAvailable = false, runtimeMode = WebSurface.RuntimePath(_options) == null ? "evergreen-development" : "fixed", screenIndex = _screen, isSynthetic = false, desktopInsets = new { bottomRatio = _bottomInsetRatio }, settings = new SettingsStore(_dataDir).Read("screen-" + _screen) });
            if (IsDisposed || _closing) return;
            if (!_probe.DpiMatches(Handle, _target) || !_probe.IsAttached(Handle, _target))
                throw new HostFailure(5, "DESKTOP_POST_WEBVIEW_VERIFICATION_FAILED");
            WTSRegisterSessionNotification(Handle, 0);
            _locked = !InputDesktopAccessible();
            await ReportAsync("attached");
            _tick.Start();
            _log.LogInformation("renderer initialized screen={Screen} bounds={Bounds} layout={Layout}; visual outcome NOT_TESTED", _screen, _bounds, _target.Layout);
        }
        catch (Exception ex)
        {
            _log.LogError(ex, "renderer initialization failed");
            _exitCode = ex is HostFailure failure ? failure.ExitCode : ExitCode.Unclassified;
            Quit(false);
        }
    }

    private async Task ReadCommandsAsync()
    {
        using var reader = new StreamReader(_pipe, Encoding.UTF8, false, 1024, true);
        try
        {
            while (!_closing && _pipe.IsConnected)
            {
                string? line = await reader.ReadLineAsync();
                if (line == null || line.Length > 4096) break;
                using var json = JsonDocument.Parse(line);
                if (json.RootElement.GetProperty("schemaVersion").GetInt32() != 1) break;
                string? type = json.RootElement.GetProperty("type").GetString();
                if (type == "quit") { Post(() => Quit(false)); return; }
                if (type == "pause")
                {
                    bool paused = json.RootElement.GetProperty("isPaused").GetBoolean();
                    Post(() => _manual = paused);
                }
                if (type == "settings")
                {
                    var settings = json.RootElement.GetProperty("settings").Clone();
                    Post(() => _surface?.Send("hostState", new { role = "renderer", displayId = "screen-" + _screen, nativeAvailable = false, desktopInsets = new { bottomRatio = ReadBottomInsetRatio() }, settings }));
                }
            }
        }
        catch (Exception ex) when (ex is IOException or ObjectDisposedException or JsonException or KeyNotFoundException or InvalidOperationException) { }
        Post(() => Quit(false));
    }

    private async Task TickAsync()
    {
        if (_surface == null || _closing) return;
        if (_clock.ElapsedMilliseconds - _lastSystemCheck >= 500)
        {
            _lastSystemCheck = _clock.ElapsedMilliseconds;
            if (!_probe.IsTargetValid(_target) || !_probe.IsAttached(Handle, _target)) { Quit(true); return; }
            double bottomInset = ReadBottomInsetRatio();
            if (Math.Abs(bottomInset - _bottomInsetRatio) > .000001)
            {
                _bottomInsetRatio = bottomInset;
                _surface.Send("hostState", new { role = "renderer", displayId = "screen-" + _screen, nativeAvailable = false, desktopInsets = new { bottomRatio = bottomInset } });
            }
            // Recomputed every poll: latching kept the wallpaper paused after a secure-desktop transition.
            _locked = !InputDesktopAccessible();
            bool fullscreen = IsFullscreenOnMonitor();
            bool paused = _manual || _locked || _powerSuspended || fullscreen;
            string reason = _manual ? "manual" : _locked ? "lock" : _powerSuspended ? "suspend" : "fullscreen";
            if ((paused != _paused || (paused && reason != _pauseReason)) && !_changingPause)
            {
                _changingPause = true;
                try { await _surface.PauseAsync(paused, "host"); _paused = paused; _pauseReason = reason; _log.LogInformation("pause={Paused} reason={Reason}", paused, reason); }
                catch (Exception ex) { _log.LogWarning(ex, "browser pause transition failed"); Quit(true); }
                finally { _changingPause = false; }
            }
        }
        if (_closing) return;
        bool desktopActive = !_paused && !_manual && !_locked && !_powerSuspended &&
            DesktopProbe.IsDesktopForeground(_target, GetForegroundWindow());
        _actions?.SetActive(desktopActive);
        var point = new Point();
        bool inside = desktopActive && GetPhysicalCursorPos(out point) && _bounds.Contains(point);
        double x = 0, y = 0;
        if (inside)
        {
            inside = PhysicalToLogicalPointForPerMonitorDPI(Handle, ref point) && ScreenToClient(Handle, ref point) && GetClientRect(Handle, out var client) && client.Right > 0 && client.Bottom > 0;
            if (inside) { GetClientRect(Handle, out var rect); x = Math.Clamp((double)point.X / rect.Right, 0, 1); y = Math.Clamp((double)point.Y / rect.Bottom, 0, 1); }
        }
        if (inside || inside != _lastInside)
            _surface.Send("pointer", new { x, y, inside, desktopActive, screenIndex = _screen });
        _lastInside = inside;
    }

    private bool IsFullscreenOnMonitor()
    {
        nint foreground = GetForegroundWindow();
        if (foreground == 0 || !IsWindowVisible(foreground) || IsIconic(foreground)) return false;
        GetWindowThreadProcessId(foreground, out int pid);
        if (pid == _target.ExplorerPid || pid == Environment.ProcessId) return false;
        int notification = 0; int hr = SHQueryUserNotificationState(out notification);
        if (DwmGetWindowAttribute(foreground, 9, out NativeRect rect, Marshal.SizeOf<NativeRect>()) != 0 && !GetWindowRect(foreground, out rect)) return false;
        bool covers = rect.Left <= _bounds.Left && rect.Top <= _bounds.Top && rect.Right >= _bounds.Right && rect.Bottom >= _bounds.Bottom;
        // Notification state supplements frame geometry; it never pauses unrelated monitors by itself.
        if (covers && hr == 0 && notification is 3 or 4)
            _log.LogDebug("fullscreen notification state={State} screen={Screen}", notification, _screen);
        return covers;
    }
    private static bool InputDesktopAccessible()
    {
        nint desktop = OpenInputDesktop(0, false, 1);
        if (desktop == 0) return false;
        CloseDesktop(desktop); return true;
    }
    private async Task ReportAsync(string type)
    {
        await _writes.WaitAsync();
        try { if (_pipe.IsConnected) await _writer.WriteLineAsync(JsonSerializer.Serialize(new { schemaVersion = 1, type, screenIndex = _screen })); }
        catch (Exception ex) when (ex is IOException or ObjectDisposedException) { }
        finally { _writes.Release(); }
    }
    private bool DesktopInputAllowed() => !_closing && !_paused && !_manual && !_locked && !_powerSuspended &&
        DesktopProbe.IsDesktopForeground(_target, GetForegroundWindow());
    private double ReadBottomInsetRatio()
    {
        var screen = Screen.FromHandle(Handle);
        return DesktopViewportInsets.BottomRatio(screen.Bounds, screen.WorkingArea);
    }
    private async Task ReportActionAsync(string control)
    {
        if (!DesktopControlLayout.IsAction(control) || !DesktopInputAllowed()) return;
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(2));
        try { await _writes.WaitAsync(timeout.Token); }
        catch (OperationCanceledException) { return; }
        try { if (_pipe.IsConnected) await _writer.WriteLineAsync(JsonSerializer.Serialize(new { schemaVersion = 1, type = "desktopAction", control, screenIndex = _screen }).AsMemory(), timeout.Token); }
        catch (Exception ex) when (ex is IOException or ObjectDisposedException or OperationCanceledException) { }
        finally { _writes.Release(); }
    }
    private void Post(Action action)
    {
        if (IsDisposed || !IsHandleCreated) return;
        try { BeginInvoke(action); } catch (InvalidOperationException) { }
    }
    private void Quit(bool rebuild)
    {
        if (_closing) return;
        _closing = true; _tick.Stop(); Hide();
        if (rebuild) { _exitCode = ExitCode.DesktopAttachFailed; _ = ReportAsync("rebuild"); }
        Close();
    }
    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x0084) { m.Result = (nint)(-1); return; } // HTTRANSPARENT, no input interception.
        if (m.Msg is 0x007E or 0x02E0) { Post(() => Quit(true)); } // display/DPI change => new process/HWND
        if (m.Msg == 0x02B1)
        {
            if ((int)m.WParam == 7) _locked = true;
            if ((int)m.WParam == 8) _locked = false;
        }
        if (m.Msg == 0x0218)
        {
            if ((int)m.WParam == 4) _powerSuspended = true;
            if ((int)m.WParam is 7 or 18) { _powerSuspended = false; Post(() => Quit(true)); }
        }
        base.WndProc(ref m);
    }
    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _closing = true; _tick.Dispose();
            if (IsHandleCreated) WTSUnRegisterSessionNotification(Handle);
            _surface?.Dispose(); _writer.Dispose();
            _actions?.Dispose();
        }
        base.Dispose(disposing);
    }

    [StructLayout(LayoutKind.Sequential)] private struct NativeRect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll", SetLastError = true)] private static extern nint SetThreadDpiAwarenessContext(nint context);
    [DllImport("user32.dll")] private static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool GetPhysicalCursorPos(out Point point);
    [DllImport("user32.dll")] private static extern bool PhysicalToLogicalPointForPerMonitorDPI(nint hwnd, ref Point point);
    [DllImport("user32.dll")] private static extern bool ScreenToClient(nint hwnd, ref Point point);
    [DllImport("user32.dll")] private static extern bool GetClientRect(nint hwnd, out NativeRect rect);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(nint hwnd, out NativeRect rect);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(nint hwnd);
    [DllImport("user32.dll")] private static extern bool IsIconic(nint hwnd);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(nint hwnd, out int pid);
    [DllImport("user32.dll", SetLastError = true)] private static extern nint OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] private static extern bool CloseDesktop(nint desktop);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(nint hwnd, uint attribute, out NativeRect value, int size);
    [DllImport("shell32.dll")] private static extern int SHQueryUserNotificationState(out int state);
    [DllImport("wtsapi32.dll", SetLastError = true)] private static extern bool WTSRegisterSessionNotification(nint hwnd, int flags);
    [DllImport("wtsapi32.dll")] private static extern bool WTSUnRegisterSessionNotification(nint hwnd);
}
