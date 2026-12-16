using System.Net;
using System.Net.Sockets;
using Xunit;

namespace GenomeWallpaper.Host.Tests;

/// <summary>Real private-file persistence and loopback port conflicts; no application startup.</summary>
public class PairingStoreTests
{
    private sealed class TestDirectory : IDisposable
    {
        public string Path { get; } = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "DNA-PairingTests-" + Guid.NewGuid().ToString("N"));
        public TestDirectory() => Directory.CreateDirectory(Path);
        public void Dispose() => Directory.Delete(Path, true);
    }

    private static TcpListener ReservePort()
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        return listener;
    }

    private static int AvailablePort()
    {
        using var listener = ReservePort();
        return ((IPEndPoint)listener.LocalEndpoint).Port;
    }

    [Fact]
    public void SaveAndReloadKeepPairingAndLeaveNoTemporaryFile()
    {
        using var directory = new TestDirectory();
        var created = PairingStore.LoadOrCreate(directory.Path, AvailablePort());
        Assert.True(PairingStore.ValidToken(created.Token));
        PairingStore.Save(directory.Path, created);
        Assert.Equal(created, PairingStore.LoadOrCreate(directory.Path, null));
        Assert.Equal("bridge.json", System.IO.Path.GetFileName(Assert.Single(Directory.GetFiles(directory.Path))));
        var updated = created with { Port = AvailablePort() };
        PairingStore.Save(directory.Path, updated);
        var savedAgain = PairingStore.LoadOrCreate(directory.Path, null);
        Assert.Equal(updated, savedAgain);
        Assert.Equal("bridge.json", System.IO.Path.GetFileName(Assert.Single(Directory.GetFiles(directory.Path))));
    }

    [Fact]
    public void ExplicitBusyPortFailsWithoutFallbackOrPairingMutation()
    {
        using var directory = new TestDirectory();
        var original = new Pairing(1, AvailablePort(), PairingStore.NewToken());
        PairingStore.Save(directory.Path, original);
        string file = System.IO.Path.Combine(directory.Path, "bridge.json");
        string before = File.ReadAllText(file);
        using var busy = ReservePort();
        int port = ((IPEndPoint)busy.LocalEndpoint).Port;
        var error = Assert.Throws<HostFailure>(() => PairingStore.LoadOrCreate(directory.Path, port));
        Assert.Equal(ExitCode.BridgePortInUse, error.ExitCode);
        Assert.Equal("BRIDGE_PORT_IN_USE", error.Message);
        Assert.Equal(before, File.ReadAllText(file));
    }

    [Fact]
    public void BusySavedPortNeedsExplicitOverrideAndRetainsToken()
    {
        using var directory = new TestDirectory();
        using var busy = ReservePort();
        var original = new Pairing(1, ((IPEndPoint)busy.LocalEndpoint).Port, PairingStore.NewToken());
        PairingStore.Save(directory.Path, original);
        Assert.Equal(ExitCode.BridgePortInUse,
            Assert.Throws<HostFailure>(() => PairingStore.LoadOrCreate(directory.Path, null)).ExitCode);
        int replacement = AvailablePort();
        var overridden = PairingStore.LoadOrCreate(directory.Path, replacement);
        Assert.Equal(replacement, overridden.Port);
        Assert.Equal(original.Token, overridden.Token);
        PairingStore.Save(directory.Path, overridden);
        Assert.Equal(overridden, PairingStore.LoadOrCreate(directory.Path, null));
    }

    public static IEnumerable<object[]> InvalidPairings()
    {
        string token = new('a', 64);
        yield return new object[] { new Pairing(2, 17853, token) };
        yield return new object[] { new Pairing(1, 1023, token) };
        yield return new object[] { new Pairing(1, 65536, token) };
        yield return new object[] { new Pairing(1, 17853, new string('a', 63)) };
        yield return new object[] { new Pairing(1, 17853, new string('A', 64)) };
        yield return new object[] { new Pairing(1, 17853, new string('g', 64)) };
    }

    [Theory]
    [MemberData(nameof(InvalidPairings))]
    public void InvalidSavedPairingIsNotSilentlyReplaced(Pairing invalid)
    {
        using var directory = new TestDirectory();
        PairingStore.Save(directory.Path, invalid);
        string file = System.IO.Path.Combine(directory.Path, "bridge.json");
        string before = File.ReadAllText(file);
        Assert.Throws<InvalidDataException>(() => PairingStore.LoadOrCreate(directory.Path, null));
        Assert.Equal(before, File.ReadAllText(file));
    }

    [Fact]
    public void FreshTokensHave256BitsInLowercaseHexAndDoNotRepeat()
    {
        var tokens = Enumerable.Range(0, 32).Select(_ => PairingStore.NewToken()).ToArray();
        Assert.All(tokens, token => Assert.Matches("^[0-9a-f]{64}$", token));
        Assert.Equal(tokens.Length, tokens.Distinct(StringComparer.Ordinal).Count());
        Assert.All(tokens, token => Assert.Equal(32, Convert.FromHexString(token).Length));
    }
}
