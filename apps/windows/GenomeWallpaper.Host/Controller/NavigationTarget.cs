using GenomeWallpaper.Host.Domain;

namespace GenomeWallpaper.Host.Controller;

/// <summary>
/// Chooses the navigation target the controller's test-navigation button sends.
/// The committed dataset decides: the current record when it still exists,
/// otherwise its first record. Nothing is hardcoded, so a real import works just
/// like the G0 compatibility fixture without requiring the synthetic "probe" record.
/// </summary>
public static class NavigationTarget
{
    public static bool TryResolve(BridgeDataset? dataset, NavigationCommand? current, out string recordId, out int focusBp)
    {
        recordId = string.Empty;
        focusBp = 0;
        if (dataset is null) return false;
        BridgeRecord? currentRecord = current is null ? null : dataset.FindRecord(current.RecordId);
        BridgeRecord? target = currentRecord ?? dataset.FirstRecord;
        if (target is null) return false;
        recordId = target.Id;
        if (currentRecord is not null && current is not null)
            focusBp = Math.Clamp(current.FocusBp, 0, Math.Max(0, target.LengthBp - 1));
        return true;
    }
}
