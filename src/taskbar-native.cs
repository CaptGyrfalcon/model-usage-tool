using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;
using Microsoft.Win32;

internal static class NativeTaskbar {
    [StructLayout(LayoutKind.Sequential)] internal struct Rect {
        public int Left, Top, Right, Bottom;
        public Rectangle Bounds { get { return Rectangle.FromLTRB(Left, Top, Right, Bottom); } }
    }
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] internal static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] internal static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
    [DllImport("user32.dll")] internal static extern IntPtr GetWindow(IntPtr hwnd, uint command);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] internal static extern int GetClassName(IntPtr hwnd, StringBuilder name, int size);
    [DllImport("user32.dll")] internal static extern IntPtr GetParent(IntPtr hwnd);
    [DllImport("user32.dll")] internal static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")] internal static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] internal static extern bool ShowWindow(IntPtr hwnd, int command);
    [DllImport("user32.dll")] internal static extern bool ValidateRect(IntPtr hwnd,IntPtr rect);
    [DllImport("user32.dll")] internal static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] internal static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] internal static extern bool GetClientRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] internal static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] internal static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] internal static extern IntPtr GetWindowDpiAwarenessContext(IntPtr hwnd);
    [DllImport("user32.dll")] internal static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] internal static extern int GetWindowLong(IntPtr hwnd, int index);
    [DllImport("kernel32.dll")] internal static extern uint GetCurrentProcessId();
    [StructLayout(LayoutKind.Sequential)] internal struct Point { public int X,Y; public Point(int x,int y) { X=x; Y=y; } }
    [StructLayout(LayoutKind.Sequential)] internal struct Size { public int Width,Height; public Size(int w,int h) { Width=w; Height=h; } }
    [StructLayout(LayoutKind.Sequential, Pack=1)] internal struct Blend { public byte Op,Flags,Alpha,Format; }
    [DllImport("user32.dll",SetLastError=true)] internal static extern bool UpdateLayeredWindow(IntPtr hwnd,IntPtr target,IntPtr position,ref Size size,IntPtr source,ref Point origin,uint key,ref Blend blend,uint flags);
    [DllImport("gdi32.dll")] internal static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] internal static extern IntPtr SelectObject(IntPtr dc,IntPtr obj);
    [DllImport("gdi32.dll")] internal static extern bool DeleteObject(IntPtr obj);
    [DllImport("gdi32.dll")] internal static extern bool DeleteDC(IntPtr dc);
    internal static void Send(object value) {
        lock (typeof(NativeTaskbar)) { Console.WriteLine(new JavaScriptSerializer().Serialize(value)); Console.Out.Flush(); }
    }
}

public sealed class QuotaMeter { public string label; public double? value; public double? remainingCents; public double? pace; public bool amountEstimated; public bool paceEstimated; }
public sealed class QuotaRow { public string label; public QuotaMeter[] meters; }
public sealed class QuotaRing {
    public string id;
    public string label;
    public string periodLabel;
    public double? value;
    public double? pace;
    public bool hasShort;
    public double? shortValue;
    public double? shortPace;
    public bool paceEstimated;
    public bool? shortPaceEstimated;
    public double? lastChangedAt;
    public QuotaMeter[] details;
}
public sealed class QuotaData { public bool stale; public double? sampledAt; public QuotaRow[] rows; public QuotaRing[] rings; public bool? secondary; }

internal static class MeterLayout {
    internal const int VisibleCount = 3;
    internal const float SidePad = 4f;
    internal const float RightPad = 8f;
    internal const float SlotWidth = 72f;
    internal const int Width = 228;
    internal const int Height = 44;
    internal const float MinShortVisibleDeg = 22f;
    internal const double ShortArcShare = 0.30;
    internal const float RingDiameter = 28f;
    internal const float RingStroke = 2.6f;
    internal const float RingTop = 2.2f;
    internal const float LabelTop = 31.2f;
    internal static float LayoutScale(int width, int height) {
        return Math.Max(0.5f, Math.Min(width / (float)Width, height / (float)Height));
    }
    internal static RectangleF ViewportBounds(int width, int height, float s) {
        return new RectangleF(SidePad * s, 0f, VisibleCount * SlotWidth * s, height);
    }
    internal static RectangleF SlotRingBounds(float slotX, float s) {
        float d = RingDiameter * s;
        return new RectangleF(slotX + (SlotWidth * s - d) / 2f, RingTop * s, d, d);
    }
    internal static RectangleF SlotLabelBounds(float slotX, int height, float s) {
        float top = LabelTop * s;
        return new RectangleF(slotX + 2f * s, top, Math.Max(10f, (SlotWidth - 4f) * s), Math.Max(6f, height - top - 0.5f * s));
    }
    internal static void ComputeDualSweeps(double primaryPercent, double shortPercent, out float primarySweep, out float shortSweep, out float primaryOnlySweep) {
        double v = Math.Max(0, Math.Min(100, primaryPercent));
        double sh = Math.Max(0, Math.Min(100, shortPercent));
        if (v <= 0) {
            primarySweep = 0f; shortSweep = 0f; primaryOnlySweep = 0f;
            return;
        }
        primarySweep = Math.Max(10f, (float)(v / 100.0 * 360.0));
        if (sh <= 0) {
            shortSweep = 0f;
            primaryOnlySweep = primarySweep;
            return;
        }
        float rawShort = (float)(Math.Min(v, sh * ShortArcShare) / 100.0 * 360.0);
        shortSweep = Math.Min(primarySweep, Math.Max(MinShortVisibleDeg, rawShort));
        primaryOnlySweep = Math.Max(0f, primarySweep - shortSweep);
    }
}

// This is a WS_CHILD control created directly inside Shell_TrayWnd, never a
// top-level/always-on-top window. Explorer's visibility and z-order govern it.
internal sealed class MeterControl : Control {
    private readonly IntPtr shell;
    private readonly ToolTip tip = new ToolTip();
    private readonly System.Windows.Forms.Timer hoverTimer = new System.Windows.Forms.Timer();
    private readonly System.Windows.Forms.Timer animTimer = new System.Windows.Forms.Timer();
    private QuotaData data;
    private bool light, hover;
    private bool dirty = true;
    internal int PresentedFrames { get; private set; }
    internal int PresentFailures { get; private set; }
    internal void MarkDirty() { dirty = true; }
    internal int ActiveIndex { get { return activeIndex; } }
    internal string SelectedId { get { return selectedId; } }
    internal double ScrollPos { get { return scrollPos; } }
    internal double TargetScrollPos { get { return targetScrollPos; } }
    internal bool IsAnimating { get { return animTimer.Enabled; } }
    private float scale;
    private int activeIndex;
    private string selectedId;
    private bool userPinned;
    private int wheelAccumulator;
    private double scrollPos;
    private double targetScrollPos;
    private DateTime lastAnimTickUtc;
    internal MeterControl(IntPtr parent, float dpiScale) {
        shell = parent; scale = dpiScale;
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint, true);
        SetStyle(ControlStyles.OptimizedDoubleBuffer, false);
        SetStyle(ControlStyles.StandardClick | ControlStyles.StandardDoubleClick, true);
        Text = "AI 用量 · 任务栏";
        AccessibleName = "AI 订阅剩余额度，滚轮左右切换，双击打开详情，右键打开菜单";
        AccessibleRole = AccessibleRole.PushButton;
        Cursor = Cursors.Hand;
        TabStop = false;
        tip.ShowAlways = true;
        tip.InitialDelay = 500;
        hoverTimer.Interval = 100;
        hoverTimer.Tick += (s,e) => {
            NativeTaskbar.Point cursor;
            if (IsHandleCreated && NativeTaskbar.GetCursorPos(out cursor)) UpdateHover(cursor);
        };
        hoverTimer.Start();
        animTimer.Interval = 16;
        animTimer.Tick += (s,e) => {
            var now = DateTime.UtcNow;
            double dt = Math.Max(0.001, Math.Min(0.05, (now - lastAnimTickUtc).TotalSeconds));
            lastAnimTickUtc = now;
            StepAnimation(dt);
        };
        RefreshTheme();
    }
    protected override CreateParams CreateParams {
        get {
            var cp = base.CreateParams;
            cp.Parent = shell;
            cp.ClassStyle |= 0x0008; // CS_DBLCLKS
            cp.Style = unchecked((int)0x46000000); // CHILD | CLIPSIBLINGS | CLIPCHILDREN; initially hidden
            cp.ExStyle = 0x08080080; // NOACTIVATE | LAYERED | TOOLWINDOW; no TOPMOST
            return cp;
        }
    }
    internal void RefreshTheme() {
        bool next = false;
        using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")) {
            next = Convert.ToInt32(key == null ? 0 : key.GetValue("SystemUsesLightTheme", 0)) != 0;
        }
        if (next != light || Font.Size != 9) {
            light = next;
            var old = Font;
            Font = new Font("Segoe UI", 9, FontStyle.Regular, GraphicsUnit.Point);
            if (old != Control.DefaultFont) old.Dispose();
        }
        Color background = SystemInformation.HighContrast ? SystemColors.Control : (light ? Color.FromArgb(243,243,243) : Color.FromArgb(36,36,36));
        if (BackColor != background) { BackColor = background; dirty = true; Invalidate(); }
    }
    private QuotaRing[] CurrentRings() {
        if (data != null && data.rings != null) return data.rings;
        if (data == null || data.rows == null || data.rows.Length == 0) return null;
        var list = new List<QuotaRing>();
        foreach (var row in data.rows) {
            if (row == null || row.meters == null || row.meters.Length == 0) continue;
            var primary = row.meters[0];
            list.Add(new QuotaRing { id = row.label, label = row.label, value = primary.value, pace = primary.pace, paceEstimated = primary.paceEstimated });
        }
        return list.Count > 0 ? list.ToArray() : null;
    }
    private static int NormalizeIndex(int index, int count) {
        if (count <= 0) return 0;
        int m = index % count;
        return m < 0 ? m + count : m;
    }
    private static double NormalizeScroll(double value, int count) {
        if (count <= 0) return 0;
        double m = value % count;
        return m < 0 ? m + count : m;
    }
    internal void SetData(QuotaData next) {
        data = next;
        var rings = CurrentRings();
        if (rings == null || rings.Length == 0) {
            activeIndex = 0; selectedId = null; userPinned = false;
            scrollPos = 0; targetScrollPos = 0; animTimer.Stop();
        } else if (rings.Length <= MeterLayout.VisibleCount) {
            activeIndex = 0; selectedId = rings[0].id; userPinned = false;
            scrollPos = 0; targetScrollPos = 0; animTimer.Stop();
        } else {
            int found = -1;
            if (userPinned && !string.IsNullOrEmpty(selectedId)) {
                for (int i = 0; i < rings.Length; i++) {
                    if (string.Equals(rings[i].id, selectedId, StringComparison.Ordinal)) { found = i; break; }
                }
            }
            if (found >= 0) {
                activeIndex = found;
                if (!animTimer.Enabled) { scrollPos = found; targetScrollPos = found; }
            } else {
                activeIndex = 0;
                selectedId = rings[0].id;
                userPinned = false;
                scrollPos = 0; targetScrollPos = 0; animTimer.Stop();
            }
        }
        UpdateTooltip(rings);
        dirty = true; Invalidate();
    }
    internal void StepSelection(int wheelDelta) {
        if (IsDisposed) return;
        var rings = CurrentRings();
        if (rings == null || rings.Length <= MeterLayout.VisibleCount || wheelDelta == 0) return;
        wheelAccumulator += wheelDelta;
        int steps = 0;
        while (Math.Abs(wheelAccumulator) >= 120) {
            steps += wheelAccumulator > 0 ? -1 : 1;
            wheelAccumulator -= Math.Sign(wheelAccumulator) * 120;
        }
        if (steps == 0) return;
        int count = rings.Length;
        targetScrollPos += steps;
        activeIndex = NormalizeIndex((int)Math.Round(targetScrollPos), count);
        selectedId = rings[activeIndex].id;
        userPinned = activeIndex != 0;
        UpdateTooltip(rings);
        lastAnimTickUtc = DateTime.UtcNow;
        if (!animTimer.Enabled) animTimer.Start();
        StepAnimation(0.016);
    }
    internal void StepAnimation(double dt) {
        if (IsDisposed) return;
        var rings = CurrentRings();
        if (rings == null || rings.Length <= MeterLayout.VisibleCount) {
            scrollPos = 0; targetScrollPos = 0; animTimer.Stop();
            return;
        }
        double diff = targetScrollPos - scrollPos;
        double alpha = 1.0 - Math.Exp(-16.0 * Math.Max(0.001, dt));
        scrollPos += diff * alpha;
        if (Math.Abs(targetScrollPos - scrollPos) <= 0.003) {
            scrollPos = NormalizeScroll(targetScrollPos, rings.Length);
            targetScrollPos = scrollPos;
            animTimer.Stop();
        }
        dirty = true;
        if (IsHandleCreated) Present();
        else Invalidate();
    }
    private void UpdateTooltip(QuotaRing[] rings) {
        var description = new StringBuilder();
        if (rings != null && rings.Length > 0) {
            int visible = Math.Min(MeterLayout.VisibleCount, rings.Length);
            for (int v = 0; v < visible; v++) {
                if (v > 0) description.Append(" | ");
                int idx = NormalizeIndex(activeIndex + v, rings.Length);
                description.Append(FormatRingSummary(rings[idx]));
            }
            description.Append(" · 滚轮左右切换 · 双击打开详情 · 右键打开菜单");
            if (rings.Length > 1) {
                description.Append("\n");
                for (int i = 0; i < rings.Length; i++) {
                    if (i > 0) description.Append("\n");
                    int rel = NormalizeIndex(i - activeIndex, rings.Length);
                    description.Append(rel < visible ? "▸ " : "  ");
                    description.Append(FormatRingSummary(rings[i]));
                }
            }
        } else {
            description.Append("剩余额度 · 滚轮切换 · 双击打开详情 · 右键打开菜单");
        }
        if (data != null && data.stale) description.Append("\n同步失败，显示缓存数据");
        if (data != null && data.sampledAt.HasValue) {
            try { description.Append("\nCodex 采样：" + new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc).AddMilliseconds(data.sampledAt.Value).ToLocalTime().ToString("g")); } catch (ArgumentOutOfRangeException) {}
        }
        string text = description.ToString();
        if (!string.Equals(AccessibleDescription, text, StringComparison.Ordinal)) {
            tip.SetToolTip(this, text);
            AccessibleDescription = text;
        }
    }
    private static string FormatPercentValue(double? value, int decimals) {
        if (!value.HasValue) return "—";
        double clamped = Math.Max(0, Math.Min(100, value.Value));
        if (decimals == 0) {
            return Math.Round(clamped, MidpointRounding.AwayFromZero).ToString("0", CultureInfo.InvariantCulture) + "%";
        }
        string fmt = decimals == 2 ? "0.00" : "0.0";
        return clamped.ToString(fmt, CultureInfo.InvariantCulture) + "%";
    }
    private static string FormatRingSummary(QuotaRing ring) {
        if (ring == null) return "—";
        bool hasShort = ring.hasShort && ring.shortValue.HasValue;
        string primaryLabel = string.IsNullOrEmpty(ring.periodLabel) ? (hasShort ? "周余 " : "余 ") : ring.periodLabel + "剩余 ";
        string summary = ring.label + "  " + primaryLabel + FormatWindowSummary(ring.value, ring.pace, ring.paceEstimated);
        if (hasShort) summary += " · 5h余 " + FormatWindowSummary(ring.shortValue, ring.shortPace, ring.shortPaceEstimated ?? ring.paceEstimated);
        if (ring.details != null) {
            foreach (var detail in ring.details)
                summary += " · " + detail.label + "剩余 " + FormatWindowSummary(detail.value, detail.pace, detail.paceEstimated);
        }
        return summary;
    }
    private static string FormatWindowSummary(double? value, double? pace, bool estimated) {
        string summary = FormatPercentValue(value, 2);
        if (value.HasValue && pace.HasValue) summary += (estimated ? "（匀速应余约 " : "（匀速应余 ") + FormatPercentValue(pace, 1) + "）";
        return summary;
    }
    private static void ChoosePercentDisplay(Graphics g, double? value, float maxWidth, float s, out string text, out float fontSize) {
        if (!value.HasValue) {
            text = "—";
            fontSize = 10.0f * s;
            return;
        }
        string label = FormatPercentValue(value, 0);
        float[] candidates = { 10.0f, 9.2f, 8.4f, 7.6f };
        using (var fmt = new StringFormat(StringFormat.GenericTypographic) { FormatFlags = StringFormatFlags.NoWrap }) {
            foreach (float pt in candidates) {
                float px = pt * s;
                using (var f = new Font("Segoe UI", px, FontStyle.Bold, GraphicsUnit.Pixel)) {
                    if (g.MeasureString(label, f, int.MaxValue, fmt).Width <= maxWidth) {
                        text = label;
                        fontSize = px;
                        return;
                    }
                }
            }
        }
        text = label;
        fontSize = 7.6f * s;
    }
    private static GraphicsPath Rounded(RectangleF r, float radius) {
        var p = new GraphicsPath(); float d = Math.Min(radius * 2, Math.Min(r.Width, r.Height));
        p.AddArc(r.Left,r.Top,d,d,180,90); p.AddArc(r.Right-d,r.Top,d,d,270,90);
        p.AddArc(r.Right-d,r.Bottom-d,d,d,0,90); p.AddArc(r.Left,r.Bottom-d,d,d,90,90); p.CloseFigure(); return p;
    }
    protected override void OnPaintBackground(PaintEventArgs e) { }
    // Layered child windows do not reliably receive an initial WM_PAINT.
    // Explicitly submit their surface after native layout and every data change.
    internal void Present() {
        if (!dirty || !IsHandleCreated) return;
        if (Width < 1 || Height < 1) return;
        using (var bitmap = new Bitmap(Width,Height,System.Drawing.Imaging.PixelFormat.Format32bppPArgb)) {
            using (var graphics = Graphics.FromImage(bitmap)) Render(graphics);
            IntPtr dc=NativeTaskbar.CreateCompatibleDC(IntPtr.Zero), image=bitmap.GetHbitmap(Color.FromArgb(0));
            IntPtr old=NativeTaskbar.SelectObject(dc,image);
            try {
                var origin=new NativeTaskbar.Point(0,0);
                var size=new NativeTaskbar.Size(Width,Height); var blend=new NativeTaskbar.Blend { Alpha=255,Format=1 };
                // Layout exclusively owns position. Passing screen coordinates
                // here moves WS_CHILD windows by the parent's offset a second
                // time, making every hover repaint jump outside the taskbar.
                if (!NativeTaskbar.UpdateLayeredWindow(Handle,IntPtr.Zero,IntPtr.Zero,ref size,dc,ref origin,0,ref blend,2)) {
                    int err = Marshal.GetLastWin32Error();
                    PresentFailures++;
                    if (PresentFailures == 1) {
                        NativeTaskbar.Send(new { type="error", message="Cannot compose taskbar meters (" + err + ")" });
                    }
                    return;
                }
                dirty = false; PresentFailures = 0; PresentedFrames++;
            } finally { NativeTaskbar.SelectObject(dc,old); NativeTaskbar.DeleteObject(image); NativeTaskbar.DeleteDC(dc); }
        }
    }
    private static PointF RingPoint(RectangleF bounds, float radius, double percent, double arcShare) {
        double angle = Math.PI * (2.0 * arcShare * Math.Max(0, Math.Min(100, percent)) / 100.0 - 0.5);
        return new PointF(bounds.X + bounds.Width / 2f + radius * (float)Math.Cos(angle),
            bounds.Y + bounds.Height / 2f + radius * (float)Math.Sin(angle));
    }
    private void DrawPaceMarkers(Graphics g, QuotaRing ring, RectangleF bounds, float s) {
        bool hasPace = ring.value.HasValue && ring.pace.HasValue;
        bool hasShortPace = ring.hasShort && ring.shortValue.HasValue && ring.shortPace.HasValue;
        if (!hasPace && !hasShortPace) return;
        float radius = bounds.Width / 2f;
        Color ink = SystemInformation.HighContrast ? SystemColors.ControlText
            : light ? Color.FromArgb(113, 75, 15) : Color.FromArgb(255, 229, 162);
        Color outline = SystemInformation.HighContrast ? SystemColors.Control
            : light ? Color.FromArgb(249, 245, 234) : Color.FromArgb(46, 39, 26);
        if (hasPace) {
            var inner = RingPoint(bounds, radius - 0.7f * s, ring.pace.Value, 1.0);
            var outer = RingPoint(bounds, radius + 0.95f * s, ring.pace.Value, 1.0);
            using (var pen = new Pen(outline, 2.4f * s) { StartCap = LineCap.Round, EndCap = LineCap.Round })
                g.DrawLine(pen, inner, outer);
            using (var pen = new Pen(ink, 1.4f * s) { StartCap = LineCap.Round, EndCap = LineCap.Round })
                g.DrawLine(pen, inner, outer);
        }
        if (hasShortPace) {
            // Use the 5h arc's compressed scale, without the fill's minimum sweep or primary cap.
            var dot = RingPoint(bounds, radius - 2.7f * s, ring.shortPace.Value, MeterLayout.ShortArcShare);
            using (var brush = new SolidBrush(outline))
                g.FillEllipse(brush, dot.X - 1.35f * s, dot.Y - 1.35f * s, 2.7f * s, 2.7f * s);
            using (var brush = new SolidBrush(ink))
                g.FillEllipse(brush, dot.X - 0.95f * s, dot.Y - 0.95f * s, 1.9f * s, 1.9f * s);
        }
    }
    private void DrawSingleRingSlot(Graphics g, QuotaRing ring, float slotX, float s, Color fg, Color muted, Color track) {
        float stroke = MeterLayout.RingStroke * s;
        var ringRect = MeterLayout.SlotRingBounds(slotX, s);
        using (var trackPen = new Pen(track, stroke)) {
            g.DrawArc(trackPen, ringRect, 0, 360);
        }

        if (ring.value.HasValue) {
            if (ring.hasShort && ring.shortValue.HasValue) {
                float primarySweep, shortSweep, primaryOnlySweep;
                MeterLayout.ComputeDualSweeps(ring.value.Value, ring.shortValue.Value, out primarySweep, out shortSweep, out primaryOnlySweep);
                Color shortColor = SystemInformation.HighContrast ? SystemColors.HotTrack
                    : ring.shortValue.Value <= 15
                        ? (light ? Color.FromArgb(220, 96, 48) : Color.FromArgb(246, 128, 72))
                        : (light ? Color.FromArgb(0, 158, 122) : Color.FromArgb(62, 224, 182));
                Color primaryColor = SystemInformation.HighContrast ? SystemColors.Highlight
                    : (light ? Color.FromArgb(76, 96, 216) : Color.FromArgb(118, 132, 255));

                if (shortSweep > 0 && primaryOnlySweep > 4f) {
                    float gap = Math.Min(5f, primaryOnlySweep * 0.35f);
                    using (var shortPen = new Pen(shortColor, stroke) { StartCap = LineCap.Round, EndCap = LineCap.Flat })
                        g.DrawArc(shortPen, ringRect, -90f, shortSweep);
                    using (var primaryPen = new Pen(primaryColor, stroke) { StartCap = LineCap.Flat, EndCap = LineCap.Round })
                        g.DrawArc(primaryPen, ringRect, -90f + shortSweep + gap, primaryOnlySweep - gap);
                } else if (shortSweep > 0) {
                    using (var shortPen = new Pen(shortColor, stroke) { StartCap = LineCap.Round, EndCap = LineCap.Round })
                        g.DrawArc(shortPen, ringRect, -90f, shortSweep);
                } else if (primaryOnlySweep > 0) {
                    using (var primaryPen = new Pen(primaryColor, stroke) { StartCap = LineCap.Round, EndCap = LineCap.Round })
                        g.DrawArc(primaryPen, ringRect, -90f, primaryOnlySweep);
                }
            } else if (ring.value.Value > 0) {
                double v = Math.Max(0, Math.Min(100, ring.value.Value));
                float sweep = Math.Max(6f, (float)(v / 100.0 * 360.0));
                Color fill = SystemInformation.HighContrast ? SystemColors.Highlight
                    : v <= 10 ? Color.FromArgb(225, 83, 83)
                    : v <= 25 ? Color.FromArgb(218, 149, 40)
                    : (light ? Color.FromArgb(0, 103, 192) : Color.FromArgb(88, 196, 255));
                using (var pen = new Pen(fill, stroke) { StartCap = LineCap.Round, EndCap = LineCap.Round }) {
                    g.DrawArc(pen, ringRect, -90f, sweep);
                }
            }
        }

        DrawPaceMarkers(g, ring, ringRect, s);

        float innerDiameter = ringRect.Width - stroke - 2.0f * s;
        string pctText;
        float pctFontPx;
        ChoosePercentDisplay(g, ring.value, innerDiameter, s, out pctText, out pctFontPx);
        var innerRect = new RectangleF(ringRect.X + stroke / 2f, ringRect.Y + stroke / 2f, ringRect.Width - stroke, ringRect.Height - stroke);
        using (var pctFont = new Font("Segoe UI", pctFontPx, FontStyle.Bold, GraphicsUnit.Pixel))
        using (var pctBrush = new SolidBrush(ring.value.HasValue ? fg : muted))
        using (var pctFormat = new StringFormat(StringFormat.GenericTypographic) {
            Alignment = StringAlignment.Center,
            LineAlignment = StringAlignment.Center,
            FormatFlags = StringFormatFlags.NoWrap,
        }) {
            g.DrawString(pctText, pctFont, pctBrush, innerRect, pctFormat);
        }

        var labelRect = MeterLayout.SlotLabelBounds(slotX, Height, s);
        using (var nameFormat = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center, FormatFlags = StringFormatFlags.NoWrap, Trimming = StringTrimming.EllipsisCharacter })
        using (var nameBrush = new SolidBrush(fg)) {
            Font chosen = null;
            foreach (float pt in new[] { 8.6f, 7.8f, 7.2f }) {
                var candidate = new Font("Microsoft YaHei UI", pt * s, FontStyle.Bold, GraphicsUnit.Pixel);
                if (g.MeasureString(ring.label ?? "", candidate, int.MaxValue, nameFormat).Width <= labelRect.Width || pt <= 7.2f) {
                    chosen = candidate; break;
                }
                candidate.Dispose();
            }
            using (chosen) {
                g.DrawString(ring.label ?? "", chosen, nameBrush, labelRect, nameFormat);
            }
        }
    }
    internal void Render(Graphics g) {
        // A nearly transparent hit surface keeps the whole control clickable;
        // Explorer's real acrylic remains visible instead of a simulated panel.
        float s = MeterLayout.LayoutScale(Width, Height);
        g.Clear(SystemInformation.HighContrast ? SystemColors.Control : Color.FromArgb(1,light ? Color.White : Color.Black));
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
        if (hover) using (var brush = new SolidBrush(light ? Color.FromArgb(16,0,0,0) : Color.FromArgb(22,255,255,255)))
            using (var shape = Rounded(new RectangleF(0,0,Width-1,Height-1), 5*s)) g.FillPath(brush,shape);
        var rings = CurrentRings();
        if (rings == null || rings.Length == 0) return;

        var fg = SystemInformation.HighContrast ? SystemColors.ControlText : light ? Color.FromArgb(30,30,30) : Color.FromArgb(244,244,244);
        var muted = SystemInformation.HighContrast ? SystemColors.GrayText : light ? Color.FromArgb(120,120,120) : Color.FromArgb(160,164,172);
        var track = SystemInformation.HighContrast ? SystemColors.GrayText : light ? Color.FromArgb(190,204,208,214) : Color.FromArgb(190,68,72,80);

        var viewport = MeterLayout.ViewportBounds(Width, Height, s);
        float slotW = MeterLayout.SlotWidth * s;
        var clipState = g.Save();
        g.SetClip(viewport);
        if (rings.Length <= MeterLayout.VisibleCount) {
            float centerOffset = (MeterLayout.VisibleCount - rings.Length) * 0.5f * slotW;
            for (int i = 0; i < rings.Length; i++) {
                DrawSingleRingSlot(g, rings[i], viewport.X + centerOffset + i * slotW, s, fg, muted, track);
            }
        } else {
            int count = rings.Length;
            int baseSlot = (int)Math.Floor(scrollPos);
            double frac = scrollPos - baseSlot;
            for (int k = 0; k <= MeterLayout.VisibleCount; k++) {
                float slotX = viewport.X + (k - (float)frac) * slotW;
                if (slotX + slotW <= viewport.Left || slotX >= viewport.Right) continue;
                int ringIdx = NormalizeIndex(baseSlot + k, count);
                DrawSingleRingSlot(g, rings[ringIdx], slotX, s, fg, muted, track);
            }
        }
        g.Restore(clipState);

        if (rings.Length > MeterLayout.VisibleCount) {
            int dotCount = Math.Min(rings.Length, 7);
            int curHead = NormalizeIndex((int)Math.Round(scrollPos), rings.Length);
            int activeDot = rings.Length <= 7 ? curHead : (int)Math.Round(curHead * 6.0 / (rings.Length - 1));
            float dotSize = 2.4f * s;
            float dotGap = 1.6f * s;
            float totalH = dotCount * dotSize + (dotCount - 1) * dotGap;
            float dotX = Width - 5.0f * s;
            float dotY0 = MeterLayout.RingTop * s + (MeterLayout.RingDiameter * s - totalH) / 2f;
            Color activeDotColor = light ? Color.FromArgb(0, 103, 192) : Color.FromArgb(96, 205, 255);
            Color idleDotColor = light ? Color.FromArgb(145, 120, 125, 134) : Color.FromArgb(145, 130, 135, 145);
            using (var activeBrush = new SolidBrush(SystemInformation.HighContrast ? SystemColors.Highlight : activeDotColor))
            using (var idleBrush = new SolidBrush(SystemInformation.HighContrast ? SystemColors.GrayText : idleDotColor)) {
                for (int i = 0; i < dotCount; i++) {
                    float dy = dotY0 + i * (dotSize + dotGap);
                    g.FillEllipse(i == activeDot ? activeBrush : idleBrush, dotX, dy, dotSize, dotSize);
                }
            }
        }
        if (data != null && data.stale) {
            using (var brush = new SolidBrush(Color.FromArgb(218, 149, 40)))
                g.FillEllipse(brush, 2.0f * s, 2.0f * s, 3.0f * s, 3.0f * s);
        }
    }
    protected override void OnSizeChanged(EventArgs e) { dirty=true; base.OnSizeChanged(e); }
    internal void UpdateHover(NativeTaskbar.Point cursor) {
        NativeTaskbar.Rect rect;
        bool next = IsHandleCreated && NativeTaskbar.IsWindowVisible(Handle) && NativeTaskbar.GetWindowRect(Handle,out rect) && rect.Bounds.Contains(cursor.X,cursor.Y);
        // Layered updates and tooltips can generate synthetic enter/leave pairs.
        // Only the actual cursor crossing the bounds changes the hover surface.
        if (next == hover) return;
        hover=next; dirty=true; Present();
    }
    protected override void OnMouseWheel(MouseEventArgs e) {
        StepSelection(e.Delta);
        base.OnMouseWheel(e);
    }
    protected override void OnMouseDoubleClick(MouseEventArgs e) {
        if (e.Button == MouseButtons.Left) NativeTaskbar.Send(new { type="open" });
        base.OnMouseDoubleClick(e);
    }
    protected override void OnMouseUp(MouseEventArgs e) {
        if (e.Button == MouseButtons.Right) {
            var at = PointToScreen(e.Location);
            NativeTaskbar.Send(new { type="menu", x=at.X, y=at.Y });
        }
        base.OnMouseUp(e);
    }
    protected override void WndProc(ref Message m) {
        if (m.Msg == 0x21) { m.Result = new IntPtr(3); return; } // MA_NOACTIVATE
        if (m.Msg == 0x7B) { m.Result=IntPtr.Zero; return; } // The right-button handler owns our menu.
        if (m.Msg == 0x020A) { // WM_MOUSEWHEEL
            int delta = unchecked((short)((m.WParam.ToInt64() >> 16) & 0xFFFF));
            StepSelection(delta);
            m.Result = IntPtr.Zero;
            return;
        }
        if (m.Msg == 0x020E) { // WM_MOUSEHWHEEL
            int delta = unchecked((short)((m.WParam.ToInt64() >> 16) & 0xFFFF));
            StepSelection(-delta);
            m.Result = IntPtr.Zero;
            return;
        }
        if (m.Msg == 0x0F) { // WM_PAINT: never blit a WinForms buffer over the alpha surface.
            NativeTaskbar.ValidateRect(Handle,IntPtr.Zero); Present(); m.Result=IntPtr.Zero; return;
        }
        if (m.Msg == 0x14) { m.Result=new IntPtr(1); return; } // WM_ERASEBKGND
        base.WndProc(ref m);
    }
    protected override void Dispose(bool disposing) { if (disposing) { animTimer.Dispose(); hoverTimer.Dispose(); tip.Dispose(); } base.Dispose(disposing); }
}

// Keep quota repainting independent of expensive UI Automation. Events and
// geometry changes scan promptly; stable layouts only need a recovery check.
internal sealed class TaskbarScanSchedule {
    internal DateTime nextScan = DateTime.MinValue, lastStarted = DateTime.MinValue;
    internal int revision;
    internal bool invalidated = true;
    internal void Invalidate(DateTime now) {
        revision++; invalidated=true;
        nextScan = now > lastStarted.AddSeconds(1) ? now : lastStarted.AddSeconds(1);
    }
    internal int Start(DateTime now) {
        lastStarted=now; nextScan=now.AddSeconds(30);
        return revision;
    }
    internal bool Complete(DateTime now, int startedRevision, bool success) {
        if (startedRevision != revision) return false;
        invalidated=!success;
        nextScan=now.AddSeconds(success ? 30 : 2);
        return success;
    }
}

internal sealed class TaskbarPane {
    internal IntPtr shell;
    internal MeterControl meter;
    internal Task<List<Rectangle>> scan;
    internal IntPtr scanShell;
    internal List<Rectangle> occupied;
    internal DateTime scannedAt = DateTime.MinValue;
    internal readonly TaskbarScanSchedule schedule = new TaskbarScanSchedule();
    internal int scanRevision;
    internal int scanFailures;
    internal Rectangle barBounds, trayBounds;
    internal uint currentDpi;
    internal string lastStatus;
    internal void InvalidateScan() { schedule.Invalidate(DateTime.UtcNow); }
    internal void DisposeMeter() { if (meter != null) { meter.Dispose(); meter = null; } }
}

internal sealed class TaskbarHost : ApplicationContext {
    private readonly Process owner;
    private readonly Control dispatcher = new Control();
    private readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
    private readonly Dictionary<long, TaskbarPane> panes = new Dictionary<long, TaskbarPane>();
    private QuotaData data;
    private string pending;
    private volatile bool eof, stopped;
    private bool secondary = true;
    internal TaskbarHost(int ownerPid) {
        owner = Process.GetProcessById(ownerPid);
        var unused = dispatcher.Handle;
        Task.Run(() => {
            try { string line; while ((line = Console.ReadLine()) != null) Interlocked.Exchange(ref pending,line); }
            finally { eof=true; }
        });
        Task.Run(() => {
            try {
                using (var events = new QuotaTaskbarEvents(NativeTaskbar.GetCurrentProcessId())) {
                    while (!stopped) {
                        string reason=events.Wait();
                        if (!stopped) dispatcher.BeginInvoke((Action)(() => {
                            // The five-second hook fallback is a cheap health
                            // check, not evidence that button positions changed.
                            // A settle tick only schedules a follow-up scan when
                            // no scan is already running or pending, so it does
                            // not cancel the scan triggered by the event itself.
                            if (reason == "event") {
                                foreach (var pane in panes.Values) pane.InvalidateScan();
                            } else if (reason == "settle") {
                                foreach (var pane in panes.Values) {
                                    if (pane.scan == null && !pane.schedule.invalidated) pane.InvalidateScan();
                                }
                            }
                            Tick();
                        }));
                    }
                }
            } catch (Exception) { /* The timer still handles Explorer recovery. */ }
        });
        timer.Interval=1000; timer.Tick += (s,e) => Tick(); timer.Start();
        Tick();
    }
    private static bool IsSecondaryBar(IntPtr bar) {
        var name = new StringBuilder(64);
        NativeTaskbar.GetClassName(bar, name, name.Capacity);
        return name.ToString() == "Shell_SecondaryTrayWnd";
    }
    // UI Automation retains native resources after FindAll even when the managed
    // elements are collected. Keep it in a short-lived process so every scan
    // releases those resources without restarting the visible taskbar control.
    private static List<Rectangle> ScanButtonsLocal(IntPtr bar, int helperPid) {
        NativeTaskbar.SetThreadDpiAwarenessContext(NativeTaskbar.GetWindowDpiAwarenessContext(bar));
        var root = AutomationElement.FromHandle(bar);
        var elements = root.FindAll(TreeScope.Descendants, new OrCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Button),
            new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.CheckBox),
            new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.ListItem),
            new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.MenuItem)));
        var result = new List<Rectangle>();
        foreach (AutomationElement item in elements) {
            try {
                var current = item.Current;
                if (current.ProcessId == helperPid || current.IsOffscreen) continue;
                var r = current.BoundingRectangle;
                if (!r.IsEmpty && r.Width > 0 && r.Height > 0
                    && !double.IsNaN(r.Left) && !double.IsInfinity(r.Left)
                    && !double.IsNaN(r.Top) && !double.IsInfinity(r.Top)
                    && !double.IsNaN(r.Right) && !double.IsInfinity(r.Right)
                    && !double.IsNaN(r.Bottom) && !double.IsInfinity(r.Bottom)) {
                    result.Add(Rectangle.FromLTRB((int)Math.Floor(r.Left),(int)Math.Floor(r.Top),(int)Math.Ceiling(r.Right),(int)Math.Ceiling(r.Bottom)));
                }
            } catch (ElementNotAvailableException) {
            } catch (COMException) { }
        }
        if (result.Count == 0 && !IsSecondaryBar(bar)) throw new InvalidOperationException("Taskbar buttons are not exposed yet");
        return result;
    }
    internal static int RunScanWorker(IntPtr bar, int helperPid) {
        try {
            foreach (var r in ScanButtonsLocal(bar, helperPid))
                Console.WriteLine(string.Format(CultureInfo.InvariantCulture, "{0},{1},{2},{3}", r.Left, r.Top, r.Right, r.Bottom));
            return 0;
        } catch (Exception) { return 1; }
    }
    private static List<Rectangle> ScanButtons(IntPtr bar) {
        bool allowEmpty = IsSecondaryBar(bar);
        var start = new ProcessStartInfo(Application.ExecutablePath, "--scan " + bar.ToInt64().ToString(CultureInfo.InvariantCulture)
            + " " + NativeTaskbar.GetCurrentProcessId().ToString(CultureInfo.InvariantCulture)) {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true
        };
        using (var worker = Process.Start(start)) {
            if (worker == null) throw new InvalidOperationException("Cannot start taskbar scan worker");
            var output = worker.StandardOutput.ReadToEndAsync();
            if (!worker.WaitForExit(5000)) {
                worker.Kill();
                throw new TimeoutException("Taskbar button scan timed out");
            }
            if (worker.ExitCode != 0) throw new InvalidOperationException("Taskbar buttons are not exposed yet");
            var result = new List<Rectangle>();
            foreach (var line in output.Result.Split(new[] {'\r', '\n'}, StringSplitOptions.RemoveEmptyEntries)) {
                var fields = line.Split(',');
                if (fields.Length != 4) throw new FormatException("Invalid taskbar scan result");
                result.Add(Rectangle.FromLTRB(
                    int.Parse(fields[0], CultureInfo.InvariantCulture), int.Parse(fields[1], CultureInfo.InvariantCulture),
                    int.Parse(fields[2], CultureInfo.InvariantCulture), int.Parse(fields[3], CultureInfo.InvariantCulture)));
            }
            if (result.Count == 0 && !allowEmpty) throw new InvalidOperationException("Taskbar buttons are not exposed yet");
            return result;
        }
    }
    internal static Rectangle FindSlot(Rectangle bar, Rectangle tray, IList<Rectangle> buttons, int width, int height, int gap) {
        if (width <= 0 || height <= 0 || bar.Height < height || bar.Height > bar.Width) return Rectangle.Empty;
        Rectangle edge = tray.Width > 0 ? tray : new Rectangle(bar.Right, bar.Top, 0, bar.Height);
        int right = edge.Left-gap, left=bar.Left+gap;
        var sorted = new List<Rectangle>(buttons); sorted.Sort((a,b) => b.Right.CompareTo(a.Right));
        foreach (var r in sorted) {
            if (r.Bottom <= bar.Top || r.Top >= bar.Bottom || r.Left >= right || r.Right <= left) continue;
            if (right-Math.Max(left,r.Right+gap) >= width) break;
            right=Math.Min(right,r.Left-gap);
        }
        return right-left >= width ? new Rectangle(right-width,bar.Top+(bar.Height-height)/2,width,height) : Rectangle.Empty;
    }
    internal static List<IntPtr> CollectBars(IntPtr primary, IList<IntPtr> secondaries, bool includeSecondary) {
        var result = new List<IntPtr>();
        if (primary != IntPtr.Zero) result.Add(primary);
        if (includeSecondary && secondaries != null)
            foreach (var hwnd in secondaries) if (hwnd != IntPtr.Zero && hwnd != primary) result.Add(hwnd);
        return result;
    }
    internal static List<IntPtr> EnumerateBars(bool includeSecondary) {
        var secondaries = new List<IntPtr>();
        for (IntPtr hwnd = IntPtr.Zero; (hwnd = NativeTaskbar.FindWindowEx(IntPtr.Zero, hwnd, "Shell_SecondaryTrayWnd", null)) != IntPtr.Zero; )
            secondaries.Add(hwnd);
        return CollectBars(NativeTaskbar.FindWindow("Shell_TrayWnd", null), secondaries, includeSecondary);
    }
    internal static Rectangle ResolveTray(IntPtr bar, Rectangle barBounds) {
        foreach (var name in new[] { "TrayNotifyWnd", "ClockButton", "TrayClockWClass" }) {
            IntPtr hwnd = NativeTaskbar.FindWindowEx(bar, IntPtr.Zero, name, null);
            NativeTaskbar.Rect tray;
            if (hwnd != IntPtr.Zero && NativeTaskbar.GetWindowRect(hwnd, out tray) && tray.Right > tray.Left) return tray.Bounds;
        }
        return new Rectangle(barBounds.Right, barBounds.Top, 0, barBounds.Height);
    }
    private void Status(TaskbarPane pane, string state) {
        long hwnd=pane.meter == null || !pane.meter.IsHandleCreated ? 0 : pane.meter.Handle.ToInt64();
        string key=state+":"+hwnd+":"+pane.shell.ToInt64();
        if (pane.lastStatus == key) return;
        pane.lastStatus=key;
        NativeTaskbar.Rect bounds = new NativeTaskbar.Rect();
        if (hwnd != 0) NativeTaskbar.GetWindowRect(pane.meter.Handle,out bounds);
        NativeTaskbar.Send(new { type="status", state=state, hwnd=hwnd, parent=hwnd == 0 ? 0 : NativeTaskbar.GetParent(pane.meter.Handle).ToInt64(),
            bar=pane.shell.ToInt64(),
            child=hwnd != 0 && (NativeTaskbar.GetWindowLong(pane.meter.Handle,-16)&0x40000000)!=0,
            topmost=hwnd != 0 && (NativeTaskbar.GetWindowLong(pane.meter.Handle,-20)&8)!=0,
            frames=pane.meter == null ? 0 : pane.meter.PresentedFrames,
            bounds=new { x=bounds.Left,y=bounds.Top,width=bounds.Right-bounds.Left,height=bounds.Bottom-bounds.Top } });
    }
    private void Hide(TaskbarPane pane, string reason) { if (pane.meter != null && pane.meter.IsHandleCreated) NativeTaskbar.ShowWindow(pane.meter.Handle,0); Status(pane, reason); }
    private void Drop(long key) {
        TaskbarPane pane;
        if (!panes.TryGetValue(key, out pane)) return;
        pane.DisposeMeter(); panes.Remove(key);
    }
    private void Tick() {
        if (stopped) return;
        if (eof || owner.HasExited) { ExitThread(); return; }
        string input=Interlocked.Exchange(ref pending,null);
        if (input != null) {
            if (input == "quit") { ExitThread(); return; }
            try {
                data=new JavaScriptSerializer().Deserialize<QuotaData>(input);
                if (data.secondary.HasValue) secondary = data.secondary.Value;
                foreach (var pane in panes.Values) if (pane.meter != null) pane.meter.SetData(data);
            }
            catch (ArgumentException) { NativeTaskbar.Send(new { type="error", message="Invalid meter data" }); }
        }
        var bars = EnumerateBars(secondary);
        var keep = new Dictionary<long, IntPtr>();
        foreach (var bar in bars) keep[bar.ToInt64()] = bar;
        var stale = new List<long>();
        foreach (var key in panes.Keys) if (!keep.ContainsKey(key)) stale.Add(key);
        foreach (var key in stale) Drop(key);
        if (keep.Count == 0) return;
        foreach (var pair in keep) Layout(GetPane(pair.Key), pair.Value);
    }
    private TaskbarPane GetPane(long key) {
        TaskbarPane pane;
        if (panes.TryGetValue(key, out pane)) return pane;
        pane = new TaskbarPane();
        panes[key] = pane;
        return pane;
    }
    internal static bool IsOccludedBySibling(IntPtr parent, IntPtr child, Rectangle slot, Func<IntPtr, uint, IntPtr> getWindow, Func<IntPtr, bool> isVisible, Func<IntPtr, Rectangle?> getRect) {
        if (parent == IntPtr.Zero || child == IntPtr.Zero) return false;
        for (IntPtr sibling = getWindow(parent, 5 /* GW_CHILD */); sibling != IntPtr.Zero && sibling != child; sibling = getWindow(sibling, 2 /* GW_HWNDNEXT */)) {
            if (!isVisible(sibling)) continue;
            var rect = getRect(sibling);
            if (rect.HasValue && rect.Value.IntersectsWith(slot)) return true;
        }
        return false;
    }
    internal static bool IsOccludedBySibling(IntPtr parent, IntPtr child, Rectangle slot) {
        return IsOccludedBySibling(parent, child, slot,
            NativeTaskbar.GetWindow,
            NativeTaskbar.IsWindowVisible,
            hwnd => {
                NativeTaskbar.Rect r;
                return NativeTaskbar.GetWindowRect(hwnd, out r) ? r.Bounds : (Rectangle?)null;
            });
    }
    internal static bool ShouldClearLayoutOnBoundsChange(Rectangle previousBarBounds, Rectangle nextBarBounds) {
        if (previousBarBounds.IsEmpty) return false;
        if (previousBarBounds.Size != nextBarBounds.Size || previousBarBounds.X != nextBarBounds.X) return true;
        return Math.Abs(previousBarBounds.Y - nextBarBounds.Y) > previousBarBounds.Height;
    }
    internal static bool ShouldExpireLayout(int scanFailures, DateTime scannedAt, DateTime now) {
        return scanFailures >= 5 && scannedAt != DateTime.MinValue && now - scannedAt > TimeSpan.FromSeconds(60);
    }
    private void Layout(TaskbarPane pane, IntPtr bar) {
        if (data != null && data.rings != null && data.rings.Length == 0) { Hide(pane, "no-quota-rings"); return; }
        if (!NativeTaskbar.IsWindow(bar)) { Hide(pane, "taskbar-hidden"); return; }
        NativeTaskbar.SetThreadDpiAwarenessContext(NativeTaskbar.GetWindowDpiAwarenessContext(bar));
        uint barDpi = NativeTaskbar.GetDpiForWindow(bar);
        if (barDpi == 0) barDpi = pane.currentDpi != 0 ? pane.currentDpi : 96;
        if (bar != pane.shell || pane.currentDpi != barDpi || pane.meter == null || !pane.meter.IsHandleCreated || !NativeTaskbar.IsWindow(pane.meter.Handle) || pane.meter.PresentFailures >= 3) {
            pane.DisposeMeter();
            pane.shell=bar; pane.occupied=null; pane.scannedAt=DateTime.MinValue; pane.scanFailures=0; pane.InvalidateScan();
            pane.currentDpi=barDpi;
            float scale=pane.currentDpi/96f;
            pane.meter=new MeterControl(bar,scale);
            var handle=pane.meter.Handle;
            if (NativeTaskbar.GetParent(handle)!=bar || (NativeTaskbar.GetWindowLong(handle,-16)&0x40000000)==0) {
                pane.DisposeMeter(); Status(pane, "attach-failed"); return;
            }
            pane.meter.SetData(data);
        }
        pane.meter.RefreshTheme();
        NativeTaskbar.Rect b,client;
        if (!NativeTaskbar.IsWindowVisible(bar) || !NativeTaskbar.GetWindowRect(bar,out b) || !NativeTaskbar.GetClientRect(bar,out client)) { Hide(pane, "taskbar-hidden"); return; }
        var tray = ResolveTray(bar, b.Bounds);
        if (pane.barBounds != b.Bounds || pane.trayBounds != tray) {
            if (ShouldClearLayoutOnBoundsChange(pane.barBounds, b.Bounds)) pane.occupied = null;
            pane.barBounds=b.Bounds; pane.trayBounds=tray; pane.InvalidateScan();
        }
        if (pane.scan != null && pane.scan.IsCompleted) {
            bool success=pane.scan.Status == TaskStatus.RanToCompletion && pane.scanShell == pane.shell;
            if (success) {
                pane.scanFailures = 0;
                if (pane.schedule.Complete(DateTime.UtcNow, pane.scanRevision, true)) { pane.occupied=pane.scan.Result; pane.scannedAt=DateTime.UtcNow; }
            } else {
                var ignored=pane.scan.Exception;
                pane.scanFailures++;
                pane.schedule.Complete(DateTime.UtcNow, pane.scanRevision, false);
            }
            pane.scan=null;
        }
        if (pane.scan == null && DateTime.UtcNow >= pane.schedule.nextScan) {
            pane.scanShell=pane.shell; var target=pane.shell;
            pane.scanRevision=pane.schedule.Start(DateTime.UtcNow);
            pane.scan=Task.Run(() => ScanButtons(target));
            // Accept completed scans promptly instead of waiting for the next
            // one-second quota/geometry tick.
            pane.scan.ContinueWith(_ => { if (!stopped) {
                try { dispatcher.BeginInvoke((Action)(() => { if (!stopped) Tick(); })); }
                catch (InvalidOperationException) { }
            } });
        }
        // Keep showing the last valid layout while a background scan runs;
        // hiding on every invalidation causes the widget to blink or vanish
        // whenever windows switch, move, or update taskbar buttons.
        if (pane.occupied == null || ShouldExpireLayout(pane.scanFailures, pane.scannedAt, DateTime.UtcNow)) {
            pane.occupied = null;
            Hide(pane, "waiting-for-layout");
            return;
        }
        // Never extend the desktop work area or resize Explorer's own controls.
        float dpi=barDpi/96f;
        int width=(int)Math.Round(MeterLayout.Width*dpi), height=Math.Min((int)Math.Round(MeterLayout.Height*dpi),client.Bottom-4);
        var slot=FindSlot(b.Bounds,tray,pane.occupied,width,height,(int)Math.Ceiling(6*dpi));
        if (slot.IsEmpty) { Hide(pane, "no-free-space"); return; }
        // HWND_TOP is sibling order within the tray window, NOT HWND_TOPMOST.
        NativeTaskbar.Rect previous;
        bool wasVisible = NativeTaskbar.IsWindowVisible(pane.meter.Handle);
        bool needsPosition = !NativeTaskbar.GetWindowRect(pane.meter.Handle, out previous)
            || previous.Bounds != slot
            || !wasVisible
            || IsOccludedBySibling(bar, pane.meter.Handle, slot);
        if (needsPosition) {
            if (!wasVisible) pane.meter.MarkDirty();
            if (!NativeTaskbar.SetWindowPos(pane.meter.Handle,IntPtr.Zero,slot.X-b.Left,slot.Y-b.Top,slot.Width,slot.Height,0x0010|0x0040)) { Hide(pane, "position-failed"); return; }
        }
        pane.meter.Present();
        Status(pane, pane.meter.PresentedFrames > 0 ? "embedded" : "waiting-for-surface");
    }
    protected override void ExitThreadCore() {
        stopped=true; timer.Stop(); timer.Dispose();
        foreach (var pane in panes.Values) pane.DisposeMeter();
        panes.Clear(); dispatcher.Dispose(); owner.Dispose();
        base.ExitThreadCore();
    }
}

internal static class TaskbarProgram {
    [STAThread] private static int Main(string[] args) {
        try {
            Console.InputEncoding = new UTF8Encoding(false); Console.OutputEncoding = new UTF8Encoding(false);
            if (args.Length == 3 && args[0] == "--scan")
                return TaskbarHost.RunScanWorker(new IntPtr(long.Parse(args[1], CultureInfo.InvariantCulture)),
                    int.Parse(args[2], CultureInfo.InvariantCulture));
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
            Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new TaskbarHost(int.Parse(args[0]))); return 0;
        } catch (Exception error) { NativeTaskbar.Send(new { type="error",message=error.Message }); return 1; }
    }
}
