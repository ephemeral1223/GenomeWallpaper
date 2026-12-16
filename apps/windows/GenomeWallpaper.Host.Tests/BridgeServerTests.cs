using System.Net;
using System.Text.Json;
using GenomeWallpaper.Host.Bridge;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace GenomeWallpaper.Host.Tests;

/// <summary>直接启动生产Kestrel桥；不启动HostApp、WebView、桌面或外网。</summary>
public class BridgeServerTests
{
    private const string Token = "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";

    private sealed class RunningBridge : IAsyncDisposable
    {
        public BridgeModel Model { get; } = new();
        public BridgeServer Server { get; }
        public HttpClient Client { get; } = new(new SocketsHttpHandler { UseProxy = false, AllowAutoRedirect = false })
            { Timeout = TimeSpan.FromSeconds(4) };
        private RunningBridge(bool allowNull)
        {
            Model.SetInitialNavigation();
            Server = new BridgeServer(Model, Token, 0, allowNull, NullLoggerFactory.Instance);
        }
        public static async Task<RunningBridge> StartAsync(bool allowNull = false)
        {
            var running = new RunningBridge(allowNull);
            await running.Server.StartAsync(CancellationToken.None);
            running.Client.BaseAddress = new Uri(running.Server.BaseUrl);
            return running;
        }
        public async ValueTask DisposeAsync()
        {
            Client.Dispose();
            await Server.DisposeAsync();
        }
    }

    private static string Header(HttpResponseMessage response, string name) =>
        response.Headers.TryGetValues(name, out var values) ? string.Join(",", values) : "";

    private static void NoStore(HttpResponseMessage response) =>
        Assert.Contains("no-store", Header(response, "Cache-Control"));

    [Fact]
    public async Task ActualSequenceGetExposesHeadersAndPreservesAllIupacBytes()
    {
        await using var running = await RunningBridge.StartAsync();
        using var request = new HttpRequestMessage(HttpMethod.Get,
            "sequence?recordId=probe&datasetRevision=probe-v1&start=0&end=23");
        request.Headers.Add("Origin", BridgeServer.AllowedOrigin);
        using var response = await running.Client.SendAsync(request);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        NoStore(response);
        Assert.Equal("ACGTRYSWKMBDHVNACGTACGT", await response.Content.ReadAsStringAsync());
        Assert.Equal(23L, response.Content.Headers.ContentLength);
        Assert.Equal("application/octet-stream", response.Content.Headers.ContentType!.MediaType);
        Assert.Equal(BridgeServer.AllowedOrigin, Header(response, "Access-Control-Allow-Origin"));
        var exposed = Header(response, "Access-Control-Expose-Headers").Split(',').Select(x => x.Trim()).ToArray();
        foreach (var name in BridgeServer.ExposedHeaders.Split(',').Select(x => x.Trim()))
            Assert.Contains(name, exposed, StringComparer.OrdinalIgnoreCase);
        Assert.Equal("probe-v1", Header(response, "X-DNAWALL-Dataset-Revision"));
        Assert.Equal("probe", Header(response, "X-DNAWALL-Record-Id"));
        Assert.Equal("0", Header(response, "X-DNAWALL-Start"));
        Assert.Equal("23", Header(response, "X-DNAWALL-End"));
        Assert.Empty(Header(response, "Access-Control-Allow-Credentials"));
    }

    [Theory]
    [InlineData("probe", 22, 23, "T")]
    [InlineData("probe", 23, 23, "")]
    [InlineData("render56", 0, 56, "ACGTTGCAACGTTGCAACGTTGCAACGTTGCAACGTTGCAACGTTGCAACGTTGCA")]
    public async Task WindowsStayInTheirOwnRecord(string record, int start, int end, string expected)
    {
        await using var running = await RunningBridge.StartAsync();
        using var response = await running.Client.GetAsync($"sequence?recordId={record}&datasetRevision=probe-v1&start={start}&end={end}");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(expected, await response.Content.ReadAsStringAsync());
        Assert.Equal((long)(end - start), response.Content.Headers.ContentLength);
        Assert.Equal(record, Header(response, "X-DNAWALL-Record-Id"));
    }

    [Theory]
    [InlineData("does-not-exist", "GET", 404, "RESOURCE_NOT_FOUND")]
    [InlineData("manifest", "POST", 405, "METHOD_NOT_ALLOWED")]
    [InlineData("manifest?unexpected=1", "GET", 400, "BAD_REQUEST")]
    [InlineData("state?unexpected=1", "GET", 400, "BAD_REQUEST")]
    [InlineData("sequence?recordId=missing&datasetRevision=probe-v1&start=0&end=1", "GET", 404, "RECORD_NOT_FOUND")]
    [InlineData("sequence?recordId=probe&datasetRevision=old&start=0&end=1", "GET", 409, "REVISION_MISMATCH")]
    [InlineData("sequence?recordId=probe&datasetRevision=probe-v1&start=1e1&end=12", "GET", 400, "BAD_REQUEST")]
    [InlineData("sequence?recordId=probe&datasetRevision=probe-v1&start=0&end=24", "GET", 400, "BAD_REQUEST")]
    [InlineData("sequence?recordId=probe&recordId=render56&datasetRevision=probe-v1&start=0&end=1", "GET", 400, "BAD_REQUEST")]
    [InlineData("features", "GET", 501, "CAPABILITY_NOT_IMPLEMENTED")]
    public async Task AllErrorsHavePublicEnvelopeAndNoStore(string path, string method, int status, string code)
    {
        await using var running = await RunningBridge.StartAsync();
        using var response = await running.Client.SendAsync(new HttpRequestMessage(new HttpMethod(method), path));
        Assert.Equal(status, (int)response.StatusCode);
        NoStore(response);
        string text = await response.Content.ReadAsStringAsync();
        Assert.DoesNotContain(Token, text);
        using var json = JsonDocument.Parse(text);
        Assert.Equal(1, json.RootElement.GetProperty("schemaVersion").GetInt32());
        Assert.Equal(code, json.RootElement.GetProperty("error").GetProperty("code").GetString());
    }

    [Theory]
    [InlineData(false, "null", 403)]
    [InlineData(true, "null", 200)]
    [InlineData(true, "https://evil.example", 403)]
    public async Task NullOriginNeedsExplicitOption(bool allowNull, string origin, int status)
    {
        await using var running = await RunningBridge.StartAsync(allowNull);
        using var request = new HttpRequestMessage(HttpMethod.Get, "manifest");
        request.Headers.Add("Origin", origin);
        using var response = await running.Client.SendAsync(request);
        Assert.Equal(status, (int)response.StatusCode);
        NoStore(response);
        Assert.Equal(status == 200 ? origin : "", Header(response, "Access-Control-Allow-Origin"));
    }

    [Fact]
    public async Task PreflightHasLimitedHeadersAndNeverInventsRevision()
    {
        await using var running = await RunningBridge.StartAsync();
        using var request = new HttpRequestMessage(HttpMethod.Options, "sequence");
        request.Headers.Add("Origin", BridgeServer.AllowedOrigin);
        request.Headers.Add("Access-Control-Request-Method", "GET");
        request.Headers.Add("Access-Control-Request-Headers", "aCcEpT");
        using var response = await running.Client.SendAsync(request);
        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        NoStore(response);
        Assert.Equal("Accept", Header(response, "Access-Control-Allow-Headers"));
        Assert.Empty(Header(response, "X-DNAWALL-Dataset-Revision"));
        using var forbidden = new HttpRequestMessage(HttpMethod.Options, "sequence");
        forbidden.Headers.Add("Origin", BridgeServer.AllowedOrigin);
        forbidden.Headers.Add("Access-Control-Request-Method", "GET");
        forbidden.Headers.Add("Access-Control-Request-Headers", "X-Arbitrary-Header");
        using var denied = await running.Client.SendAsync(forbidden);
        Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
        Assert.Empty(Header(denied, "Access-Control-Allow-Headers"));
    }

    [Fact]
    public async Task WrongTokenAndHostAreRejectedOnTheProductionHandler()
    {
        await using var running = await RunningBridge.StartAsync();
        using var wrongToken = await running.Client.GetAsync($"http://127.0.0.1:{running.Server.Port}/v1/{new string('a', 64)}/manifest");
        Assert.Equal(HttpStatusCode.Unauthorized, wrongToken.StatusCode);
        NoStore(wrongToken);
        using var request = new HttpRequestMessage(HttpMethod.Get, "manifest");
        request.Headers.Host = "malicious.local:" + running.Server.Port;
        using var host = await running.Client.SendAsync(request);
        Assert.Equal(HttpStatusCode.Forbidden, host.StatusCode);
        NoStore(host);
    }

    [Fact]
    public async Task StatePollingIsReadOnlyAndNativeCommandChangesOneSnapshot()
    {
        await using var running = await RunningBridge.StartAsync();
        using var first = await running.Client.GetAsync("state");
        NoStore(first);
        Assert.Equal("probe-v1", Header(first, "X-DNAWALL-Dataset-Revision"));
        string initial = await first.Content.ReadAsStringAsync();
        Assert.Equal(initial, await running.Client.GetStringAsync("state"));
        running.Model.IssueNavigation("render56", 7, true);
        using var changed = JsonDocument.Parse(await running.Client.GetStringAsync("state"));
        var root = changed.RootElement;
        Assert.Equal(2, root.GetProperty("stateRevision").GetInt32());
        var nav = root.GetProperty("navigation");
        Assert.Equal(2, nav.GetProperty("navCommandSeq").GetInt32());
        Assert.Equal("render56", nav.GetProperty("recordId").GetString());
        Assert.True(nav.GetProperty("pauseTravel").GetBoolean());
    }
}
