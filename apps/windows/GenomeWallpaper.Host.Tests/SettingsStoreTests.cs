using System.Text.Json;
using GenomeWallpaper.Host.Domain;
using Xunit;

namespace GenomeWallpaper.Host.Tests;

public sealed class SettingsStoreTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "gw-settings-review-" + Guid.NewGuid().ToString("N"));
    public SettingsStoreTests() => Directory.CreateDirectory(_dir);

    [Fact]
    public void MalformedShapesAndUnsupportedSchemasRecoverToDefaults()
    {
        foreach (string json in new[] { "[]", "null", "{\"schemaVersion\":\"1\"}", "{\"schemaVersion\":2,\"displays\":{}}", "{\"schemaVersion\":1,\"displays\":{\"screen-0\":[]}}" })
        {
            File.WriteAllText(Path.Combine(_dir, "settings.json"), json);
            Assert.Equal(2, new SettingsStore(_dir).Read("screen-0")["travelBpPerSecond"]!.GetValue<int>());
        }
    }

    [Fact]
    public void HighRefreshChoicesPersistAndUnsupportedRatesAreRejected()
    {
        var store = new SettingsStore(_dir);
        Assert.Equal(60, store.Read("screen-0")["targetFps"]!.GetValue<int>());
        foreach (int fps in new[] { 15, 30, 60, 90, 120, 144, 165, 180, 240 })
        {
            using var patch = JsonDocument.Parse("{\"targetFps\":" + fps + "}");
            store.Save("screen-0", patch.RootElement, out var issues);
            Assert.Empty(issues);
            Assert.Equal(fps, new SettingsStore(_dir).Read("screen-0")["targetFps"]!.GetValue<int>());
        }
        using var invalid = JsonDocument.Parse("{\"targetFps\":1000}");
        store.Save("screen-0", invalid.RootElement, out var rejected);
        Assert.NotEmpty(rejected);
        Assert.Equal(60, store.Read("screen-0")["targetFps"]!.GetValue<int>());
    }

    [Fact]
    public void PersistenceFailureDoesNotChangeMemoryOrPublishAnUpdate()
    {
        var store = new SettingsStore(_dir);
        int changes = 0;
        store.Changed += (_, _) => changes++;
        Directory.CreateDirectory(store.FilePath); // Atomic rename cannot replace a directory.
        using var patch = JsonDocument.Parse("{\"autoTravel\":false}");
        var failure = Record.Exception(() => store.Save("screen-0", patch.RootElement, out _));
        Assert.True(failure is IOException or UnauthorizedAccessException);
        Assert.True(store.Read("screen-0")["autoTravel"]!.GetValue<bool>());
        Assert.Equal(0, changes);
    }

    [Fact]
    public void PrimaryAliasAndChangesUseTheSameRendererDisplayAndPersist()
    {
        var store = new SettingsStore(_dir) { ResolveDisplayId = id => id == "primary" ? "screen-1" : id };
        string? changedId = null;
        store.Changed += (id, _) => changedId = id;
        using var patch = JsonDocument.Parse("{\"autoTravel\":false,\"travelBpPerSecond\":0,\"primaryColor\":\"#ABCDEF\"}");
        store.Save("primary", patch.RootElement, out var issues);
        Assert.Empty(issues);
        Assert.Equal("screen-1", changedId);
        Assert.False(new SettingsStore(_dir).Read("screen-1")["autoTravel"]!.GetValue<bool>());
        Assert.Equal("#abcdef", store.Read("primary")["primaryColor"]!.GetValue<string>());
    }

    public void Dispose() => Directory.Delete(_dir, true);
}
