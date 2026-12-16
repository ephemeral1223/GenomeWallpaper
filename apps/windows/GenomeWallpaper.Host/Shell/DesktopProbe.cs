using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Extensions.Logging;

namespace GenomeWallpaper.Host.Shell;

public enum DesktopLayout { Traditional, Raised }

/// <summary>已验证的Explorer容器；传统Parent=WorkerWindow，raised Parent=Progman。</summary>
public sealed record DesktopTarget(nint Parent, int ExplorerPid, DesktopLayout Layout, nint IconWindow, nint WorkerWindow);

/// <summary>
/// §7的单一路线。仅枚举Explorer窗口和请求一次有超时的shell消息；
/// Attach只修改当前进程创建的HWND。结构证明不能代替实机画面/输入验收。
/// </summary>
public sealed class DesktopProbe
{
    private readonly ILogger<DesktopProbe> _log;
    public string? LastErrorCode { get; private set; }
    private const int GwlStyle = -16, GwlExStyle = -20;
    private const uint WsChild = 0x40000000, WsPopup = 0x80000000;
    private const uint WsCaption = 0x00C00000, WsThickFrame = 0x00040000;
    private const uint WsSysMenu = 0x00080000, WsMinimizeBox = 0x00020000, WsMaximizeBox = 0x00010000;
    private const uint ExTopmost = 0x00000008, ExTransparent = 0x00000020, ExAppWindow = 0x00040000;
    private const uint ExLayered = 0x00080000, ExNoRedirectionBitmap = 0x00200000, ExNoActivate = 0x08000000;
    private const uint SwpNoActivate = 0x0010, SwpFrameChanged = 0x0020, SwpNoOwnerZOrder = 0x0200;
    private const uint GwHwndNext = 2, GwChild = 5, GaRoot = 2;
    private const int MaximumWindows = 8192;

    public DesktopProbe(ILoggerFactory lf) => _log = lf.CreateLogger<DesktopProbe>();

    public DesktopTarget? FindTarget()
    {
        LastErrorCode = null;
        nint progman = FindWindowW("Progman", null);
        if (progman == 0 || !TryExplorerPid(progman, out int explorerPid))
            return Unsupported("Progman is missing or not owned by the current Explorer shell");
        ClearError();
        nint sent = SendMessageTimeoutW(progman, 0x052C, 0xD, 1,
            0x0001 | 0x0002 | 0x0020, 1000, out nuint messageResult); // BLOCK|ABORTIFHUNG|ERRORONEXIT
        int messageError = Marshal.GetLastWin32Error();
        _log.LogInformation("shell 0x052C wParam=0xD lParam=1 timeout=1000ms returned={Return} result={Result} win32={Error}",
            sent, messageResult, messageError);
        if (sent == 0) return Unsupported("bounded shell request failed", messageError);

        var hosts = new List<(nint Host, nint DefView)>();
        int visited = 0;
        bool exhausted = false;
        ClearError();
        bool enumerated = EnumWindows((window, _) =>
        {
            if (++visited > MaximumWindows) { exhausted = true; return false; }
            var views = DirectChildren(window, "SHELLDLL_DefView");
            foreach (nint view in views) hosts.Add((window, view));
            return true;
        }, 0);
        if (!enumerated || exhausted || hosts.Count != 1)
            return Unsupported("expected one unambiguous direct DefView host", Marshal.GetLastWin32Error());
        var (iconHost, iconWindow) = hosts[0];
        if (!SamePid(iconHost, explorerPid) || !SamePid(iconWindow, explorerPid) ||
            ClassName(iconHost) is not ("Progman" or "WorkerW"))
            return Unsupported("DefView host does not belong to the verified Explorer shell");

        DesktopTarget? target = null;
        uint progmanExStyle;
        try { progmanExStyle = ReadStyle(progman, GwlExStyle); }
        catch (Win32Exception ex) { return Unsupported("cannot inspect Progman style", ex.NativeErrorCode); }
        if ((progmanExStyle & ExNoRedirectionBitmap) != 0 && iconHost == progman)
        {
            var workers = DirectChildren(progman, "WorkerW");
            if (workers.Count != 1 || !SamePid(workers[0], explorerPid) ||
                DirectChildren(workers[0], "SHELLDLL_DefView").Count != 0 || !ComesBefore(iconWindow, workers[0]))
                return Unsupported("raised desktop has no provable icon/worker sibling ordering");
            target = new DesktopTarget(progman, explorerPid, DesktopLayout.Raised, iconWindow, workers[0]);
        }
        else
        {
            nint worker = FindWindowExW(0, iconHost, "WorkerW", null);
            if (worker == 0 || !SamePid(worker, explorerPid) || GetParent(worker) != 0 ||
                DirectChildren(worker, "SHELLDLL_DefView").Count != 0 || !ComesBefore(iconHost, worker))
                return Unsupported("traditional successor WorkerW is absent or fails PID/DefView/order validation");
            target = new DesktopTarget(worker, explorerPid, DesktopLayout.Traditional, iconWindow, worker);
        }
        if (!IsTargetValid(target)) return Unsupported("shell hierarchy changed during probe");
        _log.LogInformation("shell target layout={Layout} explorerPid={Pid} parent={Parent} icon={Icon} worker={Worker} dpiContext={Dpi}",
            target.Layout, explorerPid, target.Parent, target.IconWindow, target.WorkerWindow,
            GetWindowDpiAwarenessContext(target.Parent));
        return target;
    }

    /// <summary>必须在renderer创建任何HWND之前调用；返回原线程context供finally恢复。</summary>
    public static nint EnterTargetDpi(DesktopTarget target)
    {
        nint context = GetWindowDpiAwarenessContext(target.Parent);
        if (context == 0) throw new Win32Exception(Marshal.GetLastWin32Error(), "Target DPI context unavailable");
        ClearError();
        nint old = SetThreadDpiAwarenessContext(context);
        if (old == 0) throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot enter target DPI context");
        return old;
    }

    public static void RestoreDpi(nint old)
    {
        if (old == 0) return;
        ClearError();
        if (SetThreadDpiAwarenessContext(old) == 0)
            throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot restore thread DPI context");
    }

    public bool DpiMatches(nint hwnd, DesktopTarget target)
    {
        nint own = GetWindowDpiAwarenessContext(hwnd), parent = GetWindowDpiAwarenessContext(target.Parent);
        bool matches = own != 0 && parent != 0 && AreDpiAwarenessContextsEqual(own, parent);
        _log.LogDebug("DPI validation matches={Matches} ownContext={Own} parentContext={Parent} ownDpi={OwnDpi} parentDpi={ParentDpi}",
            matches, own, parent, GetDpiForWindow(hwnd), GetDpiForWindow(target.Parent));
        // awareness相同不意味着跨屏的数值DPI必须相同；PM窗口在不同屏可以为96/144。
        return matches && GetDpiForWindow(hwnd) != 0 && GetDpiForWindow(target.Parent) != 0;
    }

    /// <param name="bounds">监督进程给出的屏幕虚拟物理像素坐标，含负坐标。</param>
    public bool Attach(nint hwnd, DesktopTarget target, Rectangle bounds)
    {
        LastErrorCode = null;
        try
        {
            if (!IsWindow(hwnd) || !SamePid(hwnd, Environment.ProcessId))
                return FailOwn(hwnd, "OWN_WINDOW_REQUIRED", "Attach can only modify this process's renderer");
            if (!IsTargetValid(target) || bounds.Width <= 0 || bounds.Height <= 0)
                return FailOwn(hwnd, "SHELL_LAYOUT_UNSUPPORTED", "Target hierarchy or physical bounds are invalid");
            if (!DpiMatches(hwnd, target))
                return FailOwn(hwnd, "DPI_CONTEXT_MISMATCH", "Renderer must be created in target DPI context before SetParent");
            uint style = ReadStyle(hwnd, GwlStyle);
            uint extended = ReadStyle(hwnd, GwlExStyle);
            style = (style | WsChild) & ~(WsPopup | WsCaption | WsThickFrame | WsSysMenu | WsMinimizeBox | WsMaximizeBox);
            extended = (extended | ExNoActivate | ExTransparent) & ~(ExTopmost | ExAppWindow);
            if (target.Layout == DesktopLayout.Raised) extended |= ExLayered;
            WriteStyle(hwnd, GwlStyle, style);
            WriteStyle(hwnd, GwlExStyle, extended);
            if (target.Layout == DesktopLayout.Raised && !SetLayeredWindowAttributes(hwnd, 0, 255, 0x00000002))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Opaque layered child configuration failed");

            ClearError();
            nint previousParent = SetParent(hwnd, target.Parent);
            int parentError = Marshal.GetLastWin32Error();
            _log.LogInformation("SetParent own={Own} parent={Parent} previous={Previous} win32={Error}", hwnd, target.Parent, previousParent, parentError);
            // NULL旧父窗口是合法成功返回；只有NULL且LastError非零才是失败。
            if (previousParent == 0 && parentError != 0) throw new Win32Exception(parentError, "SetParent failed");
            NativeRect clientBounds = MapPhysicalBoundsToParent(target.Parent, bounds);
            if (!GetClientRect(target.Parent, out NativeRect parentClient))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot read parent client bounds");
            if (clientBounds.Left < parentClient.Left - 1 || clientBounds.Top < parentClient.Top - 1 ||
                clientBounds.Right > parentClient.Right + 1 || clientBounds.Bottom > parentClient.Bottom + 1)
                return FailOwn(hwnd, "SHELL_BOUNDS_UNSUPPORTED", "Target container does not cover this physical screen");
            nint insertAfter = target.Layout == DesktopLayout.Raised ? target.IconWindow : 0; // HWND_TOP只对自有child排序。
            if (!SetWindowPos(hwnd, insertAfter, clientBounds.Left, clientBounds.Top,
                    clientBounds.Right - clientBounds.Left, clientBounds.Bottom - clientBounds.Top,
                    SwpNoActivate | SwpFrameChanged | SwpNoOwnerZOrder))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Renderer child placement failed");
            if (!IsAttached(hwnd, target) || !PhysicalBoundsMatch(hwnd, bounds))
                return FailOwn(hwnd, "ATTACH_VALIDATION_FAILED", "Parent/style/Z-order/DPI/physical bounds validation failed");
            _log.LogInformation("renderer attached layout={Layout} physicalBounds={Bounds}; visual/input validation remains required", target.Layout, bounds);
            return true;
        }
        catch (Win32Exception ex)
        { return FailOwn(hwnd, "DESKTOP_NATIVE_ERROR", ex.Message, ex.NativeErrorCode); }
        catch (Exception ex) when (ex is EntryPointNotFoundException or DllNotFoundException or OverflowException)
        { return FailOwn(hwnd, "SHELL_LAYOUT_UNSUPPORTED", ex.GetType().Name); }
    }

    public bool IsAttached(nint hwnd, DesktopTarget target)
    {
        try
        {
            if (!IsWindow(hwnd) || !SamePid(hwnd, Environment.ProcessId) || !IsTargetValid(target) || GetParent(hwnd) != target.Parent)
                return false;
            uint style = ReadStyle(hwnd, GwlStyle), extended = ReadStyle(hwnd, GwlExStyle);
            if ((style & WsChild) == 0 || (style & (WsPopup | WsCaption | WsThickFrame)) != 0 || (extended & ExTopmost) != 0 || !DpiMatches(hwnd, target))
                return false;
            return target.Layout != DesktopLayout.Raised ||
                ((extended & ExLayered) != 0 && ComesBefore(target.IconWindow, hwnd) && ComesBefore(hwnd, target.WorkerWindow));
        }
        catch (Win32Exception) { return false; }
    }

    public bool IsTargetValid(DesktopTarget target)
    {
        if (!IsWindow(target.Parent) || !IsWindow(target.IconWindow) || !IsWindow(target.WorkerWindow) ||
            !SamePid(target.Parent, target.ExplorerPid) || !SamePid(target.IconWindow, target.ExplorerPid) || !SamePid(target.WorkerWindow, target.ExplorerPid) ||
            ClassName(target.IconWindow) != "SHELLDLL_DefView" || ClassName(target.WorkerWindow) != "WorkerW" ||
            DirectChildren(target.WorkerWindow, "SHELLDLL_DefView").Count != 0)
            return false;
        nint progman = FindWindowW("Progman", null);
        if (progman == 0 || !SamePid(progman, target.ExplorerPid)) return false;
        if (target.Layout == DesktopLayout.Traditional)
        {
            nint host = GetParent(target.IconWindow);
            return target.Parent == target.WorkerWindow && GetParent(target.Parent) == 0 && host != 0 &&
                SamePid(host, target.ExplorerPid) && DirectChildren(host, "SHELLDLL_DefView").Count == 1 &&
                FindWindowExW(0, host, "WorkerW", null) == target.WorkerWindow && ComesBefore(host, target.WorkerWindow);
        }
        try
        {
            return target.Parent == progman && (ReadStyle(progman, GwlExStyle) & ExNoRedirectionBitmap) != 0 &&
                GetParent(target.IconWindow) == progman && GetParent(target.WorkerWindow) == progman &&
                DirectChildren(progman, "SHELLDLL_DefView").Count == 1 && DirectChildren(progman, "WorkerW").Count == 1 &&
                ComesBefore(target.IconWindow, target.WorkerWindow);
        }
        catch (Win32Exception) { return false; }
    }

    public static bool IsDesktopForeground(DesktopTarget target, nint foreground)
    {
        if (foreground == 0 || !SamePid(foreground, target.ExplorerPid)) return false;
        nint root = GetAncestor(target.IconWindow, GaRoot);
        return foreground == target.Parent || foreground == target.WorkerWindow || foreground == root ||
            foreground == target.IconWindow || IsChild(target.IconWindow, foreground);
    }

    private static NativeRect MapPhysicalBoundsToParent(nint parent, Rectangle bounds)
    {
        var points = new[] { new NativePoint(bounds.Left, bounds.Top), new NativePoint(bounds.Right, bounds.Bottom) };
        for (int i = 0; i < points.Length; i++)
            if (!PhysicalToLogicalPointForPerMonitorDPI(parent, ref points[i]))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Physical screen to target-DPI mapping failed");
        ClearError();
        int mapped = MapWindowPoints(0, parent, points, 2);
        if (mapped == 0 && Marshal.GetLastWin32Error() != 0)
            throw new Win32Exception(Marshal.GetLastWin32Error(), "Parent client coordinate mapping failed");
        return new NativeRect { Left = points[0].X, Top = points[0].Y, Right = points[1].X, Bottom = points[1].Y };
    }

    private static bool PhysicalBoundsMatch(nint hwnd, Rectangle expected)
    {
        if (!GetWindowRect(hwnd, out var rect)) return false;
        var topLeft = new NativePoint(rect.Left, rect.Top);
        var bottomRight = new NativePoint(rect.Right, rect.Bottom);
        if (!LogicalToPhysicalPointForPerMonitorDPI(hwnd, ref topLeft) || !LogicalToPhysicalPointForPerMonitorDPI(hwnd, ref bottomRight)) return false;
        return Math.Abs((long)topLeft.X - expected.Left) <= 1 && Math.Abs((long)topLeft.Y - expected.Top) <= 1 &&
            Math.Abs((long)bottomRight.X - expected.Right) <= 1 && Math.Abs((long)bottomRight.Y - expected.Bottom) <= 1;
    }

    private static List<nint> DirectChildren(nint parent, string className)
    {
        var children = new List<nint>();
        nint previous = 0;
        for (int i = 0; i < MaximumWindows; i++)
        {
            nint child = FindWindowExW(parent, previous, className, null);
            if (child == 0) break;
            children.Add(child);
            previous = child;
        }
        return children;
    }

    private static bool ComesBefore(nint above, nint below)
    {
        if (above == 0 || below == 0 || above == below || GetParent(above) != GetParent(below)) return false;
        nint current = above;
        for (int i = 0; i < MaximumWindows && current != 0; i++, current = GetWindow(current, GwHwndNext))
            if (current == below) return true;
        return false;
    }

    private static bool SamePid(nint hwnd, int pid) => GetWindowThreadProcessId(hwnd, out uint actual) != 0 && actual == (uint)pid;

    private static bool TryExplorerPid(nint progman, out int pid)
    {
        pid = 0;
        if (GetWindowThreadProcessId(progman, out uint owner) == 0 || owner > int.MaxValue) return false;
        nint shell = GetShellWindow();
        if (shell == 0 || !SamePid(shell, (int)owner)) return false;
        try
        {
            using var process = Process.GetProcessById((int)owner);
            if (!string.Equals(process.ProcessName, "explorer", StringComparison.OrdinalIgnoreCase)) return false;
            pid = (int)owner;
            return true;
        }
        catch (Exception ex) when (ex is ArgumentException or Win32Exception or InvalidOperationException) { return false; }
    }

    private static string ClassName(nint hwnd)
    {
        var name = new StringBuilder(256);
        return GetClassNameW(hwnd, name, name.Capacity) > 0 ? name.ToString() : "";
    }

    private static uint ReadStyle(nint hwnd, int index)
    {
        ClearError();
        nint value = Environment.Is64BitProcess ? GetWindowLongPtrW(hwnd, index) : GetWindowLongW(hwnd, index);
        int error = Marshal.GetLastWin32Error();
        if (value == 0 && error != 0) throw new Win32Exception(error, "GetWindowLongPtr failed");
        return unchecked((uint)(long)value);
    }

    private static void WriteStyle(nint hwnd, int index, uint value)
    {
        ClearError();
        nint old = Environment.Is64BitProcess ? SetWindowLongPtrW(hwnd, index, (nint)(long)value) : SetWindowLongW(hwnd, index, unchecked((int)value));
        int error = Marshal.GetLastWin32Error();
        if (old == 0 && error != 0) throw new Win32Exception(error, "SetWindowLongPtr failed");
    }

    private DesktopTarget? Unsupported(string reason, int error = 0)
    {
        LastErrorCode = "SHELL_LAYOUT_UNSUPPORTED";
        _log.LogWarning("{Code}: {Reason}; win32={Error}", LastErrorCode, reason, error);
        return null;
    }

    private bool FailOwn(nint hwnd, string code, string reason, int error = 0)
    {
        LastErrorCode = code;
        if (IsWindow(hwnd) && SamePid(hwnd, Environment.ProcessId)) ShowWindow(hwnd, 0); // 只隐藏自有renderer。
        _log.LogWarning("{Code}: {Reason}; win32={Error}", code, reason, error);
        return false;
    }

    private static void ClearError() => SetLastErrorNative(0);
    [StructLayout(LayoutKind.Sequential)] private struct NativeRect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] private struct NativePoint
    {
        public int X, Y;
        public NativePoint(int x, int y) { X = x; Y = y; }
    }
    private delegate bool EnumWindowsProc(nint hwnd, nint lParam);
    [DllImport("kernel32.dll", EntryPoint = "SetLastError", SetLastError = true)] private static extern void SetLastErrorNative(uint error);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern nint FindWindowW(string className, string? windowName);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern nint FindWindowExW(nint parent, nint after, string className, string? name);
    [DllImport("user32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool EnumWindows(EnumWindowsProc callback, nint parameter);
    [DllImport("user32.dll", SetLastError = true)] private static extern uint GetWindowThreadProcessId(nint hwnd, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern nint SendMessageTimeoutW(nint hwnd, uint message, nuint wParam, nint lParam, uint flags, uint timeout, out nuint result);
    [DllImport("user32.dll", SetLastError = true)] private static extern nint GetParent(nint hwnd);
    [DllImport("user32.dll", SetLastError = true)] private static extern nint SetParent(nint hwnd, nint parent);
    [DllImport("user32.dll", SetLastError = true)] private static extern nint GetWindow(nint hwnd, uint command);
    [DllImport("user32.dll", SetLastError = true)] private static extern nint GetAncestor(nint hwnd, uint flags);
    [DllImport("user32.dll", SetLastError = true)] private static extern nint GetShellWindow();
    [DllImport("user32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool IsWindow(nint hwnd);
    [DllImport("user32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool IsChild(nint parent, nint child);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern int GetClassNameW(nint hwnd, StringBuilder name, int maxCount);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW", SetLastError = true)] private static extern nint GetWindowLongPtrW(nint hwnd, int index);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW", SetLastError = true)] private static extern int GetWindowLongW(nint hwnd, int index);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW", SetLastError = true)] private static extern nint SetWindowLongPtrW(nint hwnd, int index, nint value);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongW", SetLastError = true)] private static extern int SetWindowLongW(nint hwnd, int index, int value);
    [DllImport("user32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool SetWindowPos(nint hwnd, nint insertAfter, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool SetLayeredWindowAttributes(nint hwnd, uint colorKey, byte alpha, uint flags);
    [DllImport("user32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool GetClientRect(nint hwnd, out NativeRect bounds);
    [DllImport("user32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool GetWindowRect(nint hwnd, out NativeRect bounds);
    [DllImport("user32.dll", SetLastError = true)] private static extern int MapWindowPoints(nint from, nint to, [In, Out] NativePoint[] points, uint count);
    [DllImport("user32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool PhysicalToLogicalPointForPerMonitorDPI(nint hwnd, ref NativePoint point);
    [DllImport("user32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool LogicalToPhysicalPointForPerMonitorDPI(nint hwnd, ref NativePoint point);
    [DllImport("user32.dll", SetLastError = true)] private static extern nint GetWindowDpiAwarenessContext(nint hwnd);
    [DllImport("user32.dll", SetLastError = true)] private static extern nint SetThreadDpiAwarenessContext(nint context);
    [DllImport("user32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool AreDpiAwarenessContextsEqual(nint first, nint second);
    [DllImport("user32.dll", SetLastError = true)] private static extern uint GetDpiForWindow(nint hwnd);
    [DllImport("user32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool ShowWindow(nint hwnd, int command);
}
