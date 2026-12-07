import base64
import binascii
import getpass
import hashlib
import hmac
import json
import math
import os
import re
import secrets
import shutil
import sqlite3
import sys
import tempfile
import threading
import time
from contextlib import closing
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlencode, urlsplit
from urllib.request import urlopen
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent
DATA = Path(os.getenv("DIARY_DATA", str(ROOT / "data"))).resolve()
DB = DATA / "diary.sqlite3"
ACCOUNT = DATA / "account.json"
ORIGIN = os.getenv("DIARY_ORIGIN", "http://localhost:8765").rstrip("/")
SECURE = ORIGIN.startswith("https://")
COOKIE = "__Host-diary" if SECURE else "diary"
BEIJING = timezone(timedelta(hours=8))
ITERATIONS = 600_000
SESSION_AGE = 12 * 3600
MAX_BODY = 9_000_000
SESSIONS = {}
LOCK = threading.Lock()
ACCOUNT_LOCK = threading.RLock()
FAILED = []
LOGIN_SLOT = threading.BoundedSemaphore(2)
WEATHER_SLOT = threading.BoundedSemaphore(4)
ASSETS = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/admin": ("admin.html", "text/html; charset=utf-8"),
    "/admin/": ("admin.html", "text/html; charset=utf-8"),
    "/admin.js": ("admin.js", "text/javascript; charset=utf-8"),
}


def today():
    return datetime.now(BEIJING).date().isoformat()


def connect(path=DB):
    db = sqlite3.connect(path, timeout=5)
    db.row_factory = sqlite3.Row
    db.create_function("diary_today", 0, today)
    return db


def initialize(path=DB):
    DATA.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(connect(path)) as db, db:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS entries (
                day TEXT PRIMARY KEY, note TEXT NOT NULL, place TEXT NOT NULL,
                weather TEXT NOT NULL, pictures TEXT NOT NULL, saved_at TEXT NOT NULL
            );
            CREATE TRIGGER IF NOT EXISTS insert_today BEFORE INSERT ON entries
            WHEN NEW.day != diary_today()
            BEGIN SELECT RAISE(ABORT, 'day locked'); END;
            CREATE TRIGGER IF NOT EXISTS update_today BEFORE UPDATE ON entries
            WHEN OLD.day != diary_today() OR NEW.day != OLD.day
            BEGIN SELECT RAISE(ABORT, 'day locked'); END;
            CREATE TRIGGER IF NOT EXISTS delete_today BEFORE DELETE ON entries
            WHEN OLD.day != diary_today()
            BEGIN SELECT RAISE(ABORT, 'day locked'); END;
        """)


def password_hash(password, salt):
    return hashlib.pbkdf2_hmac("sha256", password.encode(), salt, ITERATIONS).hex()


def account_paths(username):
    digest = hashlib.sha256(username.encode()).hexdigest()
    return DATA / "accounts" / f"{digest}.json", DATA / "accounts" / f"{digest}.sqlite3"


def store_account(account):
    file, _ = account_paths(account["user"])
    file.parent.mkdir(mode=0o700, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=file.parent, delete=False) as stream:
        temporary = Path(stream.name)
        try:
            json.dump(account, stream)
            stream.flush()
            os.fsync(stream.fileno())
        except BaseException:
            stream.close()
            temporary.unlink(missing_ok=True)
            raise
    try:
        temporary.replace(file)
    finally:
        temporary.unlink(missing_ok=True)


def purge_account(username):
    file, database = account_paths(username)
    for suffix in ("-wal", "-shm", "-journal", ""):
        Path(str(database) + suffix).unlink(missing_ok=True)
    file.unlink(missing_ok=True)


def setup():
    if ACCOUNT.exists():
        sys.exit("账号已存在。")
    user = input("登录用户名：").strip()
    password = getpass.getpass("密码（至少 12 个字符）：")
    if not user or len(user) > 80 or not 12 <= len(password) <= 256:
        sys.exit("用户名或密码长度无效。")
    if password != getpass.getpass("再输入一次密码："):
        sys.exit("两次密码不同。")
    salt = secrets.token_bytes(16)
    account = {"user": user, "salt": salt.hex(), "hash": password_hash(password, salt)}
    with os.fdopen(os.open(ACCOUNT, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w", encoding="utf-8") as file:
        json.dump(account, file)


def string(value, limit):
    if not isinstance(value, str) or len(value) > limit:
        raise ValueError
    return value.strip()


def pictures(value):
    if not isinstance(value, list) or len(value) > 3:
        raise ValueError
    prefix = "data:image/jpeg;base64,"
    for picture in value:
        if not isinstance(picture, str) or len(picture) > 2_800_024 or not picture.startswith(prefix):
            raise ValueError
        decoded = base64.b64decode(picture[len(prefix):], validate=True)
        if not decoded.startswith(b"\xff\xd8\xff") or not decoded.endswith(b"\xff\xd9"):
            raise ValueError
    return json.dumps(value)


def vector(latitude, longitude):
    lat, lon = map(math.radians, (latitude, longitude))
    return math.cos(lat) * math.cos(lon), math.cos(lat) * math.sin(lon), math.sin(lat)


@lru_cache(maxsize=1)
def cities():
    path = DATA / "cities15000.zip"
    if not path.is_file():
        return []
    result = []
    with ZipFile(path) as archive, archive.open("cities15000.txt") as source:
        for raw in source:
            fields = raw.decode("utf-8").split("\t")
            name = fields[1]
            if fields[8] in {"CN", "HK", "MO", "TW"} and not re.fullmatch(r"[\u3400-\u9fff]+", name):
                name = next((alias for alias in fields[3].split(",") if re.fullmatch(r"[\u3400-\u9fff]+", alias)), name)
            result.append((vector(float(fields[4]), float(fields[5])), name))
    return result


def nearby_city(latitude, longitude):
    x, y, z = vector(latitude, longitude)
    def similarity(city):
        (a, b, c), _ = city
        return a * x + b * y + c * z

    city = max(cities(), key=similarity, default=None)
    return city[1] if city and similarity(city) >= math.cos(80 / 6371) else ""


@lru_cache(maxsize=256)
def current_weather(latitude, longitude, time_bucket):
    params = urlencode({"latitude": latitude, "longitude": longitude, "current": "temperature_2m,weather_code"})
    with urlopen("https://api.open-meteo.com/v1/forecast?" + params, timeout=4) as response:
        current = json.loads(response.read(24_000))["current"]
    return {"temperature_2m": current["temperature_2m"], "weather_code": current["weather_code"]}


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(15)
        super().setup()

    def respond(self, status, body, mime="application/json; charset=utf-8", headers=None):
        if not isinstance(body, bytes) and not hasattr(body, "fileno"):
            body = json.dumps(body, ensure_ascii=False).encode()
        self.close_connection = True
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body) if isinstance(body, bytes) else os.fstat(body.fileno()).st_size))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Permissions-Policy", "geolocation=(self), camera=(), microphone=()")
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' https://api.open-meteo.com https://api.bigdatacloud.net; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        if SECURE:
            self.send_header("Strict-Transport-Security", "max-age=31536000")
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if isinstance(body, bytes):
            self.wfile.write(body)
        else:
            shutil.copyfileobj(body, self.wfile)

    def error(self, status, message):
        self.respond(status, {"error": message})

    def token(self):
        cookie = SimpleCookie()
        cookie.load(self.headers.get("Cookie", ""))
        return cookie[COOKIE].value if COOKIE in cookie else ""

    def authorized(self):
        with LOCK:
            session = SESSIONS.get(self.token())
            if session is None or session[0] <= time.monotonic():
                return False
        record = self.server.accounts.get(session[1])
        if record is None or record[0].get("status") == "purging":
            return False
        self.account, self.database = record
        return True

    def admin(self):
        return self.database == DB

    def readonly(self):
        return self.account.get("status") == "retired"

    def cookie(self, token, age):
        return f"{COOKIE}={token}; Max-Age={age}; Path=/; HttpOnly; SameSite=Strict" + ("; Secure" if SECURE else "")

    def do_GET(self):
        if self.headers.get("Host") != urlsplit(ORIGIN).netloc:
            return self.error(403, "访问域名与服务器配置不一致。")
        if self.path in ASSETS:
            name, mime = ASSETS[self.path]
            return self.respond(200, (ROOT / name).read_bytes(), mime)
        with ACCOUNT_LOCK:
            if not self.authorized():
                return self.error(401, "请先登录。")
            return self.read_private()

    def read_private(self):
        if self.path == "/api/admin/users":
            if not self.admin():
                return self.error(403, "需要管理员权限。")
            users = [
                {"user": username, "readonly": account.get("status") == "retired"}
                for username, (account, path) in sorted(self.server.accounts.items())
                if path != DB and account.get("status") != "purging"
            ]
            return self.respond(200, {"users": users})
        if self.path == "/api/entries":
            with closing(connect(self.database)) as db:
                rows = db.execute("SELECT day, note, place, weather, saved_at, json_array_length(pictures) AS count FROM entries ORDER BY day DESC")
                return self.respond(200, {"today": today(), "entries": [dict(row) for row in rows],
                                          "readonly": self.readonly()})
        if self.path.startswith("/api/entry/"):
            day = self.path.removeprefix("/api/entry/")
            with closing(connect(self.database)) as db:
                row = db.execute("SELECT * FROM entries WHERE day = ?", (day,)).fetchone()
            if row:
                entry = dict(row)
                entry["pictures"] = json.loads(entry["pictures"])
                return self.respond(200, entry)
        if self.path == "/api/backup":
            with tempfile.TemporaryDirectory() as folder:
                copy = Path(folder) / "diary.sqlite3"
                with closing(connect(self.database)) as source, closing(sqlite3.connect(copy)) as target:
                    source.backup(target)
                with copy.open("rb") as file:
                    return self.respond(200, file, "application/octet-stream", {
                        "Content-Disposition": f'attachment; filename="diary-{today()}.sqlite3"'
                    })
        self.error(404, "找不到这个页面。")

    def do_POST(self):
        if self.headers.get("Origin") != ORIGIN or self.headers.get("Host") != urlsplit(ORIGIN).netloc:
            return self.error(403, "请求来源无效。")
        if self.headers.get_content_type() != "application/json":
            return self.error(415, "需要 JSON 请求。")
        try:
            size = int(self.headers.get("Content-Length", "0"))
            limit = MAX_BODY if self.path == "/api/save" else 4096
            if not 0 < size <= limit:
                return self.error(413, "请求大小超出限制。")
            payload = json.loads(self.rfile.read(size))
            if not isinstance(payload, dict):
                raise ValueError
            if self.path == "/api/login":
                return self.login(payload)
            if self.path == "/api/context":
                with ACCOUNT_LOCK:
                    if not self.authorized():
                        return self.error(401, "登录已过期，请重新登录。")
                    if self.readonly():
                        return self.error(403, "账号已被删除，无法写日记。")
                return self.context(payload)
            with ACCOUNT_LOCK:
                if not self.authorized():
                    return self.error(401, "登录已过期，请重新登录。")
                return self.write_private(payload)
        except (ValueError, TypeError, binascii.Error):
            self.error(400, "内容格式有误。")
        except sqlite3.IntegrityError:
            self.error(409, "日期已切换，只能操作今天的日记。")
        except sqlite3.OperationalError:
            self.error(503, "暂时无法保存，请稍后重试。")
        except OSError:
            self.error(503, "暂时无法完成操作，请稍后重试。")

    def write_private(self, payload):
        if self.path == "/api/logout":
            with LOCK:
                SESSIONS.pop(self.token(), None)
            return self.respond(200, {}, headers={"Set-Cookie": self.cookie("", 0)})
        if self.path in ("/api/admin/add", "/api/admin/retire"):
            if not self.admin():
                return self.error(403, "需要管理员权限。")
            return self.manage_account(payload)
        if self.path == "/api/account/purge":
            return self.confirm_purge(payload)
        if self.path not in ("/api/save", "/api/delete"):
            return self.error(404, "找不到这个操作。")
        if self.readonly():
            return self.error(403, "账号已被删除，无法修改日记。")
        day = payload.get("day")
        with closing(connect(self.database)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            if day != today():
                return self.error(409, "日期已切换，只能操作今天的日记。")
            if self.path == "/api/save":
                note = string(payload.get("note"), 280)
                if not note or len(note.splitlines()) > 1:
                    return self.error(400, "请写一行日记，最多 280 字。")
                db.execute("""
                    INSERT INTO entries VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT(day) DO UPDATE SET note=excluded.note, place=excluded.place,
                      weather=excluded.weather, pictures=excluded.pictures, saved_at=excluded.saved_at
                """, (day, note, string(payload.get("place"), 180), string(payload.get("weather"), 80),
                      pictures(payload.get("pictures")), datetime.now(BEIJING).isoformat(timespec="seconds")))
            else:
                db.execute("DELETE FROM entries WHERE day = ?", (day,))
        self.respond(200, {})

    def manage_account(self, payload):
        username = string(payload.get("user"), 80)
        if not re.fullmatch(r"[\w.-]{1,80}", username):
            return self.error(400, "用户名只能使用文字、数字、下划线、点或连字符。")
        existing = self.server.accounts.get(username)
        file, database = account_paths(username)
        if self.path == "/api/admin/add":
            if existing or file.exists() or database.exists():
                return self.error(409, "这个用户名已存在。")
            password = payload.get("password")
            if not isinstance(password, str) or not 12 <= len(password) <= 256:
                return self.error(400, "密码需为 12 至 256 个字符。")
            salt = secrets.token_bytes(16)
            record = {"user": username, "salt": salt.hex(), "hash": password_hash(password, salt)}
            store_account(record)
            try:
                initialize(database)
            except (OSError, sqlite3.Error):
                purge_account(username)
                raise
        else:
            if not existing or existing[1] == DB or existing[0].get("status") == "purging":
                return self.error(404, "找不到可删除的用户。")
            record = {**existing[0], "status": "retired"}
            store_account(record)
        self.server.accounts[username] = (record, database)
        self.respond(200, {})

    def confirm_purge(self, payload):
        if self.admin() or not self.readonly():
            return self.error(403, "此账号无法执行永久删除。")
        password = payload.get("password")
        if not isinstance(password, str) or len(password) > 256 or payload.get("confirm") is not True:
            return self.error(400, "请输入当前密码并确认删除。")
        if not hmac.compare_digest(password_hash(password, bytes.fromhex(self.account["salt"])), self.account["hash"]):
            return self.error(403, "密码错误。")
        username = self.account["user"]
        record = {**self.account, "status": "purging"}
        store_account(record)
        self.server.accounts[username] = (record, self.database)
        with LOCK:
            for key, (_, owner) in list(SESSIONS.items()):
                if owner == username:
                    del SESSIONS[key]
        purge_account(username)
        del self.server.accounts[username]
        self.respond(200, {}, headers={"Set-Cookie": self.cookie("", 0)})

    def login(self, data):
        user = string(data.get("user"), 80)
        password = data.get("password")
        if not isinstance(password, str) or len(password) > 256:
            raise ValueError
        moment = time.monotonic()
        with LOCK:
            FAILED[:] = [stamp for stamp in FAILED if moment - stamp < 600]
            if len(FAILED) >= 8 or not LOGIN_SLOT.acquire(blocking=False):
                return self.error(429, "登录尝试过多，请稍后再试。")
        try:
            with ACCOUNT_LOCK:
                account, _ = self.server.accounts.get(user, self.server.primary_account)
            valid_password = hmac.compare_digest(
                password_hash(password, bytes.fromhex(account["salt"])), account["hash"])
            valid_user = hmac.compare_digest(user.encode(), account["user"].encode())
            with ACCOUNT_LOCK, LOCK:
                current = self.server.accounts.get(user)
                valid = bool(valid_password and valid_user and current and
                             current[0]["hash"] == account["hash"] and current[0].get("status") != "purging")
                if not valid:
                    FAILED.append(time.monotonic())
                else:
                    for key, (expires, _) in list(SESSIONS.items()):
                        if expires <= moment:
                            del SESSIONS[key]
                    SESSIONS.pop(self.token(), None)
                    token = secrets.token_urlsafe(32)
                    SESSIONS[token] = (moment + SESSION_AGE, user)
            if not valid:
                return self.error(401, "用户名或密码错误。")
            self.respond(200, {}, headers={"Set-Cookie": self.cookie(token, SESSION_AGE)})
        finally:
            LOGIN_SLOT.release()

    def context(self, data):
        latitude, longitude = data.get("latitude"), data.get("longitude")
        if type(latitude) not in (float, int) or type(longitude) not in (float, int):
            raise ValueError
        if not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
            raise ValueError
        latitude, longitude = round(latitude, 2), round(longitude, 2)
        place = nearby_city(latitude, longitude)
        current = None
        if WEATHER_SLOT.acquire(blocking=False):
            try:
                current = current_weather(latitude, longitude, int(time.time()) // 600)
            except (OSError, ValueError, KeyError):
                pass
            finally:
                WEATHER_SLOT.release()
        self.respond(200, {"place": place, "current": current})


if __name__ == "__main__":
    initialize()
    if sys.argv[1:] == ["init"]:
        setup()
    else:
        origin = urlsplit(ORIGIN)
        if origin.path or origin.query or origin.fragment or not origin.hostname or (
            not SECURE and not (origin.scheme == "http" and origin.hostname in {"localhost", "127.0.0.1"})
        ):
            sys.exit("DIARY_ORIGIN 必须是 HTTPS 域名或本机 HTTP 地址。")
        if not ACCOUNT.exists():
            sys.exit("请先执行 python server.py init 创建账号。")
        server = ThreadingHTTPServer(("127.0.0.1", int(os.getenv("DIARY_PORT", "8765"))), Handler)
        primary = json.loads(ACCOUNT.read_text(encoding="utf-8"))
        server.primary_account = (primary, DB)
        server.accounts = {primary["user"]: server.primary_account}
        for file in (DATA / "accounts").glob("*.json"):
            account = json.loads(file.read_text(encoding="utf-8"))
            username = account["user"]
            if username in server.accounts:
                sys.exit("存在重复的用户名。")
            canonical, database = account_paths(username)
            if canonical != file:
                sys.exit("账号文件名无效。")
            if account.get("status") == "purging":
                purge_account(username)
                continue
            initialize(database)
            server.accounts[username] = (account, database)
        print(f"日记入口：{ORIGIN}", flush=True)
        server.serve_forever()
