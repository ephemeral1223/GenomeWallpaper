using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using GenomeWallpaper.Host.Bridge;
using GenomeWallpaper.Host.Domain;
using Xunit;

namespace GenomeWallpaper.Host.Tests;

public sealed class PackageReaderTests
{
    [Fact]
    public void Reads_a_well_formed_package()
    {
        var builder = new PackageBuilder();
        builder.AddRecord("rec", "ACGTACGT");
        builder.AddFeature("rec", "feat-1", new[] { (0L, 8L) });
        builder.AddTiles("rec", 8, Tile(0, 0, 0, 8));

        var dataset = Read(builder);

        Assert.Equal("rev-test", dataset.DatasetRevision);
        var record = Assert.Single(dataset.Records);
        Assert.Equal(8, record.LengthBp);
        Assert.Equal("ACGTACGT", Encoding.ASCII.GetString(record.Sequence));
        Assert.Single(record.Features);
        Assert.True(record.TilesJson.ContainsKey("0:0"));
    }

    [Fact]
    public void Rejects_a_base_outside_iupac()
    {
        var builder = new PackageBuilder();
        builder.AddRecord("rec", "ACGTACGU");
        Expect("PACKAGE_SEQUENCE_INVALID", builder);
    }

    [Fact]
    public void Rejects_a_feature_part_beyond_the_reference()
    {
        var builder = new PackageBuilder();
        builder.AddRecord("rec", "ACGTACGT");
        builder.AddFeature("rec", "feat-1", new[] { (0L, 9L) });
        Expect("PACKAGE_FEATURE_OUT_OF_RANGE", builder);
    }

    [Fact]
    public void Allows_an_unsupported_feature_without_parts()
    {
        var builder = new PackageBuilder { CapTiles = false };
        builder.AddRecord("rec", "ACGTACGT");
        builder.AddFeature("rec", "feat-remote", Array.Empty<(long, long)>(), extractionStatus: "unsupported");

        var dataset = Read(builder);

        Assert.Empty(dataset.Records[0].Features[0].Parts);
    }

    [Fact]
    public void Rejects_a_feature_without_parts_that_is_not_unsupported()
    {
        var builder = new PackageBuilder();
        builder.AddRecord("rec", "ACGTACGT");
        builder.AddFeature("rec", "feat-1", Array.Empty<(long, long)>());
        Expect("PACKAGE_FEATURE_INVALID", builder);
    }

    [Fact]
    public void Rejects_claimed_capabilities_without_entries()
    {
        var builder = new PackageBuilder { CapFeatures = true };
        builder.AddRecord("rec", "ACGTACGT");
        Expect("PACKAGE_RECORD_MISMATCH", builder);

        var tiles = new PackageBuilder { CapTiles = true };
        tiles.AddRecord("rec", "ACGTACGT");
        tiles.AddFeature("rec", "feat-1", new[] { (0L, 8L) });
        Expect("PACKAGE_RECORD_MISMATCH", tiles);
    }

    [Fact]
    public void Rejects_more_than_sixty_four_records()
    {
        var builder = new PackageBuilder { CapSequence = false, CapFeatures = false, CapTiles = false };
        for (int i = 0; i < 65; i++) builder.AddRecord("rec-" + i, "");
        Expect("PACKAGE_TOO_LARGE", builder, "65 records");
    }

    [Fact]
    public void Rejects_more_than_twenty_million_bases()
    {
        var builder = new PackageBuilder { CapSequence = false, CapFeatures = false, CapTiles = false };
        builder.AddRecord("rec-a", "", declaredLengthBp: 10_000_001);
        builder.AddRecord("rec-b", "", declaredLengthBp: 10_000_001);
        Expect("PACKAGE_TOO_LARGE", builder, "bp limit");
    }

    [Fact]
    public void Rejects_tiles_with_a_wrong_bin_size()
    {
        var builder = new PackageBuilder { CapFeatures = false };
        builder.AddRecord("rec", "ACGTACGT");
        builder.AddTiles("rec", 8, Tile(0, 0, 0, 8, binSizeBp: 512));
        Expect("PACKAGE_TILE_INVALID", builder);
    }

    [Fact]
    public void Rejects_tile_counts_that_do_not_match_the_bin()
    {
        var builder = new PackageBuilder { CapFeatures = false };
        builder.AddRecord("rec", "ACGTACGT");
        builder.AddTiles("rec", 8, Tile(0, 0, 0, 8, a: 1, balance: false));
        Expect("PACKAGE_TILE_INVALID", builder);
    }

    [Fact]
    public void Rejects_tiles_from_another_dataset_revision()
    {
        var builder = new PackageBuilder { CapFeatures = false };
        builder.AddRecord("rec", "ACGTACGT");
        builder.AddTiles("rec", 8, Tile(0, 0, 0, 8, revision: "rev-other"));
        Expect("PACKAGE_TILE_INVALID", builder);
    }

    private static void Expect(string code, PackageBuilder builder, string? messageContains = null)
    {
        var error = Assert.Throws<PackageFormatException>(() => Read(builder));
        Assert.Equal(code, error.Code);
        if (messageContains != null) Assert.Contains(messageContains, error.Message);
    }

    private static BridgeDataset Read(PackageBuilder builder) => PackageReader.Read(builder.Write());

    private static string Tile(
        int level,
        int tileIndex,
        long start,
        long end,
        long a = 2,
        long c = 2,
        long g = 2,
        long t = 2,
        long ambiguous = 0,
        int binSizeBp = 256,
        string revision = "rev-test",
        bool balance = true)
    {
        long lengthBp = end - start;
        long sum = a + c + g + t + ambiguous;
        if (balance && sum != lengthBp)
        {
            // Keep the default counts usable for ranges other than 8 bp.
            a = lengthBp;
            c = g = t = ambiguous = 0;
        }
        return JsonSerializer.Serialize(new
        {
            schemaVersion = 1,
            datasetRevision = revision,
            recordId = "rec",
            level,
            tileIndex,
            binSizeBp,
            bins = new[]
            {
                new
                {
                    start,
                    end,
                    counts = new { lengthBp, a, c, g, t, ambiguous },
                },
            },
        });
    }

    private sealed class PackageBuilder
    {
        public bool CapSequence { get; init; } = true;
        public bool CapFeatures { get; init; } = true;
        public bool CapTiles { get; init; } = true;
        public string DatasetRevision { get; init; } = "rev-test";
        private readonly List<(string Id, int LengthBp)> _records = new();
        private readonly Dictionary<string, byte[]> _files = new(StringComparer.Ordinal);

        public void AddRecord(string id, string sequence, int? declaredLengthBp = null)
        {
            _records.Add((id, declaredLengthBp ?? sequence.Length));
            if (sequence.Length > 0)
                _files[$"records/{id}/sequence.bin"] = Encoding.ASCII.GetBytes(sequence);
        }

        public void AddFeature(
            string recordId,
            string id,
            IReadOnlyList<(long Start, long End)> parts,
            string extractionStatus = "exact")
        {
            string path = $"records/{recordId}/features.json";
            var list = _files.TryGetValue(path, out byte[]? existing)
                ? JsonSerializer.Deserialize<List<JsonElement>>(existing)!
                : new List<JsonElement>();
            string json = JsonSerializer.Serialize(new
            {
                id,
                recordId,
                type = "misc_feature",
                location = new { kind = "range" },
                extractionStatus,
                parts = parts.Select(p => new { start = p.Start, end = p.End }),
            });
            list.Add(JsonDocument.Parse(json).RootElement.Clone());
            _files[path] = JsonSerializer.SerializeToUtf8Bytes(list);
        }

        public void AddTiles(string recordId, int lengthBp, string tileJson)
        {
            _ = lengthBp;
            _files[$"indices/{recordId}/tiles.json"] = Encoding.UTF8.GetBytes("[" + tileJson + "]");
        }

        public string Write()
        {
            var entries = new List<object>();
            var files = new Dictionary<string, byte[]>(_files, StringComparer.Ordinal);
            foreach (var pair in _files.OrderBy(p => p.Key, StringComparer.Ordinal))
            {
                entries.Add(new
                {
                    path = pair.Key,
                    byteLength = pair.Value.Length,
                    sha256 = Convert.ToHexString(SHA256.HashData(pair.Value)).ToLowerInvariant(),
                });
            }
            string manifest = JsonSerializer.Serialize(new
            {
                schemaVersion = 1,
                packageFormat = "dnawall",
                dataset = new
                {
                    datasetId = "ds-test",
                    datasetRevision = DatasetRevision,
                    records = _records.Select(r => new { id = r.Id, lengthBp = r.LengthBp }),
                    capabilities = new
                    {
                        sequence = CapSequence,
                        features = CapFeatures,
                        statisticsTiles = CapTiles,
                    },
                },
                entries,
            });
            files["manifest.json"] = Encoding.UTF8.GetBytes(manifest);
            string path = Path.Combine(Path.GetTempPath(), "dnawall-" + Guid.NewGuid().ToString("N") + ".dnawall");
            using var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write);
            using var archive = new ZipArchive(stream, ZipArchiveMode.Create);
            foreach (var pair in files)
            {
                ZipArchiveEntry entry = archive.CreateEntry(pair.Key, CompressionLevel.Fastest);
                using Stream target = entry.Open();
                target.Write(pair.Value, 0, pair.Value.Length);
            }
            return path;
        }
    }
}
