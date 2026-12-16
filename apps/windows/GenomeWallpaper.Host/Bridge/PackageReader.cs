using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using GenomeWallpaper.Host.Domain;

namespace GenomeWallpaper.Host.Bridge;

/// <summary>数据包校验失败。Code 供日志与诊断使用，消息里不含磁盘路径。</summary>
public sealed class PackageFormatException : Exception
{
    public PackageFormatException(string code, string message) : base(message) => Code = code;
    public string Code { get; }
}

/// <summary>
/// 读取自有 .dnawall 包（docs/interface-contracts.md §12 的 ZIP 容器）。
/// 全量校验：manifest 登记项必须与归档条目完全同集，逐项核对长度与 SHA-256。
/// </summary>
public static class PackageReader
{
    public const int MaxEntries = 4096;
    public const long MaxEntryBytes = 256L * 1024 * 1024;
    public const long MaxTotalBytes = 512L * 1024 * 1024;
    public const int MaxManifestBytes = 8 * 1024 * 1024;
    public const int MaxTileBins = 256;
    /** Dataset limits are shared with the importer (packages/core/src/import/limits.ts). */
    public const int MaxRecords = 64;
    public const long MaxTotalBases = 20_000_000;
    public const int MaxFeatures = 200_000;
    public const long MaxSourceParts = 1_000_000;
    public const int BaseBinBp = 256;
    private const int MaxTileLevel = 15;
    private const string ManifestPath = "manifest.json";
    private static readonly Regex RecordIdPattern =
        new("^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$", RegexOptions.CultureInvariant);
    /** Sequence bytes must be uppercase IUPAC; a stray 'U'/'E'/'F' is not a base. */
    private static readonly bool[] IupacAllowed = BuildIupacTable();

    private static bool[] BuildIupacTable()
    {
        var table = new bool[256];
        foreach (char letter in "ACGTRYSWKMBDHVN") table[letter] = true;
        return table;
    }

    public static BridgeDataset Read(string packagePath)
    {
        using var stream = new FileStream(packagePath, FileMode.Open, FileAccess.Read, FileShare.Read);
        try
        {
            using var archive = new ZipArchive(stream, ZipArchiveMode.Read);
            return Parse(ReadEntries(archive));
        }
        catch (InvalidDataException)
        {
            // 截断/非 ZIP 的包只能报格式错误，绝不能把异常抛进宿主启动路径。
            throw new PackageFormatException("PACKAGE_NOT_ZIP", "package is not a readable ZIP archive");
        }
        catch (NotSupportedException)
        {
            throw new PackageFormatException("PACKAGE_NOT_ZIP", "package uses an unsupported ZIP feature");
        }
    }

    private static Dictionary<string, byte[]> ReadEntries(ZipArchive archive)
    {
        if (archive.Entries.Count > MaxEntries)
            throw new PackageFormatException("PACKAGE_TOO_LARGE", $"archive has more than {MaxEntries} entries");
        var files = new Dictionary<string, byte[]>(StringComparer.Ordinal);
        long total = 0;
        foreach (var entry in archive.Entries)
        {
            string name = entry.FullName;
            if (name.EndsWith('/'))
                throw new PackageFormatException("PACKAGE_DIRECTORY_ENTRY", "archive must not contain directory entries");
            ValidateEntryName(name);
            int fileType = (int)((uint)entry.ExternalAttributes >> 16) & 0xF000;
            if (fileType == 0xA000)
                throw new PackageFormatException("PACKAGE_SYMLINK_ENTRY", $"symlink entry is not allowed: {name}");
            if (fileType == 0x4000)
                throw new PackageFormatException("PACKAGE_DIRECTORY_ENTRY", $"directory entry is not allowed: {name}");
            if (!files.TryAdd(name, Array.Empty<byte>()))
                throw new PackageFormatException("PACKAGE_ENTRY_DUPLICATE", $"archive repeats entry: {name}");
            if (entry.Length > MaxEntryBytes)
                throw new PackageFormatException("PACKAGE_TOO_LARGE", $"archive entry is too large: {name}");
            total = checked(total + entry.Length);
            if (total > MaxTotalBytes)
                throw new PackageFormatException("PACKAGE_TOO_LARGE", "archive exceeds the uncompressed size limit");
            using var source = entry.Open();
            using var buffer = new MemoryStream(entry.Length is > 0 and <= int.MaxValue ? (int)entry.Length : 0);
            source.CopyTo(buffer);
            if (buffer.Length != entry.Length)
                throw new PackageFormatException("PACKAGE_ENTRY_CORRUPT", $"archive entry length mismatch: {name}");
            files[name] = buffer.ToArray();
        }
        return files;
    }

    private static void ValidateEntryName(string name)
    {
        if (name.Length == 0 || name.Length > 512)
            throw new PackageFormatException("PACKAGE_ENTRY_NAME_INVALID", "archive entry name length is invalid");
        if (name.Contains('\\') || name.Contains('\0'))
            throw new PackageFormatException("PACKAGE_ENTRY_NAME_INVALID", "archive entry name contains a forbidden character");
        if (name[0] == '/' || (name.Length >= 2 && char.IsAsciiLetter(name[0]) && name[1] == ':'))
            throw new PackageFormatException("PACKAGE_ENTRY_NAME_INVALID", $"archive entry name must be relative: {name}");
        foreach (string segment in name.Split('/'))
        {
            if (segment.Length == 0 || segment == "." || segment == "..")
                throw new PackageFormatException("PACKAGE_ENTRY_NAME_INVALID", $"archive entry name has an invalid segment: {name}");
            foreach (char c in segment)
                if (c < ' ')
                    throw new PackageFormatException("PACKAGE_ENTRY_NAME_INVALID", $"archive entry name has a control character: {name}");
        }
    }

    private static BridgeDataset Parse(Dictionary<string, byte[]> files)
    {
        if (!files.TryGetValue(ManifestPath, out byte[]? manifestBytes))
            throw new PackageFormatException("PACKAGE_MANIFEST_MISSING", "archive has no manifest.json");
        if (manifestBytes.Length > MaxManifestBytes)
            throw new PackageFormatException("PACKAGE_TOO_LARGE", "manifest.json is too large");
        using JsonDocument document = ParseJson(manifestBytes, ManifestPath);
        JsonElement root = document.RootElement;
        if (root.ValueKind != JsonValueKind.Object)
            throw Invalid("manifest.json must be a JSON object");
        if (!TryGetInt(root, "schemaVersion", out int schemaVersion) || schemaVersion != 1)
            throw Invalid("manifest schemaVersion must be 1");
        if (!TryGetString(root, "packageFormat", out string? packageFormat) || packageFormat != "dnawall")
            throw Invalid("manifest packageFormat must be dnawall");
        if (!root.TryGetProperty("dataset", out JsonElement dataset) || dataset.ValueKind != JsonValueKind.Object)
            throw Invalid("manifest has no dataset object");
        if (!TryGetString(dataset, "datasetId", out string? datasetId) || string.IsNullOrEmpty(datasetId))
            throw Invalid("dataset.datasetId is missing");
        if (!TryGetString(dataset, "datasetRevision", out string? datasetRevision) || string.IsNullOrEmpty(datasetRevision))
            throw Invalid("dataset.datasetRevision is missing");
        if (!dataset.TryGetProperty("records", out JsonElement recordsElement) || recordsElement.ValueKind != JsonValueKind.Array)
            throw Invalid("dataset.records must be an array");
        if (!root.TryGetProperty("entries", out JsonElement entriesElement) || entriesElement.ValueKind != JsonValueKind.Array)
            throw Invalid("manifest.entries must be an array");
        VerifyEntries(files, entriesElement);
        BridgeCapabilities capabilities = ReadCapabilities(dataset);
        int recordCount = recordsElement.GetArrayLength();
        if (recordCount > MaxRecords)
            throw new PackageFormatException("PACKAGE_TOO_LARGE", $"dataset has {recordCount} records (limit {MaxRecords})");
        var budget = new RecordBudget { DatasetRevision = datasetRevision! };
        var records = new List<BridgeRecord>(recordCount);
        foreach (JsonElement record in recordsElement.EnumerateArray())
            records.Add(ReadRecord(record, files, capabilities, budget));
        if (records.Select(r => r.Id).Distinct(StringComparer.Ordinal).Count() != records.Count)
            throw Invalid("dataset.records repeats a record id");
        return new BridgeDataset
        {
            DatasetId = datasetId!,
            DatasetRevision = datasetRevision!,
            ManifestJson = dataset.GetRawText(),
            Capabilities = capabilities,
            Records = records,
        };
    }

    private static void VerifyEntries(Dictionary<string, byte[]> files, JsonElement entries)
    {
        var registered = new HashSet<string>(StringComparer.Ordinal);
        foreach (JsonElement entry in entries.EnumerateArray())
        {
            if (!TryGetString(entry, "path", out string? path) || string.IsNullOrEmpty(path))
                throw Invalid("manifest entry has no path");
            if (path == ManifestPath)
                throw Invalid("manifest.json must not list itself as an entry");
            if (!registered.Add(path!))
                throw new PackageFormatException("PACKAGE_ENTRY_DUPLICATE", $"manifest repeats entry: {path}");
            if (!files.TryGetValue(path!, out byte[]? data))
                throw new PackageFormatException("PACKAGE_ENTRY_MISSING", $"manifest entry is absent from the archive: {path}");
            if (!TryGetLong(entry, "byteLength", out long byteLength) || byteLength != data.Length)
                throw new PackageFormatException("PACKAGE_ENTRY_HASH_MISMATCH", $"entry byteLength mismatch: {path}");
            if (!TryGetString(entry, "sha256", out string? sha) || sha is null || sha.Length != 64)
                throw new PackageFormatException("PACKAGE_ENTRY_HASH_MISMATCH", $"entry sha256 is missing: {path}");
            string actual = Convert.ToHexString(SHA256.HashData(data));
            if (!string.Equals(actual, sha, StringComparison.OrdinalIgnoreCase))
                throw new PackageFormatException("PACKAGE_ENTRY_HASH_MISMATCH", $"entry sha256 mismatch: {path}");
        }
        foreach (string name in files.Keys)
            if (name != ManifestPath && !registered.Contains(name))
                throw new PackageFormatException("PACKAGE_ENTRY_UNREGISTERED", $"archive entry is not declared in the manifest: {name}");
    }

    private static BridgeCapabilities ReadCapabilities(JsonElement dataset)
    {
        if (!dataset.TryGetProperty("capabilities", out JsonElement caps) || caps.ValueKind != JsonValueKind.Object)
            return new BridgeCapabilities(false, false, false);
        return new BridgeCapabilities(IsTrue(caps, "sequence"), IsTrue(caps, "features"), IsTrue(caps, "statisticsTiles"));
    }

    private static bool IsTrue(JsonElement obj, string name) =>
        obj.TryGetProperty(name, out JsonElement value) && value.ValueKind == JsonValueKind.True;

    private static BridgeRecord ReadRecord(
        JsonElement record,
        Dictionary<string, byte[]> files,
        BridgeCapabilities capabilities,
        RecordBudget budget)
    {
        if (!TryGetString(record, "id", out string? id) || id is null || !RecordIdPattern.IsMatch(id))
            throw new PackageFormatException("PACKAGE_RECORD_MISMATCH", "record id is not a safe package id");
        if (!TryGetInt(record, "lengthBp", out int lengthBp) || lengthBp < 0)
            throw new PackageFormatException("PACKAGE_RECORD_MISMATCH", $"record {id} has no valid lengthBp");
        budget.Bases += lengthBp;
        if (budget.Bases > MaxTotalBases)
            throw new PackageFormatException("PACKAGE_TOO_LARGE", $"dataset exceeds the {MaxTotalBases} bp limit");
        byte[] sequence = Array.Empty<byte>();
        if (files.TryGetValue($"records/{id}/sequence.bin", out byte[]? sequenceBytes))
        {
            if (sequenceBytes.Length != lengthBp)
                throw new PackageFormatException("PACKAGE_RECORD_MISMATCH", $"record {id} sequence length does not match lengthBp");
            for (int i = 0; i < sequenceBytes.Length; i++)
                if (!IupacAllowed[sequenceBytes[i]])
                    throw new PackageFormatException("PACKAGE_SEQUENCE_INVALID", $"record {id} has a base outside IUPAC at offset {i}");
            sequence = sequenceBytes;
        }
        else if (capabilities.Sequence)
        {
            throw new PackageFormatException("PACKAGE_RECORD_MISMATCH", $"record {id} is missing sequence.bin");
        }
        bool hasFeatures = files.TryGetValue($"records/{id}/features.json", out byte[]? featureBytes);
        if (!hasFeatures && capabilities.Features)
            throw new PackageFormatException("PACKAGE_RECORD_MISMATCH", $"record {id} is missing features.json");
        IReadOnlyList<BridgeFeature> features = hasFeatures
            ? ReadFeatures(id!, featureBytes!, lengthBp, budget)
            : Array.Empty<BridgeFeature>();
        bool hasTiles = files.TryGetValue($"indices/{id}/tiles.json", out byte[]? tileBytes);
        if (!hasTiles && capabilities.StatisticsTiles)
            throw new PackageFormatException("PACKAGE_RECORD_MISMATCH", $"record {id} is missing tiles.json");
        IReadOnlyDictionary<string, string> tiles = hasTiles
            ? ReadTiles(id!, tileBytes!, budget.DatasetRevision, lengthBp)
            : new Dictionary<string, string>(StringComparer.Ordinal);
        return new BridgeRecord { Id = id!, LengthBp = lengthBp, Sequence = sequence, Features = features, TilesJson = tiles };
    }

    /// <summary>Running totals so the caps are checked across the whole dataset, not per record.</summary>
    private sealed class RecordBudget
    {
        public long Bases { get; set; }
        public int Features { get; set; }
        public long Parts { get; set; }
        public string DatasetRevision { get; set; } = string.Empty;
    }

    private static List<BridgeFeature> ReadFeatures(string recordId, byte[] bytes, int lengthBp, RecordBudget budget)
    {
        using JsonDocument document = ParseJson(bytes, $"records/{recordId}/features.json");
        if (document.RootElement.ValueKind != JsonValueKind.Array)
            throw InvalidFeature($"records/{recordId}/features.json must be an array");
        var features = new List<BridgeFeature>();
        var ids = new HashSet<string>(StringComparer.Ordinal);
        foreach (JsonElement element in document.RootElement.EnumerateArray())
        {
            if (!TryGetString(element, "id", out string? id) || string.IsNullOrEmpty(id))
                throw InvalidFeature($"record {recordId} has a feature without id");
            if (!ids.Add(id!))
                throw InvalidFeature($"record {recordId} repeats feature id {id}");
            if (!TryGetString(element, "recordId", out string? owner) || !string.Equals(owner, recordId, StringComparison.Ordinal))
                throw new PackageFormatException("PACKAGE_RECORD_MISMATCH", $"feature {id} does not belong to record {recordId}");
            budget.Features++;
            if (budget.Features > MaxFeatures)
                throw new PackageFormatException("PACKAGE_TOO_LARGE", $"dataset exceeds the {MaxFeatures} feature limit");
            if (!element.TryGetProperty("location", out JsonElement location) || location.ValueKind != JsonValueKind.Object)
                throw InvalidFeature($"feature {id} has no location object");
            if (!TryGetString(element, "extractionStatus", out string? extraction) ||
                extraction is not ("exact" or "partial" or "unsupported"))
                throw InvalidFeature($"feature {id} has an invalid extractionStatus");
            if (!element.TryGetProperty("parts", out JsonElement partsElement) ||
                partsElement.ValueKind != JsonValueKind.Array)
                throw InvalidFeature($"feature {id} has no parts array");
            // An unsupported location (remote/order/…) is the only shape allowed to carry no usable parts.
            if (partsElement.GetArrayLength() == 0 && extraction != "unsupported")
                throw InvalidFeature($"feature {id} has no parts but is not marked unsupported");
            var parts = new List<BridgeInterval>(partsElement.GetArrayLength());
            foreach (JsonElement part in partsElement.EnumerateArray())
            {
                if (!TryGetLong(part, "start", out long partStart) || !TryGetLong(part, "end", out long partEnd) ||
                    partStart < 0 || partEnd < partStart)
                    throw InvalidFeature($"feature {id} has an invalid part");
                if (partEnd > lengthBp)
                    throw new PackageFormatException(
                        "PACKAGE_FEATURE_OUT_OF_RANGE",
                        $"feature {id} part [{partStart},{partEnd}) is outside record length {lengthBp}");
                budget.Parts++;
                if (budget.Parts > MaxSourceParts)
                    throw new PackageFormatException("PACKAGE_TOO_LARGE", $"dataset exceeds the {MaxSourceParts} part limit");
                parts.Add(new BridgeInterval(partStart, partEnd));
            }
            features.Add(new BridgeFeature
            {
                Id = id!,
                Start = parts.Count > 0 ? parts[0].Start : 0,
                Parts = parts,
                Json = element.GetRawText(),
            });
        }
        features.Sort(static (a, b) =>
        {
            int byStart = a.Start.CompareTo(b.Start);
            return byStart != 0 ? byStart : string.CompareOrdinal(a.Id, b.Id);
        });
        return features;
    }

    private static Dictionary<string, string> ReadTiles(string recordId, byte[] bytes, string datasetRevision, int lengthBp)
    {
        using JsonDocument document = ParseJson(bytes, $"indices/{recordId}/tiles.json");
        if (document.RootElement.ValueKind != JsonValueKind.Array)
            throw InvalidTile($"indices/{recordId}/tiles.json must be an array");
        var tiles = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (JsonElement element in document.RootElement.EnumerateArray())
        {
            if (!TryGetInt(element, "schemaVersion", out int schemaVersion) || schemaVersion != 1)
                throw InvalidTile($"record {recordId} has a tile without schemaVersion 1");
            if (!TryGetString(element, "datasetRevision", out string? tileRevision) ||
                !string.Equals(tileRevision, datasetRevision, StringComparison.Ordinal))
                throw InvalidTile($"record {recordId} has a tile from another datasetRevision");
            if (!TryGetString(element, "recordId", out string? tileRecord) ||
                !string.Equals(tileRecord, recordId, StringComparison.Ordinal))
                throw new PackageFormatException("PACKAGE_RECORD_MISMATCH", $"tile does not belong to record {recordId}");
            if (!TryGetInt(element, "level", out int level) || level < 0 || level > MaxTileLevel)
                throw InvalidTile($"record {recordId} has a tile without a valid level");
            if (!TryGetInt(element, "tileIndex", out int tileIndex) || tileIndex < 0)
                throw InvalidTile($"record {recordId} has a tile without a valid tileIndex");
            long binSize = (long)BaseBinBp << (2 * level);
            if (!TryGetInt(element, "binSizeBp", out int declaredBinSize) || declaredBinSize != binSize)
                throw InvalidTile($"record {recordId} tile {level}:{tileIndex} has binSizeBp {declaredBinSize}, expected {binSize}");
            if (!element.TryGetProperty("bins", out JsonElement bins) || bins.ValueKind != JsonValueKind.Array ||
                bins.GetArrayLength() == 0 || bins.GetArrayLength() > MaxTileBins)
                throw InvalidTile($"record {recordId} tile {level}:{tileIndex} must hold 1..{MaxTileBins} bins");
            long firstBin = (long)tileIndex * MaxTileBins;
            int index = 0;
            foreach (JsonElement bin in bins.EnumerateArray())
            {
                long expectedStart = (firstBin + index) * binSize;
                long expectedEnd = Math.Min(lengthBp, expectedStart + binSize);
                if (expectedStart >= lengthBp ||
                    !TryGetLong(bin, "start", out long start) || start != expectedStart ||
                    !TryGetLong(bin, "end", out long end) || end != expectedEnd)
                    throw InvalidTile($"record {recordId} tile {level}:{tileIndex} bin {index} does not match the expected range");
                if (!bin.TryGetProperty("counts", out JsonElement counts) || counts.ValueKind != JsonValueKind.Object ||
                    !TryGetLong(counts, "lengthBp", out long binLength) || binLength != end - start ||
                    !TryGetLong(counts, "a", out long a) || !TryGetLong(counts, "c", out long c) ||
                    !TryGetLong(counts, "g", out long g) || !TryGetLong(counts, "t", out long t) ||
                    !TryGetLong(counts, "ambiguous", out long ambiguous) ||
                    a < 0 || c < 0 || g < 0 || t < 0 || ambiguous < 0 ||
                    a + c + g + t + ambiguous != binLength)
                    throw InvalidTile($"record {recordId} tile {level}:{tileIndex} bin {index} has counts that do not match its range");
                index++;
            }
            if (!tiles.TryAdd(level.ToString(System.Globalization.CultureInfo.InvariantCulture) + ":" +
                    tileIndex.ToString(System.Globalization.CultureInfo.InvariantCulture), element.GetRawText()))
                throw InvalidTile($"record {recordId} repeats tile {level}:{tileIndex}");
        }
        return tiles;
    }

    private static JsonDocument ParseJson(byte[] bytes, string path)
    {
        try
        {
            return JsonDocument.Parse(bytes, new JsonDocumentOptions { MaxDepth = 32 });
        }
        catch (JsonException)
        {
            throw Invalid($"{path} is not valid JSON");
        }
    }

    private static bool TryGetString(JsonElement element, string name, out string? value)
    {
        value = null;
        if (element.ValueKind != JsonValueKind.Object || !element.TryGetProperty(name, out JsonElement property) ||
            property.ValueKind != JsonValueKind.String) return false;
        value = property.GetString();
        return value != null;
    }

    private static bool TryGetInt(JsonElement element, string name, out int value)
    {
        value = 0;
        return element.ValueKind == JsonValueKind.Object && element.TryGetProperty(name, out JsonElement property) &&
            property.ValueKind == JsonValueKind.Number && property.TryGetInt32(out value);
    }

    private static bool TryGetLong(JsonElement element, string name, out long value)
    {
        value = 0;
        return element.ValueKind == JsonValueKind.Object && element.TryGetProperty(name, out JsonElement property) &&
            property.ValueKind == JsonValueKind.Number && property.TryGetInt64(out value);
    }

    private static PackageFormatException Invalid(string message) =>
        new("PACKAGE_JSON_INVALID", message);

    private static PackageFormatException InvalidFeature(string message) =>
        new("PACKAGE_FEATURE_INVALID", message);

    private static PackageFormatException InvalidTile(string message) =>
        new("PACKAGE_TILE_INVALID", message);
}
