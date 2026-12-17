"""Private day plans for the loopback server and the Windows reminder."""
from contextlib import closing
import datetime as dt
import json
from pathlib import Path
import re
import sqlite3


DEFAULT_PATH = Path(__file__).resolve().parent / ".local" / "calendar.sqlite3"
SCHEMA = ("CREATE TABLE IF NOT EXISTS calendar_days "
          "(day TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision>0), plan TEXT NOT NULL)")
WEEKLY_SCHEMA = "CREATE TABLE IF NOT EXISTS calendar_weekly (effective TEXT PRIMARY KEY, week TEXT NOT NULL)"
MAX_BODY = 128 * 1024


class InvalidPlan(ValueError):
    pass


class RevisionConflict(Exception):
    pass


def _valid_month(month):
    return (isinstance(month, str) and re.fullmatch(r"[0-9]{4}-(?:0[1-9]|1[0-2])", month)
            and "1901-01" <= month <= "2099-12")


def _valid_date(day):
    if not isinstance(day, str) or len(day) != 10 or not _valid_month(day[:7]):
        return False
    try:
        return dt.date.fromisoformat(day).isoformat() == day
    except ValueError:
        return False


def _line(value, limit):
    if (not isinstance(value, str) or re.search(r"[\x00-\x1f\x7f\ud800-\udfff]", value)
            or len(value.strip()) > limit):
        raise InvalidPlan()
    return value.strip()


def _normalize_plan(value):
    if (not isinstance(value, dict) or not isinstance(value.get("tasks"), list)
            or len(value["tasks"]) > 50):
        raise InvalidPlan()
    tasks, ids = [], set()
    for task in value["tasks"]:
        if (not isinstance(task, dict) or set(task) != {"id", "text", "done"}
                or not isinstance(task["id"], str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", task["id"])
                or task["id"] in ids or not isinstance(task["done"], bool)):
            raise InvalidPlan()
        ids.add(task["id"])
        text = _line(task["text"], 200)
        if not text:
            raise InvalidPlan()
        tasks.append({"id": task["id"], "text": text, "done": task["done"]})
    return {"tasks": tasks, "special": _line(value.get("special"), 40)}


def _weekly_defaults(db, month):
    """Generate revision-zero tasks. Saved days, including cleared days, override them."""
    first, last = month + "-01", month + "-31"
    rows = db.execute("""SELECT effective, week FROM calendar_weekly
        WHERE effective BETWEEN ? AND ? OR effective=(SELECT MAX(effective) FROM calendar_weekly WHERE effective<?)
        ORDER BY effective""", (first, last, first))
    rules = []
    for effective, raw in rows:
        week = json.loads(raw)
        if (not _valid_date(effective) or not isinstance(week, list) or len(week) != 7
                or not all(isinstance(items, list) for items in week)):
            raise InvalidPlan()
        rules.append((effective, week))
    days = {}
    if not rules:
        return days
    cursor = dt.date.fromisoformat(first)
    rule = 0
    while cursor.isoformat() <= last:
        day = cursor.isoformat()
        while rule + 1 < len(rules) and rules[rule + 1][0] <= day:
            rule += 1
        effective, week = rules[rule]
        if day >= effective and week[cursor.weekday()]:
            tasks = [{"id": f"weekly_{day}_{i}", "text": text, "done": False}
                     for i, text in enumerate(week[cursor.weekday()])]
            days[day] = {"revision": 0, **_normalize_plan({"tasks": tasks, "special": ""})}
        cursor += dt.timedelta(days=1)
    return days


def read_month(month, path=DEFAULT_PATH):
    if not _valid_month(month):
        raise InvalidPlan()
    days = {}
    if path.exists():
        with closing(sqlite3.connect(path)) as db:
            db.execute(SCHEMA)
            db.execute(WEEKLY_SCHEMA)
            days = _weekly_defaults(db, month)
            rows = db.execute("SELECT day, revision, plan FROM calendar_days WHERE day BETWEEN ? AND ? ORDER BY day",
                              (month + "-01", month + "-31"))
            for day, revision, raw in rows:
                if not _valid_date(day) or type(revision) is not int or not 0 < revision < 2**53:
                    raise ValueError("Invalid calendar record")
                try:
                    days[day] = {"revision": revision, **_normalize_plan(json.loads(raw))}
                except (ValueError, RecursionError) as error:
                    raise ValueError("Invalid calendar plan") from error
    return {"month": month, "days": days}


def save_day(value, path=DEFAULT_PATH):
    if (not isinstance(value, dict) or set(value) != {"date", "revision", "tasks", "special"}
            or not _valid_date(value["date"]) or type(value["revision"]) is not int
            or not 0 <= value["revision"] < 2**53 - 1):
        raise InvalidPlan()
    day, revision = value["date"], value["revision"]
    plan = _normalize_plan(value)
    raw = json.dumps(plan, ensure_ascii=False)
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute(SCHEMA)
        if revision == 0:
            result = db.execute("INSERT OR IGNORE INTO calendar_days(day, revision, plan) VALUES(?, 1, ?)", (day, raw))
        else:
            result = db.execute("UPDATE calendar_days SET revision=revision+1, plan=? WHERE day=? AND revision=?",
                                (raw, day, revision))
        if result.rowcount != 1:
            raise RevisionConflict()
    return {"date": day, "revision": revision + 1, **plan}
