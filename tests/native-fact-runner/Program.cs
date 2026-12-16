using System.Reflection;
using System.Text.Json;
using GenomeWallpaper.Host.Tests;

// Explicit fallback for environments where vstest cannot connect to testhost.
// Each parameterless Fact runs on a fresh STA with a real WinForms message pump;
// Task/ValueTask results are awaited, including failures after the first await.
internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        var results = new List<object>();
        int failures = 0;
        foreach (var type in typeof(SettingsStoreTests).Assembly.GetTypes().OrderBy(type => type.FullName))
        foreach (var method in type.GetMethods().Where(method => method.GetCustomAttributes().Any(attribute => attribute.GetType().FullName == "Xunit.FactAttribute")))
        {
            string name = type.Name + "." + method.Name;
            if (args.Length > 0 && !args.Any(filter => name.Contains(filter, StringComparison.Ordinal))) continue;
            Exception? failure = null;
            var thread = new Thread(() =>
            {
                using var pump = new Form { ShowInTaskbar = false, Opacity = 0, WindowState = FormWindowState.Minimized };
                pump.Shown += async (_, _) =>
                {
                    object? instance = null;
                    try
                    {
                        instance = Activator.CreateInstance(type);
                        object? value = method.Invoke(instance, null);
                        if (value is Task task) await task;
                        else if (value is ValueTask valueTask) await valueTask;
                    }
                    catch (Exception error) { failure = error is TargetInvocationException invocation ? invocation.InnerException ?? error : error; }
                    finally { (instance as IDisposable)?.Dispose(); pump.Close(); }
                };
                Application.Run(pump);
            });
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
            if (!thread.Join(TimeSpan.FromSeconds(45))) { Console.Error.WriteLine("TIMEOUT " + name); return 2; }
            if (failure != null) failures++;
            Console.WriteLine((failure == null ? "PASS " : "FAIL ") + name + (failure == null ? "" : ": " + failure));
            results.Add(new { name, passed = failure == null, error = failure?.ToString() });
        }
        Console.WriteLine(JsonSerializer.Serialize(new { runner = "STA reflection fallback; parameterless Facts only; asynchronous results awaited", total = results.Count, failures, results }));
        return failures == 0 ? 0 : 1;
    }
}
