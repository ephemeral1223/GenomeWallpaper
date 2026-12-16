namespace GenomeWallpaper.Host;

/// <summary>退出码契约（docs/tasks/00-capability-probe.md §5）。</summary>
public static class ExitCode
{
    public const int Ok = 0;
    public const int Unclassified = 1;
    public const int BadArguments = 2;
    public const int FixedRuntimeMissing = 3;
    public const int BridgePortInUse = 4;
    public const int DesktopAttachFailed = 5;
    public const int WebAssetsMissing = 6;
    public const int DataDirNotWritable = 7;
}
