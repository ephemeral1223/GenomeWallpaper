using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace GenomeWallpaper.Host.Controller;

public static partial class WebMessageProtocol
{
    public const string Origin = "https://genome-wallpaper.invalid";
    private static readonly HashSet<string> Statuses = new() { "PASS", "FAIL", "NOT_TESTED", "BLOCKED", "NOT_APPLICABLE" };
    public static bool AllowedSource(string source) => Uri.TryCreate(source, UriKind.Absolute, out var uri) &&
        uri.Scheme == "https" && uri.Host == "genome-wallpaper.invalid" && uri.Port == 443 &&
        uri.UserInfo.Length == 0 && uri.AbsolutePath is "/" or "/index.html";

    /// <summary>Reads the page→host envelope (§7); the operation validates its own payload shape.</summary>
    public static bool TryReadEnvelope(string source, string raw, out string id, out string type, out JsonElement payload)
    {
        id = ""; type = ""; payload = default;
        if (!AllowedSource(source) || Encoding.UTF8.GetByteCount(raw) > 256 * 1024) return false;
        try
        {
            using var document = JsonDocument.Parse(raw, new JsonDocumentOptions { MaxDepth = 32 });
            JsonElement root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return false;
            if (!root.TryGetProperty("schemaVersion", out JsonElement schema) || schema.ValueKind != JsonValueKind.Number || schema.GetInt32() != 1) return false;
            if (!root.TryGetProperty("id", out JsonElement idElement) || idElement.ValueKind != JsonValueKind.String) return false;
            string messageId = idElement.GetString() ?? "";
            if (!MessageId().IsMatch(messageId)) return false;
            if (!root.TryGetProperty("type", out JsonElement typeElement) || typeElement.ValueKind != JsonValueKind.String) return false;
            if (!root.TryGetProperty("payload", out JsonElement body) || body.ValueKind != JsonValueKind.Object) return false;
            id = messageId;
            type = typeElement.GetString() ?? "";
            payload = body.Clone();
            return true;
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or FormatException) { return false; }
    }

    public static bool TryRead(string source, string raw, out string id, out JsonElement payload)
    {
        id = ""; payload = default;
        if (!AllowedSource(source) || Encoding.UTF8.GetByteCount(raw) > 256 * 1024) return false;
        try
        {
            using var document = JsonDocument.Parse(raw, new JsonDocumentOptions { MaxDepth = 32 });
            var root = document.RootElement;
            using var unwrapped = root.ValueKind == JsonValueKind.String
                ? JsonDocument.Parse(root.GetString()!, new JsonDocumentOptions { MaxDepth = 32 }) : null;
            if (unwrapped != null)
            {
                root = unwrapped.RootElement;
            }
            if (root.ValueKind != JsonValueKind.Object || root.GetProperty("schemaVersion").GetInt32() != 1 ||
                root.GetProperty("type").GetString() != "probeReport") return false;
            id = root.GetProperty("id").GetString() ?? "";
            if (!MessageId().IsMatch(id)) return false;
            var report = root.GetProperty("payload");
            if (report.ValueKind != JsonValueKind.Object || report.GetProperty("schemaVersion").GetInt32() != 1 ||
                report.GetProperty("task").GetString() != "00" ||
                report.GetProperty("environment").ValueKind != JsonValueKind.Object ||
                !DateTimeOffset.TryParse(report.GetProperty("generatedAtUtc").GetString(), out _) ||
                report.GetProperty("overall").GetString() is not ("PASS" or "FAIL" or "INCOMPLETE")) return false;
            var checks = report.GetProperty("checks");
            if (checks.ValueKind != JsonValueKind.Array || checks.GetArrayLength() > 64) return false;
            foreach (var check in checks.EnumerateArray())
            {
                if (string.IsNullOrWhiteSpace(check.GetProperty("id").GetString()) ||
                    check.GetProperty("required").ValueKind is not (JsonValueKind.True or JsonValueKind.False) ||
                    !Statuses.Contains(check.GetProperty("status").GetString() ?? "") ||
                    check.GetProperty("expected").ValueKind != JsonValueKind.String ||
                    check.GetProperty("observed").ValueKind is not (JsonValueKind.String or JsonValueKind.Null) ||
                    check.GetProperty("errorCode").ValueKind is not (JsonValueKind.String or JsonValueKind.Null) ||
                    check.GetProperty("evidenceFiles").ValueKind != JsonValueKind.Array) return false;
            }
            payload = report.Clone();
            return true;
        }
        catch (Exception ex) when (ex is JsonException or KeyNotFoundException or InvalidOperationException or FormatException) { return false; }
    }

    public static string Redact(string text) => Token().Replace(text, "<REDACTED>");
    [GeneratedRegex("^[A-Za-z0-9_-]{1,80}$", RegexOptions.CultureInvariant)] private static partial Regex MessageId();
    [GeneratedRegex("[0-9a-fA-F]{64}", RegexOptions.CultureInvariant)] private static partial Regex Token();
}
