using System.Collections;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows.Forms;
using System.Diagnostics;
using System.IO.Pipes;
using System.Text;
using GenomeWallpaper.Host.Bridge;
using GenomeWallpaper.Host.Cli;
using GenomeWallpaper.Host.Controller;
using Microsoft.Extensions.Logging.Abstractions;
using GenomeWallpaper.Host.Domain;
using GenomeWallpaper.Host.Shell;
using Xunit;

namespace GenomeWallpaper.Host.Tests;

public sealed class DesktopInputTests
{
    private static Type Required(string name)
    {
        Type? type = typeof(RendererWindow).Assembly.GetType("GenomeWallpaper.Host.Shell." + name);
        Assert.NotNull(type);
        return type;
    }
    private static object Parse(string controls)
    {
        using var json = JsonDocument.Parse("{\"controls\":" + controls + "}");
        return Required("DesktopControlLayout").GetMethod("Parse")!.Invoke(null, [json.RootElement])!;
    }
    private const string Valid = "[{\"control\":\"dashboard\",\"x\":0.1,\"y\":0.1,\"width\":0.08,\"height\":0.05},{\"control\":\"locale-toggle\",\"x\":0.3,\"y\":0.1,\"width\":0.08,\"height\":0.05}]";

    [Fact]
    public void OnlyTwoBoundedNamedButtonRectanglesAreAccepted()
    {
        Assert.Equal(2, ((IEnumerable)Parse(Valid)).Cast<object>().Count());
        Assert.Empty(((IEnumerable)Parse("[{\"control\":\"dashboard\",\"x\":0,\"y\":0,\"width\":1,\"height\":1}]")).Cast<object>());
        Assert.Empty(((IEnumerable)Parse(Valid.Replace("locale-toggle", "selectFiles"))).Cast<object>());
        Assert.Empty(((IEnumerable)Parse(Valid.Replace("0.08", "-0.08"))).Cast<object>());
        Assert.Empty(((IEnumerable)Parse(Valid.Replace("locale-toggle", "dashboard"))).Cast<object>());
    }

    [Fact]
    public void OwnOverlayDispatchesOnlyItsTwoButtonRegionsWithoutActivationOrTopmost()
    {
        var actions = new List<string>(); bool allowed = true;
        Type type = Required("DesktopActionOverlay");
        using var overlay = (Form)Activator.CreateInstance(type, (Action<string>)(actions.Add), (Func<bool>)(() => allowed))!;
        type.GetMethod("UpdateRegions")!.Invoke(overlay, [Parse(Valid), new System.Drawing.Rectangle(100, 100, 1000, 600)]);
        type.GetMethod("SetActive")!.Invoke(overlay, [true]);
        Assert.False(overlay.TopMost);
        Assert.True((bool)type.GetProperty("ShowWithoutActivation", BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(overlay)!);
        Click(overlay.Handle, 40, 15); Click(overlay.Handle, 100, 15); Click(overlay.Handle, 240, 15);
        Assert.Equal(["dashboard", "locale-toggle"], actions);
        allowed = false; Click(overlay.Handle, 40, 15); Assert.Equal(2, actions.Count);
        type.GetMethod("SetActive")!.Invoke(overlay, [false]); Assert.False(overlay.Visible);
    }

    [Fact]
    public void DesktopActionsToggleTheMatchingDisplayPersistentlyAndOpenTheController()
    {
        string dir = Path.Combine(Path.GetTempPath(), "gw-desktop-action-" + Guid.NewGuid().ToString("N"));
        try
        {
            var settings = new SettingsStore(dir); var opened = new List<int>();
            Type type = Required("DesktopActionDispatcher");
            object dispatcher = Activator.CreateInstance(type, settings, (Action<int>)(opened.Add))!;
            bool Handle(int screen, string action) => (bool)type.GetMethod("Handle")!.Invoke(dispatcher, [screen, action])!;
            Assert.True(Handle(2, "locale-toggle")); Assert.Equal("zh-CN", new SettingsStore(dir).Read("screen-2")["locale"]!.GetValue<string>());
            Assert.Equal("en", settings.Read("screen-0")["locale"]!.GetValue<string>());
            Assert.True(Handle(2, "locale-toggle")); Assert.Equal("en", settings.Read("screen-2")["locale"]!.GetValue<string>());
            Assert.True(Handle(2, "dashboard")); Assert.Equal([2], opened);
            Assert.False(Handle(2, "selectFiles")); Assert.False(Handle(-1, "dashboard"));
        }
        finally { if (Directory.Exists(dir)) Directory.Delete(dir, true); }
    }

    private static void Click(nint hwnd, int x, int y)
    {
        nint point = (nint)((y << 16) | x);
        SendMessage(hwnd, 0x0201, 1, point); SendMessage(hwnd, 0x0202, 0, point);
    }
    [DllImport("user32.dll")] private static extern nint SendMessage(nint hwnd, int message, nint wParam, nint lParam);

    [Fact]
    public async Task RendererPipeOnlyDispatchesAllowedActionsForItsAssignedScreen()
    {
        string dir = Path.Combine(Path.GetTempPath(), "gw-desktop-pipe-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            var store = new DatasetStore(dir); var selections = new SelectionRegistry(); var model = new BridgeModel(() => null);
            var settings = new SettingsStore(dir); var imports = new ImportSessionManager(dir, store);
            var native = new NativeOperations(NativeOperations.ControllerRole, model, store, selections, imports, settings);
            using var activate = new EventWaitHandle(false, EventResetMode.ManualReset);
            var context = new ControllerContext(model, new CliOptions(), dir, "http://127.0.0.1:1/", activate, () => Task.FromResult("repair"), store, selections, native, settings);
            using var ui = new Control(); _ = ui.Handle;
            using var supervisor = new DesktopSupervisor(context, ui, NullLoggerFactory.Instance, _ => { });
            typeof(DesktopSupervisor).GetField("_enabled", BindingFlags.NonPublic | BindingFlags.Instance)!.SetValue(supervisor, true);
            string name = "GenomeWallpaper-test-action-" + Guid.NewGuid().ToString("N");
            using var server = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            using var client = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            Task connected = server.WaitForConnectionAsync(); await client.ConnectAsync(); await connected;
            var writer = new StreamWriter(client, new UTF8Encoding(false), 1024, true) { AutoFlush = true };
            var reader = new StreamReader(server, Encoding.UTF8, false, 1024, true);
            using var process = new Process();
            var childType = typeof(DesktopSupervisor).GetNestedType("Child", BindingFlags.NonPublic)!;
            object child = Activator.CreateInstance(childType, 2, process, server)!;
            var children = (IDictionary)typeof(DesktopSupervisor).GetField("_children", BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(supervisor)!;
            children.Add(2, child);
            var received = new List<(int, string)>(); var first = new TaskCompletionSource(); var second = new TaskCompletionSource();
            supervisor.ActionRequested += (screen, action) => { received.Add((screen, action)); if (received.Count == 1) first.TrySetResult(); if (received.Count == 2) second.TrySetResult(); };
            Task reading = (Task)typeof(DesktopSupervisor).GetMethod("ReadChildAsync", BindingFlags.NonPublic | BindingFlags.Instance)!.Invoke(supervisor, [child, reader])!;
            try
            {
                await writer.WriteLineAsync("{\"schemaVersion\":1,\"type\":\"desktopAction\",\"control\":\"locale-toggle\",\"screenIndex\":999}");
                await first.Task.WaitAsync(TimeSpan.FromSeconds(3));
                await writer.WriteLineAsync("{\"schemaVersion\":1,\"type\":\"desktopAction\",\"control\":\"selectFiles\"}");
                await writer.WriteLineAsync("{\"schemaVersion\":1,\"type\":\"desktopAction\",\"control\":\"dashboard\"}");
                await second.Task.WaitAsync(TimeSpan.FromSeconds(3));
                Assert.Equal(new[] { (2, "locale-toggle"), (2, "dashboard") }, received);
            }
            finally
            {
                children.Clear(); typeof(DesktopSupervisor).GetField("_enabled", BindingFlags.NonPublic | BindingFlags.Instance)!.SetValue(supervisor, false);
                writer.Dispose(); client.Dispose(); await reading.WaitAsync(TimeSpan.FromSeconds(3));
            }
        }
        finally { Directory.Delete(dir, true); }
    }
}
