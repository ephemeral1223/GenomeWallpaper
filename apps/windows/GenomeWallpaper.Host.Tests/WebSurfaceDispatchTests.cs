using System.Reflection;
using System.Text.Json;
using GenomeWallpaper.Host.Bridge;
using GenomeWallpaper.Host.Controller;
using GenomeWallpaper.Host.Domain;
using Xunit;

namespace GenomeWallpaper.Host.Tests;

public sealed class WebSurfaceDispatchTests
{
    [Fact]
    public async Task SelectFilesLeavesCallbackUsesStaAndCoalescesPendingIds()
    {
        string dir = Path.Combine(Path.GetTempPath(), "gw-picker-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            var store = new DatasetStore(dir);
            var model = new BridgeModel(() => null);
            var selections = new SelectionRegistry();
            var imports = new ImportSessionManager(dir, store);
            var native = new NativeOperations(NativeOperations.ControllerRole, model, store, selections, imports);
            using var surface = new WebSurface(dir, NativeOperations.ControllerRole, _ => { }, native);
            var picked = new TaskCompletionSource<ApartmentState>();
            bool inCallback = true;
            int calls = 0;
            selections.Picker = () =>
            {
                calls++;
                Assert.False(inCallback);
                picked.TrySetResult(Thread.CurrentThread.GetApartmentState());
                return Array.Empty<string>();
            };
            using var payload = JsonDocument.Parse("{}");
            var dispatch = typeof(WebSurface).GetMethod("DispatchNative", BindingFlags.NonPublic | BindingFlags.Instance)!;
            dispatch.Invoke(surface, new object[] { "same-id", "selectFiles", payload.RootElement });
            dispatch.Invoke(surface, new object[] { "same-id", "selectFiles", payload.RootElement });
            inCallback = false;
            Assert.Equal(ApartmentState.STA, await picked.Task.WaitAsync(TimeSpan.FromSeconds(3)));
            Assert.Equal(1, calls);
        }
        finally { Directory.Delete(dir, true); }
    }
}
