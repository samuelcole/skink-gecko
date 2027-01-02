"""What the system says is on the screen, and closing a window as a person does.
Nothing here asks Firefox."""

import json
import subprocess
import sys
import threading
import time

LOOK = 0.015  # seconds between looks


class Base:
    def __init__(self, place):
        self.place, self.changes, self.now, self.going = place, [], [], False

    def watch(self, pid):
        self.pid, self.going = pid, True
        self.thread = threading.Thread(target=self.run, daemon=True)
        self.thread.start()

    def saw(self, windows):
        if windows != self.now:
            self.now = windows
            self.changes.append({"t": time.time(), "windows": windows})

    def run(self):
        while self.going:
            self.saw(self.windows())
            time.sleep(LOOK)

    def look(self, label, expected):
        seen = list(self.now)
        picture = f"{self.place}-{label}.png"
        try:
            self.picture(picture)
        except Exception as error:
            picture = str(error)[:200]
        return {"windows": seen, "as_expected": bool(seen) == expected, "picture": picture}

    def close(self, keys):
        before = list(self.now)
        for name, way in (self.by_keys if keys else self.by_button)():
            way()
            for _ in range(30):
                time.sleep(0.1)
                if self.now != before:
                    return name
        return "nothing closed it"

    def stop(self):
        self.going = False


class Mac(Base):
    # On screen, at the ordinary window level, and not see-through.
    WATCH = """
    ObjC.import("CoreGraphics"); ObjC.import("Foundation"); ObjC.import("AppKit");
    function run([pid, look]) {
      const out = $.NSFileHandle.fileHandleWithStandardOutput;
      let before = null;
      for (;;) {
        const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1, 0))) ?? [];
        const mine = list.filter(w => w.kCGWindowOwnerPID == pid && w.kCGWindowAlpha > 0 && w.kCGWindowLayer < 20)
          .map(w => [w.kCGWindowNumber, w.kCGWindowLayer, w.kCGWindowBounds.X, w.kCGWindowBounds.Y, w.kCGWindowBounds.Width, w.kCGWindowBounds.Height]);
        const now = JSON.stringify(mine);
        if (now !== before) out.writeData($(now + "\\n").dataUsingEncoding(4));
        before = now;
        $.NSThread.sleepForTimeInterval(+look);
      }
    }"""
    CLICK = """
    ObjC.import("CoreGraphics");
    function run([x, y]) {
      for (const type of [5, 1, 2]) {
        $.CGEventPost(0, $.CGEventCreateMouseEvent(null, type, { x: +x, y: +y }, 0));
        delay(0.1);
      }
    }"""
    KEYS = """
    ObjC.import("CoreGraphics");
    function run([pid]) {
      for (const down of [true, false]) {
        const e = $.CGEventCreateKeyboardEvent(null, 13, down);
        $.CGEventSetFlags(e, 0x100000);
        $.CGEventPost(0, e);
        delay(0.05);
      }
    }"""
    ABOUT = """
    ObjC.import("AppKit");
    function run([pid]) {
      const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(+pid);
      return JSON.stringify({ dock: app.activationPolicy == 0, hidden: app.hidden, front: app.active });
    }"""

    def script(self, source, *args):
        return subprocess.run(["osascript", "-l", "JavaScript", "-e", source, *map(str, args)], capture_output=True, text=True, timeout=30)

    def run(self):
        self.child = subprocess.Popen(["osascript", "-l", "JavaScript", "-e", self.WATCH, str(self.pid), str(LOOK)], stdout=subprocess.PIPE, text=True)
        for line in self.child.stdout:
            self.saw(json.loads(line))

    def look(self, label, expected):
        about = self.script(self.ABOUT, self.pid)
        return {**super().look(label, expected), "app": about.stdout.strip() or about.stderr.strip()[:200]}

    def picture(self, path):
        subprocess.run(["screencapture", "-x", path], check=True, timeout=20)

    def by_button(self):
        _, _, x, y, *_ = max(self.now, key=lambda w: w[4] * w[5])
        yield "a click on the red button", lambda: self.script(self.CLICK, x + 20, y + 15)
        yield "the red button, pressed through Accessibility", lambda: print(self.script(f"""
          function run() {{
            const app = Application("System Events").processes.whose({{ unixId: {self.pid} }})[0];
            app.windows[0].buttons.whose({{ subrole: "AXCloseButton" }})[0].click();
          }}""").stderr, flush=True)

    def by_keys(self):
        yield "Command-W", lambda: self.script(self.KEYS, self.pid)

    def stop(self):
        self.child.kill()


class Linux(Base):
    def __init__(self, place):
        super().__init__(place)
        from Xlib import X, display
        self.X, self.display = X, display.Display()
        self.root = self.display.screen().root
        self.root.change_attributes(event_mask=X.SubstructureNotifyMask)
        self.maps = []

    def watch(self, pid):
        self.others = {w[0] for w in self.windows()}  # the window manager's own
        super().watch(pid)

    def windows(self):
        seen = []
        while self.display.pending_events():
            event = self.display.next_event()
            if event.type == self.X.MapNotify:
                try:
                    g = event.window.get_geometry()
                    size = [g.width, g.height]
                except Exception:
                    size = None  # gone already
                if size is None or min(size) > 10:
                    self.changes.append({"t": time.time(), "mapped": event.window.id, "size": size})
        for w in self.root.query_tree().children:
            try:
                if w.get_attributes().map_state == self.X.IsViewable:
                    g = w.get_geometry()
                    if min(g.width, g.height) > 10 and g.x + g.width > 0 and g.y + g.height > 0 and w.id not in getattr(self, "others", ()):
                        seen.append([w.id, g.x, g.y, g.width, g.height])
            except Exception:
                pass  # gone between the two calls
        return seen

    def client(self):
        return subprocess.run(["xdotool", "search", "--onlyvisible", "--class", "skink|firefox"], capture_output=True, text=True).stdout.split()

    def look(self, label, expected):
        listed = subprocess.run(["wmctrl", "-l"], capture_output=True, text=True).stdout.strip()
        return {**super().look(label, expected), "task_bar": listed}

    def picture(self, path):
        subprocess.run(["import", "-window", "root", path], check=True, timeout=20)

    def by_button(self):
        # What a window manager's close button sends, sent by the window manager.
        last = self.client()[-1:]
        yield "the window manager's close", lambda: subprocess.run(["wmctrl", "-i", "-c", hex(int(last[0]))])

    def by_keys(self):
        last = self.client()[-1:]
        def press():
            subprocess.run(["xdotool", "windowactivate", "--sync", *last], timeout=10)
            subprocess.run(["xdotool", "key", "alt+F4"])
        yield "Alt-F4", press


class Windows(Base):
    def __init__(self, place):
        super().__init__(place)
        import ctypes
        from ctypes import wintypes
        self.c, self.w, self.user, self.dwm = ctypes, wintypes, ctypes.windll.user32, ctypes.windll.dwmapi
        self.user.SetProcessDPIAware()
        self.each = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
        self.user.GetForegroundWindow.restype = wintypes.HWND
        self.user.EnumWindows.argtypes = [self.each, wintypes.LPARAM]

    def watch(self, pid):
        self.pids, self.checked = {pid}, 0
        super().watch(pid)

    def windows(self):
        import psutil
        if time.time() - self.checked > 1:  # the launcher starts the browser
            try:
                self.pids = {self.pid, *(p.pid for p in psutil.Process(self.pid).children(recursive=True))}
            except psutil.Error:
                pass
            self.checked = time.time()
        seen = []

        def one(hwnd, _):
            owner, box, cloaked = self.w.DWORD(), self.w.RECT(), self.w.DWORD()
            self.user.GetWindowThreadProcessId(self.w.HWND(hwnd), self.c.byref(owner))
            if owner.value in self.pids and self.user.IsWindowVisible(self.w.HWND(hwnd)):
                self.user.GetWindowRect(self.w.HWND(hwnd), self.c.byref(box))
                self.dwm.DwmGetWindowAttribute(self.w.HWND(hwnd), 14, self.c.byref(cloaked), 4)
                if box.right - box.left > 10 and box.bottom - box.top > 10:
                    seen.append([hwnd, box.left, box.top, box.right - box.left, box.bottom - box.top, cloaked.value])
            return True
        self.user.EnumWindows(self.each(one), 0)
        return sorted(seen)

    def picture(self, path):
        from PIL import ImageGrab
        ImageGrab.grab().save(path)

    def front(self):
        hwnd = max(self.now, key=lambda w: w[3] * w[4])[0]
        self.user.ShowWindow(self.w.HWND(hwnd), 5)
        self.user.keybd_event(0x12, 0, 0, 0), self.user.keybd_event(0x12, 0, 2, 0)  # lets another program take the front
        self.user.SetForegroundWindow(self.w.HWND(hwnd))
        time.sleep(0.5)
        return hwnd

    def by_button(self):
        hwnd = self.front()
        class Bar(self.c.Structure):
            _fields_ = [("size", self.w.DWORD), ("bar", self.w.RECT), ("state", self.w.DWORD * 6), ("box", self.w.RECT * 6)]
        bar = Bar(size=self.c.sizeof(Bar))
        self.user.SendMessageW(self.w.HWND(hwnd), 0x033F, 0, self.c.byref(bar))  # WM_GETTITLEBARINFOEX
        button = bar.box[5]

        def click():
            self.user.SetCursorPos((button.left + button.right) // 2, (button.top + button.bottom) // 2)
            time.sleep(0.2)
            self.user.mouse_event(2, 0, 0, 0, 0), self.user.mouse_event(4, 0, 0, 0, 0)
        if button.right > button.left:
            yield "a click on the X", click
        yield "the system menu's Close", lambda: self.user.PostMessageW(self.w.HWND(hwnd), 0x0112, 0xF060, 0)

    def by_keys(self):
        self.front()
        def press():
            for key, up in ((0x12, 0), (0x73, 0), (0x73, 2), (0x12, 2)):
                self.user.keybd_event(key, 0, up, 0)
        yield "Alt-F4", press


Screen = Mac if sys.platform == "darwin" else Windows if sys.platform == "win32" else Linux
