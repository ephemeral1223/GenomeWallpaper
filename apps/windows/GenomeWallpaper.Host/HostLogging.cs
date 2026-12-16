using GenomeWallpaper.Host.Controller;
using Microsoft.Extensions.Logging;

namespace GenomeWallpaper.Host;

public sealed class HostLogProvider(string path) : ILoggerProvider
{
    private readonly string _path = path;
    private readonly object _gate = new();
    public ILogger CreateLogger(string categoryName) => new FileLogger(this, categoryName);
    public void Dispose() { }
    private sealed class FileLogger(HostLogProvider owner, string category) : ILogger
    {
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => logLevel >= LogLevel.Information;
        public void Log<TState>(LogLevel level, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            if (!IsEnabled(level)) return;
            string text = WebMessageProtocol.Redact(formatter(state, null));
            for (Exception? error = exception; error != null; error = error.InnerException)
            {
                // Keep stack locations for native startup failures without logging
                // arbitrary exception messages (which may contain imported data).
                text += $" [{error.GetType().Name}, HRESULT=0x{error.HResult:X8}]";
                if (error.StackTrace is { } stack) text += Environment.NewLine + WebMessageProtocol.Redact(stack);
            }
            lock (owner._gate)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(owner._path)!);
                File.AppendAllText(owner._path, $"{DateTimeOffset.UtcNow:O} {level} {category}: {text}{Environment.NewLine}");
            }
        }
    }
}
