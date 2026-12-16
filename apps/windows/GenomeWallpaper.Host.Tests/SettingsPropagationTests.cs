using System.Collections;
using System.Diagnostics;
using System.IO.Pipes;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Windows.Forms;
using GenomeWallpaper.Host.Bridge;
using GenomeWallpaper.Host.Cli;
using GenomeWallpaper.Host.Controller;
using GenomeWallpaper.Host.Domain;
using GenomeWallpaper.Host.Shell;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace GenomeWallpaper.Host.Tests;

public sealed class SettingsPropagationTests
{
    [Fact]
    public async Task PersistedDisplaySettingsReachTheMatchingRendererPipe()
    {
        string dir = Path.Combine(Path.GetTempPath(), "gw-propagation-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            var store = new DatasetStore(dir);
            var selections = new SelectionRegistry();
            var model = new BridgeModel(() => null);
            var imports = new ImportSessionManager(dir, store);
            var settings = new SettingsStore(dir);
            var native = new NativeOperations(NativeOperations.ControllerRole, model, store, selections, imports, settings);
            using var activate = new EventWaitHandle(false, EventResetMode.ManualReset);
            var context = new ControllerContext(model, new CliOptions(), dir, "http://127.0.0.1:1/", activate, () => Task.FromResult("repair"), store, selections, native, settings);
            using var ui = new Control();
            using var supervisor = new DesktopSupervisor(context, ui, NullLoggerFactory.Instance, _ => { });
            string name = "GenomeWallpaper-test-" + Guid.NewGuid().ToString("N");
            using var server = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            using var client = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            var connection = server.WaitForConnectionAsync(); await client.ConnectAsync(); await connection;
            using var writer = new StreamWriter(server, new UTF8Encoding(false), 1024, true) { AutoFlush = true };
            using var reader = new StreamReader(client, Encoding.UTF8, false, 1024, true);
            using var process = new Process(); // Identity placeholder only; no child process is started.
            var childType = typeof(DesktopSupervisor).GetNestedType("Child", BindingFlags.NonPublic)!;
            var child = Activator.CreateInstance(childType, 1, process, server)!;
            childType.GetProperty("Writer")!.SetValue(child, writer);
            var children = (IDictionary)typeof(DesktopSupervisor).GetField("_children", BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(supervisor)!;
            children.Add(1, child);
            try
            {
                using var patch = JsonDocument.Parse("{\"autoTravel\":false,\"primaryColor\":\"#112233\"}");
                settings.Save("screen-1", patch.RootElement, out _);
                string? packet = await reader.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(3));
                using var message = JsonDocument.Parse(packet!);
                Assert.Equal("settings", message.RootElement.GetProperty("type").GetString());
                Assert.False(message.RootElement.GetProperty("settings").GetProperty("autoTravel").GetBoolean());
                Assert.Equal("#112233", message.RootElement.GetProperty("settings").GetProperty("primaryColor").GetString());
            }
            finally { children.Clear(); }
        }
        finally { Directory.Delete(dir, true); }
    }

    [Fact]
    public async Task EarlyPauseReasonsAreIndependentBeforeWebViewInitialization()
    {
        using var surface = new WebSurface(Path.GetTempPath(), "controller", _ => { });
        await surface.PauseAsync(true, "manual"); await surface.PauseAsync(true, "host"); await surface.PauseAsync(false, "manual");
        var reasons = (HashSet<string>)typeof(WebSurface).GetField("_pauseReasons", BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(surface)!;
        Assert.Equal(new[] { "host" }, reasons.ToArray());
        await surface.PauseAsync(false, "host"); Assert.Empty(reasons);
    }
}
