using System.Text.Json;

namespace GenomeWallpaper.Host.Shell;

public sealed record DesktopControlRegion(string Control, double X, double Y, double Width, double Height);

public static class DesktopControlLayout
{
    public static bool IsAction(string? action) => action is "dashboard" or "locale-toggle";

    public static IReadOnlyList<DesktopControlRegion> Parse(JsonElement payload)
    {
        if (payload.ValueKind != JsonValueKind.Object || !payload.TryGetProperty("controls", out var controls) ||
            controls.ValueKind != JsonValueKind.Array || controls.GetArrayLength() > 2) return [];
        var result = new List<DesktopControlRegion>();
        var names = new HashSet<string>(StringComparer.Ordinal);
        foreach (var control in controls.EnumerateArray())
        {
            if (control.ValueKind != JsonValueKind.Object || !control.TryGetProperty("control", out var name) ||
                name.ValueKind != JsonValueKind.String || !IsAction(name.GetString()) || !names.Add(name.GetString()!)) return [];
            bool Number(string key, out double value)
            {
                value = 0;
                return control.TryGetProperty(key, out var node) && node.ValueKind == JsonValueKind.Number &&
                    node.TryGetDouble(out value) && double.IsFinite(value);
            }
            if (!Number("x", out double x) || !Number("y", out double y) || !Number("width", out double width) || !Number("height", out double height) ||
                x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > 1.001 || y + height > 1.001 ||
                width > .25 || height > .10 || width * height > .02) return [];
            result.Add(new(name.GetString()!, x, y, width, height));
        }
        return result;
    }
}
