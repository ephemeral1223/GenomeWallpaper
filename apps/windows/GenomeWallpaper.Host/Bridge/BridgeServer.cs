using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using GenomeWallpaper.Host.Domain;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace GenomeWallpaper.Host.Bridge;

/// <summary>只读IPv4本机桥。没有上传、磁盘路径参数或HTTP状态修改端点。</summary>
public sealed class BridgeServer : IAsyncDisposable
{
    public const string AllowedOrigin = "https://genome-wallpaper.invalid";
    public const string ExposedHeaders = "X-DNAWALL-Dataset-Revision, X-DNAWALL-Record-Id, X-DNAWALL-Start, X-DNAWALL-End";
    public const int DefaultFeatureLimit = 200;
    public const int MaxFeatureLimit = 1000;
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private static readonly HashSet<string> Endpoints = new(StringComparer.Ordinal)
        { "manifest", "sequence", "state", "features", "tiles" };
    // Fetch的GET无需自定义请求头；只接受实际可能发送的Accept，不反射任意头。
    private static readonly HashSet<string> AllowedRequestHeaders = new(StringComparer.OrdinalIgnoreCase) { "Accept" };
    private static readonly string[] SequenceParameters = { "datasetRevision", "recordId", "start", "end" };
    private static readonly string[] FeatureParameters = { "datasetRevision", "recordId", "start", "end" };
    private static readonly string[] FeatureOptionalParameters = { "offset", "limit" };
    private static readonly string[] TileParameters = { "datasetRevision", "recordId", "level", "tileIndex" };
    private readonly BridgeModel _model;
    private readonly Func<BridgeDataset?> _dataset;
    private readonly byte[] _tokenBytes;
    private readonly string _token;
    private readonly int _requestedPort;
    private int _port;
    private readonly bool _allowNullOrigin;
    private readonly ILogger<BridgeServer> _logger;
    private readonly SemaphoreSlim _requests = new(8, 8);
    private readonly CancellationTokenSource _shutdown = new();
    private WebApplication? _app;
    private int _disposed;

    public int Port => _port;
    public string BaseUrl => $"http://127.0.0.1:{_port}/v1/{_token}/";

    /// <summary>G0 兼容入口：数据集固定为合成 fixture。</summary>
    public BridgeServer(BridgeModel model, string token, int port, bool allowNullOrigin, ILoggerFactory lf)
        : this(model, () => G0Fixture.DefaultDataset, token, port, allowNullOrigin, lf) { }

    /// <summary>生产入口：<paramref name="dataset"/> 返回当前已提交数据集，null 表示没有。</summary>
    public BridgeServer(BridgeModel model, Func<BridgeDataset?> dataset, string token, int port, bool allowNullOrigin, ILoggerFactory lf)
    {
        if (token.Length != 64 || token.Any(c => !(c is >= '0' and <= '9' or >= 'a' and <= 'f')))
            throw new ArgumentException("Token must be 64 lowercase hex characters", nameof(token));
        if (port < 0 || port > 65535) throw new ArgumentOutOfRangeException(nameof(port));
        _model = model;
        _dataset = dataset ?? throw new ArgumentNullException(nameof(dataset));
        _token = token;
        _tokenBytes = Encoding.ASCII.GetBytes(token);
        _requestedPort = _port = port; // 0仅供原生测试由OS选择空闲端口。
        _allowNullOrigin = allowNullOrigin;
        _logger = lf.CreateLogger<BridgeServer>();
    }

    public async Task StartAsync(CancellationToken ct)
    {
        ObjectDisposedException.ThrowIf(_disposed != 0, this);
        if (_app != null) throw new InvalidOperationException("Bridge already started");
        var builder = WebApplication.CreateSlimBuilder();
        // 禁用框架HTTP日志，避免异常/路由诊断带出含token的URL。
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(server =>
        {
            server.Listen(IPAddress.Loopback, _requestedPort);
            server.Limits.MaxConcurrentConnections = 16;
            server.Limits.MaxRequestBodySize = 0;
            server.Limits.MaxRequestLineSize = 2048;
            server.Limits.MaxRequestHeadersTotalSize = 8192;
            server.Limits.MaxRequestHeaderCount = 32;
            server.Limits.KeepAliveTimeout = TimeSpan.FromSeconds(10);
            server.Limits.RequestHeadersTimeout = TimeSpan.FromSeconds(3);
        });
        _app = builder.Build();
        // 单个终端处理器保证未知路由/方法也返回公共JSON错误，而非框架空响应。
        _app.Run(HandleAsync);
        await _app.StartAsync(ct);
        var addresses = _app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>();
        if (_requestedPort == 0)
            _port = new Uri(addresses!.Addresses.Single()).Port;
        _logger.LogInformation("bridge listening on port {Port} (IPv4 loopback only)", _port);
    }

    private async Task HandleAsync(HttpContext ctx)
    {
        ctx.Response.Headers["Cache-Control"] = "no-store";
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ctx.RequestAborted, _shutdown.Token);
        timeout.CancelAfter(TimeSpan.FromSeconds(3));
        var ct = timeout.Token;
        bool entered = false;
        try
        {
            if (ctx.Connection.RemoteIpAddress is not { } remote ||
                remote.AddressFamily != System.Net.Sockets.AddressFamily.InterNetwork || !IPAddress.IsLoopback(remote))
            { await ErrorAsync(ctx, 403, "FORBIDDEN", "remote address not allowed", ct); return; }
            if (!string.Equals(ctx.Request.Headers.Host.ToString(), $"127.0.0.1:{_port}", StringComparison.Ordinal))
            { await ErrorAsync(ctx, 403, "FORBIDDEN", "host not allowed", ct); return; }
            if (!ApplyCors(ctx))
            { await ErrorAsync(ctx, 403, "FORBIDDEN", "origin not allowed", ct); return; }
            if (!AuthenticatePath(ctx.Request.Path.Value ?? "", out var endpoint))
            { await ErrorAsync(ctx, 401, "UNAUTHORIZED", "invalid token", ct); return; }
            if (!Endpoints.Contains(endpoint))
            { await ErrorAsync(ctx, 404, "RESOURCE_NOT_FOUND", "unknown endpoint", ct); return; }
            if (ctx.Request.Method != "GET" && ctx.Request.Method != "OPTIONS")
            {
                ctx.Response.Headers["Allow"] = "GET, OPTIONS";
                await ErrorAsync(ctx, 405, "METHOD_NOT_ALLOWED", "only GET and OPTIONS are allowed", ct); return;
            }
            if (ctx.Request.ContentLength > 0 || ctx.Request.Headers.ContainsKey("Transfer-Encoding"))
            { await ErrorAsync(ctx, 400, "BAD_REQUEST", "request bodies are not accepted", ct); return; }
            entered = await _requests.WaitAsync(TimeSpan.Zero, ct);
            if (!entered)
            { await ErrorAsync(ctx, 503, "BRIDGE_BUSY", "request concurrency limit reached", ct); return; }
            if (ctx.Request.Method == "OPTIONS") { await OptionsAsync(ctx, ct); return; }
            BridgeDataset? dataset = _dataset();
            switch (endpoint)
            {
                case "manifest":
                    if (!await NoQueryAsync(ctx, ct)) return;
                    await ManifestAsync(ctx, dataset, ct); break;
                case "state":
                    if (!await NoQueryAsync(ctx, ct)) return;
                    if (dataset != null) SetRevision(ctx, dataset);
                    await JsonAsync(ctx, _model.GetSnapshot(), 200, ct); break;
                case "sequence": await SequenceAsync(ctx, dataset, ct); break;
                case "features": await FeaturesAsync(ctx, dataset, ct); break;
                case "tiles": await TilesAsync(ctx, dataset, ct); break;
            }
        }
        catch (OperationCanceledException) when (timeout.IsCancellationRequested)
        {
            if (!ctx.RequestAborted.IsCancellationRequested && !_shutdown.IsCancellationRequested && !ctx.Response.HasStarted)
                await ErrorAsync(ctx, 503, "REQUEST_TIMEOUT", "request timed out", CancellationToken.None);
        }
        catch (Exception ex)
        {
            _logger.LogWarning("bridge request failed ({ErrorType})", ex.GetType().Name);
            if (!ctx.Response.HasStarted)
                await ErrorAsync(ctx, 500, "INTERNAL_ERROR", "bridge request failed", CancellationToken.None);
            else ctx.Abort();
        }
        finally { if (entered) _requests.Release(); }
    }

    private bool AuthenticatePath(string path, out string endpoint)
    {
        endpoint = "";
        const string prefix = "/v1/";
        if (!path.StartsWith(prefix, StringComparison.Ordinal)) return false;
        string rest = path[prefix.Length..];
        int slash = rest.IndexOf('/');
        string candidate = slash < 0 ? rest : rest[..slash];
        if (candidate.Length != 64 || candidate.Any(c => !(c is >= '0' and <= '9' or >= 'a' and <= 'f')))
            return false;
        if (!CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(candidate), _tokenBytes)) return false;
        endpoint = slash < 0 ? "" : rest[(slash + 1)..];
        return true;
    }

    private bool ApplyCors(HttpContext ctx)
    {
        var values = ctx.Request.Headers["Origin"];
        if (values.Count == 0) return true;
        if (values.Count != 1) return false;
        string origin = values.ToString();
        if (origin != AllowedOrigin && !(origin == "null" && _allowNullOrigin)) return false;
        ctx.Response.Headers["Access-Control-Allow-Origin"] = origin;
        ctx.Response.Headers["Vary"] = "Origin";
        ctx.Response.Headers["Access-Control-Expose-Headers"] = ExposedHeaders;
        return true;
    }

    private static async Task<bool> NoQueryAsync(HttpContext ctx, CancellationToken ct)
    {
        if (ctx.Request.Query.Count == 0) return true;
        await ErrorAsync(ctx, 400, "BAD_REQUEST", "this endpoint accepts no query parameters", ct);
        return false;
    }

    private static async Task OptionsAsync(HttpContext ctx, CancellationToken ct)
    {
        if (ctx.Request.Query.Count != 0)
        { await ErrorAsync(ctx, 400, "BAD_REQUEST", "preflight accepts no query parameters", ct); return; }
        string method = ctx.Request.Headers["Access-Control-Request-Method"].ToString();
        if (method.Length != 0 && method != "GET")
        { await ErrorAsync(ctx, 403, "FORBIDDEN", "preflight method not allowed", ct); return; }
        string requested = ctx.Request.Headers["Access-Control-Request-Headers"].ToString();
        string[] headers = requested.Length == 0 ? Array.Empty<string>() : requested.Split(',').Select(x => x.Trim()).ToArray();
        if (headers.Any(h => !AllowedRequestHeaders.Contains(h)))
        { await ErrorAsync(ctx, 403, "FORBIDDEN", "preflight header not allowed", ct); return; }
        ctx.Response.StatusCode = 204;
        ctx.Response.Headers["Access-Control-Allow-Methods"] = "GET, OPTIONS";
        if (headers.Length > 0) ctx.Response.Headers["Access-Control-Allow-Headers"] = "Accept";
        if (ctx.Request.Headers["Access-Control-Request-Private-Network"].ToString() == "true" &&
            ctx.Response.Headers.ContainsKey("Access-Control-Allow-Origin"))
            ctx.Response.Headers["Access-Control-Allow-Private-Network"] = "true";
        ctx.Response.ContentLength = 0;
    }

    private static async Task ManifestAsync(HttpContext ctx, BridgeDataset? dataset, CancellationToken ct)
    {
        if (dataset is null) { await NoDatasetAsync(ctx, ct); return; }
        SetRevision(ctx, dataset);
        ctx.Response.StatusCode = 200;
        ctx.Response.ContentType = "application/json; charset=utf-8";
        await ctx.Response.WriteAsync(dataset.ManifestJson, ct);
    }

    private static async Task SequenceAsync(HttpContext ctx, BridgeDataset? dataset, CancellationToken ct)
    {
        if (dataset is null) { await NoDatasetAsync(ctx, ct); return; }
        if (!TryReadQuery(ctx, SequenceParameters, Array.Empty<string>(), out var q))
        { await ErrorAsync(ctx, 400, "BAD_REQUEST", "expected four unique sequence parameters", ct); return; }
        if (!string.Equals(q["datasetRevision"], dataset.DatasetRevision, StringComparison.Ordinal))
        { await ErrorAsync(ctx, 409, "REVISION_MISMATCH", "dataset revision mismatch", ct); return; }
        if (!dataset.Capabilities.Sequence)
        { await ErrorAsync(ctx, 501, "CAPABILITY_NOT_IMPLEMENTED", "dataset carries no sequence payload", ct); return; }
        BridgeRecord? record = dataset.FindRecord(q["recordId"]);
        if (record is null)
        { await ErrorAsync(ctx, 404, "RECORD_NOT_FOUND", "unknown record", ct); return; }
        if (!TryParseIndex(q["start"], out long start) || !TryParseIndex(q["end"], out long end))
        { await ErrorAsync(ctx, 400, "BAD_REQUEST", "start/end must be non-negative safe decimal integers", ct); return; }
        int length;
        try { length = SequenceWindowValidator.Validate(start, end, record.LengthBp); }
        catch (SequenceWindowValidator.WindowTooLarge)
        { await ErrorAsync(ctx, 413, "WINDOW_TOO_LARGE", "window exceeds 65536bp", ct); return; }
        catch (SequenceWindowValidator.InvalidRange)
        { await ErrorAsync(ctx, 400, "BAD_REQUEST", "invalid sequence range", ct); return; }
        SetRevision(ctx, dataset);
        ctx.Response.StatusCode = 200;
        ctx.Response.ContentType = "application/octet-stream";
        ctx.Response.Headers["X-DNAWALL-Record-Id"] = record.Id;
        ctx.Response.Headers["X-DNAWALL-Start"] = start.ToString(CultureInfo.InvariantCulture);
        ctx.Response.Headers["X-DNAWALL-End"] = end.ToString(CultureInfo.InvariantCulture);
        ctx.Response.ContentLength = length;
        await ctx.Response.Body.WriteAsync(record.Sequence.AsMemory((int)start, length), ct);
    }

    private static async Task FeaturesAsync(HttpContext ctx, BridgeDataset? dataset, CancellationToken ct)
    {
        if (dataset is null) { await NoDatasetAsync(ctx, ct); return; }
        if (!dataset.Capabilities.Features)
        { await ErrorAsync(ctx, 501, "CAPABILITY_NOT_IMPLEMENTED", "dataset carries no feature annotations", ct); return; }
        if (!TryReadQuery(ctx, FeatureParameters, FeatureOptionalParameters, out var q))
        { await ErrorAsync(ctx, 400, "BAD_REQUEST", "expected feature window parameters", ct); return; }
        if (!string.Equals(q["datasetRevision"], dataset.DatasetRevision, StringComparison.Ordinal))
        { await ErrorAsync(ctx, 409, "REVISION_MISMATCH", "dataset revision mismatch", ct); return; }
        BridgeRecord? record = dataset.FindRecord(q["recordId"]);
        if (record is null)
        { await ErrorAsync(ctx, 404, "RECORD_NOT_FOUND", "unknown record", ct); return; }
        if (!TryParseIndex(q["start"], out long start) || !TryParseIndex(q["end"], out long end) ||
            start > end || end > record.LengthBp)
        { await ErrorAsync(ctx, 400, "BAD_REQUEST", "invalid feature window", ct); return; }
        int offset = 0;
        if (q.TryGetValue("offset", out string? offsetText) &&
            (!int.TryParse(offsetText, NumberStyles.None, CultureInfo.InvariantCulture, out offset) || offset < 0))
        { await ErrorAsync(ctx, 400, "BAD_REQUEST", "offset must be a non-negative integer", ct); return; }
        int limit = DefaultFeatureLimit;
        if (q.TryGetValue("limit", out string? limitText) &&
            (!int.TryParse(limitText, NumberStyles.None, CultureInfo.InvariantCulture, out limit) || limit > MaxFeatureLimit))
        { await ErrorAsync(ctx, 400, "BAD_REQUEST", $"limit must be an integer between 0 and {MaxFeatureLimit}", ct); return; }
        var matches = new List<BridgeFeature>();
        foreach (BridgeFeature feature in record.Features)
            if (feature.Overlaps(start, end)) matches.Add(feature);
        SetRevision(ctx, dataset);
        ctx.Response.StatusCode = 200;
        ctx.Response.ContentType = "application/json; charset=utf-8";
        using var buffer = new MemoryStream();
        using (var writer = new Utf8JsonWriter(buffer))
        {
            writer.WriteStartObject();
            writer.WriteNumber("schemaVersion", 1);
            writer.WriteString("datasetRevision", dataset.DatasetRevision);
            writer.WriteString("recordId", record.Id);
            writer.WriteNumber("total", matches.Count);
            writer.WriteNumber("offset", offset);
            writer.WriteNumber("limit", limit);
            writer.WriteStartArray("items");
            for (int i = offset; i < matches.Count && i < offset + limit; i++)
                writer.WriteRawValue(matches[i].Json);
            writer.WriteEndArray();
            writer.WriteEndObject();
        }
        await ctx.Response.Body.WriteAsync(buffer.ToArray(), ct);
    }

    private static async Task TilesAsync(HttpContext ctx, BridgeDataset? dataset, CancellationToken ct)
    {
        if (dataset is null) { await NoDatasetAsync(ctx, ct); return; }
        if (!dataset.Capabilities.StatisticsTiles)
        { await ErrorAsync(ctx, 501, "CAPABILITY_NOT_IMPLEMENTED", "dataset carries no statistics tiles", ct); return; }
        if (!TryReadQuery(ctx, TileParameters, Array.Empty<string>(), out var q))
        { await ErrorAsync(ctx, 400, "BAD_REQUEST", "expected four unique tile parameters", ct); return; }
        if (!string.Equals(q["datasetRevision"], dataset.DatasetRevision, StringComparison.Ordinal))
        { await ErrorAsync(ctx, 409, "REVISION_MISMATCH", "dataset revision mismatch", ct); return; }
        BridgeRecord? record = dataset.FindRecord(q["recordId"]);
        if (record is null)
        { await ErrorAsync(ctx, 404, "RECORD_NOT_FOUND", "unknown record", ct); return; }
        if (!TryParseIndex(q["level"], out long level) || level > int.MaxValue ||
            !TryParseIndex(q["tileIndex"], out long tileIndex) || tileIndex > int.MaxValue)
        { await ErrorAsync(ctx, 400, "BAD_REQUEST", "level/tileIndex must be non-negative integers", ct); return; }
        string key = level.ToString(CultureInfo.InvariantCulture) + ":" + tileIndex.ToString(CultureInfo.InvariantCulture);
        if (!record.TilesJson.TryGetValue(key, out string? tileJson))
        { await ErrorAsync(ctx, 404, "TILE_NOT_FOUND", "statistics tile is not present", ct); return; }
        SetRevision(ctx, dataset);
        ctx.Response.StatusCode = 200;
        ctx.Response.ContentType = "application/json; charset=utf-8";
        await ctx.Response.WriteAsync(tileJson, ct);
    }

    /// <summary>把查询串读成唯一值表；出现未声明键、重复键或缺少必需键时返回 false。</summary>
    private static bool TryReadQuery(HttpContext ctx, string[] required, string[] optional, out Dictionary<string, string> values)
    {
        values = new Dictionary<string, string>(StringComparer.Ordinal);
        var allowed = new HashSet<string>(required.Concat(optional), StringComparer.Ordinal);
        foreach (var pair in ctx.Request.Query)
        {
            if (!allowed.Contains(pair.Key) || pair.Value.Count != 1) return false;
            values[pair.Key] = pair.Value[0] ?? "";
        }
        foreach (string key in required)
            if (!values.ContainsKey(key)) return false;
        return true;
    }

    private static bool TryParseIndex(string text, out long value)
    {
        value = 0;
        return text.Length > 0 && text.All(c => c is >= '0' and <= '9') &&
            long.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out value) && value <= 9007199254740991L;
    }

    private static Task NoDatasetAsync(HttpContext ctx, CancellationToken ct) =>
        ErrorAsync(ctx, 503, "NO_DATASET", "no committed dataset", ct);

    private static void SetRevision(HttpContext ctx, BridgeDataset dataset) =>
        ctx.Response.Headers["X-DNAWALL-Dataset-Revision"] = dataset.DatasetRevision;

    private static Task ErrorAsync(HttpContext ctx, int status, string code, string message, CancellationToken ct) =>
        JsonAsync(ctx, new { schemaVersion = 1, error = new { code, message } }, status, ct);

    private static async Task JsonAsync(HttpContext ctx, object value, int status, CancellationToken ct)
    {
        ctx.Response.StatusCode = status;
        ctx.Response.ContentType = "application/json; charset=utf-8";
        await JsonSerializer.SerializeAsync(ctx.Response.Body, value, JsonOptions, ct);
    }

    public async ValueTask DisposeAsync()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0) return;
        _shutdown.Cancel();
        if (_app != null)
        {
            using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(3));
            try { await _app.StopAsync(stop.Token); }
            finally { await _app.DisposeAsync(); _app = null; }
        }
    }
}
