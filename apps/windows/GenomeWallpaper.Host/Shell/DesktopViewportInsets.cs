namespace GenomeWallpaper.Host.Shell;

/// <summary>Use bounds and work area from the same monitor/DPI context; report no screen coordinates.</summary>
public static class DesktopViewportInsets
{
    public static double BottomRatio(Rectangle monitor, Rectangle work)
    {
        if (monitor.Width <= 0 || monitor.Height <= 0 || work.Width <= 0 || work.Height <= 0) return 0;
        double ratio = (monitor.Bottom - work.Bottom) / (double)monitor.Height;
        return double.IsFinite(ratio) && ratio >= 0 && ratio < .5 ? ratio : 0;
    }
}
