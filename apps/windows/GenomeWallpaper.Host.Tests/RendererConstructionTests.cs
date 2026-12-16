using System.IO.Pipes;
using System.Reflection;
using GenomeWallpaper.Host.Cli;
using GenomeWallpaper.Host.Shell;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace GenomeWallpaper.Host.Tests;

public sealed class RendererConstructionTests
{
    [Fact]
    public async Task FormBaseConstructorDoesNotReadTheUnassignedDesktopTargetOrCreateAHwnd()
    {
        string name = "GenomeWallpaper-constructor-" + Guid.NewGuid().ToString("N");
        using var server = new NamedPipeServerStream(name, PipeDirection.InOut, 1,
            PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        using var client = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous);
        Task connected = server.WaitForConnectionAsync();
        client.Connect(2000);
        await connected.WaitAsync(TimeSpan.FromSeconds(2));
        // Only construction is exercised: no Explorer lookup, HWND, desktop attachment or browser.
        var target = new DesktopTarget(0, 0, DesktopLayout.Traditional, 0, 0);
        using var window = (RendererWindow)Activator.CreateInstance(typeof(RendererWindow),
            BindingFlags.NonPublic | BindingFlags.Instance, null,
            new object[] { new CliOptions(), Path.GetTempPath(), "http://127.0.0.1:17853/", 0,
                new System.Drawing.Rectangle(0, 0, 1920, 1080), target,
                new DesktopProbe(NullLoggerFactory.Instance), client, NullLoggerFactory.Instance }, null)!;
        Assert.False(window.IsHandleCreated);
    }
}
