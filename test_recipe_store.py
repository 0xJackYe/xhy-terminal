import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch

import recipe_store as store


class RecipeTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / 'test.sqlite3'
        self.item = {"id": "one", "name": "测试菜品", "checked": False, "meal": "breakfast"}
        self.book = {"revision": 0, "items": [self.item]}

    def test_local_reopens_and_rejects_stale_edits(self):
        self.assertEqual(store.access(self.path)["items"], [])
        store.access(self.path, self.book)
        other = store.access(self.path)
        self.assertEqual(other["items"], [self.item])
        self.item["checked"] = True
        store.access(self.path, {**self.book, "revision": 1})
        for revision in (0, 1, 3):
            with self.assertRaises(store.RevisionConflict):
                store.access(self.path, {"revision": revision, "items": []})
        self.assertEqual(store.access(self.path)["items"], [self.item])

    def test_ingredients_are_optional_and_persist_after_checking(self):
        original = {**self.item, "ingredients": "示例主料、配料甲或配料乙"}
        for revision, item in enumerate([original, {**original, "checked": True}, self.item]):
            store.access(self.path, {"revision": revision, "items": [item]})
            self.assertEqual(store.access(self.path)["items"], [item])
        for invalid in (None, [], 5, "", " ", "a\nb", "字" * 81):
            with self.assertRaises(ValueError):
                store.validate({"revision": 3, "items": [{**self.item, "ingredients": invalid}]})

    def test_duplicates_invalid_flags_and_categories(self):
        for changes in ({"name": "  "}, {"meal": "other"}, {"checked": 1}, {"name": "字" * 49}):
            with self.assertRaises(ValueError):
                store.access(self.path, {"revision": 0, "items": [{**self.item, **changes}]})
        with self.assertRaises(ValueError):
            store.validate({"revision": 0, "items": [self.item, {**self.item, "id": "two"}]})

    def test_linked_mirror_offline_edits_and_out_of_order_responses(self):
        key = self.path.with_suffix(".key")
        key.touch()
        with patch.object(store, "DEFAULT_PATH", self.path), patch.object(store, "DEVICE_KEY", key), \
                patch.object(store, "_remote") as remote:
            remote.return_value = {**self.book, "revision": 3}
            self.assertEqual(store.access(self.path)["storage"], "synced")
            remote.return_value = {"revision": 2, "items": []}
            store.access(self.path)
            remote.side_effect = OSError()
            self.assertEqual(store.access(self.path), {**self.book, "revision": 3, "storage": "offline"})
            with self.assertRaises(OSError):
                store.access(self.path, {"revision": 3, "items": []})
            self.assertEqual(store.access(self.path)["revision"], 3)
