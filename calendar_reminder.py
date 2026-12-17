"""Current-user Windows sign-in reminder. The only local marker is a Beijing date."""
import argparse
import datetime as dt
import json
import os
from pathlib import Path
from queue import Empty, Queue
import shutil
import subprocess
import threading

from server import BEIJING, ROOT
from services import hidden_python, startup_lock


MARKER = ROOT / ".local" / "calendar-reminder.last"
CLOUD = "https://xhyc.pages.dev/#calendar"
LOCAL = "http://127.0.0.1:8780/#calendar"
NO_CONSOLE = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def set_startup(enabled):
    """Install for this interactive user only, with logon as a fallback on managed PCs."""
    if os.name != "nt":
        raise OSError("需要 Windows。")
    shell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    script = """
    $ErrorActionPreference = 'Stop'
    $shell = New-Object -ComObject WScript.Shell
    $path = Join-Path ([Environment]::GetFolderPath('Startup')) 'XHY Calendar.lnk'
    $link = $shell.CreateShortcut($path)
    if ((Test-Path -LiteralPath $path) -and $link.Arguments -ne $env:XHY_CAL_ARGS) {
        throw 'A different XHY Calendar shortcut already exists.'
    }
    $user = [Security.Principal.WindowsIdentity]::GetCurrent()
    $name = 'XHY Calendar ' + $user.User.Value
    $installed = $false
    try {
        $service = New-Object -ComObject Schedule.Service
        $service.Connect()
        $folder = $service.GetFolder([string][char]92)
        $old = $folder.GetTasks(1) | Where-Object { $_.Name -eq $name }
        if ($old -and $old.Definition.Actions.Item(1).Arguments -ne $env:XHY_CAL_ARGS) {
            throw 'A different XHY Calendar task already exists.'
        }
        if ($env:XHY_CAL_ENABLED -eq '1') {
            $task = $service.NewTask(0)
            $task.RegistrationInfo.Description = 'XHY Calendar daily reminder'
            $task.Principal.UserId = $user.Name
            $task.Principal.LogonType = 3
            $task.Principal.RunLevel = 0
            $task.Settings.DisallowStartIfOnBatteries = $false
            $task.Settings.StopIfGoingOnBatteries = $false
            $task.Settings.MultipleInstances = 2
            $login = $task.Triggers.Create(9)
            $login.UserId = $user.Name
            $unlock = $task.Triggers.Create(11)
            $unlock.UserId = $user.Name
            $unlock.StateChange = 8
            $action = $task.Actions.Create(0)
            $action.Path = $env:XHY_CAL_PY
            $action.Arguments = $env:XHY_CAL_ARGS
            $action.WorkingDirectory = $env:XHY_CAL_ROOT
            $null = $folder.RegisterTaskDefinition($name, $task, 6, $user.Name, $null, 3)
            $installed = $true
        } elseif ($old) {
            $folder.DeleteTask($name, 0)
        }
    } catch {
        if ($old) { throw }
        Write-Warning 'Task Scheduler unavailable. Using the current-user logon shortcut only.'
    }
    if ($env:XHY_CAL_ENABLED -eq '1' -and !$installed) {
        $link.TargetPath = $env:XHY_CAL_PY
        $link.Arguments = $env:XHY_CAL_ARGS
        $link.WorkingDirectory = $env:XHY_CAL_ROOT
        $link.Description = 'XHY Calendar'
        $link.Save()
    } elseif (Test-Path -LiteralPath $path) {
        Remove-Item -LiteralPath $path
    }
    """
    env = dict(os.environ, XHY_CAL_PY=hidden_python(), XHY_CAL_ROOT=str(ROOT),
               XHY_CAL_ARGS=subprocess.list2cmdline([str(Path(__file__).resolve())]),
               XHY_CAL_ENABLED="1" if enabled else "0")
    subprocess.run([str(shell), "-NoProfile", "-NonInteractive", "-Command", script],
                   check=True, env=env, creationflags=NO_CONSOLE, timeout=15)


def day_info(day):
    """Use the same bundled festivals, solar terms and holiday exceptions offline."""
    node = shutil.which("node")
    if not node:
        return None
    try:
        script = ("require(process.argv[1]);process.stdout.write(JSON.stringify("
                  "globalThis.XhyCalendarDays.info(process.argv[2])))")
        result = subprocess.run([node, "-e", script, str(ROOT / "frontend/calendar-days.js"),
                                 day.isoformat()], stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, timeout=5, check=True,
                                creationflags=NO_CONSOLE)
        return json.loads(result.stdout)
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def details(day, info, brief):
    """Build the reminder without depending on a Windows display."""
    notes = []
    if brief.get("special"):
        notes.append(brief["special"])
    if info:
        notes.extend(info["festivals"])
        if info["rest"] in ("休", "班"):
            notes.append("放假" if info["rest"] == "休" else "调休上班")
    if day.weekday() == 5:
        notes.append("无社交媒体日")
    warning = brief.get("warning", "")
    if not info:
        warning = ("节日数据未加载。 " + warning).strip()
    tasks = sorted(brief.get("tasks", []), key=lambda task: task["done"])
    return " · ".join(dict.fromkeys(notes)), tasks, warning


def read_brief(date):
    try:
        from calendar_brief import load_brief
        return load_brief(date)
    except Exception:
        # Never put provider errors (which may contain private URLs) on screen.
        return {"warning": "暂时无法读取今日计划，请检查网络连接。"}


def dark_mode():
    try:
        import winreg
        key = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key) as handle:
            return winreg.QueryValueEx(handle, "AppsUseLightTheme")[0] == 0
    except (ImportError, OSError):
        return False


class Panel:
    """Keep networking off the GUI thread, including at sign-in."""
    def __init__(self, window, day, info):
        self.day, self.info = day, info
        self.window = window
        self.pending = Queue()
        self.attempt = 0
        window.retry.clicked.connect(self.refresh)
        self.render({})

    def render(self, brief):
        notes, tasks, warning = details(self.day, self.info, brief)
        url = brief.get("url")
        self.window.update_plan(notes, tasks, warning, url if url in (LOCAL, CLOUD) else CLOUD,
                                loading=not brief)

    def refresh(self):
        self.window.retry.hide()
        self.attempt += 1
        threading.Thread(target=lambda: self.pending.put(read_brief(self.day.isoformat())),
                         daemon=True).start()
        self.window.after(100, self.poll)

    def poll(self):
        try:
            brief = self.pending.get_nowait()
        except Empty:
            self.window.after(100, self.poll)
            return
        self.render(brief)
        if brief.get("warning"):
            if self.attempt <= 2:
                self.window.after(self.attempt * 5000, self.refresh)
            else:
                self.window.retry.show()


def show(day, on_visible):
    from calendar_notification import QApplication, Notification
    app = QApplication([])
    info = day_info(day)
    window = Notification(day, info, dark_mode())
    panel = Panel(window, day, info)
    window.present(on_visible)
    window.after(380, panel.refresh)
    app.exec()


def remind(preview=False, now=None, marker=MARKER):
    day = (now or dt.datetime.now(BEIJING)).astimezone(BEIJING).date()
    if not preview:
        try:
            if marker.read_text(encoding="ascii") == day.isoformat():
                return
        except (OSError, UnicodeError):
            pass

    def visible():
        if not preview:
            try:
                marker.parent.mkdir(parents=True, exist_ok=True)
                marker.write_text(day.isoformat(), encoding="ascii")
            except OSError:
                pass
    show(day, visible)


def main(argv=None):
    parser = argparse.ArgumentParser(description="个人终端 · 今日提醒")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--install-startup", action="store_true")
    group.add_argument("--remove-startup", action="store_true")
    group.add_argument("--preview", action="store_true")
    args = parser.parse_args(argv)
    if args.install_startup or args.remove_startup:
        set_startup(args.install_startup)
        return
    try:
        with startup_lock("XHYCalendarReminder", timeout=0):
            remind(preview=args.preview)
    except RuntimeError:
        pass  # An existing reminder owns the window.


if __name__ == "__main__":
    main()
