using System.Globalization;

namespace GenomeWallpaper.Host.Cli;

public sealed class CliOptions
{
    public bool BridgeOnly { get; set; }
    public bool Desktop { get; set; }
    public bool Companion { get; set; }
    public bool Renderer { get; set; }
    public string Assets { get; set; } = AssetsDefault();
    public string? Runtime { get; set; } = Path.Combine(AppContext.BaseDirectory, "runtime");
    public string? DataDir { get; set; }
    public int? Port { get; set; }
    public string Screen { get; set; } = "primary";
    public int? ParentPid { get; set; }
    public bool AllowEvergreen { get; set; }
    public bool AllowNullOrigin { get; set; }
    public double? ExitAfterSeconds { get; set; }
    public bool Help { get; set; }
    /// <summary>No mode flag: tray plus the selected display wallpaper, as the contract requires.</summary>
    public bool StartWallpaper => !Renderer && !BridgeOnly && !Desktop && !Companion;
    public string Mode => Renderer ? "renderer" : Desktop ? "desktop" : BridgeOnly ? "bridge-only" : Companion ? "companion" : "wallpaper";

    private static string AssetsDefault()
    {
        var packaged = Path.Combine(AppContext.BaseDirectory, "web");
        if (Directory.Exists(packaged)) return packaged;
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir != null; dir = dir.Parent)
            if (File.Exists(Path.Combine(dir.FullName, "GenomeWallpaper.slnx")))
                return Path.Combine(dir.FullName, "dist", "we");
        return packaged;
    }
}

public sealed class CliParseException(string message) : Exception(message);

public static class CliParser
{
    public static CliOptions Parse(string[] args)
    {
        var o = new CliOptions();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        bool screenSet = false;
        for (int i = 0; i < args.Length; i++)
        {
            string key = args[i];
            if (!seen.Add(key)) throw new CliParseException($"duplicate argument: {key}");
            string Value()
            {
                if (++i >= args.Length || args[i].StartsWith("--", StringComparison.Ordinal))
                    throw new CliParseException($"missing value for {key}");
                return args[i];
            }
            switch (key)
            {
                case "--bridge-only": o.BridgeOnly = true; break;
                case "--desktop": o.Desktop = true; break;
                case "--companion": o.Companion = true; break;
                case "--renderer": o.Renderer = true; break;
                case "--allow-evergreen": o.AllowEvergreen = true; break;
                case "--allow-null-origin": o.AllowNullOrigin = true; break;
                case "--help": o.Help = true; break;
                case "--assets": o.Assets = Absolute(Value()); break;
                case "--runtime": o.Runtime = Absolute(Value()); break;
                case "--data-dir": o.DataDir = Absolute(Value()); break;
                case "--screen": o.Screen = Value(); screenSet = true; break;
                case "--parent-pid":
                    if (!int.TryParse(Value(), out int pid) || pid <= 0) throw new CliParseException("--parent-pid must be positive");
                    o.ParentPid = pid; break;
                case "--port":
                    if (!int.TryParse(Value(), out int port) || port < 1024 || port > 65535) throw new CliParseException("--port must be in 1024..65535");
                    o.Port = port; break;
                case "--exit-after":
                    if (!double.TryParse(Value(), NumberStyles.Float, CultureInfo.InvariantCulture, out double secs) ||
                        !double.IsFinite(secs) || secs <= 0 || secs > 86400)
                        throw new CliParseException("--exit-after must be positive and at most 86400 seconds");
                    o.ExitAfterSeconds = secs; break;
                default: throw new CliParseException($"unknown argument: {key}");
            }
        }
        if ((o.Renderer ? 1 : 0) + (o.BridgeOnly ? 1 : 0) + (o.Desktop ? 1 : 0) + (o.Companion ? 1 : 0) > 1)
            throw new CliParseException("choose one process mode");
        if (o.Renderer && o.ParentPid == null) throw new CliParseException("--renderer requires --parent-pid");
        if (!o.Renderer && o.ParentPid != null) throw new CliParseException("--parent-pid is only valid with --renderer");
        if (o.Renderer && !screenSet) o.Screen = "0";
        bool index = int.TryParse(o.Screen, NumberStyles.None, CultureInfo.InvariantCulture, out int n) && n >= 0;
        if ((o.Renderer && !index) || (!index && o.Screen is not ("primary" or "all")))
            throw new CliParseException("invalid --screen; renderer requires one nonnegative index");
        return o;
    }

    private static string Absolute(string value)
    {
        if (!Path.IsPathFullyQualified(value) || value.StartsWith(@"\\", StringComparison.Ordinal))
            throw new CliParseException("use an absolute path on a local disk (move UNC paths to a local disk)");
        return Path.GetFullPath(value);
    }
}
