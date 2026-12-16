using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using GenomeWallpaper.Host.Bridge;
using GenomeWallpaper.Host.Controller;
using GenomeWallpaper.Host.Domain;
using Xunit;

namespace GenomeWallpaper.Host.Tests;

public sealed class NativeOperationsTests
{
    private static readonly JsonSerializerOptions WebJson = new(JsonSerializerDefaults.Web);

    [Fact]
    public void Renderer_sessions_may_not_call_native_operations()
    {
        using var host = new Host("renderer");
        NativeReply reply = host.Call("selectFiles", "{}");
        Assert.False(reply.Ok);
        Assert.Equal("ROLE_FORBIDDEN", reply.ErrorCode);
    }

    [Fact]
    public void Cancelling_the_file_dialog_is_not_an_error()
    {
        using var host = new Host(pick: Array.Empty<string>());
        NativeReply reply = host.Call("selectFiles", "{}");
        Assert.True(reply.Ok);
        JsonElement result = Result(reply);
        Assert.Equal(JsonValueKind.Null, result.GetProperty("selectionId").ValueKind);
        Assert.Equal(0, result.GetProperty("files").GetArrayLength());
    }

    [Fact]
    public void Selection_without_a_dialog_reports_the_missing_picker()
    {
        using var host = new Host(pick: null);
        NativeReply reply = host.Call("selectFiles", "{}");
        Assert.Equal("FILE_DIALOG_UNAVAILABLE", reply.ErrorCode);
    }

    [Fact]
    public void Reads_bounded_source_chunks_and_reports_eof()
    {
        using var host = new Host(pick: Array.Empty<string>());
        string source = host.AddSource("sample.fasta", 300);
        string selectionId = host.Select(source);

        NativeReply first = host.Call("readSourceChunk", JsonSerializer.Serialize(new { selectionId, sourceFileId = "src-1", offset = 0, length = 128 }));
        Assert.True(first.Ok, first.ErrorMessage);
        JsonElement chunk = Result(first);
        Assert.Equal(128, Convert.FromBase64String(chunk.GetProperty("bytesBase64").GetString()!).Length);
        Assert.False(chunk.GetProperty("eof").GetBoolean());

        NativeReply last = host.Call("readSourceChunk", JsonSerializer.Serialize(new { selectionId, sourceFileId = "src-1", offset = 256, length = 128 }));
        JsonElement tail = Result(last);
        Assert.Equal(44, Convert.FromBase64String(tail.GetProperty("bytesBase64").GetString()!).Length);
        Assert.True(tail.GetProperty("eof").GetBoolean());

        NativeReply tooLarge = host.Call("readSourceChunk", JsonSerializer.Serialize(new { selectionId, sourceFileId = "src-1", offset = 0, length = 200_000 }));
        Assert.Equal("CHUNK_TOO_LARGE", tooLarge.ErrorCode);

        NativeReply unknown = host.Call("readSourceChunk", JsonSerializer.Serialize(new { selectionId = "sel-missing", sourceFileId = "src-1", offset = 0, length = 4 }));
        Assert.Equal("SELECTION_UNKNOWN", unknown.ErrorCode);
    }

    [Fact]
    public void Begin_import_rejects_unsafe_manifests()
    {
        using var host = new Host(pick: Array.Empty<string>());
        Assert.Equal("MANIFEST_PATH_INVALID", host.Begin(Manifest("/etc/passwd")).ErrorCode);
        Assert.Equal("MANIFEST_PATH_INVALID", host.Begin(Manifest("records/../escape.bin")).ErrorCode);
        Assert.Equal("MANIFEST_PATH_INVALID", host.Begin(Manifest("records\\r1\\sequence.bin")).ErrorCode);
        Assert.Equal("MANIFEST_ENTRY_DUPLICATE", host.Begin(Manifest("records/r1/sequence.bin", duplicate: true)).ErrorCode);
        Assert.Equal("MANIFEST_INVALID", host.Begin(Manifest("records/r1/sequence.bin", sha: new string('a', 63))).ErrorCode);
        Assert.Equal("MANIFEST_INVALID", host.Begin(Manifest("records/r1/sequence.bin", role: "executable")).ErrorCode);
    }

    [Fact]
    public void Write_chunk_is_idempotent_for_the_same_bytes_and_rejects_a_jump()
    {
        using var host = new Host(pick: Array.Empty<string>());
        (string sessionId, string entryId) = host.BeginOk(Manifest("records/r1/sequence.bin"));
        string bytesBase64 = Convert.ToBase64String(Encoding.ASCII.GetBytes("ACGT"));

        NativeReply first = host.Write(sessionId, entryId, 0, bytesBase64);
        Assert.True(first.Ok, first.ErrorMessage);
        Assert.Equal(4, Result(first).GetProperty("nextOffset").GetInt64());

        NativeReply repeat = host.Write(sessionId, entryId, 0, bytesBase64);
        Assert.True(repeat.Ok, repeat.ErrorMessage);
        Assert.Equal(4, Result(repeat).GetProperty("nextOffset").GetInt64());

        Assert.Equal("CHUNK_OFFSET_MISMATCH", host.Write(sessionId, entryId, 100, bytesBase64).ErrorCode);
        Assert.Equal("CHUNK_BASE64_INVALID", host.Write(sessionId, entryId, 4, "not base64!").ErrorCode);
        Assert.Equal("CHUNK_TOO_LARGE", host.Write(sessionId, entryId, 4, Convert.ToBase64String(new byte[ImportSessionManager.MaxChunkBytes + 1])).ErrorCode);
    }

    [Fact]
    public void Commit_refuses_incomplete_or_corrupted_entries()
    {
        using var host = new Host(pick: Array.Empty<string>());
        string manifest = Manifest("records/r1/sequence.bin", sequence: "ACGTACGT");
        (string sessionId, string entryId) = host.BeginOk(manifest);

        host.Write(sessionId, entryId, 0, Convert.ToBase64String(Encoding.ASCII.GetBytes("ACG")));
        Assert.Equal("IMPORT_INCOMPLETE", host.Commit(sessionId).ErrorCode);

        using var second = new Host(pick: Array.Empty<string>());
        string corrupt = Manifest("records/r1/sequence.bin", sequence: "ACGTACGT", sha: Convert.ToHexString(SHA256.HashData(Encoding.ASCII.GetBytes("TTTTTTTT"))).ToLowerInvariant());
        (string corruptSession, string corruptEntry) = second.BeginOk(corrupt);
        second.Write(corruptSession, corruptEntry, 0, Convert.ToBase64String(Encoding.ASCII.GetBytes("ACGTACGT")));
        Assert.Equal("IMPORT_HASH_MISMATCH", second.Commit(corruptSession).ErrorCode);
        Assert.Null(second.Store.Current);
    }

    [Fact]
    public void Commit_switches_the_active_dataset_and_cancel_after_commit_reports_it()
    {
        using var host = new Host(pick: Array.Empty<string>());
        host.ImportOk("ACGTACGT", datasetId: "ds-import", revision: "rev-import");

        Assert.NotNull(host.Store.Current);
        Assert.Equal("ds-import", host.Store.Current!.DatasetId);
        Assert.Equal("ready", host.Model.GetSnapshot().Status);
        Assert.False(host.Imports.Importing);

        (string sessionId, string entryId) = host.BeginOk(Manifest("records/r1/sequence.bin", sequence: "ACGTACGT", datasetId: "ds-import", revision: "rev-import"));
        host.WriteAll(sessionId, entryId, "ACGTACGT");
        NativeReply commit = host.Commit(sessionId);
        Assert.True(commit.Ok, commit.ErrorMessage);
        NativeReply again = host.Commit(sessionId);
        Assert.True(again.Ok, again.ErrorMessage);
        Assert.Equal(Result(commit).GetProperty("datasetRevision").GetString(), Result(again).GetProperty("datasetRevision").GetString());

        NativeReply cancel = host.Call("cancelImport", JsonSerializer.Serialize(new { importSessionId = sessionId }));
        Assert.True(cancel.Ok);
        Assert.Equal("alreadyCommitted", Result(cancel).GetProperty("status").GetString());
        Assert.Equal("rev-import", Result(cancel).GetProperty("datasetRevision").GetString());
    }

    [Fact]
    public void Cancelling_before_commit_drops_the_session_and_keeps_the_previous_dataset()
    {
        using var host = new Host(pick: Array.Empty<string>());
        host.ImportOk("ACGTACGT", datasetId: "ds-first", revision: "rev-first");
        BridgeDataset firstDataset = host.Store.Current!;

        (string sessionId, string entryId) = host.BeginOk(Manifest("records/r1/sequence.bin", sequence: "TTTTAAAA", datasetId: "ds-second", revision: "rev-second"));
        host.WriteAll(sessionId, entryId, "TTTTAAAA");
        NativeReply cancel = host.Call("cancelImport", JsonSerializer.Serialize(new { importSessionId = sessionId }));
        Assert.True(cancel.Ok);
        Assert.Equal("cancelled", Result(cancel).GetProperty("status").GetString());
        Assert.Equal("IMPORT_CANCELLED", host.Commit(sessionId).ErrorCode);
        Assert.Same(firstDataset, host.Store.Current);
        Assert.False(Directory.Exists(Path.Combine(host.Dir, "imports", sessionId)));
    }

    [Fact]
    public void Repeating_a_request_id_returns_the_first_result_without_reopening_the_dialog()
    {
        using var host = new Host(pick: Array.Empty<string>());
        int picks = 0;
        host.Selections.Picker = () => { picks++; return Array.Empty<string>(); };

        using var document = JsonDocument.Parse("{}");
        NativeReply first = host.Ops.Handle("req-42", "selectFiles", document.RootElement);
        NativeReply second = host.Ops.Handle("req-42", "selectFiles", document.RootElement);

        Assert.True(first.Ok);
        Assert.True(second.Ok);
        Assert.Equal(1, picks);
    }

    [Fact]
    public void Select_dataset_and_navigate_require_the_committed_dataset()
    {
        using var host = new Host(pick: Array.Empty<string>());
        Assert.Equal("NO_DATASET", host.Call("selectDataset", JsonSerializer.Serialize(new { datasetId = "ds-import" })).ErrorCode);

        host.ImportOk("ACGTACGT", datasetId: "ds-import", revision: "rev-import");
        NativeReply unknown = host.Call("selectDataset", JsonSerializer.Serialize(new { datasetId = "ds-other" }));
        Assert.Equal("DATASET_UNKNOWN", unknown.ErrorCode);

        NativeReply selected = host.Call("selectDataset", JsonSerializer.Serialize(new { datasetId = "ds-import" }));
        Assert.True(selected.Ok, selected.ErrorMessage);
        Assert.Equal("ds-import", Result(selected).GetProperty("datasetId").GetString());

        Assert.Equal("REVISION_MISMATCH", host.Call("navigate", JsonSerializer.Serialize(new { datasetRevision = "old", recordId = "r1", focusBp = 3, pauseTravel = true })).ErrorCode);
        NativeReply navigate = host.Call("navigate", JsonSerializer.Serialize(new { datasetRevision = "rev-import", recordId = "r1", focusBp = 3, selectedFeatureId = "feature-a", selectedRestrictionId = "cut-b", pauseTravel = true }));
        Assert.True(navigate.Ok, navigate.ErrorMessage);
        JsonElement navigation = Result(navigate);
        Assert.Equal("r1", navigation.GetProperty("recordId").GetString());
        Assert.Equal(3, navigation.GetProperty("focusBp").GetInt32());
        Assert.Equal("feature-a", navigation.GetProperty("selectedFeatureId").GetString());
        Assert.Equal("cut-b", navigation.GetProperty("selectedRestrictionId").GetString());
        Assert.True(navigation.GetProperty("pauseTravel").GetBoolean());
        Assert.True(navigation.GetProperty("navCommandSeq").GetInt32() >= 1);

        NativeReply settings = host.Call("saveSettings", JsonSerializer.Serialize(new { displayId = "DISPLAY-1", patch = new { travelBpPerSecond = 0, autoTravel = false, contextWindowBp = 8192, detailWindowBp = 40, quality = "high", primaryColor = "#112233" } }));
        Assert.True(settings.Ok, settings.ErrorMessage);
        JsonElement applied = Result(settings);
        Assert.Equal(0, applied.GetProperty("travelBpPerSecond").GetInt32());
        Assert.False(applied.GetProperty("autoTravel").GetBoolean());
        Assert.Equal(8192, applied.GetProperty("contextWindowBp").GetInt32());
        Assert.Equal(40, applied.GetProperty("detailWindowBp").GetInt32());
        Assert.Equal("high", applied.GetProperty("quality").GetString());
        Assert.Equal("#112233", applied.GetProperty("primaryColor").GetString());
        Assert.Equal(1, applied.GetProperty("schemaVersion").GetInt32());

        NativeReply invalid = host.Call("saveSettings", JsonSerializer.Serialize(new { displayId = "DISPLAY-1", patch = new { detailWindowBp = 4, quality = "ultra", primaryColor = "red" } }));
        Assert.True(invalid.Ok, invalid.ErrorMessage);
        JsonElement fallback = Result(invalid);
        Assert.Equal(56, fallback.GetProperty("detailWindowBp").GetInt32());
        Assert.Equal("medium", fallback.GetProperty("quality").GetString());
        Assert.Equal("#70d0f0", fallback.GetProperty("primaryColor").GetString());
        Assert.Equal(8192, fallback.GetProperty("contextWindowBp").GetInt32());

        NativeReply persisted = new NativeOperations(NativeOperations.ControllerRole, host.Model, host.Store, host.Selections, host.Imports, new SettingsStore(host.Dir))
            .Handle("req-persist", "saveSettings", JsonSerializer.SerializeToElement(new { displayId = "DISPLAY-1", patch = new { uiScale = 1.25 } }, WebJson));
        Assert.True(persisted.Ok, persisted.ErrorMessage);
        Assert.Equal(0, Result(persisted).GetProperty("travelBpPerSecond").GetInt32());

        Assert.Equal("SETTINGS_DISPLAY_INVALID", host.Call("saveSettings", JsonSerializer.Serialize(new { displayId = "", patch = new { } })).ErrorCode);
        Assert.Equal("SETTINGS_PATCH_INVALID", host.Call("saveSettings", JsonSerializer.Serialize(new { displayId = "DISPLAY-1", patch = 4 })).ErrorCode);
    }

    [Fact]
    public void LargeIntegersCannotWrapIntoValidNativeArguments()
    {
        using var host = new Host();
        Assert.False(host.Call("navigate", "{\"recordId\":\"r1\",\"focusBp\":4294967297,\"datasetRevision\":\"rev\"}").Ok);
        Assert.Equal("CHUNK_TOO_LARGE", host.Call("readSourceChunk", "{\"selectionId\":\"s\",\"sourceFileId\":\"f\",\"offset\":0,\"length\":4294967297}").ErrorCode);
    }

    private static JsonElement Result(NativeReply reply) => JsonSerializer.SerializeToElement(reply.Result, WebJson);

    [Fact]
    public void Picker_system_errors_do_not_disclose_local_paths()
    {
        using var host = new Host(pick: Array.Empty<string>());
        host.Selections.Picker = () => throw new IOException(@"sensitive E:\private\genome.gb");
        NativeReply reply = host.Call("selectFiles", "{}");
        Assert.False(reply.Ok);
        Assert.DoesNotContain("private", reply.ErrorMessage ?? "");
        Assert.DoesNotContain("genome.gb", reply.ErrorMessage ?? "");
    }

    private static string Manifest(
        string path,
        string sequence = "ACGTACGT",
        string datasetId = "ds-import",
        string revision = "rev-import",
        string role = "sequence",
        string? sha = null,
        bool duplicate = false)
    {
        byte[] bytes = Encoding.ASCII.GetBytes(sequence);
        string entrySha = sha ?? Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
        var entry = new { path, role, byteLength = bytes.Length, sha256 = entrySha };
        var manifest = new
        {
            schemaVersion = 1,
            packageFormat = "dnawall",
            dataset = new
            {
                datasetId,
                datasetRevision = revision,
                records = new[] { new { id = "r1", lengthBp = bytes.Length } },
                capabilities = new { sequence = true, features = false, statisticsTiles = false },
            },
            entries = duplicate ? new[] { entry, entry } : new[] { entry },
        };
        return JsonSerializer.Serialize(manifest, WebJson);
    }

    private sealed class Host : IDisposable
    {
        private int _seq;
        public Host(string role = NativeOperations.ControllerRole, string[]? pick = null)
        {
            Dir = Path.Combine(Path.GetTempPath(), "gw-native-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(Dir);
            Store = new DatasetStore(Dir);
            Model = new BridgeModel(() => Store.Current);
            Imports = new ImportSessionManager(Dir, Store);
            Selections = pick is null ? new SelectionRegistry() : new SelectionRegistry(() => pick);
            Settings = new SettingsStore(Dir);
            Ops = new NativeOperations(role, Model, Store, Selections, Imports, Settings);
            Model.Importing = () => Imports.Importing;
        }

        public string Dir { get; }
        public DatasetStore Store { get; }
        public BridgeModel Model { get; }
        public ImportSessionManager Imports { get; }
        public SelectionRegistry Selections { get; }
        public SettingsStore Settings { get; }
        public NativeOperations Ops { get; }

        public NativeReply Call(string type, string payloadJson)
        {
            using var document = JsonDocument.Parse(payloadJson);
            return Ops.Handle("req-" + (++_seq), type, document.RootElement);
        }

        public string AddSource(string displayName, int byteLength)
        {
            string path = Path.Combine(Dir, displayName);
            var bytes = new byte[byteLength];
            for (int i = 0; i < bytes.Length; i++) bytes[i] = (byte)('A' + i % 20);
            File.WriteAllBytes(path, bytes);
            return path;
        }

        public string Select(string path)
        {
            Selections.Picker = () => new[] { path };
            NativeReply reply = Call("selectFiles", "{}");
            Assert.True(reply.Ok, reply.ErrorMessage);
            JsonElement result = JsonSerializer.SerializeToElement(reply.Result, WebJson);
            return result.GetProperty("selectionId").GetString()!;
        }

        public NativeReply Begin(string manifest) =>
            Call("beginImport", JsonSerializer.Serialize(new { manifest = JsonDocument.Parse(manifest).RootElement }));

        public (string SessionId, string EntryId) BeginOk(string manifest)
        {
            NativeReply reply = Begin(manifest);
            Assert.True(reply.Ok, reply.ErrorMessage);
            JsonElement result = JsonSerializer.SerializeToElement(reply.Result, WebJson);
            return (result.GetProperty("importSessionId").GetString()!, result.GetProperty("entries")[0].GetProperty("entryId").GetString()!);
        }

        public NativeReply Write(string sessionId, string entryId, long offset, string bytesBase64) =>
            Call("writeImportChunk", JsonSerializer.Serialize(new { importSessionId = sessionId, entryId, offset, bytesBase64 }));

        public void WriteAll(string sessionId, string entryId, string sequence)
        {
            byte[] bytes = Encoding.ASCII.GetBytes(sequence);
            for (int offset = 0; offset < bytes.Length; offset += 4)
            {
                int length = Math.Min(4, bytes.Length - offset);
                NativeReply reply = Write(sessionId, entryId, offset, Convert.ToBase64String(bytes, offset, length));
                Assert.True(reply.Ok, reply.ErrorMessage);
            }
        }

        public NativeReply Commit(string sessionId) =>
            Call("commitImport", JsonSerializer.Serialize(new { importSessionId = sessionId }));

        public void ImportOk(string sequence, string datasetId = "ds-import", string revision = "rev-import")
        {
            (string sessionId, string entryId) = BeginOk(Manifest("records/r1/sequence.bin", sequence, datasetId, revision));
            byte[] bytes = Encoding.ASCII.GetBytes(sequence);
            for (int offset = 0; offset < bytes.Length; offset += 4)
            {
                int length = Math.Min(4, bytes.Length - offset);
                NativeReply reply = Write(sessionId, entryId, offset, Convert.ToBase64String(bytes, offset, length));
                Assert.True(reply.Ok, reply.ErrorMessage);
            }
            NativeReply commit = Commit(sessionId);
            Assert.True(commit.Ok, commit.ErrorMessage);
        }

        public void Dispose()
        {
            Ops.Shutdown();
            try { if (Directory.Exists(Dir)) Directory.Delete(Dir, recursive: true); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }
}
