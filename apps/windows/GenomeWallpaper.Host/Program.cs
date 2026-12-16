using GenomeWallpaper.Host.Cli;
using GenomeWallpaper.Host.Controller;

namespace GenomeWallpaper.Host;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        CliOptions? options = null;
        try
        {
            options = CliParser.Parse(args);
            if (options.Help) { PrintUsage(); return 0; }
            if (AppContext.BaseDirectory.StartsWith(@"\\", StringComparison.Ordinal))
                throw new HostFailure(ExitCode.BadArguments, "UNC_NOT_SUPPORTED: move the extracted folder to a local disk");
            if (!DataDir.IsWritable(options)) throw new HostFailure(ExitCode.DataDirNotWritable, "DATA_DIRECTORY_NOT_WRITABLE");
            if (!options.BridgeOnly)
            {
                if (!Assets.Exists(options.Assets)) throw new HostFailure(ExitCode.WebAssetsMissing, "WEB_ASSETS_MISSING");
                WebSurface.RuntimePath(options);
            }
            using var app = new HostApp(options);
            return app.Run();
        }
        catch (CliParseException ex) { return Error(ExitCode.BadArguments, ex.Message, options); }
        catch (HostFailure ex) { return Error(ex.ExitCode, ex.Message, options); }
        catch (Exception ex) { return Error(ExitCode.Unclassified, $"STARTUP_FAILED: {ex.GetType().Name}, HRESULT=0x{ex.HResult:X8}", options); }
    }
    private static int Error(int code, string text, CliOptions? options)
    {
        text = WebMessageProtocol.Redact(text);
        Console.Error.WriteLine(text);
        if (options != null && !options.BridgeOnly && !options.Renderer && Environment.UserInteractive && !Console.IsErrorRedirected)
            MessageBox.Show(text, "GenomeWallpaper", MessageBoxButtons.OK, MessageBoxIcon.Error);
        return code;
    }
    private static void PrintUsage() => Console.WriteLine("GenomeWallpaper.Host [--companion|--bridge-only|--desktop|--renderer] [--assets <absolute-local-path>] [--runtime <absolute-local-path>] [--data-dir <absolute-local-path>] [--port <1024..65535>] [--screen <primary|all|index>] [--parent-pid <pid>] [--allow-evergreen] [--allow-null-origin] [--exit-after <seconds>] [--help]\nNo mode flag starts the wallpaper and tray. --companion opens only the controller and WE bridge.");
}
