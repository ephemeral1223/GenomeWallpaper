namespace GenomeWallpaper.Host.Bridge;

/// <summary>
/// 生产用序列窗口验证器。起点与端点都按 0-based 半开区间校验。
/// 单次窗口上限 65536 bp，超过返回 <see cref="WindowTooLarge"/>。
/// 这是唯一被宿主实际调用的验证器（R04：测试不得另造恒真/恒假逻辑）。
/// </summary>
public static class SequenceWindowValidator
{
    public const int MaxWindowLength = 65536;

    public sealed class WindowTooLarge : Exception
    {
        public WindowTooLarge(string message) : base(message) { }
    }

    public sealed class InvalidRange : Exception
    {
        public InvalidRange(string message) : base(message) { }
    }

    /// <summary>校验 [start,end) 相对 lengthBp 是否合法；合法返回窗口长度。</summary>
    public static int Validate(long start, long end, long lengthBp)
    {
        if (start < 0 || end < 0)
            throw new InvalidRange("start/end must be non-negative");
        if (start > end)
            throw new InvalidRange("start must be <= end");
        if (end > lengthBp)
            throw new InvalidRange("end exceeds record length");
        long len = end - start;
        if (len > MaxWindowLength)
            throw new WindowTooLarge($"window {len} exceeds {MaxWindowLength}");
        return (int)len;
    }
}
