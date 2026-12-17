"""Loopback calendar tests using an isolated SQLite store."""
from concurrent.futures import ThreadPoolExecutor
import http.client
import json
from pathlib import Path
import tempfile
import sqlite3
import threading
import unittest

import calendar_store
import server


TASK = {"id": "task-1", "text": "归还图书 📚", "done": False}
PLAN = {"date": "2028-02-29", "revision": 0, "tasks": [TASK], "special": "纪念日"}
MONTH_URL = "/api/calendar?month=2028-02"


class CalendarTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        config = server.Config(port=0)
        self.path = config.calendar_path = Path(directory.name) / ".local" / "calendar.sqlite3"
        self.portal = server.TerminalServer(config)
        self.addCleanup(self.portal.server_close)
        thread = threading.Thread(target=self.portal.serve_forever, kwargs={"poll_interval": .02}, daemon=True)
        thread.start()
        self.addCleanup(self.portal.shutdown)

    def request(self, path=MONTH_URL, data=None, headers=None):
        port = self.portal.server_port
        opts = {"Origin": "http://127.0.0.1:%d" % port, "X-Terminal-Request": "1",
                "Content-Type": "application/json", **(headers or {})}
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=4)
        try:
            payload = data if data is None or isinstance(data, bytes) else json.dumps(data).encode("utf-8")
            connection.request("GET" if data is None else "PUT", path, payload, opts)
            response = connection.getresponse()
            self.assertEqual(response.getheader("Cache-Control"), "no-store")
            return response.status, json.loads(response.read())
        finally:
            connection.close()

    def put(self, plan, headers=None):
        return self.request("/api/calendar", plan, headers)

    def test_month_reads_are_isolated_and_persist_edits_for_the_reminder(self):
        self.assertEqual(self.request(), (200, {"month": "2028-02", "days": {}}))
        self.assertFalse(self.path.exists())
        self.assertEqual(self.put(PLAN), (200, dict(PLAN, revision=1)))
        self.assertEqual(self.put(dict(PLAN, date="2028-03-01"))[0], 200)
        edited = dict(PLAN, revision=1, tasks=[dict(TASK, done=True)])
        self.assertEqual(self.put(edited), (200, dict(edited, revision=2)))
        data = calendar_store.read_month("2028-02", self.path)
        self.assertEqual(data["days"], {PLAN["date"]: {"revision": 2, "tasks": edited["tasks"], "special": "纪念日"}})
        self.assertEqual(self.request(), (200, data))
        self.assertEqual(self.request("/.local/calendar.sqlite3")[0], 404)

    def test_parallel_saves_and_clears_are_guarded_by_revision(self):
        with ThreadPoolExecutor(max_workers=2) as pool:
            for revision in [0, 1]:
                plans = [dict(PLAN, revision=revision, special=label) for label in ["约定", "纪念日"]]
                self.assertEqual(sorted(status for status, _ in pool.map(self.put, plans)), [200, 409])
        self.assertEqual(self.put(dict(PLAN, revision=2, special="", tasks=[]))[0], 200)
        self.assertEqual(self.put(PLAN)[0], 409)
        self.assertEqual(self.request()[1]["days"][PLAN["date"]], {"revision": 3, "tasks": [], "special": ""})

    def test_bad_origins_bad_requests_and_invalid_dates_are_rejected_before_writing(self):
        # Header-only rejections must happen before reading or parsing a body.
        # Unread request bodies can reset the connection on Windows.
        for headers in [{"Origin": "https://example.org"}, {"Sec-Fetch-Site": "cross-site"},
                        {"X-Terminal-Request": "0"}, {"Origin": ""}]:
            self.assertEqual(self.put(b"", headers)[0], 403)
        self.assertEqual(self.put(b"", {"Content-Type": "text/plain"})[0], 400)
        self.assertEqual(self.request("/api/overview", b"")[0], 405)
        self.assertEqual(self.request(MONTH_URL, b"")[0], 400)
        self.assertEqual(self.put(dict(PLAN, special="x" * 131072))[0], 413)
        for month in ["1900-01", "2099-13", "2100-01", "2028-2", "2028-02&month=2028-02", ""]:
            self.assertEqual(self.request("/api/calendar?month=" + month)[0], 400)
        for fields in [{"date": "2026-02-29"}, {"date": "2028-04-31"}, {"date": "2028-2-2"},
                       {"revision": False}, {"revision": -1}, {"special": "节" * 41}, {"special": "\ud800"},
                       {"tasks": [TASK, TASK]}, {"tasks": [dict(TASK, done=0)]}, {"tasks": [dict(TASK, text="  ")]},
                       {"tasks": [dict(TASK, text="🎉" * 201)]}, {"tasks": [dict(TASK, id="a b")]},
                       {"tasks": [dict(TASK, id=str(i)) for i in range(51)]}]:
            self.assertEqual(self.put(dict(PLAN, **fields))[0], 400, fields)
        self.assertFalse(self.path.exists())

    def test_weekly_defaults_and_per_day_exceptions(self):
        self.path.parent.mkdir()
        week = [["A"], ["B", "C"], ["D"], ["E"], ["F"], ["G"], []]
        db = sqlite3.connect(self.path)
        self.addCleanup(db.close)
        db.execute(calendar_store.WEEKLY_SCHEMA)
        db.execute("INSERT INTO calendar_weekly VALUES (?,?)", ("2027-12-31", json.dumps(week)))
        db.commit()
        dec = calendar_store.read_month("2027-12", self.path)["days"]
        self.assertEqual(list(dec), ["2027-12-31"])
        self.assertEqual(dec["2027-12-31"]["tasks"][0]["text"], "F")
        jan = calendar_store.read_month("2028-01", self.path)["days"]
        self.assertNotIn("2028-01-02", jan)
        self.assertEqual(jan["2028-01-01"]["tasks"][0]["text"], "G")
        self.assertEqual(jan["2028-01-03"]["tasks"][0]["text"], "A")
        day = self.request()[1]["days"][PLAN["date"]]
        self.assertEqual(day["revision"], 0)
        self.assertEqual([t["text"] for t in day["tasks"]], ["B", "C"])
        self.assertEqual(db.execute("SELECT COUNT(*) FROM calendar_days").fetchone()[0], 0)
        day["tasks"][0]["done"] = True
        self.assertEqual(self.put(dict(day, date=PLAN["date"]))[0], 200)
        self.assertEqual(self.put(dict(day, date=PLAN["date"]))[0], 409)
        self.assertTrue(self.request()[1]["days"][PLAN["date"]]["tasks"][0]["done"])
        self.assertEqual(self.put(dict(PLAN, revision=1, tasks=[], special=""))[0], 200)
        self.assertFalse(self.request()[1]["days"][PLAN["date"]]["tasks"])
        march = calendar_store.read_month("2028-03", self.path)["days"]
        self.assertEqual([t["done"] for t in march["2028-03-07"]["tasks"]], [False, False])

    def test_corrupted_storage_reports_failure_instead_of_empty_month(self):
        self.path.parent.mkdir()
        self.path.write_bytes(b"private-invalid-db")
        status, result = self.request()
        self.assertEqual(status, 503)
        self.assertNotIn("private-invalid-db", str(result))
        self.assertEqual(self.put(PLAN)[0], 503)


if __name__ == "__main__":
    unittest.main()
