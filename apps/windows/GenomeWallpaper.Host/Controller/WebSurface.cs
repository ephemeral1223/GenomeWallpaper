using System.Text.Json;
using System.Runtime.InteropServices;
using Microsoft.Extensions.Logging;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace GenomeWallpaper.Host.Controller;

/// <summary>Shared browser boundary; renderer constructs this only after desktop attachment.</summary>
public sealed class WebSurface : IDisposable
{
    public WebView2 View { get; } = new() { Dock = DockStyle.Fill };
    private readonly string _dataDir;
    private readonly string _role;
    private readonly Action<string> _status;
    private bool _ready;
    private bool _disposed;
    private bool _browserFailed;
    private readonly HashSet<string> _pauseReasons = new(StringComparer.Ordinal);
    private object? _hostState;
    public string? LastReport { get; private set; }
    public bool IsPageLoaded => _ready;
    public event Action? BrowserFailed;
    public event Action<IReadOnlyList<Shell.DesktopControlRegion>>? DesktopControlsReceived;
    private bool _dashboardPending;

    private static readonly JsonSerializerOptions WebJson = new(JsonSerializerDefaults.Web);
    private readonly NativeOperations? _native;
    private readonly ILogger? _log;
    private readonly HashSet<string> _pendingNative = new(StringComparer.Ordinal);

    public WebSurface(string dataDir, string role, Action<string> status, NativeOperations? native = null, ILogger? log = null)
    {
        _dataDir = dataDir; _role = role; _status = status; _native = native; _log = log;
    }

    public async Task InitializeAsync(Cli.CliOptions options, string bridge, object hostState)
    {
        _hostState = hostState;
        string? runtime = RuntimePath(options);
        string udf = Path.Combine(_dataDir, "webview", _role);
        Directory.CreateDirectory(udf);
        string stage = "create-environment";
        try
        {
            LogWindowState(stage);
            var environment = await CoreWebView2Environment.CreateAsync(runtime, udf);
            if (_disposed) return;
            stage = "create-controller";
            LogWindowState(stage);
            await View.EnsureCoreWebView2Async(environment);
            LogWindowState("controller-ready");
        }
        catch (Exception ex)
        {
            LogWindowState("failed-" + stage);
            _log?.LogError(ex, "WebView2 initialization failed stage={Stage} role={Role}", stage, _role);
            throw;
        }
        if (_disposed || _browserFailed) return;
        LogWindowState("configure-controller");
        var core = View.CoreWebView2;
        core.SetVirtualHostNameToFolderMapping("genome-wallpaper.invalid", options.Assets, CoreWebView2HostResourceAccessKind.Deny);
        core.Settings.AreDefaultScriptDialogsEnabled = false;
        core.Settings.AreHostObjectsAllowed = false;
        core.Settings.IsWebMessageEnabled = true;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.AreDefaultContextMenusEnabled = !_role.StartsWith("renderer", StringComparison.Ordinal);
        core.NavigationStarting += (_, e) => { e.Cancel = !WebMessageProtocol.AllowedSource(e.Uri); if (!e.Cancel) _ready = false; };
        core.FrameNavigationStarting += (_, e) => e.Cancel = true;
        core.NewWindowRequested += (_, e) => e.Handled = true;
        core.DownloadStarting += (_, e) => e.Cancel = true;
        core.PermissionRequested += (_, e) =>
        {
            _log?.LogInformation("WebView2 permission request kind={Kind} trustedSource={Trusted}", e.PermissionKind, WebMessageProtocol.AllowedSource(e.Uri));
            e.State = CoreWebView2PermissionState.Deny;
        };
        core.ProcessFailed += (_, e) =>
        {
            bool fatal = e.ProcessFailedKind is CoreWebView2ProcessFailedKind.BrowserProcessExited or CoreWebView2ProcessFailedKind.RenderProcessExited or CoreWebView2ProcessFailedKind.RenderProcessUnresponsive;
            _log?.Log(fatal ? LogLevel.Error : LogLevel.Warning, "WebView2 process failed kind={Kind} reason={Reason} exit=0x{Exit:X8} description={Description} module={Module}",
                e.ProcessFailedKind, e.Reason, e.ExitCode, e.ProcessDescription, e.FailureSourceModulePath);
            // WebView2 recovers utility/GPU child failures itself. Only terminal
            // browser/main-frame failures end this surface's session.
            if (fatal) QueueBrowserFailure();
        };
        core.WebMessageReceived += Receive;
        core.NavigationCompleted += async (_, e) =>
        {
            _log?.LogInformation("WebView2 navigation completed success={Success} status={Status} role={Role}", e.IsSuccess, e.WebErrorStatus, _role);
            if (!e.IsSuccess) { _status("PAGE_LOAD_FAILED: " + e.WebErrorStatus); QueueBrowserFailure(); return; }
            _ready = true;
            Send("hostState", _hostState ?? hostState);
            if (_dashboardPending) { _dashboardPending = false; Send("openDashboard", new { }); }
            try { foreach (string reason in _pauseReasons.ToArray()) await PauseAsync(true, reason); }
            catch (Exception ex) { _status("PAUSE_FAILED: " + ex.GetType().Name); QueueBrowserFailure(); }
            _status("控制窗口已就绪。可在仪表盘导入数据、调整显示；关闭窗口后程序仍在托盘运行。");
        };
        LogWindowState("navigate");
        View.Source = new Uri(WebMessageProtocol.Origin + "/index.html?bridge=" + Uri.EscapeDataString(bridge));
    }

    private void QueueBrowserFailure()
    {
        if (_disposed || _browserFailed) return;
        _browserFailed = true; _ready = false;
        // Closing/disposal from inside a WebView2 COM callback can invalidate
        // HWNDs while native initialization/navigation is still unwinding.
        if (!View.IsHandleCreated) return;
        View.BeginInvoke((Action)(() => { if (!_disposed) BrowserFailed?.Invoke(); }));
    }

    private void LogWindowState(string stage)
    {
        nint hwnd = View.IsHandleCreated ? View.Handle : 0;
        Form? owner = View.FindForm();
        nint parent = owner?.IsHandleCreated == true ? owner.Handle : 0;
        _log?.LogInformation("WebView2 stage={Stage} role={Role} thread={Thread} apartment={Apartment} context={Context} hwnd=0x{Hwnd:X} valid={Valid} parent=0x{Parent:X} parentValid={ParentValid} visible={Visible} size={Width}x{Height} disposed={Disposed}",
            stage, _role, Environment.CurrentManagedThreadId, Thread.CurrentThread.GetApartmentState(), SynchronizationContext.Current?.GetType().Name ?? "none",
            hwnd, IsWindow(hwnd), parent, IsWindow(parent), View.Visible, View.Width, View.Height, View.IsDisposed);
    }

    [DllImport("user32.dll")] private static extern bool IsWindow(nint hwnd);

    public static string? RuntimePath(Cli.CliOptions options)
    {
        if (options.Runtime is { } path && File.Exists(Path.Combine(path, "msedgewebview2.exe"))) return path;
        if (options.AllowEvergreen) return null;
        throw new HostFailure(ExitCode.FixedRuntimeMissing, "FIXED_RUNTIME_MISSING: provide the bundled Fixed Runtime directory");
    }

    private void Receive(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            string raw = e.WebMessageAsJson;
            if (raw.Length > 256 * 1024 || !WebMessageProtocol.AllowedSource(e.Source)) { _status("WEB_MESSAGE_REJECTED"); return; }
            using (var json = JsonDocument.Parse(raw))
            {
                if (json.RootElement.ValueKind == JsonValueKind.Object && json.RootElement.TryGetProperty("ok", out _)) return;
            }
            if (!WebMessageProtocol.TryReadEnvelope(e.Source, raw, out string envelopeId, out string envelopeType, out var envelopePayload))
            { _status("WEB_MESSAGE_REJECTED"); return; }
            if (envelopeType == "desktopControls" && _role.StartsWith("renderer-", StringComparison.Ordinal))
            {
                var controls = Shell.DesktopControlLayout.Parse(envelopePayload);
                DesktopControlsReceived?.Invoke(controls);
                View.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new { schemaVersion = 1, id = envelopeId, ok = true, result = new { accepted = true } }));
                return;
            }
            if (_native is not null && NativeOperations.Handles(envelopeType))
            {
                _log?.LogInformation("native dispatch received type={Type} thread={Thread}", envelopeType, Environment.CurrentManagedThreadId);
                DispatchNative(envelopeId, envelopeType, envelopePayload);
                return;
            }
            if (!WebMessageProtocol.TryRead(e.Source, raw, out string id, out var payload)) { _status("WEB_MESSAGE_REJECTED"); return; }
            string reports = Path.Combine(_dataDir, "reports");
            Directory.CreateDirectory(reports);
            string path = Path.Combine(reports, "web-" + _role + ".json");
            string safe = WebMessageProtocol.Redact(payload.GetRawText());
            File.WriteAllText(path + ".tmp", safe);
            File.Move(path + ".tmp", path, true);
            LastReport = path;
            View.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new { schemaVersion = 1, id, ok = true, result = new { accepted = true } }));
            _status("已接收并保存网页观察报告；不代表所有实机检查通过。");
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or IOException or UnauthorizedAccessException or ArgumentException)
        { _status("WEB_MESSAGE_ERROR: " + ex.GetType().Name); }
    }

    /// <summary>
    /// The picker leaves the WebView2 callback and stays on the UI STA; disk operations run on the pool.
    /// </summary>
    private async void DispatchNative(string id, string type, JsonElement payload)
    {
        if (!_pendingNative.Add(id)) return;
        string json = payload.GetRawText();
        NativeReply reply;
        try
        {
            if (type == "selectFiles")
            {
                // Leave the WebMessage callback before opening the modal STA
                // dialog, while retaining this WinForms synchronization context.
                await Task.Yield();
                _log?.LogInformation("native picker entering thread={Thread} apartment={Apartment}", Environment.CurrentManagedThreadId, Thread.CurrentThread.GetApartmentState());
                using JsonDocument document = JsonDocument.Parse(json);
                reply = _native!.Handle(id, type, document.RootElement);
            }
            else reply = await Task.Run(() =>
            {
                _log?.LogInformation("native operation entering type={Type} thread={Thread}", type, Environment.CurrentManagedThreadId);
                using JsonDocument document = JsonDocument.Parse(json);
                return _native!.Handle(id, type, document.RootElement);
            });
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or ArgumentException or System.Threading.ThreadStateException or System.ComponentModel.Win32Exception)
        { reply = NativeReply.Failure("NATIVE_OPERATION_FAILED", ex.GetType().Name); }
        finally { _pendingNative.Remove(id); }
        _log?.LogInformation("native dispatch completed type={Type} ok={Ok} ready={Ready} disposed={Disposed}", type, reply.Ok, _ready, _disposed);
        if (!_ready || _disposed) return;
        object envelope = reply.Ok
            ? new { schemaVersion = 1, id, ok = true, result = reply.Result }
            : new { schemaVersion = 1, id, ok = false, error = new { code = reply.ErrorCode, message = reply.ErrorMessage } };
        View.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(envelope, WebJson));
    }

    public void Send(string type, object payload)
    {
        if (type == "hostState") _hostState = payload;
        if (!_ready || _disposed) return;
        View.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new { schemaVersion = 1, id = "host-" + Guid.NewGuid().ToString("N"), type, payload }));
    }
    public void OpenDashboard()
    {
        if (_disposed) return;
        if (!_ready) { _dashboardPending = true; return; }
        Send("openDashboard", new { });
    }
    public async Task PauseAsync(bool paused, string reason)
    {
        if (paused) _pauseReasons.Add(reason); else _pauseReasons.Remove(reason);
        if (!_ready || _disposed) return;
        Send("pause", new { isPaused = paused, reason });
        if (_pauseReasons.Any(active => active != "manual"))
        {
            View.Visible = false;
            bool suspended = await View.CoreWebView2.TrySuspendAsync();
            _status(suspended ? "浏览器已挂起。" : "业务动画已暂停；浏览器未确认挂起。");
        }
        else
        {
            View.CoreWebView2.Resume();
            View.Visible = true;
        }
    }
    public void Dispose() { _disposed = true; _ready = false; View.Dispose(); }
}
