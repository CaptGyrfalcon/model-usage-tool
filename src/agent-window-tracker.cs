using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// Tracks a visible Cursor top-level window from outside the process.
// Hooks are out-of-context (no WINEVENT_INCONTEXT), so nothing is injected
// into Cursor. The sticker is an owned window of that Cursor window: Windows
// keeps it directly above its owner and hides it when the owner is minimized.
// Titles are matched locally and never written to stdout.
public static class AgentWindowTracker {
    private delegate void WinEventProc(IntPtr hook, uint kind, IntPtr hwnd, int objectId, int childId, uint thread, uint time);
    private delegate bool EnumProc(IntPtr hwnd, IntPtr param);
    [StructLayout(LayoutKind.Sequential)] private struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] private struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] private struct WindowPlacement {
        public int Length; public int Flags; public int ShowCmd;
        public Point MinPosition; public Point MaxPosition; public Rect NormalPosition;
    }
    [StructLayout(LayoutKind.Sequential)] private struct Message {
        public IntPtr Hwnd; public uint Id; public UIntPtr WParam; public IntPtr LParam;
        public uint Time; public Point Position; public uint Private;
    }

    [DllImport("user32.dll")] private static extern IntPtr SetWinEventHook(uint first, uint last, IntPtr module, WinEventProc callback, uint process, uint thread, uint flags);
    [DllImport("user32.dll")] private static extern bool UnhookWinEvent(IntPtr hook);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc callback, IntPtr param);
    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint process);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int size);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] private static extern IntPtr SetWindowLongPtr(IntPtr hwnd, int index, IntPtr value);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hwnd, IntPtr insertAfter, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hwnd, int command);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool GetWindowPlacement(IntPtr hwnd, ref WindowPlacement placement);
    [DllImport("user32.dll")] private static extern bool SetWindowPlacement(IntPtr hwnd, ref WindowPlacement placement);
    [DllImport("user32.dll")] private static extern bool PeekMessage(out Message message, IntPtr hwnd, uint min, uint max, uint remove);
    [DllImport("user32.dll")] private static extern bool TranslateMessage(ref Message message);
    [DllImport("user32.dll")] private static extern IntPtr DispatchMessage(ref Message message);
    [DllImport("user32.dll")] private static extern uint MsgWaitForMultipleObjectsEx(uint count, IntPtr handles, uint timeout, uint wakeMask, uint flags);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out Rect rect, int size);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);

    private const int GwlpHwndParent = -8;
    private const uint SwpNoMove = 0x0002;
    private const uint SwpNoSize = 0x0001;
    private const uint SwpNoActivate = 0x0010;
    private const uint SwpNoZOrder = 0x0004;
    private const uint SwpFrameChanged = 0x0020;
    private const uint SwpShowWindow = 0x0040;
    private const int SwHide = 0;
    private const int SwShowNoActivate = 4;

    private static readonly IntPtr[] Hooks = new IntPtr[6];
    private static readonly HashSet<uint> CursorPids = new HashSet<uint>();
    private static WinEventProc callback;
    private static bool changed;
    private static long nextEmit;
    private static IntPtr ownedHwnd;
    private static IntPtr target;
    private static int dipWidth = 332;
    private static int dipHeight = 48;
    private static int dipMargin = 14;
    private static readonly object Gate = new object();
    private static readonly Stopwatch Clock = Stopwatch.StartNew();

    public static bool IsCursorContentTitle(string title) {
        var text = (title ?? "").Trim();
        return text.Length > 0 && !string.Equals(text, "额度贴片", StringComparison.Ordinal);
    }

    private static int Main(string[] args) {
        Console.OutputEncoding = Encoding.UTF8;
        if (args.Length == 2 && args[0] == "--match") {
            Console.WriteLine(IsCursorContentTitle(args[1]) ? "yes" : "no");
            return 0;
        }
        bool once = args.Length == 1 && args[0] == "--once";
        callback = OnEvent;
        try { InstallHooks(); }
        catch {
            Console.WriteLine("{\"type\":\"error\",\"message\":\"无法跟踪窗口\"}");
            return 1;
        }
        RefreshCursorPids();
        Console.WriteLine(Snapshot());
        if (once) { RemoveHooks(); return 0; }
        bool closed = false;
        var stdin = new Thread(() => {
            string line;
            while ((line = Console.In.ReadLine()) != null) {
                if (line.StartsWith("size ", StringComparison.Ordinal)) {
                    var parts = line.Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
                    int width, height, margin;
                    if (parts.Length == 4 && int.TryParse(parts[1], out width) && int.TryParse(parts[2], out height) && int.TryParse(parts[3], out margin)
                        && width > 0 && height > 0 && margin >= 0) {
                        lock (Gate) { dipWidth = width; dipHeight = height; dipMargin = margin; changed = true; nextEmit = 0; }
                    }
                    continue;
                }
                if (!line.StartsWith("attach ", StringComparison.Ordinal)) continue;
                long value;
                if (!long.TryParse(line.Substring(7).Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out value)) continue;
                lock (Gate) {
                    ownedHwnd = new IntPtr(value);
                    changed = true;
                    nextEmit = 0;
                }
            }
            closed = true;
        });
        stdin.IsBackground = true;
        stdin.Start();
        while (!closed) {
            Wait();
            if (closed) break;
            Follow(true);
        }
        RemoveHooks();
        return 0;
    }

    private static void InstallHooks() {
        uint[] first = { 0x0003, 0x000A, 0x0016, 0x8002, 0x800B, 0x8017 };
        uint[] last = { 0x0003, 0x000B, 0x0017, 0x8003, 0x800B, 0x8018 };
        for (int i = 0; i < first.Length; i++) {
            var hook = SetWinEventHook(first[i], last[i], IntPtr.Zero, callback, 0, 0, 2);
            if (hook == IntPtr.Zero) throw new InvalidOperationException();
            Hooks[i] = hook;
        }
    }

    private static void RemoveHooks() {
        foreach (var hook in Hooks) if (hook != IntPtr.Zero) UnhookWinEvent(hook);
        GC.KeepAlive(callback);
    }

    private static void OnEvent(IntPtr hook, uint kind, IntPtr hwnd, int objectId, int childId, uint thread, uint time) {
        if (objectId != 0 || childId != 0) return;
        bool urgent = kind == 0x0003 || kind == 0x000A || kind == 0x8002 || kind == 0x8003 || kind == 0x0016 || kind == 0x0017 || kind == 0x8017 || kind == 0x8018;
        bool location = kind == 0x800B || kind == 0x000A || kind == 0x000B;
        IntPtr current;
        lock (Gate) { current = target; }
        if (location && current != IntPtr.Zero && (hwnd == current || GetAncestor(hwnd, 2) == current)) {
            Emit(current);
            return;
        }
        if (!urgent && location && !BelongsToCursor(hwnd)) return;
        if (!urgent && !location) return;
        lock (Gate) { changed = true; nextEmit = 0; }
    }

    private static void Wait() {
        long fallbackAt = Clock.ElapsedMilliseconds + 50;
        while (true) {
            Message message;
            for (int i = 0; i < 64 && PeekMessage(out message, IntPtr.Zero, 0, 0, 1); i++) {
                TranslateMessage(ref message);
                DispatchMessage(ref message);
            }
            long now = Clock.ElapsedMilliseconds;
            bool ready;
            lock (Gate) { ready = changed && now >= nextEmit; }
            if (ready) {
                lock (Gate) { changed = false; nextEmit = now + 8; }
                return;
            }
            if (now >= fallbackAt) {
                lock (Gate) { changed = false; }
                return;
            }
            long emitAt;
            bool pending;
            lock (Gate) { pending = changed; emitAt = nextEmit; }
            long deadline = pending ? Math.Min(fallbackAt, Math.Max(now + 1, emitAt)) : fallbackAt;
            MsgWaitForMultipleObjectsEx(0, IntPtr.Zero, (uint)Math.Max(1, deadline - now), 0x04FF, 4);
        }
    }

    private static void RefreshCursorPids() {
        CursorPids.Clear();
        foreach (var process in Process.GetProcessesByName("Cursor")) {
            try { CursorPids.Add((uint)process.Id); }
            finally { process.Dispose(); }
        }
    }

    private static bool BelongsToCursor(IntPtr hwnd) {
        if (hwnd == IntPtr.Zero) return false;
        var root = GetAncestor(hwnd, 2);
        if (root != IntPtr.Zero) hwnd = root;
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        return CursorPids.Contains(pid);
    }

    private static bool IsLargeCursorWindow(IntPtr hwnd) {
        if (!BelongsToCursor(hwnd) || GetAncestor(hwnd, 2) != hwnd) return false;
        if (!IsWindowVisible(hwnd) && !IsIconic(hwnd)) return false;
        var title = new StringBuilder(8);
        if (GetWindowText(hwnd, title, title.Capacity) <= 0 || !IsCursorContentTitle(title.ToString())) return false;
        if (IsIconic(hwnd)) return true;
        Rect rect;
        if (!GetWindowRect(hwnd, out rect)) return false;
        return rect.Right - rect.Left >= 240 && rect.Bottom - rect.Top >= 180;
    }

    private static IntPtr FindCursorWindow() {
        IntPtr topmost = IntPtr.Zero;
        IntPtr iconic = IntPtr.Zero;
        IntPtr foregroundWindow = IntPtr.Zero;
        var foreground = GetForegroundWindow();
        var foregroundRoot = GetAncestor(foreground, 2);
        if (foregroundRoot == IntPtr.Zero) foregroundRoot = foreground;
        EnumWindows((hwnd, param) => {
            if (!IsLargeCursorWindow(hwnd)) return true;
            if (hwnd == foreground || hwnd == foregroundRoot) foregroundWindow = hwnd;
            else if (IsIconic(hwnd)) { if (iconic == IntPtr.Zero) iconic = hwnd; }
            else if (topmost == IntPtr.Zero) topmost = hwnd;
            return true;
        }, IntPtr.Zero);
        if (foregroundWindow != IntPtr.Zero) return foregroundWindow;
        return topmost != IntPtr.Zero ? topmost : iconic;
    }

    private static int ReadCloaked(IntPtr hwnd) {
        int cloaked;
        if (DwmGetWindowAttribute(hwnd, 14, out cloaked, sizeof(int)) != 0) return 0;
        return cloaked;
    }

    private static bool TryFrame(IntPtr hwnd, out Rect rect) {
        rect = new Rect();
        if (hwnd == IntPtr.Zero || !IsWindow(hwnd)) return false;
        if (DwmGetWindowAttribute(hwnd, 9, out rect, Marshal.SizeOf(typeof(Rect))) == 0) return true;
        return GetWindowRect(hwnd, out rect);
    }

    private static void Emit(IntPtr hwnd) {
        if (hwnd == IntPtr.Zero || !IsWindow(hwnd)) {
            Console.WriteLine("{\"type\":\"target\",\"found\":false}");
            return;
        }
        Rect rect;
        if (!TryFrame(hwnd, out rect)) {
            Console.WriteLine("{\"type\":\"target\",\"found\":false}");
            return;
        }
        int width = rect.Right - rect.Left;
        int height = rect.Bottom - rect.Top;
        if (width <= 0 || height <= 0) {
            Console.WriteLine("{\"type\":\"target\",\"found\":false}");
            return;
        }
        var foreground = GetForegroundWindow();
        var foregroundRoot = GetAncestor(foreground, 2);
        bool isForeground = hwnd == foreground || hwnd == foregroundRoot;
        Console.WriteLine("{\"type\":\"target\",\"found\":true"
            + ",\"hwnd\":\"" + hwnd.ToInt64().ToString(CultureInfo.InvariantCulture) + "\""
            + ",\"visible\":" + (IsWindowVisible(hwnd) ? "true" : "false")
            + ",\"foreground\":" + (isForeground ? "true" : "false")
            + ",\"iconic\":" + (IsIconic(hwnd) ? "true" : "false")
            + ",\"cloaked\":" + (ReadCloaked(hwnd) != 0 ? "true" : "false")
            + ",\"x\":" + rect.Left + ",\"y\":" + rect.Top
            + ",\"width\":" + width + ",\"height\":" + height + "}");
    }

    private static void Follow(bool rescan) {
        IntPtr owner;
        lock (Gate) { owner = target; }
        if (rescan || owner == IntPtr.Zero || !IsWindow(owner) || IsIconic(owner) || !IsWindowVisible(owner)) {
            RefreshCursorPids();
            owner = FindCursorWindow();
            lock (Gate) { target = owner; }
        }
        ApplyOwner(owner);
        Emit(owner);
    }

    private static void ApplyOwner(IntPtr owner) {
        IntPtr owned;
        lock (Gate) { owned = ownedHwnd; }
        if (owned == IntPtr.Zero || !IsWindow(owned)) return;
        if (owner != IntPtr.Zero && !IsWindow(owner)) owner = IntPtr.Zero;
        SetWindowLongPtr(owned, GwlpHwndParent, owner);
        SetWindowPos(owned, IntPtr.Zero, 0, 0, 0, 0, SwpNoMove | SwpNoSize | SwpNoActivate | SwpNoZOrder | SwpFrameChanged);
    }

    private static string Snapshot() {
        RefreshCursorPids();
        IntPtr topmost = IntPtr.Zero;
        IntPtr foregroundWindow = IntPtr.Zero;
        var foreground = GetForegroundWindow();
        var foregroundRoot = GetAncestor(foreground, 2);
        if (foregroundRoot == IntPtr.Zero) foregroundRoot = foreground;
        EnumWindows((hwnd, param) => {
            if (!IsLargeCursorWindow(hwnd)) return true;
            if (topmost == IntPtr.Zero) topmost = hwnd;
            if (hwnd == foreground || hwnd == foregroundRoot) foregroundWindow = hwnd;
            return true;
        }, IntPtr.Zero);
        var chosen = foregroundWindow != IntPtr.Zero ? foregroundWindow : topmost;
        if (chosen == IntPtr.Zero) {
            ApplyOwner(IntPtr.Zero);
            return "{\"type\":\"target\",\"found\":false}";
        }
        ApplyOwner(chosen);
        Rect rect;
        if (DwmGetWindowAttribute(chosen, 9, out rect, Marshal.SizeOf(typeof(Rect))) != 0 && !GetWindowRect(chosen, out rect)) {
            return "{\"type\":\"target\",\"found\":false}";
        }
        int cloaked;
        DwmGetWindowAttribute(chosen, 14, out cloaked, sizeof(int));
        int width = rect.Right - rect.Left;
        int height = rect.Bottom - rect.Top;
        if (width <= 0 || height <= 0) return "{\"type\":\"target\",\"found\":false}";
        bool isForeground = chosen == foreground || chosen == foregroundRoot;
        return "{\"type\":\"target\",\"found\":true"
            + ",\"hwnd\":\"" + chosen.ToInt64().ToString(CultureInfo.InvariantCulture) + "\""
            + ",\"visible\":" + (IsWindowVisible(chosen) ? "true" : "false")
            + ",\"foreground\":" + (isForeground ? "true" : "false")
            + ",\"iconic\":" + (IsIconic(chosen) ? "true" : "false")
            + ",\"cloaked\":" + (cloaked != 0 ? "true" : "false")
            + ",\"x\":" + rect.Left + ",\"y\":" + rect.Top
            + ",\"width\":" + width + ",\"height\":" + height + "}";
    }
}
