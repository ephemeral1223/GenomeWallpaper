using System.Diagnostics;
using System.Reflection;
using System.IO.Pipes;
using System.Windows.Forms;
using GenomeWallpaper.Host.Bridge;
using GenomeWallpaper.Host.Cli;
using GenomeWallpaper.Host.Controller;
using GenomeWallpaper.Host.Domain;
using GenomeWallpaper.Host.Shell;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace GenomeWallpaper.Host.Tests;

/// <summary>
/// Stop must interrupt an in-flight start instead of queueing behind its attach wait.
/// These tests never launch a renderer: they hold the operation lock directly, which is
/// exactly the state a start leaves behind while it waits for the pipe to connect.
/// </summary>
public class DesktopSupervisorStopTests
    : IDisposable
{
    private const BindingFlags Private = BindingFlags.NonPublic | BindingFlags.Instance;
    private readonly List<string> _tempDirs = new();

    private static T Field<T>(object target, string name) where T : class
        => (T)(typeof(DesktopSupervisor).GetField(name, Private)!.GetValue(target)!);

    private (DesktopSupervisor Supervisor, SemaphoreSlim Operations) Create()
    {
        string dataDir = Path.Combine(Path.GetTempPath(), "gw-stop-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dataDir);
        _tempDirs.Add(dataDir);
        var store = new DatasetStore(dataDir);
        var selections = new SelectionRegistry();
        var model = new BridgeModel(() => null);
        var imports = new ImportSessionManager(dataDir, store);
        var native = new NativeOperations(NativeOperations.ControllerRole, model, store, selections, imports);
        var context = new ControllerContext(model, new CliOptions(), dataDir, "http://127.0.0.1:1/",
            new EventWaitHandle(false, EventResetMode.ManualReset), () => Task.FromResult("repair"), store, selections, native, new SettingsStore(dataDir));
        var supervisor = new DesktopSupervisor(context, new Control(), NullLoggerFactory.Instance, _ => { });
        return (supervisor, Field<SemaphoreSlim>(supervisor, "_operations"));
    }

    [Fact]
    public async Task StopCancelsAnOperationThatStillHoldsTheStartLock()
    {
        var (supervisor, operations) = Create();
        using var tokenSource = Field<CancellationTokenSource>(supervisor, "_lifetime");
        await operations.WaitAsync();
        var clock = Stopwatch.StartNew();
        try
        {
            await supervisor.StopAsync();
            clock.Stop();
            Assert.True(tokenSource.IsCancellationRequested, "stop did not cancel the in-flight start scope");
            Assert.True(clock.Elapsed < TimeSpan.FromSeconds(8),
                "stop waited " + clock.ElapsedMilliseconds + "ms behind a held start lock");
        }
        finally
        {
            operations.Release();
            supervisor.Dispose();
        }
    }

    [Fact]
    public async Task StopIsFastAndIdempotentWhenIdle()
    {
        var (supervisor, operations) = Create();
        var first = Stopwatch.StartNew();
        await supervisor.StopAsync();
        first.Stop();
        var second = Stopwatch.StartNew();
        await supervisor.StopAsync();
        second.Stop();
        Assert.True(first.Elapsed < TimeSpan.FromSeconds(3), "idle stop took " + first.ElapsedMilliseconds + "ms");
        Assert.True(second.Elapsed < TimeSpan.FromSeconds(3), "second stop took " + second.ElapsedMilliseconds + "ms");
        Assert.Equal(1, operations.CurrentCount);
        supervisor.Dispose();
    }

    [Fact]
    public void ChildCloseIsFirstCallerWins()
    {
        var process = new Process();
        var pipe = new NamedPipeServerStream("GenomeWallpaper-test-" + Guid.NewGuid().ToString("N"),
            PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        var childType = typeof(DesktopSupervisor).GetNestedType("Child", BindingFlags.NonPublic)!;
        object child = Activator.CreateInstance(childType, BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic,
            null, new object[] { 0, process, pipe }, null)!;
        MethodInfo close = childType.GetMethod("TryClose")!;
        try
        {
            Assert.Equal(true, close.Invoke(child, null));
            Assert.Equal(false, close.Invoke(child, null));
        }
        finally
        {
            pipe.Dispose();
            process.Dispose();
        }
    }

    public void Dispose()
    {
        foreach (string dir in _tempDirs)
        {
            try { Directory.Delete(dir, true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        }
    }
}
