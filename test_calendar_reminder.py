import datetime as dt
import json
import importlib.util
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

import calendar_reminder as reminder


SATURDAY = dt.date(2026, 12, 19)
INFO = {"lunarFull": "十一月十一", "festivals": ["测试节"], "rest": "班"}


class ReminderTests(unittest.TestCase):
    def test_daily_marker_uses_beijing_midnight_and_skips_previews(self):
        before = dt.datetime(2026, 12, 18, 15, 59, tzinfo=dt.timezone.utc)
        after = before + dt.timedelta(minutes=1)
        with tempfile.TemporaryDirectory() as temp, \
                patch.object(reminder, "show", side_effect=lambda day, visible: visible()) as show:
            marker = Path(temp) / "test" / "marker"
            reminder.remind(preview=True, now=before, marker=marker)
            self.assertFalse(marker.exists())
            reminder.remind(now=before, marker=marker)
            reminder.remind(now=before, marker=marker)
            reminder.remind(now=after, marker=marker)
            self.assertEqual(3, show.call_count)
            self.assertEqual(SATURDAY, show.call_args.args[0])
            self.assertEqual("2026-12-19", marker.read_text())
            reminder.remind(preview=True, now=before, marker=marker)
            self.assertEqual("2026-12-19", marker.read_text())

    def test_hidden_window_does_not_consume_the_reminder(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(reminder, "show"):
            marker = Path(temp) / "marker"
            reminder.remind(marker=marker)
            self.assertFalse(marker.exists())

    def test_second_window_exits_if_the_lock_is_busy(self):
        with patch.object(reminder, "startup_lock", side_effect=RuntimeError), \
                patch.object(reminder, "remind") as remind:
            reminder.main([])
            remind.assert_not_called()

    def test_install_and_remove_do_not_open_a_window(self):
        with patch.object(reminder, "set_startup") as set_startup, \
                patch.object(reminder, "remind") as remind:
            reminder.main(["--install-startup"])
            set_startup.assert_called_once_with(True)
            reminder.main(["--remove-startup"])
            set_startup.assert_called_with(False)
            remind.assert_not_called()

    def test_festivals_and_personal_day_coexist_with_makeup_saturday(self):
        brief = {"special": "纪念日", "tasks": [{"text": "买菜", "done": True},
                                            {"text": "订票", "done": False}]}
        notes, tasks, warning = reminder.details(SATURDAY, INFO, brief)
        self.assertEqual("纪念日 · 测试节 · 调休上班 · 无社交媒体日", notes)
        self.assertEqual(["订票", "买菜"], [t["text"] for t in tasks])
        self.assertFalse(warning)
        sunday = SATURDAY + dt.timedelta(days=1)
        self.assertEqual("测试节 · 放假", reminder.details(sunday, dict(INFO, rest="休"), {})[0])

    def test_calendar_module_gets_explicit_date_and_fails_gracefully(self):
        with patch.object(reminder.shutil, "which", return_value="node"), \
                patch.object(reminder.subprocess, "run") as run:
            run.return_value.stdout = json.dumps(INFO).encode()
            self.assertEqual(INFO, reminder.day_info(SATURDAY))
            self.assertEqual("2026-12-19", run.call_args.args[0][-1])
            run.side_effect = subprocess.TimeoutExpired("node", 5)
            self.assertIsNone(reminder.day_info(SATURDAY))

    def test_network_errors_are_actionable_and_never_expose_credentials(self):
        with patch.dict(sys.modules, {"calendar_brief": Mock(load_brief=Mock(
                side_effect=OSError("private url")))}):
            result = reminder.read_brief("2026-12-19")
        notes, tasks, warning = reminder.details(SATURDAY, None, result)
        self.assertEqual("无社交媒体日", notes)
        self.assertFalse(tasks)
        self.assertIn("节日数据未加载", warning)
        self.assertIn("网络", warning)
        self.assertNotIn("private", warning)

    def test_warning_triggers_two_retries_then_manual_retry(self):
        panel = Mock()
        panel.pending.get_nowait.return_value = {"warning": "正在连接"}
        for attempt in (1, 2, 3):
            panel.attempt = attempt
            reminder.Panel.poll(panel)
        self.assertEqual([5000, 10000], [c.args[0] for c in panel.window.after.call_args_list])
        panel.window.retry.show.assert_called_once()
        panel.pending.get_nowait.return_value = {"warning": "", "tasks": []}
        reminder.Panel.poll(panel)
        self.assertEqual(2, panel.window.after.call_count)


@unittest.skipUnless(importlib.util.find_spec("PySide6"), "requires PySide6")
class NotificationLayoutTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from calendar_notification import QApplication
        cls.app = QApplication.instance() or QApplication([])

    def test_notification_stays_above_taskbar_after_content_changes(self):
        from calendar_notification import Notification
        for dark in [True, False]:
            window = Notification(SATURDAY, INFO, dark)
            try:
                for count in [0, 3, 50, 1]:
                    tasks = [{"text": "长活动" * (60 if count == 50 else 1), "done": False}
                             for _ in range(count)]
                    window.update_plan("无社交媒体日", tasks, "", reminder.CLOUD)
                    window.grab()
                    self.app.processEvents()
                    area = window.screen_area.availableGeometry()
                    self.assertEqual(window.geometry().bottomRight(), area.bottomRight())
                    self.assertTrue(area.contains(window.geometry()))
                    self.assertLess(window.scroll.geometry().bottom(),
                                    window.retry.parentWidget().height() - 30)
                    if count == 50:
                        self.assertGreater(window.scroll.widget().minimumHeight(), window.scroll.height())
            finally:
                window.close()


if __name__ == "__main__":
    unittest.main()
