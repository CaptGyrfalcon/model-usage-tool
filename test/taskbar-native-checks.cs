using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.IO;
using System.Windows.Forms;

internal static class TaskbarNativeChecks {
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr hwnd,uint command);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd,StringBuilder name,int length);
    [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(NativeTaskbar.Point point);
    private static void CaptureDesktop(string path) {
        IntPtr bar=NativeTaskbar.FindWindow("Shell_TrayWnd",null);
        Check(bar!=IntPtr.Zero,"Desktop taskbar unavailable");
        NativeTaskbar.SetThreadDpiAwarenessContext(NativeTaskbar.GetWindowDpiAwarenessContext(bar));
        NativeTaskbar.Rect bounds; NativeTaskbar.GetWindowRect(bar,out bounds);
        for (IntPtr child=GetWindow(bar,5);child!=IntPtr.Zero;child=GetWindow(child,2)) {
            var cls=new StringBuilder(256); GetClassName(child,cls,256);
            NativeTaskbar.Rect r; NativeTaskbar.GetWindowRect(child,out r);
            NativeTaskbar.Send(new { hwnd=child.ToInt64(), cls=cls.ToString(),visible=NativeTaskbar.IsWindowVisible(child),x=r.Left,y=r.Top,width=r.Right-r.Left,height=r.Bottom-r.Top,
                hit=WindowFromPoint(new NativeTaskbar.Point(r.Left+85,r.Top+12)).ToInt64() });
        }
        var capture=new Rectangle(Math.Max(bounds.Left,bounds.Right-1600),bounds.Top,Math.Min(1600,bounds.Right-bounds.Left),bounds.Bottom-bounds.Top);
        using (var bitmap=new Bitmap(capture.Width,capture.Height)) using (var g=Graphics.FromImage(bitmap)) {
            g.CopyFromScreen(capture.Location,Point.Empty,capture.Size);
            bitmap.Save(path,ImageFormat.Png);
        }
    }
    private static void Check(bool value, string message) { if (!value) throw new Exception(message); }
    private static int CountRingPixels(Bitmap surface, Func<Color, bool> match) {
        int count = 0;
        for (int y = 0; y < surface.Height; y++)
        for (int x = 0; x < surface.Width; x++) {
            if (match(surface.GetPixel(x, y))) count++;
        }
        return count;
    }
    private static bool HasPaceInk(Bitmap surface, RectangleF ring, float radius, double degrees, bool light) {
        double angle = degrees * Math.PI / 180;
        int x = (int)Math.Round(ring.X + ring.Width / 2 + radius * Math.Cos(angle));
        int y = (int)Math.Round(ring.Y + ring.Height / 2 + radius * Math.Sin(angle));
        for (int dy = Math.Max(0, y - 2); dy <= Math.Min(surface.Height - 1, y + 2); dy++)
        for (int dx = x - 2; dx <= x + 2; dx++) {
            Color p = surface.GetPixel(dx, dy);
            if (p.A > 180 && p.R > p.G + 16 && p.G > p.B + 28 && (light ? p.R < 180 : p.R > 240 && p.G > 190)) return true;
        }
        return false;
    }
    [STAThread] private static int Main(string[] args) {
        try {
        if (args[0]=="--desktop") { CaptureDesktop(args[1]); return 0; }
        var scanClock=new DateTime(2026,10,12,0,0,0,DateTimeKind.Utc);
        var schedule=new TaskbarScanSchedule();
        int scanRevision=schedule.Start(scanClock);
        Check(schedule.Complete(scanClock.AddMilliseconds(100),scanRevision,true),"Initial scan is accepted");
        Check(!schedule.invalidated && schedule.nextScan==scanClock.AddSeconds(30.1),"Stable taskbar scans only every 30 seconds");
        schedule.Invalidate(scanClock.AddMilliseconds(200));
        Check(schedule.invalidated && schedule.nextScan==scanClock.AddSeconds(1),"Layout changes invalidate old positions and coalesce within one second");
        scanRevision=schedule.Start(scanClock.AddSeconds(1));
        schedule.Invalidate(scanClock.AddSeconds(1.2));
        Check(!schedule.Complete(scanClock.AddSeconds(1.5),scanRevision,true) && schedule.invalidated,"Changes during a scan cannot accept obsolete positions");
        Check(schedule.nextScan==scanClock.AddSeconds(2),"Stale completion cannot postpone the pending change");
        scanRevision=schedule.Start(scanClock.AddSeconds(2));
        Check(!schedule.Complete(scanClock.AddSeconds(2.2),scanRevision,false) && schedule.nextScan==scanClock.AddSeconds(4.2),"Scan failures retry promptly and keep positions invalid");
        scanRevision=schedule.Start(scanClock.AddSeconds(4.2));
        Check(schedule.Complete(scanClock.AddSeconds(4.3),scanRevision,true),"Successful retry restores valid positions");
        for (int i=0;i<100;i++) schedule.Invalidate(scanClock.AddSeconds(4.4+i*0.001));
        Check(schedule.nextScan==scanClock.AddSeconds(5.2),"Event storms cannot start repeated scans or push their deadline away");
        using (var hiddenWorker=new Form()) using (var events=new QuotaTaskbarEvents(uint.MaxValue)) {
            var callback=typeof(QuotaTaskbarEvents).GetMethod("OnEvent",BindingFlags.NonPublic|BindingFlags.Instance);
            var changed=typeof(QuotaTaskbarEvents).GetField("changed",BindingFlags.NonPublic|BindingFlags.Instance);
            var workerWindow=hiddenWorker.Handle;
            callback.Invoke(events,new object[]{IntPtr.Zero,(uint)0x8000,workerWindow,0,0,(uint)0,(uint)0});
            callback.Invoke(events,new object[]{IntPtr.Zero,(uint)0x8001,workerWindow,0,0,(uint)0,(uint)0});
            Check(!(bool)changed.GetValue(events),"Hidden scan/console windows cannot invalidate taskbar positions");
            IntPtr desktopBar=NativeTaskbar.FindWindow("Shell_TrayWnd",null);
            if (desktopBar!=IntPtr.Zero) {
                callback.Invoke(events,new object[]{IntPtr.Zero,(uint)0x8004,desktopBar,-4,1,(uint)0,(uint)0});
                Check((bool)changed.GetValue(events),"Taskbar accessibility button reorders trigger immediate layout checks");
            }
        }
        using (var ownForm=new Form()) using (var ownEvents=new QuotaTaskbarEvents(NativeTaskbar.GetCurrentProcessId())) {
            var callback=typeof(QuotaTaskbarEvents).GetMethod("OnEvent",BindingFlags.NonPublic|BindingFlags.Instance);
            var changed=typeof(QuotaTaskbarEvents).GetField("changed",BindingFlags.NonPublic|BindingFlags.Instance);
            callback.Invoke(ownEvents,new object[]{IntPtr.Zero,(uint)0x8004,ownForm.Handle,-4,1,(uint)0,(uint)0});
            Check(!(bool)changed.GetValue(ownEvents),"Own process child accessibility events cannot trigger taskbar layout invalidation");
        }
        var bar=new Rectangle(-1920,1032,1920,48); var tray=new Rectangle(-240,1032,240,48);
        var slot=TaskbarHost.FindSlot(bar,tray,new List<Rectangle>(),MeterLayout.Width,MeterLayout.Height,6);
        Check(slot == new Rectangle(-240-6-MeterLayout.Width,1034,MeterLayout.Width,MeterLayout.Height),"Negative monitor coordinates");
        var buttons=new List<Rectangle> { new Rectangle(-300,1032,40,48) };
        slot=TaskbarHost.FindSlot(bar,tray,buttons,MeterLayout.Width,MeterLayout.Height,6);
        Check(slot.Right <= -306 && !slot.IntersectsWith(buttons[0]),"Never overlap task buttons");
        Check(TaskbarHost.FindSlot(new Rectangle(0,0,300,48),new Rectangle(100,0,200,48),buttons,MeterLayout.Width,MeterLayout.Height,6).IsEmpty,"Hide when there is no space");
        Check(TaskbarHost.FindSlot(new Rectangle(0,0,48,1080),new Rectangle(0,900,48,180),buttons,MeterLayout.Width,MeterLayout.Height,6).IsEmpty,"Reject vertical taskbar");
        Check(TaskbarHost.FindSlot(new Rectangle(0,0,1920,2),new Rectangle(1600,0,320,2),buttons,MeterLayout.Width,MeterLayout.Height,6).IsEmpty,"Reject too-small taskbar");
        Check(TaskbarHost.FindSlot(new Rectangle(0,0,1920,48),new Rectangle(1600,0,320,48),buttons,MeterLayout.Width,0,6).IsEmpty,"Reject zero-height slot");
        Check(!TaskbarHost.ShouldClearLayoutOnBoundsChange(Rectangle.Empty,new Rectangle(0,1032,1920,48)),"Initial bounds do not clear layout");
        Check(!TaskbarHost.ShouldClearLayoutOnBoundsChange(new Rectangle(0,1032,1920,48),new Rectangle(0,1078,1920,48)),"Auto-hide slide keeps existing layout until fresh scan completes");
        Check(TaskbarHost.ShouldClearLayoutOnBoundsChange(new Rectangle(0,1032,1920,48),new Rectangle(0,1020,1920,60)),"Taskbar size change clears stale layout");
        Check(TaskbarHost.ShouldClearLayoutOnBoundsChange(new Rectangle(0,1032,1920,48),new Rectangle(1920,1032,1920,48)),"Taskbar monitor move clears stale layout");
        Check(!TaskbarHost.ShouldExpireLayout(2,scanClock,scanClock.AddMinutes(5)),"Transient scan failures or system sleep do not hide valid layout");
        Check(!TaskbarHost.ShouldExpireLayout(6,scanClock,scanClock.AddSeconds(30)),"Short failure bursts do not expire layout before grace window");
        Check(TaskbarHost.ShouldExpireLayout(5,scanClock,scanClock.AddSeconds(61)),"Repeated sustained failures eventually expire stale layout");
        var siblingTop=new IntPtr(101); var siblingOther=new IntPtr(102); var childTarget=new IntPtr(103); var siblingBelow=new IntPtr(104);
        var slotRect=new Rectangle(1400,1034,228,44);
        Check(TaskbarHost.IsOccludedBySibling(new IntPtr(1),childTarget,slotRect,
            (h,cmd) => cmd==5 ? siblingTop : h==siblingTop ? siblingOther : h==siblingOther ? childTarget : h==childTarget ? siblingBelow : IntPtr.Zero,
            h => h != siblingTop,
            h => h==siblingOther ? new Rectangle(0,1032,1920,48) : new Rectangle(0,0,10,10)),
            "Detects visible sibling covering meter slot above child in z-order");
        Check(!TaskbarHost.IsOccludedBySibling(new IntPtr(1),childTarget,slotRect,
            (h,cmd) => cmd==5 ? siblingTop : h==siblingTop ? childTarget : h==childTarget ? siblingBelow : IntPtr.Zero,
            h => true,
            h => h==siblingTop ? new Rectangle(0,1032,200,48) : new Rectangle(0,1032,1920,48)),
            "Non-overlapping siblings above and overlapping siblings below do not count as occlusion");
        var noTray=TaskbarHost.FindSlot(new Rectangle(1920,1032,1920,48),new Rectangle(3840,1032,0,48),new List<Rectangle>(),MeterLayout.Width,MeterLayout.Height,6);
        Check(noTray==new Rectangle(3840-6-MeterLayout.Width,1034,MeterLayout.Width,MeterLayout.Height),"Secondary bar without a tray uses the right edge");
        var primary=new IntPtr(1); var extra=new List<IntPtr>{ new IntPtr(2), new IntPtr(3) };
        Check(TaskbarHost.CollectBars(primary,extra,true).Count==3,"Secondary bars are included when enabled");
        Check(TaskbarHost.CollectBars(primary,extra,false).Count==1 && TaskbarHost.CollectBars(primary,extra,false)[0]==primary,"Secondary bars are omitted when disabled");
        Check(TaskbarHost.CollectBars(IntPtr.Zero,extra,true).Count==2,"Primary absence still allows secondary bars");
        float weeklySweep, shortSweep, weeklyOnlySweep;
        MeterLayout.ComputeDualSweeps(75.0, 50.0, out weeklySweep, out shortSweep, out weeklyOnlySweep);
        Check(shortSweep >= MeterLayout.MinShortVisibleDeg && weeklyOnlySweep > 0 && Math.Abs((shortSweep + weeklyOnlySweep) - weeklySweep) < 0.01f, "Dual sweeps split 5h+weekly and weekly-only portions");
        MeterLayout.ComputeDualSweeps(80.0, 0.5, out weeklySweep, out shortSweep, out weeklyOnlySweep);
        Check(shortSweep >= MeterLayout.MinShortVisibleDeg, "Non-zero remaining 5h quota keeps a clearly visible minimum arc length");
        MeterLayout.ComputeDualSweeps(80.0, 0.0, out weeklySweep, out shortSweep, out weeklyOnlySweep);
        Check(shortSweep == 0f && Math.Abs(weeklyOnlySweep - weeklySweep) < 0.01f, "Exhausted 5h quota draws zero 5h arc and keeps weekly-only arc");
        MeterLayout.ComputeDualSweeps(0.0, 50.0, out weeklySweep, out shortSweep, out weeklyOnlySweep);
        Check(weeklySweep == 0f && shortSweep == 0f && weeklyOnlySweep == 0f, "Zero remaining weekly quota leaves no active arcs");

        using (var parent=new Form()) using (var meter=new MeterControl(parent.Handle,1.5f)) {
            parent.Location=new Point(120,180);
            var handle=meter.Handle;
            Check(NativeTaskbar.GetParent(handle)==parent.Handle,"Real child parent");
            Check((NativeTaskbar.GetWindowLong(handle,-16)&0x40000000)!=0,"WS_CHILD required");
            Check((NativeTaskbar.GetWindowLong(handle,-16)&unchecked((int)0x80000000))==0,"WS_POPUP forbidden");
            Check((NativeTaskbar.GetWindowLong(handle,-20)&8)==0,"Topmost forbidden");
            using (var cover=new Panel { Bounds=new Rectangle(0,0,600,100) }) {
                parent.Size=new Size(600,100);
                parent.Controls.Add(cover);
                NativeTaskbar.ShowWindow(parent.Handle,4);
                NativeTaskbar.SetWindowPos(handle,IntPtr.Zero,20,10,228,44,0x0010|0x0040);
                NativeTaskbar.SetWindowPos(cover.Handle,IntPtr.Zero,0,0,600,100,0x0010|0x0040);
                NativeTaskbar.Rect meterRect;
                NativeTaskbar.GetWindowRect(handle,out meterRect);
                Check(TaskbarHost.IsOccludedBySibling(parent.Handle,handle,meterRect.Bounds),"Real WinForms sibling brought to front is detected as occluding");
                NativeTaskbar.SetWindowPos(handle,IntPtr.Zero,20,10,228,44,0x0010|0x0040);
                Check(!TaskbarHost.IsOccludedBySibling(parent.Handle,handle,meterRect.Bounds),"Raising meter back to HWND_TOP clears sibling occlusion");
                NativeTaskbar.ShowWindow(parent.Handle,0);
            }
            meter.Size=new Size((int)(MeterLayout.Width*1.5f),(int)(MeterLayout.Height*1.5f));
            var kimiMonthly = new QuotaRing { id="kimi", label="Kimi·月", periodLabel="月度总额度", value=85,
                pace=55, paceEstimated=true, hasShort=true, shortValue=40, shortPace=60, shortPaceEstimated=false,
                lastChangedAt=200, details=new[] { new QuotaMeter { label="月度 Code", value=90, pace=50, paceEstimated=true }, new QuotaMeter { label="周额度", value=75 } } };
            var initialRings = new[] {
                new QuotaRing { id="codex", label="Codex", value=68.75, pace=55, hasShort=true, shortValue=42.50, shortPace=64, lastChangedAt=900 },
                new QuotaRing { id="cursor-other", label="Cursor·三方", value=82.46, pace=94, hasShort=false, lastChangedAt=600 },
                new QuotaRing { id="claude", label="Claude", value=51.20, pace=100, hasShort=true, shortValue=0, shortPace=41, lastChangedAt=400 },
                new QuotaRing { id="agy:gemini", label="AGY·Gemini", value=100.00, pace=62, hasShort=true, shortValue=95.0, shortPace=76, paceEstimated=true, lastChangedAt=300 },
                kimiMonthly,
            };
            meter.SetData(new QuotaData { stale=true, rings=initialRings });
            // No Show(), message pump or WM_PAINT: initial native composition
            // must be submitted explicitly, even when Explorer owns visibility.
            NativeTaskbar.Rect beforePaint,afterPaint;
            NativeTaskbar.GetWindowRect(handle,out beforePaint);
            meter.Present();
            NativeTaskbar.GetWindowRect(handle,out afterPaint);
            Check(meter.AccessibleDescription.Contains("Codex") && meter.AccessibleDescription.Contains("68.75%") && meter.AccessibleDescription.Contains("42.50%"),"Tooltip exposes detailed weekly and 5h percentages");
            Check(meter.AccessibleDescription.Contains("周余 68.75%（匀速应余 55.0%） · 5h余 42.50%（匀速应余 64.0%）"),"Tooltip associates each pace with its own window");
            Check(meter.AccessibleDescription.Contains("AGY·Gemini  周余 100.00%（匀速应余约 62.0%） · 5h余 95.00%（匀速应余约 76.0%）"), "Tooltip labels Antigravity pace values as approximate");
            Check(meter.AccessibleDescription.Contains("Kimi·月  月度总额度剩余 85.00%（匀速应余约 55.0%） · 5h余 40.00%（匀速应余 60.0%） · 月度 Code剩余 90.00%（匀速应余约 50.0%） · 周额度剩余 75.00%"), "Kimi tooltip labels each monthly pace independently");
            Check(meter.AccessibleDescription.Contains("Cursor·三方") && meter.AccessibleDescription.Contains("82.46%"),"Tooltip exposes secondary subscriptions");
            Check(beforePaint.Bounds==afterPaint.Bounds,"Surface upload must not add the parent's offset or move the child");
            Check(meter.PresentedFrames==1,"Initial layered surface was not submitted");
            meter.Present();
            Check(meter.PresentedFrames==1,"Unchanged surface should not be uploaded again");
            var wndProc=typeof(MeterControl).GetMethod("WndProc",BindingFlags.NonPublic|BindingFlags.Instance);
            for (int i=0;i<100;i++) {
                var message=Message.Create(handle,0x0F,IntPtr.Zero,IntPtr.Zero);
                wndProc.Invoke(meter,new object[]{message});
                typeof(Control).GetMethod("OnMouseEnter",BindingFlags.NonPublic|BindingFlags.Instance).Invoke(meter,new object[]{EventArgs.Empty});
                typeof(Control).GetMethod("OnMouseLeave",BindingFlags.NonPublic|BindingFlags.Instance).Invoke(meter,new object[]{EventArgs.Empty});
            }
            Check(meter.PresentedFrames==1,"Paint/enter/leave storms must not resubmit the surface");
            meter.MarkDirty();
            meter.Present();
            Check(meter.PresentedFrames==2,"MarkDirty forces surface re-upload after hiding/showing");
            var output=Console.Out;
            using (var protocol=new StringWriter()) {
                try {
                    Console.SetOut(protocol);
                    typeof(Control).GetMethod("OnClick",BindingFlags.NonPublic|BindingFlags.Instance).Invoke(meter,new object[]{EventArgs.Empty});
                    Check(protocol.ToString()=="","Single click must not open details");
                    var doubleClick=typeof(MeterControl).GetMethod("OnMouseDoubleClick",BindingFlags.NonPublic|BindingFlags.Instance);
                    doubleClick.Invoke(meter,new object[]{new MouseEventArgs(MouseButtons.Left,2,10,10,0)});
                    doubleClick.Invoke(meter,new object[]{new MouseEventArgs(MouseButtons.Right,2,10,10,0)});
                    typeof(MeterControl).GetMethod("OnMouseUp",BindingFlags.NonPublic|BindingFlags.Instance).Invoke(meter,new object[]{new MouseEventArgs(MouseButtons.Right,1,10,10,0)});
                    var lines=protocol.ToString().Split(new[]{'\r','\n'},StringSplitOptions.RemoveEmptyEntries);
                    Check(lines.Length==2 && lines[0].Contains("open") && lines[1].Contains("menu") && lines[1].Contains("\"x\"") && lines[1].Contains("\"y\""),"Double-left opens once; right-up sends screen coordinates for the menu");
                } finally { Console.SetOut(output); }
            }

            // Mouse wheel carousel: sub-notch wait, animated mid-scroll offset, WM_MOUSEWHEEL wraparound & pinned persistence
            meter.StepSelection(-60);
            Check(meter.ActiveIndex == 0 && Math.Abs(meter.ScrollPos) < 1e-6, "Half wheel notch waits for full detent");
            meter.StepSelection(-60);
            Check(meter.ActiveIndex == 1 && meter.SelectedId == "cursor-other", "Scrolling down targets next ring");
            Check(meter.ScrollPos > 0.05 && meter.ScrollPos < 0.95 && meter.IsAnimating, "Wheel starts smooth horizontal slide instead of jumping immediately");
            float scale=1.5f; int surfaceWidth=(int)(MeterLayout.Width*scale), surfaceHeight=(int)(MeterLayout.Height*scale);
            using (var image=new Bitmap(surfaceWidth+40,192,PixelFormat.Format32bppPArgb)) using (var graphics=Graphics.FromImage(image)) {
                graphics.Clear(Color.FromArgb(115,115,115));
                for (int i=0;i<2;i++) {
                    bool light=i==1;
                    typeof(MeterControl).GetField("light",BindingFlags.NonPublic|BindingFlags.Instance).SetValue(meter,light);
                    using (var surface=new Bitmap(surfaceWidth,surfaceHeight,PixelFormat.Format32bppPArgb)) using (var g=Graphics.FromImage(surface)) {
                        meter.Render(g);
                        using (var brush=new SolidBrush(light ? Color.FromArgb(243,243,243) : Color.FromArgb(36,36,36))) graphics.FillRectangle(brush,0,i*96,surfaceWidth+40,96);
                        graphics.DrawImageUnscaled(surface,20,i*96+15);
                    }
                }
                image.Save(Path.Combine(Path.GetDirectoryName(args[0]),"taskbar-ring-scroll-mid.png"),ImageFormat.Png);
            }
            for (int f=0; f<40 && meter.IsAnimating; f++) meter.StepAnimation(0.02);
            Check(!meter.IsAnimating && Math.Abs(meter.ScrollPos - 1.0) < 1e-6, "Carousel settles cleanly on slot 1");

            var wheelDown = Message.Create(handle, 0x020A, new IntPtr(unchecked((long)((long)(-120) << 16))), IntPtr.Zero);
            wndProc.Invoke(meter, new object[]{wheelDown});
            for (int f=0; f<40 && meter.IsAnimating; f++) meter.StepAnimation(0.02);
            Check(meter.ActiveIndex == 2 && meter.SelectedId == "claude", "WM_MOUSEWHEEL steps selection smoothly");
            meter.SetData(new QuotaData { stale=true, rings = new[] {
                new QuotaRing { id="cursor-other", label="Cursor·三方", value=80.00, lastChangedAt=1000 },
                new QuotaRing { id="codex", label="Codex", value=68.75, hasShort=true, shortValue=42.50, lastChangedAt=900 },
                new QuotaRing { id="claude", label="Claude", value=51.20, hasShort=true, shortValue=0, lastChangedAt=400 },
                new QuotaRing { id="agy:gemini", label="AGY·Gemini", value=100.00, hasShort=true, shortValue=95.0, lastChangedAt=300 },
                kimiMonthly,
            }});
            Check(meter.SelectedId == "claude" && meter.ActiveIndex == 2, "Pinned ring selection survives sorted background updates");
            for (int w = 0; w < 3; w++) {
                var wheelNext = Message.Create(handle, 0x020A, new IntPtr(unchecked((long)((long)(-120) << 16))), IntPtr.Zero);
                wndProc.Invoke(meter, new object[]{wheelNext});
            }
            for (int f=0; f<50 && meter.IsAnimating; f++) meter.StepAnimation(0.02);
            Check(meter.ActiveIndex == 0 && meter.SelectedId == "cursor-other" && Math.Abs(meter.ScrollPos) < 1e-6, "Scrolling past last wraps cleanly back to index 0 and resumes auto-follow");
            meter.SetData(new QuotaData { stale=true, rings = initialRings });
            Check(meter.ActiveIndex == 0 && meter.SelectedId == "codex", "Unpinned ring automatically follows top-ranked subscription");

            // Capture settled 3-ring view (Codex 5h+weekly, Cursor·三方 single blue, Claude weekly-only indigo) in dark & light themes
            using (var image=new Bitmap(surfaceWidth+40,192,PixelFormat.Format32bppPArgb)) using (var graphics=Graphics.FromImage(image)) {
                graphics.Clear(Color.FromArgb(115,115,115));
                for (int i=0;i<2;i++) {
                    bool light=i==1;
                    typeof(MeterControl).GetField("light",BindingFlags.NonPublic|BindingFlags.Instance).SetValue(meter,light);
                    using (var surface=new Bitmap(surfaceWidth,surfaceHeight,PixelFormat.Format32bppPArgb)) using (var g=Graphics.FromImage(surface)) {
                        meter.Render(g);
                        Check(surface.GetPixel(0,0).A <= 1,"Background must preserve taskbar acrylic");
                        int shortPixels = CountRingPixels(surface, p => p.A > 180 && p.G > p.R + 20 && p.B > 100);
                        int weekOnlyPixels = CountRingPixels(surface, p => p.A > 180 && p.B > p.G + 30 && p.B > p.R + 40);
                        int singleBluePixels = CountRingPixels(surface, p => p.A > 180 && p.B > 170 && p.R < 100);
                        Check(shortPixels > 20 && weekOnlyPixels > 20 && singleBluePixels > 20, "Three visible rings draw distinct 5h+weekly, weekly-only, and single-window colors");
                        var codex = MeterLayout.SlotRingBounds(MeterLayout.SidePad * scale, scale);
                        Check(HasPaceInk(surface, codex, codex.Width / 2, -90 + 360 * 0.55, light), "Weekly pace tick renders at the full-ring angle");
                        Check(HasPaceInk(surface, codex, codex.Width / 2 - 2.7f * scale, -90 + 108 * 0.64, light), "5h pace dot renders on the inner edge at the short-arc angle");
                        var claude = MeterLayout.SlotRingBounds((MeterLayout.SidePad + 2 * MeterLayout.SlotWidth) * scale, scale);
                        Check(HasPaceInk(surface, claude, claude.Width / 2, -90, light), "A 100% pace tick remains visible at the top of the ring");
                        using (var brush=new SolidBrush(light ? Color.FromArgb(243,243,243) : Color.FromArgb(36,36,36))) graphics.FillRectangle(brush,0,i*96,surfaceWidth+40,96);
                        graphics.DrawImageUnscaled(surface,20,i*96+15);
                    }
                }
                image.Save(args[0],ImageFormat.Png);
            }

            // Check tiny remaining 5h quota still produces clearly visible short-window colored pixels
            meter.SetData(new QuotaData { rings=new[] {
                new QuotaRing { id="codex", label="Codex", value=80.00, hasShort=true, shortValue=0.50, lastChangedAt=900 },
            }});
            using (var surface=new Bitmap(surfaceWidth,surfaceHeight,PixelFormat.Format32bppPArgb)) using (var g=Graphics.FromImage(surface)) {
                typeof(MeterControl).GetField("light",BindingFlags.NonPublic|BindingFlags.Instance).SetValue(meter,false);
                meter.Render(g);
                int tinyShortPixels = CountRingPixels(surface, p => p.A > 180 && p.R > 200 && p.G > 90 && p.B < 100);
                Check(tinyShortPixels > 12, "Even tiny remaining 5h quota renders clearly visible colored arc pixels");
                var codex = MeterLayout.SlotRingBounds((MeterLayout.SidePad + MeterLayout.SlotWidth) * scale, scale);
                Check(!HasPaceInk(surface, codex, codex.Width / 2, -90, false), "Missing pace leaves the ring without a default tick");
            }

            var legacyRows = new[] { new QuotaRow { label="Legacy quota", meters=new[] { new QuotaMeter { value=90 } } } };
            meter.SetData(new QuotaData { rows=legacyRows });
            Check(meter.AccessibleDescription.Contains("Legacy quota"), "Row-only payloads still show their fallback ring");
            meter.SetData(new QuotaData { rows=legacyRows, rings=new QuotaRing[0] });
            Check(!meter.AccessibleDescription.Contains("Legacy quota"), "An empty ring list must not resurrect an excluded row");
        }
        Console.WriteLine("Native layout, child styles and transparent dark/light ring rendering passed.");
        return 0;
        } catch (Exception ex) {
            Console.Error.WriteLine(ex.GetType().FullName + ": " + ex.Message);
            return 1;
        }
    }
}
