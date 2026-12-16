namespace GenomeWallpaper.Host.Shell;

/// <summary>Two owned input islands over the desktop buttons; no hooks, full-screen interception, or mouse forwarding.</summary>
public sealed class DesktopActionOverlay : Form
{
    private readonly Action<string> _activate;
    private readonly Func<bool> _allowed;
    private readonly List<(string Action, Rectangle Rect)> _regions = [];
    private bool _active;
    private string? _pressed;
    private Point _pressPoint;

    public DesktopActionOverlay(Action<string> activate, Func<bool> allowed)
    {
        _activate = activate; _allowed = allowed;
        FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; StartPosition = FormStartPosition.Manual;
        AutoScaleMode = AutoScaleMode.None; BackColor = Color.Black; Opacity = .01;
        Text = "GenomeWallpaper desktop controls";
    }
    protected override bool ShowWithoutActivation => true;
    protected override CreateParams CreateParams
    {
        get { var cp = base.CreateParams; cp.ExStyle |= 0x08000000 | 0x00000080; return cp; } // NOACTIVATE, TOOLWINDOW; not TOPMOST/TRANSPARENT
    }
    public void UpdateRegions(IReadOnlyList<DesktopControlRegion> controls, Rectangle canvas)
    {
        var rectangles = controls.Select(c => (c.Control, Rect: Rectangle.FromLTRB(
            canvas.Left + (int)Math.Round(c.X * canvas.Width), canvas.Top + (int)Math.Round(c.Y * canvas.Height),
            canvas.Left + (int)Math.Round((c.X + c.Width) * canvas.Width), canvas.Top + (int)Math.Round((c.Y + c.Height) * canvas.Height))))
            .Where(c => c.Rect.Width > 0 && c.Rect.Height > 0).ToArray();
        _regions.Clear();
        if (rectangles.Length == 0) { Hide(); return; }
        Rectangle bounds = rectangles.Select(c => c.Rect).Aggregate(Rectangle.Union);
        var region = new Region(); region.MakeEmpty();
        foreach (var item in rectangles)
        {
            Rectangle local = item.Rect; local.Offset(-bounds.X, -bounds.Y);
            _regions.Add((item.Control, local)); region.Union(local);
        }
        Region? previous = Region; Region = region; previous?.Dispose(); Bounds = bounds;
        SetActive(_active);
    }
    public void SetActive(bool active)
    {
        _active = active;
        if (active && _regions.Count > 0 && _allowed()) { if (!Visible) Show(); }
        else { _pressed = null; Capture = false; if (Visible) Hide(); }
    }
    private string? At(Point point) => _regions.FirstOrDefault(item => item.Rect.Contains(point)).Action;
    protected override void OnMouseDown(MouseEventArgs e)
    {
        base.OnMouseDown(e);
        if (e.Button != MouseButtons.Left || !_active || !_allowed()) return;
        _pressed = At(e.Location); _pressPoint = e.Location;
        if (_pressed is not null) Capture = true;
    }
    protected override void OnMouseUp(MouseEventArgs e)
    {
        base.OnMouseUp(e);
        string? pressed = _pressed; _pressed = null; Capture = false;
        if (e.Button == MouseButtons.Left && _active && _allowed() && pressed is not null && At(e.Location) == pressed &&
            Math.Abs(e.X - _pressPoint.X) <= SystemInformation.DragSize.Width && Math.Abs(e.Y - _pressPoint.Y) <= SystemInformation.DragSize.Height)
            _activate(pressed);
    }
    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x0021) { m.Result = 3; return; } // MA_NOACTIVATE
        base.WndProc(ref m);
    }
}
