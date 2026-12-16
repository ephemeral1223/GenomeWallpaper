using GenomeWallpaper.Host.Cli;
using Xunit;

namespace GenomeWallpaper.Host.Tests;

public class CliParserTests
{
    [Fact]
    public void UnknownArgumentThrows()
    {
        Assert.Throws<CliParseException>(() => CliParser.Parse(new[] { "--nope" }));
    }

    [Fact]
    public void RendererRequiresParentPid()
    {
        Assert.Throws<CliParseException>(() => CliParser.Parse(new[] { "--renderer" }));
        var ok = CliParser.Parse(new[] { "--renderer", "--parent-pid", "123" });
        Assert.True(ok.Renderer);
        Assert.Equal(123, ok.ParentPid);
    }

    [Fact]
    public void ParentPidWithoutRendererRejected()
    {
        Assert.Throws<CliParseException>(() => CliParser.Parse(new[] { "--parent-pid", "123" }));
    }

    [Fact]
    public void PortOutOfRangeRejected()
    {
        Assert.Throws<CliParseException>(() => CliParser.Parse(new[] { "--port", "80" }));
        Assert.Throws<CliParseException>(() => CliParser.Parse(new[] { "--port", "70000" }));
        var ok = CliParser.Parse(new[] { "--port", "18000" });
        Assert.Equal(18000, ok.Port);
    }

    [Fact]
    public void BridgeOnlySetsMode()
    {
        var o = CliParser.Parse(new[] { "--bridge-only" });
        Assert.Equal("bridge-only", o.Mode);
    }

    [Fact]
    public void NoModeOwnsTheWallpaper()
    {
        var o = CliParser.Parse(System.Array.Empty<string>());
        Assert.Equal("wallpaper", o.Mode);
        Assert.True(o.StartWallpaper);
    }

    [Fact]
    public void CompanionKeepsTheControlWindowWithTheWallpaper()
    {
        var o = CliParser.Parse(new[] { "--companion" });
        Assert.Equal("companion", o.Mode);
        Assert.False(o.StartWallpaper);
        Assert.Throws<CliParseException>(() => CliParser.Parse(new[] { "--companion", "--desktop" }));
        Assert.Throws<CliParseException>(() => CliParser.Parse(new[] { "--companion", "--bridge-only" }));
    }
}
