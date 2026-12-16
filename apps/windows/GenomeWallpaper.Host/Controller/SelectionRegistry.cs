using System;
using System.Collections.Generic;
using System.IO;

namespace GenomeWallpaper.Host.Controller;

/// <summary>One file the user picked in the native dialog. The full path never leaves the host.</summary>
public sealed record SelectedSource(string SourceFileId, string DisplayName, string FullPath, long ByteLength);

public sealed class SelectionFailedException(string code, string message) : Exception(message)
{
    public string Code { get; } = code;
}

/// <summary>
/// Files the user picked, registered natively so the page can only read chunks of exactly those files
/// (docs/interface-contracts.md §7). No API here accepts a path.
/// </summary>
public sealed class SelectionRegistry
{
    public const int MaxFilesPerSelection = 64;
    /** Decoded bytes per readSourceChunk; the WebMessage envelope stays under 256 KiB. */
    public const int MaxChunkBytes = 128 * 1024;

    private readonly Dictionary<string, List<SelectedSource>> _selections = new(StringComparer.Ordinal);
    private readonly object _gate = new();

    public SelectionRegistry(Func<IReadOnlyList<string>>? pickFiles = null) => Picker = pickFiles;

    /// <summary>Opens the native dialog on the UI thread; assigned by the window that owns the dialog.</summary>
    public Func<IReadOnlyList<string>>? Picker { get; set; }

    /// <summary>Returns null when the user cancelled the dialog; cancelling is not an error.</summary>
    public (string SelectionId, IReadOnlyList<SelectedSource> Files)? Select()
    {
        Func<IReadOnlyList<string>> picker = Picker ?? throw new SelectionFailedException("FILE_DIALOG_UNAVAILABLE", "no native file dialog is attached to this host");
        IReadOnlyList<string> paths = picker();
        if (paths.Count == 0) return null;
        if (paths.Count > MaxFilesPerSelection)
            throw new SelectionFailedException("SELECTION_TOO_LARGE", $"more than {MaxFilesPerSelection} files were selected");
        var files = new List<SelectedSource>(paths.Count);
        for (int i = 0; i < paths.Count; i++)
        {
            string full = Path.GetFullPath(paths[i]);
            if (!File.Exists(full))
                throw new SelectionFailedException("SOURCE_FILE_UNREADABLE", "a selected file is no longer readable");
            files.Add(new SelectedSource("src-" + (i + 1), Path.GetFileName(full), full, new FileInfo(full).Length));
        }
        string selectionId = "sel-" + Guid.NewGuid().ToString("N");
        lock (_gate) _selections[selectionId] = files;
        return (selectionId, files);
    }

    public (int Offset, byte[] Bytes, bool Eof) ReadChunk(string selectionId, string sourceFileId, long offset, int length)
    {
        SelectedSource file = Find(selectionId, sourceFileId);
        if (offset < 0 || offset > file.ByteLength)
            throw new SelectionFailedException("CHUNK_RANGE_INVALID", "source chunk offset is outside the file");
        if (length <= 0 || length > MaxChunkBytes)
            throw new SelectionFailedException("CHUNK_TOO_LARGE", $"source chunk length must be 1..{MaxChunkBytes} bytes");
        int want = (int)Math.Min(length, file.ByteLength - offset);
        var buffer = new byte[want];
        using (var stream = new FileStream(file.FullPath, FileMode.Open, FileAccess.Read, FileShare.Read))
        {
            stream.Seek(offset, SeekOrigin.Begin);
            int read = 0;
            while (read < want)
            {
                int step = stream.Read(buffer, read, want - read);
                if (step == 0) break;
                read += step;
            }
            if (read != want)
                throw new SelectionFailedException("SOURCE_FILE_UNREADABLE", "source file ended before its declared length");
        }
        return ((int)offset, buffer, offset + want >= file.ByteLength);
    }

    public bool Release(string selectionId)
    {
        lock (_gate) return _selections.Remove(selectionId);
    }

    public void Clear()
    {
        lock (_gate) _selections.Clear();
    }

    private SelectedSource Find(string selectionId, string sourceFileId)
    {
        List<SelectedSource>? files;
        lock (_gate)
        {
            if (!_selections.TryGetValue(selectionId, out files))
                throw new SelectionFailedException("SELECTION_UNKNOWN", "selection is not registered or was released");
        }
        foreach (SelectedSource file in files)
            if (string.Equals(file.SourceFileId, sourceFileId, StringComparison.Ordinal)) return file;
        throw new SelectionFailedException("SOURCE_FILE_UNKNOWN", "source file is not part of this selection");
    }
}
