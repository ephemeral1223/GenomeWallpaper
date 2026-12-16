using System.Text.Json;
using GenomeWallpaper.Host.Domain;

namespace GenomeWallpaper.Host.Shell;

/// <summary>Only semantic UI actions; all persistence stays in the foreground controller.</summary>
public sealed class DesktopActionDispatcher(SettingsStore settings, Action<int> openDashboard)
{
    public bool Handle(int screen, string action)
    {
        if (screen < 0 || !DesktopControlLayout.IsAction(action)) return false;
        if (action == "dashboard") { openDashboard(screen); return true; }
        string id = "screen-" + screen;
        string locale = settings.Read(id)["locale"]?.GetValue<string>() == "zh-CN" ? "en" : "zh-CN";
        settings.Save(id, JsonSerializer.SerializeToElement(new { locale }), out _);
        return true;
    }
}
