"""Recipe book for the loopback terminal. Optional write-through to the owner's D1."""
import base64
from contextlib import closing
import hmac
import http.client
import json
import os
from pathlib import Path
import re
import sqlite3
import time

DEFAULT_PATH = Path(__file__).resolve().parent / ".local" / "recipes.sqlite3"
DEVICE_KEY = DEFAULT_PATH.with_suffix(".dpapi")
MAX_BODY = 128 * 1024
_SCHEMA = """CREATE TABLE IF NOT EXISTS recipe_books (
    source TEXT PRIMARY KEY, revision INTEGER NOT NULL, items TEXT NOT NULL)"""


class RevisionConflict(Exception):
    pass


def _valid_text(value, limit):
    return (isinstance(value, str) and 1 <= len(value) <= limit and value.strip() == value
            and not re.search(r"[\x00-\x1f\x7f\ud800-\udfff]", value))


def validate(data):
    if (not isinstance(data, dict) or set(data) != {"revision", "items"}
            or type(data["revision"]) is not int or not 0 <= data["revision"] < 2**53 - 1
            or not isinstance(data["items"], list) or len(data["items"]) > 250):
        raise ValueError()
    names, ids = set(), set()
    for item in data["items"]:
        if not isinstance(item, dict) or set(item) - {"ingredients"} != {"id", "meal", "name", "checked"}:
            raise ValueError()
        name, uid, meal = item["name"], item["id"], item["meal"]
        if (not isinstance(uid, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", uid)
                or meal not in ("breakfast", "main") or type(item["checked"]) is not bool
                or not _valid_text(name, 48)
                or ("ingredients" in item and not _valid_text(item["ingredients"], 80))
                or uid in ids or (meal, name.lower()) in names):
            raise ValueError()
        names.add((meal, name.lower()))
        ids.add(uid)
    return data


def _sign(key, message):
    return base64.urlsafe_b64encode(hmac.digest(key, message, "sha256")).rstrip(b"=")


def configure(owner):
    from apps.bitcoin.alert_email import _dpapi
    if not 24 <= len(owner) <= 256:
        raise ValueError("无效的终端访问码")
    secret = _sign(owner.encode(), b"xhy/recipes/sync/v1")
    DEVICE_KEY.parent.mkdir(parents=True, exist_ok=True)
    temp = DEVICE_KEY.with_suffix(".tmp")
    temp.write_bytes(_dpapi(secret))
    os.replace(temp, DEVICE_KEY)


def _remote(book):
    from apps.bitcoin.alert_email import _dpapi
    method = "GET" if book is None else "PUT"
    body = b"" if book is None else json.dumps(book, ensure_ascii=False, separators=(",", ":")).encode()
    stamp = str(int(time.time()))
    message = (stamp + "\n" + method + "\n/api/recipes\n").encode() + body
    conn = http.client.HTTPSConnection("xhyc.pages.dev", timeout=6)
    try:
        proof = _sign(_dpapi(DEVICE_KEY.read_bytes(), decrypt=True), message)
        conn.request(method, "/api/recipes", body=body or None, headers={
            "Content-Type": "application/json", "X-Recipe-Time": stamp, "X-Recipe-Proof": proof.decode()})
        response = conn.getresponse()
        if response.status == 409:
            raise RevisionConflict()
        if response.status != 200:
            raise OSError("Recipe sync unavailable")
        result = json.loads(response.read(MAX_BODY + 1024))
        if not isinstance(result, dict) or result.pop("storage", None) != "cloud":
            raise ValueError()
        return validate(result)
    except (http.client.HTTPException, ValueError, RuntimeError, RecursionError) as exc:
        raise OSError("Recipe sync unavailable") from exc
    finally:
        conn.close()


def access(path=DEFAULT_PATH, book=None):
    """Never overwrite a newer mirror, or fork it with offline edits."""
    if book is not None:
        validate(book)
    path.parent.mkdir(parents=True, exist_ok=True)
    linked = path == DEFAULT_PATH and DEVICE_KEY.is_file()
    remote = None
    if linked:
        try:
            remote = _remote(book)
        except OSError:
            if book is not None:
                raise
    source = "cloud" if linked else "local"
    with closing(sqlite3.connect(path)) as db, db:
        db.execute(_SCHEMA)
        if remote is not None:
            db.execute("""INSERT INTO recipe_books VALUES ('cloud',?,?)
                ON CONFLICT(source) DO UPDATE SET revision=excluded.revision,items=excluded.items
                WHERE excluded.revision>recipe_books.revision""",
                       (remote["revision"], json.dumps(remote["items"], ensure_ascii=False)))
            return {**remote, "storage": "synced"}
        if book is not None:
            revision, items = book["revision"], book["items"]
            payload = json.dumps(items, ensure_ascii=False)
            if revision == 0:
                cursor = db.execute("INSERT OR IGNORE INTO recipe_books VALUES ('local',1,?)", (payload,))
            else:
                cursor = db.execute("UPDATE recipe_books SET revision=revision+1,items=? "
                                    "WHERE source='local' AND revision=?", (payload, revision))
            if cursor.rowcount != 1:
                raise RevisionConflict()
            return {"revision": revision + 1, "items": items, "storage": "local"}
        row = db.execute("SELECT revision,items FROM recipe_books WHERE source=?", (source,)).fetchone()
        if linked and row is None:
            raise OSError("No synced copy available")
        result = validate({"revision": row[0], "items": json.loads(row[1])}) if row else {"revision": 0, "items": []}
        return {**result, "storage": "offline" if linked else "local"}


if __name__ == "__main__":
    import getpass
    configure(getpass.getpass("仅用于派生食谱同步凭据的终端访问码 "))
    print("已连接食谱同步。")
