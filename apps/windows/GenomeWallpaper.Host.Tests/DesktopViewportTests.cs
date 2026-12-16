using System.Drawing;
using System.Reflection;
using GenomeWallpaper.Host.Shell;
using Xunit;

namespace GenomeWallpaper.Host.Tests;

public sealed class DesktopViewportTests
{
    [Fact]
    public void BottomWorkAreaIsNormalizedForTheMatchingMonitorAndIgnoresTopAndSides()
    {
        var type = typeof(RendererWindow).Assembly.GetType("GenomeWallpaper.Host.Shell.DesktopViewportInsets");
        Assert.NotNull(type);
        var method = type.GetMethod("BottomRatio", BindingFlags.Public | BindingFlags.Static);
        Assert.NotNull(method);
        double Read(Rectangle monitor, Rectangle work) => (double)method.Invoke(null, [monitor, work])!;
        Assert.Equal(48d / 1440, Read(new(0, 0, 2560, 1440), new(0, 0, 2560, 1392)), 10);
        Assert.Equal(96d / 2160, Read(new(-3840, -2160, 3840, 2160), new(-3840, -2160, 3840, 2064)), 10);
        Assert.Equal(0, Read(new(0, 0, 2560, 1440), new(80, 48, 2480, 1392)));
        Assert.Equal(0, Read(Rectangle.Empty, Rectangle.Empty));
        Assert.Equal(0, Read(new(0, 0, 2560, 1440), Rectangle.Empty));
    }
}
