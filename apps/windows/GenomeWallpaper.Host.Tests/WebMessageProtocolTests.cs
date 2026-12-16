using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using GenomeWallpaper.Host.Controller;
using Xunit;

namespace GenomeWallpaper.Host.Tests;

/// <summary>Exercise production source and report parsing without starting a WebView or desktop.</summary>
public class WebMessageProtocolTests
{
    private const string Source = "https://genome-wallpaper.invalid/index.html";
    private static readonly JsonSerializerOptions Json = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    private static JsonObject ReportMessage() => new()
    {
        ["schemaVersion"] = 1, ["id"] = "web-report-17", ["type"] = "probeReport",
        ["payload"] = new JsonObject
        {
            ["schemaVersion"] = 1, ["task"] = "00", ["generatedAtUtc"] = "2026-10-31T00:00:00Z",
            ["environment"] = new JsonObject { ["reportScope"] = "web observation only" },
            ["overall"] = "INCOMPLETE", ["checks"] = new JsonArray(new JsonObject
            {
                ["id"] = "web.observed.worker", ["required"] = false, ["status"] = "NOT_TESTED",
                ["expected"] = "Saved evidence required", ["observed"] = "Fixture only",
                ["errorCode"] = null, ["evidenceFiles"] = new JsonArray()
            })
        }
    };

    private static string Encode(JsonObject message) => message.ToJsonString(Json);

    [Fact]
    public void ActualPageSourceWithEncodedBridgeQueryPreservesReportIdAndClonesPayload()
    {
        string bridge = "http://127.0.0.1:17853/v1/" + new string('a', 64) + "/";
        string source = Source + "?bridge=" + Uri.EscapeDataString(bridge);
        Assert.True(WebMessageProtocol.AllowedSource(source));
        Assert.True(WebMessageProtocol.TryRead(source, Encode(ReportMessage()), out var id, out var report));
        Assert.Equal("web-report-17", id);
        // Payload must remain readable after TryRead disposes its parsing documents.
        Assert.Equal("00", report.GetProperty("task").GetString());
        Assert.Equal("INCOMPLETE", report.GetProperty("overall").GetString());
        Assert.False(report.GetProperty("checks")[0].GetProperty("required").GetBoolean());
    }

    [Theory]
    [InlineData("http://genome-wallpaper.invalid/index.html")]
    [InlineData("https://genome-wallpaper.invalid:8443/index.html")]
    [InlineData("https://user@genome-wallpaper.invalid/index.html")]
    [InlineData("https://genome-wallpaper.invalid.evil.test/index.html")]
    [InlineData("https://evil.test/index.html")]
    [InlineData("https://genome-wallpaper.invalid/sub/index.html")]
    [InlineData("https://genome-wallpaper.invalid/index.html/extra")]
    [InlineData("https://genome-wallpaper.invalid/probe.js")]
    public void WrongOriginPortCredentialsOrPageCannotSubmit(string source)
    {
        Assert.False(WebMessageProtocol.AllowedSource(source));
        Assert.False(WebMessageProtocol.TryRead(source, Encode(ReportMessage()), out _, out _));
    }

    [Theory]
    [InlineData("envelopeSchema")]
    [InlineData("type")]
    [InlineData("emptyId")]
    [InlineData("longId")]
    [InlineData("unsafeId")]
    [InlineData("reportSchema")]
    [InlineData("task")]
    [InlineData("environment")]
    [InlineData("date")]
    [InlineData("overall")]
    [InlineData("status")]
    [InlineData("required")]
    [InlineData("observed")]
    [InlineData("evidence")]
    [InlineData("tooManyChecks")]
    public void InvalidEnvelopeAndReportFieldsAreRejected(string mutation)
    {
        var message = ReportMessage();
        var report = message["payload"]!.AsObject();
        var check = report["checks"]![0]!.AsObject();
        switch (mutation)
        {
            case "envelopeSchema": message["schemaVersion"] = 2; break;
            case "type": message["type"] = "pause"; break;
            case "emptyId": message["id"] = ""; break;
            case "longId": message["id"] = new string('a', 81); break;
            case "unsafeId": message["id"] = "report/id"; break;
            case "reportSchema": report["schemaVersion"] = 2; break;
            case "task": report["task"] = "01"; break;
            case "environment": report["environment"] = new JsonArray(); break;
            case "date": report["generatedAtUtc"] = "not-a-date"; break;
            case "overall": report["overall"] = "SUCCESS"; break;
            case "status": check["status"] = "pass"; break;
            case "required": check["required"] = "false"; break;
            case "observed": check["observed"] = new JsonObject(); break;
            case "evidence": check["evidenceFiles"] = "evidence.png"; break;
            case "tooManyChecks":
                var checks = report["checks"]!.AsArray();
                while (checks.Count <= 64) checks.Add(check.DeepClone());
                break;
        }
        Assert.False(WebMessageProtocol.TryRead(Source, Encode(message), out _, out _));
    }

    [Fact]
    public void LimitIs256KiBUtf8BytesIncludingEnvelope()
    {
        const int limit = 256 * 1024;
        var message = ReportMessage();
        var check = message["payload"]!["checks"]![0]!;
        check["observed"] = "";
        int overhead = Encoding.UTF8.GetByteCount(Encode(message));
        check["observed"] = new string('x', limit - overhead);
        string boundary = Encode(message);
        Assert.Equal(limit, Encoding.UTF8.GetByteCount(boundary));
        Assert.True(WebMessageProtocol.TryRead(Source, boundary, out _, out _));
        check["observed"] = new string('x', limit - overhead + 1);
        Assert.False(WebMessageProtocol.TryRead(Source, Encode(message), out _, out _));
        check["observed"] = new string('测', (limit - overhead) / 3 + 1);
        string multibyte = Encode(message);
        Assert.True(multibyte.Length < limit);
        Assert.True(Encoding.UTF8.GetByteCount(multibyte) > limit);
        Assert.False(WebMessageProtocol.TryRead(Source, multibyte, out _, out _));
    }

    [Fact]
    public void SupportsAtMostOneLegacyJsonStringLayerAndRejectsMalformedJson()
    {
        string raw = Encode(ReportMessage());
        string oneLayer = JsonSerializer.Serialize(raw);
        Assert.True(WebMessageProtocol.TryRead(Source, oneLayer, out var id, out _));
        Assert.Equal("web-report-17", id);
        Assert.False(WebMessageProtocol.TryRead(Source, JsonSerializer.Serialize(oneLayer), out _, out _));
        Assert.False(WebMessageProtocol.TryRead(Source, "{", out _, out _));
        Assert.False(WebMessageProtocol.TryRead(Source, "null", out _, out _));
    }
}
