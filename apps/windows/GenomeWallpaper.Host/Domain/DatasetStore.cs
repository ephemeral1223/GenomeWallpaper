using System;
using System.IO;
using System.Text.Json;
using GenomeWallpaper.Host.Bridge;

namespace GenomeWallpaper.Host.Domain;

/// <summary>
/// 数据目录里的已提交数据集：<c>&lt;dataDir&gt;/dataset/current.json</c> 指向
/// <c>&lt;dataDir&gt;/dataset/packages/&lt;revision&gt;.dnawall</c>。
/// 提交顺序：先完整校验包，再落包文件，最后原子替换指针；任一步失败都保留旧数据集。
/// </summary>
public sealed class DatasetStore
{
    private const string PointerFileName = "current.json";
    private const int PointerSchemaVersion = 1;
    private readonly string _root;
    private readonly string _packagesDir;
    private readonly object _gate = new();
    private BridgeDataset? _current;

    public DatasetStore(string dataDir)
    {
        _root = Path.Combine(dataDir, "dataset");
        _packagesDir = Path.Combine(_root, "packages");
    }

    public string Root => _root;

    public BridgeDataset? Current
    {
        get { lock (_gate) return _current; }
    }

    /// <summary>读取已提交数据集；没有指针时返回 null。指针或包损坏时抛异常且不改动当前数据集。</summary>
    public BridgeDataset? LoadCurrent()
    {
        string pointerPath = Path.Combine(_root, PointerFileName);
        if (!File.Exists(pointerPath)) return null;
        string packageFile;
        using (JsonDocument document = JsonDocument.Parse(File.ReadAllBytes(pointerPath)))
        {
            JsonElement root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object ||
                !root.TryGetProperty("schemaVersion", out JsonElement version) || version.GetInt32() != PointerSchemaVersion ||
                !root.TryGetProperty("packageFile", out JsonElement file) || file.ValueKind != JsonValueKind.String)
                throw new PackageFormatException("PACKAGE_POINTER_INVALID", "dataset pointer is not a valid current.json");
            packageFile = file.GetString() ?? "";
        }
        string fullPath = ResolvePackagePath(packageFile);
        BridgeDataset dataset = PackageReader.Read(fullPath);
        lock (_gate) _current = dataset;
        return dataset;
    }

    /// <summary>校验并提交一个 .dnawall 包，成功后它成为唯一可读数据集。</summary>
    public BridgeDataset Commit(string packagePath)
    {
        BridgeDataset dataset = PackageReader.Read(packagePath);
        string fileName = dataset.DatasetRevision + ".dnawall";
        if (!IsSafeRevision(dataset.DatasetRevision))
            throw new PackageFormatException("PACKAGE_POINTER_INVALID", "dataset revision is not safe for a file name");
        Directory.CreateDirectory(_packagesDir);
        string target = Path.Combine(_packagesDir, fileName);
        string temp = Path.Combine(_packagesDir, fileName + "." + Guid.NewGuid().ToString("N") + ".tmp");
        try
        {
            File.Copy(packagePath, temp, overwrite: true);
            File.Move(temp, target, overwrite: true);
        }
        finally
        {
            if (File.Exists(temp)) File.Delete(temp);
        }
        WritePointer(dataset, "packages/" + fileName);
        lock (_gate) _current = dataset;
        return dataset;
    }

    private static bool IsSafeRevision(string revision)
    {
        if (revision.Length == 0 || revision.Length > 64) return false;
        if (revision is "." or "..") return false;
        foreach (char c in revision)
            if (!char.IsAsciiLetterOrDigit(c) && c != '.' && c != '_' && c != '-') return false;
        return true;
    }

    private string ResolvePackagePath(string relative)
    {
        string rootFull = Path.GetFullPath(_root) + Path.DirectorySeparatorChar;
        string candidate = Path.GetFullPath(Path.Combine(rootFull, relative.Replace('/', Path.DirectorySeparatorChar)));
        if (!candidate.StartsWith(rootFull, StringComparison.OrdinalIgnoreCase))
            throw new PackageFormatException("PACKAGE_POINTER_INVALID", "dataset pointer escapes the dataset directory");
        return candidate;
    }

    private void WritePointer(BridgeDataset dataset, string relative)
    {
        Directory.CreateDirectory(_root);
        string temp = Path.Combine(_root, PointerFileName + "." + Guid.NewGuid().ToString("N") + ".tmp");
        try
        {
            using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            using (var writer = new Utf8JsonWriter(stream))
            {
                writer.WriteStartObject();
                writer.WriteNumber("schemaVersion", PointerSchemaVersion);
                writer.WriteString("datasetId", dataset.DatasetId);
                writer.WriteString("datasetRevision", dataset.DatasetRevision);
                writer.WriteString("packageFile", relative);
                writer.WriteEndObject();
                writer.Flush();
                stream.Flush(flushToDisk: true);
            }
            File.Move(temp, Path.Combine(_root, PointerFileName), overwrite: true);
        }
        finally
        {
            if (File.Exists(temp)) File.Delete(temp);
        }
    }
}
