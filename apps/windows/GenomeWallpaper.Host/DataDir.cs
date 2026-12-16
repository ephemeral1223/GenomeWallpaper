using System;
using System.IO;

namespace GenomeWallpaper.Host;

/// <summary>数据目录解析与可写性检查。</summary>
public static class DataDir
{
    public static string Resolve(Cli.CliOptions opts)
    {
        if (!string.IsNullOrEmpty(opts.DataDir))
            return opts.DataDir!;
        var appData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        return Path.Combine(appData, "GenomeWallpaper", "Probe");
    }

    public static bool IsWritable(Cli.CliOptions opts)
    {
        try
        {
            var dir = Resolve(opts);
            Directory.CreateDirectory(dir);
            var probe = Path.Combine(dir, ".write-probe-" + Guid.NewGuid().ToString("N"));
            File.WriteAllText(probe, "ok");
            File.Delete(probe);
            return true;
        }
        catch
        {
            return false;
        }
    }
}
