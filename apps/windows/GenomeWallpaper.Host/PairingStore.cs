using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text.Json;

namespace GenomeWallpaper.Host;

public sealed record Pairing(int SchemaVersion, int Port, string Token);

public static class PairingStore
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    public static Pairing LoadOrCreate(string dataDir, int? explicitPort)
    {
        string file = Path.Combine(dataDir, "bridge.json");
        Pairing? saved = null;
        if (File.Exists(file))
        {
            saved = JsonSerializer.Deserialize<Pairing>(File.ReadAllText(file), Json);
            if (saved is null || saved.SchemaVersion != 1 || saved.Port is < 1024 or > 65535 || !ValidToken(saved.Token))
                throw new InvalidDataException("PAIRING_INVALID: review the private pairing file before restarting");
        }
        int port;
        if (explicitPort.HasValue || saved != null)
        {
            port = explicitPort ?? saved!.Port;
            if (!PortFree(port)) throw new HostFailure(ExitCode.BridgePortInUse, "BRIDGE_PORT_IN_USE");
        }
        else
        {
            port = Enumerable.Range(17853, 128).FirstOrDefault(PortFree);
            if (port == 0) throw new HostFailure(ExitCode.BridgePortInUse, "BRIDGE_PORT_IN_USE");
        }
        return new Pairing(1, port, saved?.Token ?? NewToken());
    }

    public static void Save(string dataDir, Pairing pairing)
    {
        string file = Path.Combine(dataDir, "bridge.json");
        string temporary = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllText(temporary, JsonSerializer.Serialize(pairing, Json));
            File.Move(temporary, file, true);
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }
    public static string NewToken() => Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
    public static bool ValidToken(string? token) => token is { Length: 64 } && token.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f');
    private static bool PortFree(int port)
    {
        try { var listener = new TcpListener(IPAddress.Loopback, port); listener.Start(); listener.Stop(); return true; }
        catch (SocketException) { return false; }
    }
}

public sealed class HostFailure(int exitCode, string code) : Exception(code)
{
    public int ExitCode { get; } = exitCode;
}
