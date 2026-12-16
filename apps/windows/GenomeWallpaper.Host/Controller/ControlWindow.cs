using GenomeWallpaper.Host.Bridge;
using GenomeWallpaper.Host.Domain;
using Microsoft.Extensions.Logging;

namespace GenomeWallpaper.Host.Controller;

public sealed class ControlWindow : Form
{
    private readonly ControllerContext _context;
    private readonly WebSurface _surface;
    private readonly Label _status = new() { Dock = DockStyle.Bottom, Height = 64, Padding = new Padding(8), Text = "等待正式 HUD 载入…" };
    private readonly Shell.DesktopSupervisor _desktop;
    private readonly System.Windows.Forms.Timer _exitTimer = new();
    private bool _quitting, _paused, _pageLoadedAtExit;
    private int _exitCode;
    private readonly ILogger _log;
    private string _displayId;
    private readonly ComboBox _displayChoice = new() { DropDownStyle = ComboBoxStyle.DropDownList, Width = 165 };
    private readonly Shell.DesktopActionDispatcher _desktopActions;

    private ControlWindow(ControllerContext context, ILoggerFactory logging)
    {
        _context = context; _log = logging.CreateLogger<ControlWindow>();
        _displayId = context.Options.Screen is "all" or "primary"
            ? "screen-" + Math.Max(0, Array.FindIndex(Screen.AllScreens, screen => screen.Primary))
            : "screen-" + context.Options.Screen;
        context.Settings.ResolveDisplayId = id => id == "primary" ? "screen-" + Math.Max(0, Array.FindIndex(Screen.AllScreens, screen => screen.Primary)) : id;
        context.Settings.Changed += SettingsChanged;
        Text = "GenomeWallpaper — 控制窗口"; Width = 1050; Height = 760;
        StartPosition = FormStartPosition.CenterScreen;
        _surface = new WebSurface(context.DataDir, "controller", SetStatus, context.Native, _log);
        context.Selections.Picker = PickSourceFiles;
        _surface.BrowserFailed += () => { _exitCode = ExitCode.Unclassified; _ = ShutdownAsync(); };
        _desktop = new Shell.DesktopSupervisor(context, this, logging, SetStatus);
        _desktopActions = new Shell.DesktopActionDispatcher(context.Settings, screen => ShowDashboard("screen-" + screen));
        _desktop.ActionRequested += (screen, action) => _desktopActions.Handle(screen, action);
        var actions = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true };
        var displayChoice = _displayChoice;
        for (int i = 0; i < Screen.AllScreens.Length; i++) displayChoice.Items.Add("screen-" + i);
        displayChoice.SelectedItem = _displayId;
        displayChoice.SelectedIndexChanged += (_, _) =>
        {
            if (displayChoice.SelectedItem is not string id) return;
            _displayId = id;
            _surface.Send("hostState", new { role = "controller", displayId = id, nativeAvailable = true, settings = context.Settings.Read(id) });
        };
        actions.Controls.Add(new Label { Text = "设置显示器", AutoSize = true, Padding = new Padding(0, 7, 0, 0) });
        actions.Controls.Add(displayChoice);
        Add("启动/停止桌面", async (_, _) => await ToggleDesktopAsync());
        Add("暂停/继续", async (_, _) => await TogglePauseAsync());
        Controls.Add(_surface.View); Controls.Add(actions); Controls.Add(_status);
        Button Add(string title, EventHandler handler) { var button = new Button { Text = title, AutoSize = true }; button.Click += handler; actions.Controls.Add(button); return button; }
        Shown += async (_, _) =>
        {
            try
            {
                await _surface.InitializeAsync(context.Options, context.BridgeBaseUrl, new { mode = "controller", role = "controller", displayId = _displayId, nativeAvailable = true, runtimeMode = context.Options.AllowEvergreen && !File.Exists(Path.Combine(context.Options.Runtime ?? "", "msedgewebview2.exe")) ? "evergreen-development" : "fixed", screenIndex = -1, isSynthetic = false, settings = context.Settings.Read(_displayId) });
                if (!_quitting && !IsDisposed && (context.Options.Desktop || context.Options.StartWallpaper)) await _desktop.StartAsync();
            }
            catch (Exception ex)
            {
                if (_quitting) return; // The user/auto-exit cancelled an in-flight initialization.
                _exitCode = ex is HostFailure failure ? failure.ExitCode : ExitCode.Unclassified;
                SetStatus($"初始化失败：{ex.GetType().Name} (0x{ex.HResult:X8})。详见本次日志。");
                _log.LogError(ex, "preview initialization failed"); await ShutdownAsync();
            }
        };
        if (context.Options.ExitAfterSeconds is double secs)
        {
            _exitTimer.Interval = (int)Math.Min(int.MaxValue, Math.Ceiling(secs * 1000));
            _exitTimer.Tick += async (_, _) =>
            {
                _exitTimer.Stop();
                if (!_surface.IsPageLoaded) { _exitCode = ExitCode.Unclassified; _log.LogError("auto-exit reached before the page loaded"); }
                await ShutdownAsync();
            };
            _exitTimer.Start();
        }
    }
    public static int Run(ControllerContext context, ILoggerFactory logging, bool headless = false)
    {
        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Application.EnableVisualStyles();
        using var window = new ControlWindow(context, logging);
        if (headless)
        {
            // The default startup owns the tray and the wallpaper; the controller
            // window only exists so activation and shutdown have one UI thread.
            window.ShowInTaskbar = false;
            window.Opacity = 0;
            window.WindowState = FormWindowState.Minimized;
        }
        using var tray = new TrayIcon(window);
        var registration = ThreadPool.RegisterWaitForSingleObject(context.Activate, (_, _) =>
        {
            if (window.IsHandleCreated && !window.IsDisposed) window.BeginInvoke((Action)window.ShowWindow);
        }, null, Timeout.Infinite, false);
        try { Application.Run(window); }
        finally { registration.Unregister(null); }
        window._log.LogInformation("controller exited code={Code} pageLoaded={Loaded} reportReceived={Report}", window._exitCode, window._pageLoadedAtExit, window._surface.LastReport != null);
        return window._exitCode;
    }
    /// <summary>Native dialog for selectFiles; runs on the UI thread and returns paths only to the host.</summary>
    private IReadOnlyList<string> PickSourceFiles()
    {
        using var dialog = new OpenFileDialog
        {
            Title = "选择序列或注释文件",
            Multiselect = true,
            CheckFileExists = true,
            Filter = "序列与注释|*.gb;*.gbk;*.genbank;*.fasta;*.fa;*.fna;*.gff;*.gff3|所有文件|*.*",
        };
        return dialog.ShowDialog(this) == DialogResult.OK ? dialog.FileNames : Array.Empty<string>();
    }

    public void SetStatus(string text)
    {
        if (IsDisposed) return;
        _status.Text = WebMessageProtocol.Redact(text);
    }
    /// <summary>Navigates to the committed dataset (current record when it still exists), not a hardcoded fixture record.</summary>
    public void SendTestNavigation()
    {
        if (!NavigationTarget.TryResolve(_context.Store.Current, _context.Bridge.GetSnapshot().Navigation, out string recordId, out int focusBp))
        {
            SetStatus("请先在仪表盘中导入序列文件，再将当前位置同步到壁纸。");
            return;
        }
        try
        {
            if (_context.Store.Current?.DatasetId == "compat-fixture")
                focusBp = Math.Min(3, Math.Max(0, (_context.Store.Current.FindRecord(recordId)?.LengthBp ?? 1) - 1));
            _context.Bridge.IssueNavigation(recordId, focusBp, true);
            SetStatus($"导航已发送：{recordId} / focus {focusBp}。");
        }
        catch (Exception ex)
        {
            SetStatus("NAVIGATION_FAILED: " + ex.GetType().Name);
            _log.LogWarning(ex, "navigation request failed for {RecordId}", recordId);
        }
    }
    public void ShowWindow()
    {
        // Default wallpaper startup keeps this form transparent and off the taskbar.
        // Opening it from the tray or a second launch must restore both properties.
        Opacity = 1;
        ShowInTaskbar = true;
        Show();
        WindowState = FormWindowState.Normal;
        Activate();
    }
    public void ShowDashboard(string? displayId = null)
    {
        if (displayId is not null && _displayChoice.Items.Contains(displayId)) _displayChoice.SelectedItem = displayId;
        ShowWindow(); _surface.OpenDashboard();
    }
    public void ToggleLocale() => _desktopActions.Handle(int.Parse(_displayId.AsSpan("screen-".Length), System.Globalization.CultureInfo.InvariantCulture), "locale-toggle");
    private void SettingsChanged(string displayId, System.Text.Json.Nodes.JsonObject settings)
    {
        if (displayId != _displayId || IsDisposed || !IsHandleCreated) return;
        try { BeginInvoke((Action)(() => { if (_displayId == displayId) _surface.Send("hostState", new { role = "controller", displayId, nativeAvailable = true, settings }); })); }
        catch (InvalidOperationException) { }
    }
    public async Task ToggleDesktopAsync()
    {
        try { if (_desktop.Running) await _desktop.StopAsync(); else await _desktop.StartAsync(); }
        catch (Exception ex) { SetStatus("DESKTOP_START_FAILED: " + ex.GetType().Name); _log.LogError(ex, "desktop start failed"); }
    }
    public async Task TogglePauseAsync()
    {
        _paused = !_paused;
        await _surface.PauseAsync(_paused, "manual");
        await _desktop.SetPausedAsync(_paused);
    }
    private async Task RepairAsync()
    {
        bool wasRunning = _desktop.Running;
        await _desktop.StopAsync();
        try
        {
            _context.BridgeBaseUrl = await _context.Repair();
            _surface.View.Source = new Uri(WebMessageProtocol.Origin + "/index.html?bridge=" + Uri.EscapeDataString(_context.BridgeBaseUrl));
            if (wasRunning) await _desktop.StartAsync();
            SetStatus("重新配对完成，旧地址已失效。请复制新地址到WE。");
        }
        catch (Exception ex) { SetStatus("PAIRING_FAILED: " + ex.GetType().Name); }
    }
    public void OpenReport()
    {
        string folder = Path.Combine(_context.DataDir, "reports"); Directory.CreateDirectory(folder);
        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(folder) { UseShellExecute = true });
    }
    public async Task ShutdownAsync()
    {
        if (_quitting) return;
        _pageLoadedAtExit = _surface.IsPageLoaded;
        _quitting = true; _exitTimer.Stop();
        _log.LogInformation("controller shutdown started pageLoaded={Loaded}", _pageLoadedAtExit);
        await _desktop.StopAsync();
        _log.LogInformation("controller closing window");
        Close();
    }
    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (!_quitting && e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; Hide(); }
        base.OnFormClosing(e);
    }
    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _context.Settings.Changed -= SettingsChanged;
            _log.LogInformation("controller disposing browser");
            _exitTimer.Dispose(); _surface.Dispose(); _desktop.Dispose();
            _log.LogInformation("controller browser disposed");
        }
        base.Dispose(disposing);
    }
}
