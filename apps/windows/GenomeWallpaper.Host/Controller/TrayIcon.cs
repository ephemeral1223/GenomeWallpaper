namespace GenomeWallpaper.Host.Controller;

public sealed class TrayIcon : IDisposable
{
    private readonly NotifyIcon _icon;
    public TrayIcon(ControlWindow owner)
    {
        var menu = new ContextMenuStrip();
        menu.Items.Add("打开仪表盘", null, (_, _) => owner.ShowDashboard());
        menu.Items.Add("切换中英文", null, (_, _) => owner.ToggleLocale());
        menu.Items.Add("打开控制窗口", null, (_, _) => owner.ShowWindow());
        menu.Items.Add("启动/停止桌面", null, async (_, _) => await owner.ToggleDesktopAsync());
        menu.Items.Add("手动暂停/继续", null, async (_, _) => await owner.TogglePauseAsync());
        menu.Items.Add("打开脱敏报告", null, (_, _) => owner.OpenReport());
        menu.Items.Add("退出", null, async (_, _) => await owner.ShutdownAsync());
        _icon = new NotifyIcon { Text = "GenomeWallpaper — 控制窗口", Icon = System.Drawing.SystemIcons.Application, ContextMenuStrip = menu, Visible = true };
        _icon.DoubleClick += (_, _) => owner.ShowWindow();
    }
    public void Dispose() { _icon.Visible = false; _icon.ContextMenuStrip?.Dispose(); _icon.Dispose(); }
}
