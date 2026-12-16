using GenomeWallpaper.Host.Domain;

namespace GenomeWallpaper.Host.Bridge;

/// <summary>仅原生控制器写入；HTTP读取取得同一锁下的独立状态快照。</summary>
public sealed class BridgeModel
{
    private readonly Func<BridgeDataset?> _dataset;
    private int _stateRevision;
    private NavigationCommand? _navigation;
    private readonly object _gate = new();
    public string BridgeInstanceId { get; } = Guid.NewGuid().ToString("D");

    /// <summary>Set by the native import session so WE can see status=importing (docs/interface-contracts.md §8).</summary>
    public Func<bool>? Importing { get; set; }

    /// <summary>默认数据集为 G0 合成 fixture；生产路径由 HostApp 注入已提交数据集。</summary>
    public BridgeModel() : this(() => G0Fixture.DefaultDataset) { }

    public BridgeModel(Func<BridgeDataset?> dataset) =>
        _dataset = dataset ?? throw new ArgumentNullException(nameof(dataset));

    public int StateRevision => GetSnapshot().StateRevision;
    public NavigationCommand? CurrentNavigation => GetSnapshot().Navigation;

    public BridgeState GetSnapshot()
    {
        bool importing = Importing?.Invoke() ?? false;
        lock (_gate)
        {
            BridgeDataset? dataset = _dataset();
            ReconcileLocked(dataset);
            return new BridgeState
            {
                BridgeInstanceId = BridgeInstanceId,
                StateRevision = _stateRevision,
                DatasetId = dataset?.DatasetId,
                DatasetRevision = dataset?.DatasetRevision,
                Status = dataset is null ? "noDataset" : importing ? "importing" : "ready",
                Navigation = CopyNavigation(_navigation),
            };
        }
    }

    public void IssueNavigation(string recordId, int focusBp, bool pauseTravel, string? datasetRevision = null, string? selectedFeatureId = null, string? selectedRestrictionId = null)
    {
        BridgeDataset dataset = _dataset() ?? throw new InvalidOperationException("no committed dataset");
        BridgeRecord record = dataset.FindRecord(recordId)
            ?? throw new ArgumentException("Unknown record", nameof(recordId));
        if (focusBp < 0 || focusBp >= record.LengthBp)
            throw new ArgumentOutOfRangeException(nameof(focusBp));
        string revision = datasetRevision ?? dataset.DatasetRevision;
        if (!string.Equals(revision, dataset.DatasetRevision, StringComparison.Ordinal))
            throw new ArgumentException("Dataset revision mismatch", nameof(datasetRevision));
        lock (_gate)
        {
            int nextSeq = checked((_navigation?.NavCommandSeq ?? 0) + 1);
            int nextRevision = checked(_stateRevision + 1);
            _navigation = CreateNavigation(nextSeq, dataset.DatasetRevision, recordId, focusBp, pauseTravel);
            _navigation.SelectedFeatureId = selectedFeatureId;
            _navigation.SelectedRestrictionId = selectedRestrictionId;
            _stateRevision = nextRevision;
        }
    }

    /// <summary>幂等：同一数据集内重复初始化不改变序号、focus或revision；数据集换代后重新定位到首条记录。</summary>
    public void SetInitialNavigation()
    {
        lock (_gate)
        {
            BridgeDataset? dataset = _dataset();
            if (dataset is null) return;
            if (_navigation != null && string.Equals(_navigation.DatasetRevision, dataset.DatasetRevision, StringComparison.Ordinal))
                return;
            BridgeRecord? first = dataset.FirstRecord;
            if (first is null) return;
            _navigation = CreateNavigation(checked((_navigation?.NavCommandSeq ?? 0) + 1),
                dataset.DatasetRevision, first.Id, 0, false);
            _stateRevision = checked(_stateRevision + 1);
        }
    }

    /// <summary>数据集换代或被撤下时丢弃过期导航，让 WE 不会把新序列配旧坐标。</summary>
    private void ReconcileLocked(BridgeDataset? dataset)
    {
        if (_navigation is null) return;
        if (dataset is not null && string.Equals(_navigation.DatasetRevision, dataset.DatasetRevision, StringComparison.Ordinal))
            return;
        _navigation = null;
        _stateRevision = checked(_stateRevision + 1);
    }

    private static NavigationCommand CreateNavigation(int seq, string datasetRevision, string recordId, int focusBp, bool pause) => new()
    {
        NavCommandSeq = seq,
        DatasetRevision = datasetRevision,
        RecordId = recordId,
        FocusBp = focusBp,
        SelectedFeatureId = null,
        SelectedRestrictionId = null,
        PauseTravel = pause,
    };

    private static NavigationCommand? CopyNavigation(NavigationCommand? n) => n == null ? null : new()
    {
        NavCommandSeq = n.NavCommandSeq,
        DatasetRevision = n.DatasetRevision,
        RecordId = n.RecordId,
        FocusBp = n.FocusBp,
        SelectedFeatureId = n.SelectedFeatureId,
        SelectedRestrictionId = n.SelectedRestrictionId,
        PauseTravel = n.PauseTravel,
    };
}
