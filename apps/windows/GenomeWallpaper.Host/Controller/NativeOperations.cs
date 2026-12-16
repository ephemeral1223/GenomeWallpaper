using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using GenomeWallpaper.Host.Bridge;
using GenomeWallpaper.Host.Domain;

namespace GenomeWallpaper.Host.Controller;

/// <summary>Result of one native operation; serialized into the WebMessage reply shell by WebSurface.</summary>
public sealed class NativeReply
{
    public required bool Ok { get; init; }
    public object? Result { get; init; }
    public string? ErrorCode { get; init; }
    public string? ErrorMessage { get; init; }

    public static NativeReply Success(object? result) => new() { Ok = true, Result = result };
    public static NativeReply Failure(string code, string message) => new() { Ok = false, ErrorCode = code, ErrorMessage = message };
}

/// <summary>
/// Controller-only native operations from docs/interface-contracts.md §7. Renderer sessions are refused;
/// the page can only touch files the native dialog registered and only write inside its own import session.
/// </summary>
public sealed class NativeOperations
{
    public const string ControllerRole = "controller";
    private const int MaxCachedReplies = 256;
    private static readonly HashSet<string> Types = new(StringComparer.Ordinal)
    {
        "selectFiles", "readSourceChunk", "releaseSelection", "beginImport", "writeImportChunk",
        "commitImport", "cancelImport", "selectDataset", "navigate", "saveSettings",
    };

    private readonly string _role;
    private readonly BridgeModel _model;
    private readonly DatasetStore _store;
    private readonly SelectionRegistry _selections;
    private readonly ImportSessionManager _imports;
    private readonly SettingsStore? _settings;
    private readonly Dictionary<string, NativeReply> _replies = new(StringComparer.Ordinal);
    private readonly object _gate = new();

    public NativeOperations(string role, BridgeModel model, DatasetStore store, SelectionRegistry selections, ImportSessionManager imports, SettingsStore? settings = null)
    {
        _role = role;
        _model = model;
        _store = store;
        _selections = selections;
        _imports = imports;
        _settings = settings;
    }

    public static bool Handles(string type) => Types.Contains(type);

    /// <summary>Repeating a request id inside one session returns the known result instead of re-running the operation.</summary>
    public NativeReply Handle(string requestId, string type, JsonElement payload)
    {
        lock (_gate)
        {
            if (_replies.TryGetValue(requestId, out NativeReply? cached)) return cached;
            NativeReply reply = Execute(type, payload);
            if (_replies.Count >= MaxCachedReplies) _replies.Clear();
            _replies[requestId] = reply;
            return reply;
        }
    }

    public void Shutdown()
    {
        _selections.Clear();
        _imports.Shutdown();
    }

    private NativeReply Execute(string type, JsonElement payload)
    {
        if (!string.Equals(_role, ControllerRole, StringComparison.Ordinal))
            return NativeReply.Failure("ROLE_FORBIDDEN", "renderer sessions may not call native operations");
        try
        {
            return type switch
            {
                "selectFiles" => SelectFiles(),
                "readSourceChunk" => ReadSourceChunk(payload),
                "releaseSelection" => ReleaseSelection(payload),
                "beginImport" => BeginImport(payload),
                "writeImportChunk" => WriteImportChunk(payload),
                "commitImport" => CommitImport(payload),
                "cancelImport" => CancelImport(payload),
                "selectDataset" => SelectDataset(payload),
                "navigate" => Navigate(payload),
                "saveSettings" => SaveSettings(payload),
                _ => NativeReply.Failure("CAPABILITY_NOT_IMPLEMENTED", "unknown native operation"),
            };
        }
        catch (SelectionFailedException error) { return NativeReply.Failure(error.Code, error.Message); }
        catch (ImportFailedException error) { return NativeReply.Failure(error.Code, error.Message); }
        catch (PackageFormatException error) { return NativeReply.Failure(error.Code, error.Message); }
        catch (Exception error) when (error is ArgumentException or InvalidOperationException or FormatException or JsonException or IOException or UnauthorizedAccessException)
        { return NativeReply.Failure("NATIVE_OPERATION_FAILED", "The native operation could not be completed (" + error.GetType().Name + ")."); }
    }

    /// <summary>Persists the controller patch for one display; the result is the full public settings object.</summary>
    private NativeReply SaveSettings(JsonElement payload)
    {
        if (_settings is null) return NativeReply.Failure("CAPABILITY_NOT_IMPLEMENTED", "settings storage is unavailable in this host");
        string displayId = payload.TryGetProperty("displayId", out var display) && display.ValueKind == JsonValueKind.String ? display.GetString()! : "";
        if (displayId.Length is 0 or > 128 || displayId.Any(char.IsControl))
            return NativeReply.Failure("SETTINGS_DISPLAY_INVALID", "displayId must be 1..128 printable characters");
        if (!payload.TryGetProperty("patch", out JsonElement patch) || patch.ValueKind != JsonValueKind.Object)
            return NativeReply.Failure("SETTINGS_PATCH_INVALID", "patch must be an object");
        var settings = _settings.Save(displayId, patch, out _);
        return NativeReply.Success(settings);
    }
    private NativeReply SelectFiles()
    {
        var picked = _selections.Select();
        if (picked is null)
            return NativeReply.Success(new { selectionId = (string?)null, files = Array.Empty<object>() });
        return NativeReply.Success(new
        {
            selectionId = picked.Value.SelectionId,
            files = picked.Value.Files.Select(file => new { sourceFileId = file.SourceFileId, displayName = file.DisplayName, byteLength = file.ByteLength }).ToArray(),
        });
    }

    private NativeReply ReadSourceChunk(JsonElement payload)
    {
        string selectionId = RequireString(payload, "selectionId");
        string sourceFileId = RequireString(payload, "sourceFileId");
        long offset = RequireLong(payload, "offset");
        long requestedLength = RequireLong(payload, "length");
        if (requestedLength > 131072) return NativeReply.Failure("CHUNK_TOO_LARGE", "source chunk length exceeds 131072");
        if (requestedLength < 1) throw new ArgumentException("source chunk length must be positive");
        int length = (int)requestedLength;
        var chunk = _selections.ReadChunk(selectionId, sourceFileId, offset, length);
        return NativeReply.Success(new { offset = chunk.Offset, bytesBase64 = Convert.ToBase64String(chunk.Bytes), eof = chunk.Eof });
    }

    private NativeReply ReleaseSelection(JsonElement payload) =>
        NativeReply.Success(new { released = _selections.Release(RequireString(payload, "selectionId")) });

    private NativeReply BeginImport(JsonElement payload)
    {
        if (!payload.TryGetProperty("manifest", out JsonElement manifest))
            throw new ArgumentException("beginImport requires a manifest");
        var session = _imports.Begin(manifest);
        return NativeReply.Success(new
        {
            importSessionId = session.ImportSessionId,
            entries = session.Entries.Select(entry => new { entryId = entry.EntryId, path = entry.Path }).ToArray(),
        });
    }

    private NativeReply WriteImportChunk(JsonElement payload)
    {
        var result = _imports.WriteChunk(
            RequireString(payload, "importSessionId"),
            RequireString(payload, "entryId"),
            RequireLong(payload, "offset"),
            RequireString(payload, "bytesBase64"));
        return NativeReply.Success(new { acceptedBytes = result.AcceptedBytes, nextOffset = result.NextOffset });
    }

    private NativeReply CommitImport(JsonElement payload)
    {
        var result = _imports.Commit(RequireString(payload, "importSessionId"));
        _model.SetInitialNavigation();
        return NativeReply.Success(new { status = result.Status, datasetId = result.DatasetId, datasetRevision = result.DatasetRevision });
    }

    private NativeReply CancelImport(JsonElement payload)
    {
        var result = _imports.Cancel(RequireString(payload, "importSessionId"));
        return NativeReply.Success(new { status = result.Status, datasetRevision = result.DatasetRevision });
    }

    private NativeReply SelectDataset(JsonElement payload)
    {
        string datasetId = RequireString(payload, "datasetId");
        BridgeDataset? dataset = _store.Current;
        if (dataset is null) return NativeReply.Failure("NO_DATASET", "no dataset has been committed yet");
        if (!string.Equals(dataset.DatasetId, datasetId, StringComparison.Ordinal))
            return NativeReply.Failure("DATASET_UNKNOWN", "the requested dataset is not the committed one");
        _model.SetInitialNavigation();
        return NativeReply.Success(_model.GetSnapshot());
    }

    private NativeReply Navigate(JsonElement payload)
    {
        string recordId = RequireString(payload, "recordId");
        long requestedFocus = RequireLong(payload, "focusBp");
        if (requestedFocus is < 0 or > int.MaxValue) throw new ArgumentException("focusBp is outside the supported range");
        int focusBp = (int)requestedFocus;
        bool pauseTravel = payload.TryGetProperty("pauseTravel", out JsonElement pause) && pause.ValueKind == JsonValueKind.True;
        string revision = RequireString(payload, "datasetRevision");
        if (_store.Current is not { } dataset) return NativeReply.Failure("NO_DATASET", "no dataset has been committed yet");
        if (!string.Equals(dataset.DatasetRevision, revision, StringComparison.Ordinal))
            return NativeReply.Failure("REVISION_MISMATCH", "navigation targets a different dataset revision");
        string? selectedFeatureId = NullableString(payload, "selectedFeatureId");
        string? selectedRestrictionId = NullableString(payload, "selectedRestrictionId");
        _model.IssueNavigation(recordId, focusBp, pauseTravel, revision, selectedFeatureId, selectedRestrictionId);
        return NativeReply.Success(_model.CurrentNavigation!);
    }

    private static string RequireString(JsonElement payload, string name)
    {
        if (payload.ValueKind != JsonValueKind.Object || !payload.TryGetProperty(name, out JsonElement value) ||
            value.ValueKind != JsonValueKind.String || string.IsNullOrEmpty(value.GetString()))
            throw new ArgumentException($"payload.{name} must be a non-empty string");
        return value.GetString()!;
    }

    private static string? NullableString(JsonElement payload, string name)
    {
        if (!payload.TryGetProperty(name, out JsonElement value) || value.ValueKind == JsonValueKind.Null) return null;
        if (value.ValueKind != JsonValueKind.String) throw new ArgumentException("selection id must be a string or null");
        return value.GetString();
    }

    private static long RequireLong(JsonElement payload, string name)
    {
        if (payload.ValueKind != JsonValueKind.Object || !payload.TryGetProperty(name, out JsonElement value) ||
            value.ValueKind != JsonValueKind.Number || !value.TryGetInt64(out long number))
            throw new ArgumentException($"payload.{name} must be an integer");
        return number;
    }
}
