using System.Diagnostics;
using System.IO.Pipes;
using System.Text;
using Xunit;

namespace GenomeWallpaper.Host.Tests;

/// <summary>
/// 验证 supervisor/renderer 管道写超时所依赖的前提：对端不读取、管道缓冲写满时，
/// 带取消标记的 WriteLineAsync 能否真正返回。不启动 HostApp、WebView2 或桌面。
/// </summary>
public class PipeWriteTimeoutTests
{
    [Fact]
    public async Task BlockedPipeWriteObservesCancellation()
    {
        string name = "GenomeWallpaper-test-" + Guid.NewGuid().ToString("N");
        using var server = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        using var client = new NamedPipeClientStream(".", name, PipeDirection.InOut,
            PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        Task connecting = server.WaitForConnectionAsync();
        await client.ConnectAsync();
        await connecting; // 客户端此后不读取：缓冲写满后服务端写应阻塞

        using var writer = new StreamWriter(server, new UTF8Encoding(false), 1024, true) { AutoFlush = true };
        string payload = new string('x', 4 * 1024 * 1024);
        using var timeout = new CancellationTokenSource(TimeSpan.FromMilliseconds(500));
        var clock = Stopwatch.StartNew();
        Exception? failure = await Record.ExceptionAsync(() => writer.WriteLineAsync(payload.AsMemory(), timeout.Token));
        clock.Stop();

        Assert.True(failure is OperationCanceledException,
            "blocked pipe write returned " + (failure?.GetType().Name ?? "success") + " instead of observing the token");
        Assert.True(clock.Elapsed < TimeSpan.FromSeconds(5), "blocked pipe write returned after " + clock.ElapsedMilliseconds + "ms");
    }
}
