using System;
using System.Collections.Generic;
using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace GenomeWallpaper.Host.Domain;

/// <summary>
/// Persists the public WallpaperSettings per display (docs/interface-contracts.md §6).
/// Invalid patch entries fall back to that key default and are reported; 0 and false are valid.
/// </summary>
public sealed class SettingsStore
{
    public const int SchemaVersion = 1;
    private static readonly Regex HexColor = new("^#[0-9a-f]{6}$", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web) { WriteIndented = true };
    private static readonly string[] EnumValues;
    private readonly string _path;
    private readonly object _gate = new();
    private readonly Dictionary<string, JsonObject> _displays = new(StringComparer.Ordinal);

    public SettingsStore(string dataDir)
    {
        _path = Path.Combine(dataDir, "settings.json");
        Load();
    }

    public string FilePath => _path;
    public event Action<string, JsonObject>? Changed;
    public Func<string, string> ResolveDisplayId { get; set; } = id => id;

    public static JsonObject CreateDefaults() => new()
    {
        ["schemaVersion"] = SchemaVersion,
        ["locale"] = "en",
        ["autoTravel"] = true,
        ["travelBpPerSecond"] = 2,
        ["rotationDegPerSecond"] = 24,
        ["detailSizing"] = "auto",
        ["detailWindowBp"] = 56,
        ["contextWindowBp"] = 2048,
        ["targetFps"] = 60,
        ["quality"] = "medium",
        ["primaryColor"] = "#70d0f0",
        ["labelDensity"] = "standard",
        ["showGenes"] = true,
        ["showResistanceAnnotations"] = true,
        ["showRestrictionSites"] = true,
        ["uiScale"] = 1,
    };

    static SettingsStore()
    {
        EnumValues = ["low", "medium", "high"];
    }

    public JsonObject Read(string displayId)
    {
        displayId = ResolveDisplayId(displayId);
        lock (_gate)
        {
            if (_displays.TryGetValue(displayId, out JsonObject? saved)) return (JsonObject)saved.DeepClone();
            if (displayId == ResolveDisplayId("primary") && _displays.TryGetValue("primary", out var legacy)) return (JsonObject)legacy.DeepClone();
            return CreateDefaults();
        }
    }

    /// <summary>Applies a partial patch over the saved value and persists it atomically.</summary>
    public JsonObject Save(string displayId, JsonElement patch, out List<string> issues)
    {
        displayId = ResolveDisplayId(displayId);
        issues = new List<string>();
        JsonObject defaults = CreateDefaults();
        JsonObject next = (JsonObject)defaults.DeepClone();
        lock (_gate)
        {
            next = Read(displayId);
            if (patch.ValueKind != JsonValueKind.Object) { issues.Add("SETTINGS_PATCH_INVALID"); return next; }
            foreach (JsonProperty property in patch.EnumerateObject())
            {
                if (!next.ContainsKey(property.Name)) { issues.Add("SETTINGS_KEY_UNKNOWN:" + property.Name); continue; }
                if (TryValidate(property.Name, property.Value, out JsonNode? value)) next[property.Name] = value;
                else
                {
                    issues.Add("SETTINGS_VALUE_INVALID:" + property.Name);
                    next[property.Name] = defaults[property.Name]!.DeepClone();
                }
            }
            WriteLocked(displayId, next);
            _displays[displayId] = (JsonObject)next.DeepClone();
        }
        Changed?.Invoke(displayId, (JsonObject)next.DeepClone());
        return next;
    }

    private static bool TryValidate(string key, JsonElement value, out JsonNode? node)
    {
        node = null;
        switch (key)
        {
            case "schemaVersion": return false;
            case "locale":
                if (value.ValueKind == JsonValueKind.String && (value.GetString() == "en" || value.GetString() == "zh-CN")) { node = value.GetString(); return true; }
                return false;
            case "autoTravel":
            case "showGenes":
            case "showResistanceAnnotations":
            case "showRestrictionSites":
                if (value.ValueKind is JsonValueKind.True or JsonValueKind.False) { node = value.GetBoolean(); return true; }
                return false;
            case "travelBpPerSecond": return Number(value, 0, 1000, out node);
            case "rotationDegPerSecond": return Number(value, -90, 90, out node);
            case "detailWindowBp": return Number(value, 8, 112, out node, integer: true);
            case "contextWindowBp": return Number(value, 256, 65536, out node, integer: true);
            case "uiScale": return Number(value, 0.75, 1.5, out node);
            case "targetFps":
                if (value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out int fps) && fps is 15 or 30 or 60 or 90 or 120 or 144 or 165 or 180 or 240) { node = fps; return true; }
                return false;
            case "detailSizing": return Enum(value, "auto", "fixed", out node);
            case "quality": return Enum(value, "low", "medium", "high", out node);
            case "labelDensity": return Enum(value, "low", "standard", "high", out node);
            case "primaryColor":
                if (value.ValueKind == JsonValueKind.String && value.GetString() is string color && HexColor.IsMatch(color)) { node = color.ToLowerInvariant(); return true; }
                return false;
            default: return false;
        }
    }

    private static bool Number(JsonElement value, double min, double max, out JsonNode? node, bool integer = false)
    {
        node = null;
        if (value.ValueKind != JsonValueKind.Number) return false;
        double number = value.GetDouble();
        if (!double.IsFinite(number) || number < min || number > max) return false;
        if (integer && Math.Floor(number) != number) return false;
        if (integer) node = (int)number; else node = number;
        return true;
    }

    private static bool Enum(JsonElement value, string a, string b, out JsonNode? node)
    {
        node = null;
        if (value.ValueKind != JsonValueKind.String) return false;
        string? text = value.GetString();
        if (text == a || text == b) { node = text; return true; }
        return false;
    }

    private static bool Enum(JsonElement value, string a, string b, string c, out JsonNode? node)
    {
        node = null;
        if (value.ValueKind != JsonValueKind.String) return false;
        string? text = value.GetString();
        if (text == a || text == b || text == c) { node = text; return true; }
        return false;
    }

    private void Load()
    {
        if (!File.Exists(_path)) return;
        try
        {
            using JsonDocument document = JsonDocument.Parse(File.ReadAllText(_path));
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("schemaVersion", out var schema) || schema.ValueKind != JsonValueKind.Number || !schema.TryGetInt32(out int version) || version != SchemaVersion ||
                !root.TryGetProperty("displays", out JsonElement displays) || displays.ValueKind != JsonValueKind.Object) return;
            foreach (JsonProperty entry in displays.EnumerateObject())
            {
                if (entry.Value.ValueKind != JsonValueKind.Object || !entry.Value.TryGetProperty("schemaVersion", out var entrySchema) || entrySchema.ValueKind != JsonValueKind.Number || !entrySchema.TryGetInt32(out int entryVersion) || entryVersion != SchemaVersion) continue;
                JsonObject sanitized = CreateDefaults();
                foreach (JsonProperty value in entry.Value.EnumerateObject())
                    if (sanitized.ContainsKey(value.Name) && TryValidate(value.Name, value.Value, out JsonNode? node)) sanitized[value.Name] = node;
                _displays[entry.Name] = sanitized;
            }
        }
        catch (Exception error) when (error is IOException or JsonException or UnauthorizedAccessException)
        {
            _displays.Clear();
        }
    }

    private void WriteLocked(string displayId, JsonObject next)
    {
        var root = new JsonObject
        {
            ["schemaVersion"] = SchemaVersion,
            ["displays"] = new JsonObject(),
        };
        var displays = (JsonObject)root["displays"]!;
        foreach (KeyValuePair<string, JsonObject> entry in _displays) displays[entry.Key] = entry.Value.DeepClone();
        displays[displayId] = next.DeepClone();
        string directory = Path.GetDirectoryName(_path)!;
        Directory.CreateDirectory(directory);
        string temporary = _path + ".tmp";
        File.WriteAllText(temporary, root.ToJsonString(Json));
        File.Move(temporary, _path, true);
    }
}
