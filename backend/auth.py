"""MinervaAI local secure authentication (SQLite + scrypt + hashed session tokens).

Security properties:
  - Password hashing: stdlib hashlib.scrypt with unique 16-byte random salt per user.
  - Constant-time comparison via hmac.compare_digest.
  - Session tokens: 256-bit CSPRNG token returned to browser as HttpOnly SameSite=Lax
    cookie; only its SHA-256 digest is stored in SQLite.
  - Zero external auth providers or paid services required.
"""

from __future__ import annotations

import hashlib
import hmac
import os
import re
import secrets
import sqlite3
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, Optional

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path("/tmp/minervaai_data") if os.getenv("VERCEL") else (BASE_DIR / "data")
DB_PATH = DATA_DIR / "minervaai_auth.db"
SESSION_DAYS = 7
COOKIE_NAME = "minerva_session"

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_db_lock = threading.Lock()


class AuthError(ValueError):
    """Raised on invalid credentials, duplicate account, or validation failure."""

    def __init__(self, code: str, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code


def _connect() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def init_auth_db() -> None:
    with _db_lock:
        with _connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    email TEXT NOT NULL UNIQUE,
                    display_name TEXT NOT NULL,
                    password_salt BLOB NOT NULL,
                    password_hash BLOB NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS sessions (
                    token_hash TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL,
                    expires_at TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );
                """
            )


def _hash_password(password: str, salt: bytes) -> bytes:
    return hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=2**14,
        r=8,
        p=1,
        dklen=32,
    )


def _hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def _public_user(row: sqlite3.Row) -> Dict[str, Any]:
    return {
        "id": int(row["id"]),
        "email": str(row["email"]),
        "display_name": str(row["display_name"]),
        "created_at": str(row["created_at"]),
    }


def _create_session_for(conn: sqlite3.Connection, user_id: int) -> str:
    now = datetime.now(timezone.utc)
    expires = now + timedelta(days=SESSION_DAYS)
    raw_token = secrets.token_urlsafe(32)
    conn.execute(
        "DELETE FROM sessions WHERE expires_at <= ?",
        (now.isoformat(),),
    )
    conn.execute(
        "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
        (_hash_token(raw_token), user_id, expires.isoformat(), now.isoformat()),
    )
    return raw_token


def register_user(email: str, password: str, display_name: str) -> tuple[Dict[str, Any], str]:
    init_auth_db()
    norm_email = (email or "").strip().lower()
    name = (display_name or "").strip()

    if not EMAIL_RE.match(norm_email) or len(norm_email) > 254:
        raise AuthError("INVALID_EMAIL", "Please enter a valid email address.", 400)
    if len(password or "") < 8:
        raise AuthError("WEAK_PASSWORD", "Password must be at least 8 characters long.", 400)
    if len(password or "") > 128:
        raise AuthError("INVALID_PASSWORD", "Password is too long (max 128 characters).", 400)
    if not name:
        name = norm_email.split("@", 1)[0][:48]
    if len(name) > 80:
        name = name[:80]

    salt = secrets.token_bytes(16)
    pw_hash = _hash_password(password, salt)
    now = datetime.now(timezone.utc).isoformat()

    with _db_lock:
        with _connect() as conn:
            try:
                cur = conn.execute(
                    "INSERT INTO users (email, display_name, password_salt, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
                    (norm_email, name, salt, pw_hash, now),
                )
                user_id = int(cur.lastrowid)
            except sqlite3.IntegrityError as exc:
                raise AuthError("EMAIL_EXISTS", "An account with this email already exists.", 409) from exc

            token = _create_session_for(conn, user_id)
            row = conn.execute(
                "SELECT id, email, display_name, created_at FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            return _public_user(row), token


def authenticate_user(email: str, password: str) -> tuple[Dict[str, Any], str]:
    init_auth_db()
    norm_email = (email or "").strip().lower()
    if not norm_email or not password:
        raise AuthError("MISSING_CREDENTIALS", "Please enter both email and password.", 400)

    with _db_lock:
        with _connect() as conn:
            row = conn.execute(
                "SELECT id, email, display_name, password_salt, password_hash, created_at FROM users WHERE email = ?",
                (norm_email,),
            ).fetchone()
            if row is None:
                # Constant-ish work to reduce timing side channel on unknown emails.
                _hash_password(password, b"\x00" * 16)
                raise AuthError("INVALID_CREDENTIALS", "Incorrect email or password.", 401)

            computed = _hash_password(password, bytes(row["password_salt"]))
            if not hmac.compare_digest(computed, bytes(row["password_hash"])):
                raise AuthError("INVALID_CREDENTIALS", "Incorrect email or password.", 401)

            token = _create_session_for(conn, int(row["id"]))
            return _public_user(row), token


def get_session_user(raw_token: Optional[str]) -> Optional[Dict[str, Any]]:
    if not raw_token:
        return None
    init_auth_db()
    now_iso = datetime.now(timezone.utc).isoformat()
    tok_hash = _hash_token(raw_token)
    with _db_lock:
        with _connect() as conn:
            row = conn.execute(
                """
                SELECT u.id, u.email, u.display_name, u.created_at, s.expires_at
                FROM sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token_hash = ?
                """,
                (tok_hash,),
            ).fetchone()
            if row is None:
                return None
            if str(row["expires_at"]) <= now_iso:
                conn.execute("DELETE FROM sessions WHERE token_hash = ?", (tok_hash,))
                return None
            return _public_user(row)


def logout_session(raw_token: Optional[str]) -> None:
    if not raw_token:
        return
    init_auth_db()
    with _db_lock:
        with _connect() as conn:
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (_hash_token(raw_token),))


init_auth_db()
