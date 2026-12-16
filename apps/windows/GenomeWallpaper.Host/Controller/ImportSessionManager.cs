using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using GenomeWallpaper.Host.Bridge;
using GenomeWallpaper.Host.Domain;

namespace GenomeWallpaper.Host.Controller;

public sealed class ImportFailedException(string code, string message) : Exception(message)
{
    public string Code { get; } = code;
}

/// <summary>
/// Native import transaction (docs/interface-contracts.md §7): the page registers a package manifest,
/// writes bounded chunks by natively issued entry ids, and only <see cref="Commit"/> switches the active
/// dataset. The manifest is stored verbatim; the host never recomputes scientific content.
/// </summary>
public sealed class ImportSessionManager
{
    public const int MaxEntries = 4096;
    public const long MaxEntryBytes = 256L * 1024 * 1024;
    public const long MaxTotalBytes = 512L * 1024 * 1024;
    public const int MaxChunkBytes = 128 * 1024;
    private static readonly HashSet<string> Roles = new(StringComparer.Ordinal)
        { "sequence", "features", "metadata", "index", "source", "diagnostics" };

    private readonly string _importRoot;
    private readonly DatasetStore _store;
    private readonly object _gate = new();
    private ImportSession? _session;

    public ImportSessionManager(string dataDir, DatasetStore store)
    {
        _importRoot = Path.Combine(dataDir, "imports");
        _store = store ?? throw new ArgumentNullException(nameof(store));
    }

    public bool Importing
    {
        get { lock (_gate) return _session is { State: ImportState.Active }; }
    }

    public string ImportRoot => _importRoot;

    public (string ImportSessionId, IReadOnlyList<(string EntryId, string Path)> Entries) Begin(JsonElement manifest)
    {
        var parsed = ParseManifest(manifest);
        lock (_gate)
        {
            if (_session is { State: ImportState.Active })
                throw new ImportFailedException("IMPORT_IN_PROGRESS", "an import session is already open");
            string id = "imp-" + Guid.NewGuid().ToString("N");
            string dir = Path.Combine(_importRoot, id);
            Directory.CreateDirectory(dir);
            var session = new ImportSession(id, dir, parsed.ManifestBytes, parsed.DatasetId, parsed.DatasetRevision);
            foreach (ManifestEntry entry in parsed.Entries)
            {
                string entryId = "entry-" + Guid.NewGuid().ToString("N");
                session.Entries.Add(new ImportEntry(entryId, entry.Path, entry.ByteLength, entry.Sha256));
                File.WriteAllBytes(Path.Combine(dir, entryId + ".bin"), Array.Empty<byte>());
            }
            _session = session;
            return (id, session.Entries.ConvertAll(e => (e.EntryId, e.Path)));
        }
    }

    public (int AcceptedBytes, long NextOffset) WriteChunk(string sessionId, string entryId, long offset, string bytesBase64)
    {
        byte[] bytes;
        try { bytes = Convert.FromBase64String(bytesBase64); }
        catch (FormatException) { throw new ImportFailedException("CHUNK_BASE64_INVALID", "chunk bytes are not valid base64"); }
        if (bytes.Length == 0)
            throw new ImportFailedException("CHUNK_EMPTY", "a chunk must carry at least one byte");
        if (bytes.Length > MaxChunkBytes)
            throw new ImportFailedException("CHUNK_TOO_LARGE", $"a chunk may carry at most {MaxChunkBytes} decoded bytes");
        lock (_gate)
        {
            ImportSession session = Active(sessionId);
            ImportEntry entry = session.Entry(entryId);
            if (offset < 0)
                throw new ImportFailedException("CHUNK_OFFSET_MISMATCH", "chunk offset must not be negative");
            string target = Path.Combine(session.Directory, entry.EntryId + ".bin");
            if (offset == entry.Written)
            {
                if (entry.Written + bytes.Length > entry.ByteLength)
                    throw new ImportFailedException("CHUNK_OVERFLOW", "chunk exceeds the declared entry length");
                using (var stream = new FileStream(target, FileMode.Append, FileAccess.Write, FileShare.None))
                    stream.Write(bytes);
                entry.Written += bytes.Length;
                entry.LastOffset = offset;
                entry.LastChunkLength = bytes.Length;
                entry.LastChunkSha256 = Hash(bytes);
                return (bytes.Length, entry.Written);
            }
            // A repeated write is only idempotent when it carries exactly the bytes already accepted there.
            if (offset == entry.LastOffset && bytes.Length == entry.LastChunkLength &&
                string.Equals(Hash(bytes), entry.LastChunkSha256, StringComparison.Ordinal) &&
                offset + bytes.Length <= entry.Written)
                return (bytes.Length, entry.Written);
            throw new ImportFailedException("CHUNK_OFFSET_MISMATCH", $"chunk offset must continue at {entry.Written}");
        }
    }

    public (string Status, string DatasetId, string DatasetRevision) Commit(string sessionId)
    {
        lock (_gate)
        {
            ImportSession session = Session(sessionId);
            if (session.State == ImportState.Committed)
                return ("committed", session.DatasetIdCommitted!, session.DatasetRevisionCommitted!);
            if (session.State == ImportState.Cancelled)
                throw new ImportFailedException("IMPORT_CANCELLED", "the import session was cancelled");
            foreach (ImportEntry entry in session.Entries)
            {
                if (entry.Written != entry.ByteLength)
                    throw new ImportFailedException("IMPORT_INCOMPLETE", $"entry '{entry.Path}' is missing bytes ({entry.Written}/{entry.ByteLength})");
                string actual = HashFile(Path.Combine(session.Directory, entry.EntryId + ".bin"));
                if (!string.Equals(actual, entry.Sha256, StringComparison.OrdinalIgnoreCase))
                    throw new ImportFailedException("IMPORT_HASH_MISMATCH", $"entry '{entry.Path}' does not match its manifest sha256");
            }
            string packagePath = Path.Combine(session.Directory, "package.dnawall");
            WritePackage(session, packagePath);
            BridgeDataset dataset;
            try { dataset = _store.Commit(packagePath); }
            catch (PackageFormatException error) { throw new ImportFailedException(error.Code, error.Message); }
            session.State = ImportState.Committed;
            session.DatasetIdCommitted = dataset.DatasetId;
            session.DatasetRevisionCommitted = dataset.DatasetRevision;
            Cleanup(session.Directory);
            return ("committed", dataset.DatasetId, dataset.DatasetRevision);
        }
    }

    public (string Status, string? DatasetRevision) Cancel(string sessionId)
    {
        lock (_gate)
        {
            ImportSession session = Session(sessionId);
            if (session.State == ImportState.Committed)
                return ("alreadyCommitted", session.DatasetRevisionCommitted);
            session.State = ImportState.Cancelled;
            Cleanup(session.Directory);
            return ("cancelled", null);
        }
    }

    public void Shutdown()
    {
        lock (_gate)
        {
            if (_session is { State: ImportState.Active } session)
            {
                session.State = ImportState.Cancelled;
                Cleanup(session.Directory);
            }
        }
    }

    private static void WritePackage(ImportSession session, string packagePath)
    {
        using var stream = new FileStream(packagePath, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        using var archive = new ZipArchive(stream, ZipArchiveMode.Create);
        ZipArchiveEntry manifestEntry = archive.CreateEntry("manifest.json", CompressionLevel.Optimal);
        using (var target = manifestEntry.Open()) target.Write(session.ManifestBytes);
        foreach (ImportEntry entry in session.Entries)
        {
            ZipArchiveEntry member = archive.CreateEntry(entry.Path, CompressionLevel.Optimal);
            using var target = member.Open();
            using var source = new FileStream(Path.Combine(session.Directory, entry.EntryId + ".bin"), FileMode.Open, FileAccess.Read, FileShare.Read);
            source.CopyTo(target);
        }
    }

    private ImportSession Active(string sessionId)
    {
        ImportSession session = Session(sessionId);
        if (session.State != ImportState.Active)
            throw new ImportFailedException("IMPORT_CLOSED", "the import session is no longer accepting chunks");
        return session;
    }

    private ImportSession Session(string sessionId)
    {
        if (_session is null || !string.Equals(_session.Id, sessionId, StringComparison.Ordinal))
            throw new ImportFailedException("IMPORT_SESSION_UNKNOWN", "import session is unknown");
        return _session;
    }

    private (byte[] ManifestBytes, string DatasetId, string DatasetRevision, List<ManifestEntry> Entries) ParseManifest(JsonElement manifest)
    {
        if (manifest.ValueKind != JsonValueKind.Object)
            throw new ImportFailedException("MANIFEST_INVALID", "manifest must be a JSON object");
        if (!manifest.TryGetProperty("schemaVersion", out JsonElement schema) || schema.ValueKind != JsonValueKind.Number || schema.GetInt32() != 1)
            throw new ImportFailedException("MANIFEST_INVALID", "manifest schemaVersion must be 1");
        if (!manifest.TryGetProperty("packageFormat", out JsonElement format) || format.ValueKind != JsonValueKind.String || format.GetString() != "dnawall")
            throw new ImportFailedException("MANIFEST_INVALID", "manifest packageFormat must be dnawall");
        if (!manifest.TryGetProperty("dataset", out JsonElement dataset) || dataset.ValueKind != JsonValueKind.Object)
            throw new ImportFailedException("MANIFEST_INVALID", "manifest dataset must be an object");
        if (!dataset.TryGetProperty("datasetId", out JsonElement idElement) || idElement.ValueKind != JsonValueKind.String ||
            string.IsNullOrEmpty(idElement.GetString()))
            throw new ImportFailedException("MANIFEST_INVALID", "manifest dataset.datasetId must be a non-empty string");
        if (!dataset.TryGetProperty("datasetRevision", out JsonElement revisionElement) || revisionElement.ValueKind != JsonValueKind.String ||
            !IsSafeRevision(revisionElement.GetString() ?? ""))
            throw new ImportFailedException("MANIFEST_INVALID", "manifest dataset.datasetRevision is not a safe revision id");
        if (!manifest.TryGetProperty("entries", out JsonElement entries) || entries.ValueKind != JsonValueKind.Array)
            throw new ImportFailedException("MANIFEST_INVALID", "manifest entries must be an array");
        if (entries.GetArrayLength() > MaxEntries)
            throw new ImportFailedException("PACKAGE_TOO_LARGE", $"manifest registers more than {MaxEntries} entries");
        var result = new List<ManifestEntry>(entries.GetArrayLength());
        var seen = new HashSet<string>(StringComparer.Ordinal);
        long total = 0;
        foreach (JsonElement element in entries.EnumerateArray())
        {
            if (element.ValueKind != JsonValueKind.Object)
                throw new ImportFailedException("MANIFEST_INVALID", "manifest entry must be an object");
            if (!element.TryGetProperty("path", out JsonElement pathElement) || pathElement.ValueKind != JsonValueKind.String)
                throw new ImportFailedException("MANIFEST_INVALID", "manifest entry path must be a string");
            string path = pathElement.GetString() ?? "";
            ValidatePath(path);
            if (!seen.Add(path))
                throw new ImportFailedException("MANIFEST_ENTRY_DUPLICATE", $"manifest repeats the entry '{path}'");
            if (!element.TryGetProperty("role", out JsonElement roleElement) || roleElement.ValueKind != JsonValueKind.String ||
                !Roles.Contains(roleElement.GetString() ?? ""))
                throw new ImportFailedException("MANIFEST_INVALID", $"manifest entry '{path}' has an unknown role");
            if (!element.TryGetProperty("byteLength", out JsonElement lengthElement) || lengthElement.ValueKind != JsonValueKind.Number ||
                !lengthElement.TryGetInt64(out long byteLength) || byteLength < 0 || byteLength > MaxEntryBytes)
                throw new ImportFailedException("MANIFEST_INVALID", $"manifest entry '{path}' has an invalid byteLength");
            if (!element.TryGetProperty("sha256", out JsonElement hashElement) || hashElement.ValueKind != JsonValueKind.String ||
                !IsSha256(hashElement.GetString() ?? ""))
                throw new ImportFailedException("MANIFEST_INVALID", $"manifest entry '{path}' has an invalid sha256");
            total = checked(total + byteLength);
            if (total > MaxTotalBytes)
                throw new ImportFailedException("PACKAGE_TOO_LARGE", "import exceeds the uncompressed size limit");
            result.Add(new ManifestEntry(path, byteLength, hashElement.GetString()!));
        }
        byte[] raw = Encoding.UTF8.GetBytes(manifest.GetRawText());
        return (raw, idElement.GetString()!, revisionElement.GetString()!, result);
    }

    private static void ValidatePath(string path)
    {
        if (path.Length == 0 || path.Length > 512)
            throw new ImportFailedException("MANIFEST_PATH_INVALID", "manifest entry path length is invalid");
        if (path.Contains('\\') || path.Contains('\0'))
            throw new ImportFailedException("MANIFEST_PATH_INVALID", "manifest entry path contains a forbidden character");
        if (path[0] == '/' || (path.Length >= 2 && char.IsAsciiLetter(path[0]) && path[1] == ':'))
            throw new ImportFailedException("MANIFEST_PATH_INVALID", $"manifest entry path must be relative: {path}");
        foreach (string segment in path.Split('/'))
        {
            if (segment.Length == 0 || segment == "." || segment == "..")
                throw new ImportFailedException("MANIFEST_PATH_INVALID", $"manifest entry path has an invalid segment: {path}");
        }
    }

    private static bool IsSha256(string value)
    {
        if (value.Length != 64) return false;
        foreach (char c in value)
            if (!char.IsAsciiHexDigit(c)) return false;
        return true;
    }

    private static bool IsSafeRevision(string revision)
    {
        if (revision.Length == 0 || revision.Length > 64) return false;
        if (revision is "." or "..") return false;
        foreach (char c in revision)
            if (!char.IsAsciiLetterOrDigit(c) && c != '.' && c != '_' && c != '-') return false;
        return true;
    }

    private static string Hash(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();

    private static string HashFile(string path)
    {
        using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        return Convert.ToHexString(SHA256.HashData(stream)).ToLowerInvariant();
    }

    private static void Cleanup(string directory)
    {
        try { if (Directory.Exists(directory)) Directory.Delete(directory, recursive: true); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    private enum ImportState { Active, Committed, Cancelled }

    private sealed record ManifestEntry(string Path, long ByteLength, string Sha256);

    private sealed class ImportEntry(string entryId, string path, long byteLength, string sha256)
    {
        public string EntryId { get; } = entryId;
        public string Path { get; } = path;
        public long ByteLength { get; } = byteLength;
        public string Sha256 { get; } = sha256;
        public long Written { get; set; }
        public long LastOffset { get; set; } = -1;
        public int LastChunkLength { get; set; }
        public string LastChunkSha256 { get; set; } = "";
    }

    private sealed class ImportSession(string id, string directory, byte[] manifestBytes, string datasetId, string datasetRevision)
    {
        public string Id { get; } = id;
        public string Directory { get; } = directory;
        public byte[] ManifestBytes { get; } = manifestBytes;
        public string DatasetId { get; } = datasetId;
        public string DatasetRevision { get; } = datasetRevision;
        public List<ImportEntry> Entries { get; } = new();
        public ImportState State { get; set; } = ImportState.Active;
        public string? DatasetIdCommitted { get; set; }
        public string? DatasetRevisionCommitted { get; set; }
        public ImportEntry Entry(string entryId) =>
            Entries.Find(e => string.Equals(e.EntryId, entryId, StringComparison.Ordinal))
            ?? throw new ImportFailedException("IMPORT_ENTRY_UNKNOWN", "entry id is not registered in this session");
    }
}
