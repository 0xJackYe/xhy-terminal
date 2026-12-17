import base64
import hashlib
import hmac
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import calendar_brief as brief


class ReminderCloudTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.key = Path(directory.name) / "key.bin"
        override = patch.object(brief, "KEY_FILE", self.key)
        override.start()
        self.addCleanup(override.stop)
        self.key.write_bytes(b"stub")
        self.date = "2026-12-19"

    @patch.object(brief, "_dpapi", side_effect=lambda data, decrypt=False: data[::-1])
    @patch.object(brief.http.client, "HTTPSConnection")
    def test_restricted_proof_sent_to_fixed_host(self, conn, _):
        access = "access-for-testing-only-0123456789"
        brief.configure(access)
        self.assertNotIn(access.encode(), self.key.read_bytes())
        reply = conn.return_value.getresponse.return_value
        reply.status = 200
        reply.read.return_value = b'{"date":"2026-12-19","special":"","tasks":[]}'
        self.assertEqual(brief._cloud_today(self.date)["date"], self.date)
        conn.assert_called_once_with("xhyc.pages.dev", timeout=8)

        def sign(key, data):
            return base64.urlsafe_b64encode(hmac.new(key, data, hashlib.sha256).digest()).rstrip(b"=")
        derived = sign(access.encode(), b"xhy/calendar/today/read-only/v1")
        token = sign(derived, self.date.encode()).decode()
        conn.return_value.request.assert_called_once_with("GET", "/api/calendar/brief",
            headers={"Accept": "application/json", "Authorization": "Bearer " + token})
        with self.assertRaises(ValueError):
            brief._cloud_today("2026-12-20")
        reply.status = 302
        with self.assertRaises(OSError):
            brief._cloud_today(self.date)

    @patch.object(brief, "read_month")
    @patch.object(brief, "_cloud_today")
    def test_combined_plans_retain_special_days_and_warn_on_failure(self, cloud, local):
        a = {"text":"读书", "id":"a", "done":False}
        b = {"text":"散步", "id":"b", "done":True}
        local.return_value = {"days":{self.date:{"special":"纪念日", "tasks":[a,b]}}}
        cloud.return_value = {"date":self.date, "special":"纪念日", "tasks":[a]}
        self.assertEqual(brief.load_brief(self.date),
                         {"tasks":[a,b], "special":"纪念日", "warning":"", "url":brief.CLOUD})
        cloud.side_effect = OSError()
        result = brief.load_brief(self.date)
        self.assertIn("云端", result["warning"])
        self.assertEqual(result["tasks"], [a,b])
        self.assertEqual(result["url"], brief.LOCAL)
        local.side_effect = ValueError()
        self.assertIn("本机", brief.load_brief(self.date)["warning"])


    @patch.object(brief, "read_month")
    @patch.object(brief, "_cloud_today")
    def test_weekly_default_does_not_revive_an_explicitly_cleared_task(self, cloud, local):
        plan = {"tasks":[{"id":"weekly_test", "text":"读书", "done":False}], "special":""}
        local.return_value = {"days":{self.date:dict(plan, revision=0)}}
        cloud.return_value = {"tasks":[], "special":""}
        self.assertFalse(brief.load_brief(self.date)["tasks"])
        cloud.return_value = dict(plan, weekly=True)
        self.assertEqual(brief.load_brief(self.date)["tasks"], plan["tasks"])
        local.return_value = {"days":{self.date:{"tasks":[], "special":"", "revision":1}}}
        self.assertFalse(brief.load_brief(self.date)["tasks"])
