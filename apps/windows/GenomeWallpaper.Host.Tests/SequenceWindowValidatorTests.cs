using GenomeWallpaper.Host.Bridge;
using Xunit;

namespace GenomeWallpaper.Host.Tests;

/// <summary>生产序列窗口验证器（65536 边界）。</summary>
public class SequenceWindowValidatorTests
{
    [Fact]
    public void Full23LengthIsValid()
    {
        Assert.Equal(23, SequenceWindowValidator.Validate(0, 23, 23));
    }

    [Fact]
    public void EmptyWindowAtEndIsValid()
    {
        Assert.Equal(0, SequenceWindowValidator.Validate(23, 23, 23));
    }

    [Fact]
    public void StartZeroEnd22Gives22()
    {
        Assert.Equal(22, SequenceWindowValidator.Validate(0, 22, 23));
    }

    [Fact]
    public void Boundary65536IsAllowed()
    {
        Assert.Equal(65536, SequenceWindowValidator.Validate(0, 65536, 100000));
    }

    [Fact]
    public void OverMax65537IsRejected()
    {
        Assert.Throws<SequenceWindowValidator.WindowTooLarge>(
            () => SequenceWindowValidator.Validate(0, 65537, 100000));
    }

    [Fact]
    public void StartGtEndRejected()
    {
        Assert.Throws<SequenceWindowValidator.InvalidRange>(
            () => SequenceWindowValidator.Validate(5, 3, 23));
    }

    [Fact]
    public void EndExceedsLengthRejected()
    {
        Assert.Throws<SequenceWindowValidator.InvalidRange>(
            () => SequenceWindowValidator.Validate(0, 24, 23));
    }

    [Fact]
    public void NegativeIndexRejected()
    {
        Assert.Throws<SequenceWindowValidator.InvalidRange>(
            () => SequenceWindowValidator.Validate(-1, 1, 23));
    }

    [Fact]
    public void LongOffsetsStillEnforceWindowSizeWithoutIntTruncation()
    {
        const long start = 9007199254000000;
        Assert.Equal(65536, SequenceWindowValidator.Validate(start, start + 65536, start + 70000));
        Assert.Throws<SequenceWindowValidator.WindowTooLarge>(
            () => SequenceWindowValidator.Validate(start, start + 65537, start + 70000));
    }
}
