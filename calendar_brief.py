"""Read today's private plan for the Windows sign-in reminder."""
import base64
import datetime as dt
import getpass
import hmac
import http.client
import json
import os
from pathlib import Path
import sqlite3

from apps.bitcoin.alert_email import _dpapi
from calendar_store import read_month

ROOT = Path(__file__).resolve().parent
KEY_FILE = ROOT / ".local" / "calendar-reminder.dpapi"
CLOUD = "https://xhyc.pages.dev/#calendar"
LOCAL = "http://127.0.0.1:8780/#calendar"


def _sign(secret, message):
    return base64.urlsafe_b64encode(hmac.digest(secret, message.encode("ascii"), "sha256")).rstrip(b"=")


def configure(owner_key):
    """Store only the calendar-specific derivation, never a terminal login."""
    if not isinstance(owner_key, str) or not 24 <= len(owner_key) <= 256:
        raise ValueError("无效的终端访问码")
    key = _sign(owner_key.encode("utf-8"), "xhy/calendar/today/read-only/v1")
    protected = _dpapi(key)
    KEY_FILE.parent.mkdir(parents=True, exist_ok=True)
    temp = KEY_FILE.with_suffix(".tmp")
    temp.write_bytes(protected)
    os.replace(temp, KEY_FILE)


def _cloud_today(date):
    key = _dpapi(KEY_FILE.read_bytes(), decrypt=True)
    token = _sign(key, date).decode("ascii")
    conn = http.client.HTTPSConnection("xhyc.pages.dev", timeout=8)
    try:
        conn.request("GET", "/api/calendar/brief", headers={
            "Accept": "application/json", "Authorization": "Bearer " + token})
        response = conn.getresponse()
        if response.status == 401:
            raise PermissionError()
        if response.status != 200:
            raise OSError()
        data = json.loads(response.read(131073))
        if (not isinstance(data, dict) or data.get("date") != date or
                not isinstance(data.get("special"), str) or not isinstance(data.get("tasks"), list)
                or not all(isinstance(t, dict) and isinstance(t.get("text"), str)
                           and type(t.get("done")) is bool for t in data["tasks"])):
            raise ValueError()
        return data
    finally:
        conn.close()


def load_brief(date):
    if dt.date.fromisoformat(date).isoformat() != date:
        raise ValueError("无效的日期")
    warnings = []
    local, cloud = {}, {}
    try:
        local = read_month(date[:7])["days"].get(date, {})
    except (OSError, sqlite3.Error, ValueError):
        warnings.append("本机计划暂时无法读取。")
    if KEY_FILE.exists():
        try:
            cloud = _cloud_today(date)
        except (PermissionError, RuntimeError):
            warnings.append("云端提醒授权失效，请重新配置。")
        except (OSError, http.client.HTTPException, ValueError):
            warnings.append("云端计划暂时无法同步。")
    elif not local:
        warnings.append("未连接云端，仅显示本机计划。")

    # A generated copy must not undo an edit, completion or deletion on the other device.
    if cloud and local.get("revision") == 0:
        local = {}
    elif cloud.get("weekly") and local.get("revision", 0) > 0:
        cloud = {}

    # Preserve intentional duplicates in a single list. A matching local copy
    # of a cloud plan must not create two identical reminder entries.
    tasks = list(cloud.get("tasks", []))
    texts = {t["text"] for t in tasks}
    recurring = {t["id"] for t in tasks if t["id"].startswith("weekly_")}
    tasks.extend(t for t in local.get("tasks", []) if t["text"] not in texts and t["id"] not in recurring)
    special = " · ".join(dict.fromkeys(x["special"] for x in (cloud, local) if x.get("special")))
    local_only = (local.get("tasks") or local.get("special")) and not (cloud.get("tasks") or cloud.get("special"))
    return {"tasks": tasks, "special": special, "warning": " ".join(warnings),
            "url": LOCAL if local_only else CLOUD}


if __name__ == "__main__":
    configure(getpass.getpass("个人终端访问码（仅用于生成日历只读凭据） "))
    print("已为当前 Windows 用户配置日历提醒。")
