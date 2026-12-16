using System.IO;

namespace GenomeWallpaper.Host;

/// <summary>网页资产目录检查。</summary>
public static class Assets
{
    public static bool Exists(string path)
    {
        return Directory.Exists(path) && new[] { "index.html", "theme.css", "assets/app.js", "assets/science-worker.js", "assets/core-job.js" }
            .All(name => File.Exists(Path.Combine(path, name)));
    }
}
