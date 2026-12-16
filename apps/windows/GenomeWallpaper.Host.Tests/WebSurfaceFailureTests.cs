using System.Reflection;
using GenomeWallpaper.Host.Controller;
using Xunit;

namespace GenomeWallpaper.Host.Tests;

public sealed class WebSurfaceFailureTests
{
    private static readonly MethodInfo Fail = typeof(WebSurface).GetMethod("QueueBrowserFailure", BindingFlags.NonPublic | BindingFlags.Instance)!;

    [Fact]
    public async Task FailureLeavesNativeCallbackBeforeClosingAndCoalescesNotifications()
    {
        using var surface = new WebSurface(Path.GetTempPath(), "controller", _ => { });
        _ = surface.View.Handle;
        bool insideNativeCallback = true;
        int notifications = 0;
        var handled = new TaskCompletionSource();
        surface.BrowserFailed += () =>
        {
            Assert.False(insideNativeCallback);
            notifications++;
            surface.Dispose(); // The real controller closes/disposes the browser here.
            handled.TrySetResult();
        };
        Fail.Invoke(surface, null);
        Fail.Invoke(surface, null);
        Assert.False(surface.View.IsDisposed);
        insideNativeCallback = false;
        await handled.Task.WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal(1, notifications);
        Assert.True(surface.View.IsDisposed);
    }

    [Fact]
    public async Task ClosingBeforeQueuedFailureDoesNotInvokeOwnerAgain()
    {
        using var surface = new WebSurface(Path.GetTempPath(), "controller", _ => { });
        _ = surface.View.Handle;
        int notifications = 0;
        surface.BrowserFailed += () => notifications++;
        Fail.Invoke(surface, null);
        surface.Dispose();
        await Task.Yield();
        Assert.Equal(0, notifications);
    }
}
