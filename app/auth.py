from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import threading
import time
from datetime import datetime, timedelta
from typing import Any

from app.database import now_str

SESSION_COOKIE_NAME = "tata_wb_session"
SESSION_MAX_HOURS = 12
PBKDF2_ITERATIONS = 260_000
USERNAME_RE = re.compile(r"^[a-z0-9_.-]{2,32}$")

DEFAULT_ADMIN_USERNAME = "admin"
DEFAULT_ADMIN_FALLBACK_PASSWORD = "Admin@1234"

SERVER_BOOT_ID = secrets.token_urlsafe(24)

_RATE_LOCK = threading.Lock()
_LOGIN_FAILURES: dict[tuple[str, str], list[float]] = {}
LOGIN_WINDOW_SECONDS = 300
LOGIN_MAX_ATTEMPTS = 15

PERMISSION_TREE: list[dict[str, Any]] = [
    {
        "module": "dashboard",
        "label": "综合看板",
        "description": "门店经营全景 KPI、近 14 日营收/成本/损耗趋势与预警",
        "permissions": [
            {"key": "dashboard:view", "label": "查看综合看板"},
        ],
    },
    {
        "module": "market",
        "label": "凌家塘每日行情",
        "description": "常采水果行情查看、历史走势与抓取更新",
        "permissions": [
            {"key": "market:view", "label": "查看行情与走势"},
            {"key": "market:edit", "label": "抓取 / 导入 / 收藏"},
        ],
    },
    {
        "module": "purchase",
        "label": "食品进货台账",
        "description": "进货台账查询、录入、编辑、删除与 Excel 导出",
        "permissions": [
            {"key": "purchase:view", "label": "查看台账"},
            {"key": "purchase:edit", "label": "录入 / 修改 / 导入备份"},
            {"key": "purchase:delete", "label": "删除记录"},
            {"key": "purchase:export", "label": "导出 Excel"},
        ],
    },
    {
        "module": "pricing",
        "label": "商品定价中心",
        "description": "果切 BOM 配方核算与散果/零食/礼盒双口径定价",
        "permissions": [
            {"key": "pricing:view", "label": "查看配方与测算"},
            {"key": "pricing:edit", "label": "新增 / 修改配方与损耗"},
            {"key": "pricing:delete", "label": "删除配方"},
        ],
    },
    {
        "module": "snacks",
        "label": "零食管理",
        "description": "条码扫码入库、批次临期预警与小程序模板导出",
        "permissions": [
            {"key": "snacks:view", "label": "查看零食与临期"},
            {"key": "snacks:edit", "label": "扫码入库 / 核减 / 导入"},
            {"key": "snacks:delete", "label": "删除零食档案"},
            {"key": "snacks:export", "label": "导出小程序模板"},
        ],
    },
    {
        "module": "settlement",
        "label": "每日打烊对账",
        "description": "四渠道收款录入、小程序报表导入与日毛利核算",
        "permissions": [
            {"key": "settlement:view", "label": "查看对账记录"},
            {"key": "settlement:edit", "label": "录入 / 导入报表"},
        ],
    },
    {
        "module": "inventory",
        "label": "鲜度报损（批次与临期）",
        "description": "水果进货批次库存、临期出清与烂果报损",
        "permissions": [
            {"key": "inventory:view", "label": "查看批次与预警"},
            {"key": "inventory:edit", "label": "入库 / 出清 / 报损"},
        ],
    },
    {
        "module": "pnl",
        "label": "月度经营损益表",
        "description": "敏感财务科目：月度营收、成本、开支与净利润",
        "permissions": [
            {"key": "pnl:view", "label": "查看月度损益"},
            {"key": "pnl:edit", "label": "编辑固定开支"},
            {"key": "pnl:export", "label": "导出损益 CSV"},
        ],
    },
    {
        "module": "settings",
        "label": "门店设置与备份",
        "description": "门店参数、在线热更新、数据库备份与重置",
        "permissions": [
            {"key": "settings:view", "label": "查看设置与版本"},
            {"key": "settings:edit", "label": "修改参数与更新配置"},
            {"key": "settings:backup", "label": "备份 / 恢复 / 清演示 / 热更新"},
        ],
    },
]

ALL_PERMISSION_KEYS: list[str] = [
    perm["key"]
    for group in PERMISSION_TREE
    for perm in group["permissions"]
]

_VALID_PERM_SET = set(ALL_PERMISSION_KEYS)
_PERM_MODULE_MAP = {
    perm["key"]: group["module"]
    for group in PERMISSION_TREE
    for perm in group["permissions"]
}

ROLE_PRESETS: list[dict[str, Any]] = [
    {
        "key": "admin",
        "role": "admin",
        "label": "超级管理员",
        "description": "拥有全部业务权限与管理员账号权限页",
        "permissions": list(ALL_PERMISSION_KEYS),
    },
    {
        "key": "cashier",
        "role": "staff",
        "label": "店员 / 收银员",
        "description": "看看板、行情、定价，操作零食入库、打烊对账和鲜度报损",
        "permissions": [
            "dashboard:view",
            "market:view",
            "pricing:view",
            "snacks:view",
            "snacks:edit",
            "settlement:view",
            "settlement:edit",
            "inventory:view",
            "inventory:edit",
        ],
    },
    {
        "key": "buyer",
        "role": "staff",
        "label": "采购 / 库管",
        "description": "管理行情、食品进货台账、零食入库与水果批次鲜度",
        "permissions": [
            "dashboard:view",
            "market:view",
            "market:edit",
            "purchase:view",
            "purchase:edit",
            "purchase:export",
            "pricing:view",
            "snacks:view",
            "snacks:edit",
            "snacks:export",
            "inventory:view",
            "inventory:edit",
        ],
    },
    {
        "key": "finance",
        "role": "staff",
        "label": "财务 / 对账",
        "description": "查看进货台账、打烊对账与月度经营损益表",
        "permissions": [
            "dashboard:view",
            "purchase:view",
            "purchase:export",
            "settlement:view",
            "settlement:edit",
            "pnl:view",
            "pnl:edit",
            "pnl:export",
        ],
    },
    {
        "key": "viewer",
        "role": "staff",
        "label": "只读访客",
        "description": "仅查看看板、行情、定价、零食与水果批次，无修改权限",
        "permissions": [
            "dashboard:view",
            "market:view",
            "pricing:view",
            "snacks:view",
            "inventory:view",
        ],
    },
]


def rotate_boot_id(conn: sqlite3.Connection | None = None) -> str:
    global SERVER_BOOT_ID
    SERVER_BOOT_ID = secrets.token_urlsafe(24)
    if conn is not None:
        clear_all_sessions(conn)
    return SERVER_BOOT_ID


def hash_password(plain: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256",
        plain.encode("utf-8"),
        salt,
        PBKDF2_ITERATIONS,
    )
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt.hex()}${digest.hex()}"


def verify_password(plain: str, encoded: str) -> bool:
    if not plain or not encoded:
        return False
    parts = encoded.split("$")
    if len(parts) != 4 or parts[0] != "pbkdf2_sha256":
        return False
    try:
        iters = int(parts[1])
        salt = bytes.fromhex(parts[2])
        expected = bytes.fromhex(parts[3])
    except ValueError:
        return False
    actual = hashlib.pbkdf2_hmac(
        "sha256",
        plain.encode("utf-8"),
        salt,
        iters,
    )
    return hmac.compare_digest(actual, expected)


def validate_password(plain: str) -> str:
    pwd = str(plain or "")
    if not pwd or not pwd.strip():
        raise ValueError("密码不能为空或全为空格")
    if len(pwd) < 6 or len(pwd) > 64:
        raise ValueError("密码长度须在 6 到 64 位之间")
    return pwd


def normalize_username(raw: str) -> str:
    username = str(raw or "").strip().lower()
    if not USERNAME_RE.match(username):
        raise ValueError("账号仅支持 2 到 32 位小写字母、数字、点、下划线或短横线")
    return username


def normalize_permissions(perms: list[str] | set[str] | None, role: str = "staff") -> list[str]:
    if role == "admin":
        return list(ALL_PERMISSION_KEYS)
    if not perms:
        return []
    selected: set[str] = set()
    for p in perms:
        key = str(p or "").strip()
        if key not in _VALID_PERM_SET:
            continue
        selected.add(key)
        mod = _PERM_MODULE_MAP.get(key)
        if mod:
            view_key = f"{mod}:view"
            if view_key in _VALID_PERM_SET:
                selected.add(view_key)
    return [k for k in ALL_PERMISSION_KEYS if k in selected]


def _hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def _parse_iso_dt(val: str) -> datetime | None:
    try:
        return datetime.strptime(val, "%Y-%m-%d %H:%M:%S")
    except (ValueError, TypeError):
        return None


def _check_login_rate_limit(client_ip: str, username: str) -> bool:
    key = (client_ip or "unknown", username or "")
    now_t = time.monotonic()
    with _RATE_LOCK:
        attempts = [t for t in _LOGIN_FAILURES.get(key, []) if now_t - t < LOGIN_WINDOW_SECONDS]
        _LOGIN_FAILURES[key] = attempts
        return len(attempts) < LOGIN_MAX_ATTEMPTS


def _record_login_failure(client_ip: str, username: str) -> None:
    key = (client_ip or "unknown", username or "")
    now_t = time.monotonic()
    with _RATE_LOCK:
        attempts = [t for t in _LOGIN_FAILURES.get(key, []) if now_t - t < LOGIN_WINDOW_SECONDS]
        attempts.append(now_t)
        _LOGIN_FAILURES[key] = attempts


def _clear_login_failures(client_ip: str, username: str) -> None:
    key = (client_ip or "unknown", username or "")
    with _RATE_LOCK:
        _LOGIN_FAILURES.pop(key, None)


def clear_rate_limits() -> None:
    with _RATE_LOCK:
        _LOGIN_FAILURES.clear()


def write_audit_log(
    conn: sqlite3.Connection,
    *,
    actor_username: str,
    action: str,
    target_username: str = "",
    detail: str = "",
    client_ip: str = "",
) -> None:
    conn.execute(
        """
        INSERT INTO auth_audit_logs (actor_username, action, target_username, detail, client_ip, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        (
            str(actor_username or "system")[:64],
            str(action or "")[:64],
            str(target_username or "")[:64],
            str(detail or "")[:400],
            str(client_ip or "")[:64],
            now_str(),
        ),
    )


def ensure_default_admin(conn: sqlite3.Connection) -> bool:
    cnt = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
    if cnt > 0:
        return False
    init_pwd = os.environ.get("DEFAULT_ADMIN_PASSWORD", "").strip() or DEFAULT_ADMIN_FALLBACK_PASSWORD
    ts = now_str()
    conn.execute(
        """
        INSERT INTO users (
            username, display_name, password_hash, role, role_label,
            permissions_json, is_active, must_change_password, note,
            last_login_at, created_at, updated_at
        ) VALUES (?, ?, ?, 'admin', '超级管理员', ?, 1, 1, '系统初始化默认管理员', '', ?, ?)
        """,
        (
            DEFAULT_ADMIN_USERNAME,
            "系统管理员",
            hash_password(init_pwd),
            json.dumps(ALL_PERMISSION_KEYS, ensure_ascii=False),
            ts,
            ts,
        ),
    )
    write_audit_log(
        conn,
        actor_username="system",
        action="init_admin",
        target_username=DEFAULT_ADMIN_USERNAME,
        detail="数据库初始化自动创建默认管理员（首次登录需强制修改密码）",
    )
    return True


def has_default_admin_pending_change(conn: sqlite3.Connection) -> bool:
    row = conn.execute(
        """
        SELECT 1 FROM users
        WHERE username = ? AND role = 'admin' AND is_active = 1 AND must_change_password = 1
        LIMIT 1
        """,
        (DEFAULT_ADMIN_USERNAME,),
    ).fetchone()
    return row is not None


def serialize_user(row: sqlite3.Row, active_sessions: int = 0) -> dict[str, Any]:
    role = str(row["role"] or "staff")
    try:
        raw_perms = json.loads(row["permissions_json"] or "[]")
        if not isinstance(raw_perms, list):
            raw_perms = []
    except (json.JSONDecodeError, TypeError):
        raw_perms = []
    perms = normalize_permissions(raw_perms, role=role)
    return {
        "id": int(row["id"]),
        "username": row["username"],
        "display_name": row["display_name"],
        "role": role,
        "role_label": row["role_label"] or ("超级管理员" if role == "admin" else "普通账号"),
        "permissions": perms,
        "is_active": bool(row["is_active"]),
        "must_change_password": bool(row["must_change_password"]),
        "note": row["note"] or "",
        "last_login_at": row["last_login_at"] or "",
        "created_at": row["created_at"] or "",
        "updated_at": row["updated_at"] or "",
        "active_sessions": int(active_sessions),
    }


def clear_all_sessions(conn: sqlite3.Connection) -> None:
    conn.execute("DELETE FROM user_sessions")


def create_session(
    conn: sqlite3.Connection,
    user_id: int,
    *,
    user_agent: str = "",
    client_ip: str = "",
) -> str:
    raw_token = secrets.token_urlsafe(32)
    token_hash = _hash_token(raw_token)
    now_dt = datetime.now()
    ts = now_dt.strftime("%Y-%m-%d %H:%M:%S")
    expires_at = (now_dt + timedelta(hours=SESSION_MAX_HOURS)).strftime("%Y-%m-%d %H:%M:%S")
    conn.execute(
        """
        INSERT INTO user_sessions (
            token_hash, user_id, boot_id, user_agent, client_ip, created_at, last_seen_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (token_hash, int(user_id), SERVER_BOOT_ID, str(user_agent or "")[:240], str(client_ip or "")[:64], ts, ts, expires_at),
    )
    return raw_token


def get_user_by_session_token(conn: sqlite3.Connection, raw_token: str | None) -> dict[str, Any] | None:
    if not raw_token or not raw_token.strip():
        return None
    token_hash = _hash_token(raw_token.strip())
    row = conn.execute(
        """
        SELECT
            s.token_hash, s.boot_id, s.expires_at,
            u.id, u.username, u.display_name, u.role, u.role_label,
            u.permissions_json, u.is_active, u.must_change_password,
            u.note, u.last_login_at, u.created_at, u.updated_at
        FROM user_sessions s
        JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?
        """,
        (token_hash,),
    ).fetchone()
    if not row:
        return None
    exp_dt = _parse_iso_dt(str(row["expires_at"] or ""))
    if row["boot_id"] != SERVER_BOOT_ID or not exp_dt or exp_dt <= datetime.now() or not row["is_active"]:
        conn.execute("DELETE FROM user_sessions WHERE token_hash = ?", (token_hash,))
        return None
    conn.execute("UPDATE user_sessions SET last_seen_at = ? WHERE token_hash = ?", (now_str(), token_hash))
    return serialize_user(row)


def revoke_session_token(conn: sqlite3.Connection, raw_token: str | None) -> None:
    if not raw_token:
        return
    conn.execute("DELETE FROM user_sessions WHERE token_hash = ?", (_hash_token(raw_token.strip()),))


def revoke_user_sessions(
    conn: sqlite3.Connection,
    user_id: int,
    *,
    keep_raw_token: str | None = None,
) -> int:
    if keep_raw_token:
        cur = conn.execute(
            "DELETE FROM user_sessions WHERE user_id = ? AND token_hash != ?",
            (int(user_id), _hash_token(keep_raw_token.strip())),
        )
    else:
        cur = conn.execute("DELETE FROM user_sessions WHERE user_id = ?", (int(user_id),))
    return int(cur.rowcount or 0)


def authenticate_user(
    conn: sqlite3.Connection,
    username_raw: str,
    password_raw: str,
    *,
    client_ip: str = "",
    user_agent: str = "",
) -> tuple[dict[str, Any], str]:
    username = str(username_raw or "").strip().lower()
    if not username or not password_raw:
        raise ValueError("请输入账号和密码")
    if not _check_login_rate_limit(client_ip, username):
        raise PermissionError("RATE_LIMITED:失败次数过多，请 5 分钟后再试")

    row = conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
    if not row or not verify_password(password_raw, str(row["password_hash"] or "")):
        _record_login_failure(client_ip, username)
        write_audit_log(
            conn,
            actor_username=username,
            action="login_failed",
            target_username=username,
            detail="账号或密码错误",
            client_ip=client_ip,
        )
        raise ValueError("账号或密码错误")

    if not row["is_active"]:
        write_audit_log(
            conn,
            actor_username=username,
            action="login_blocked",
            target_username=username,
            detail="账号已停用，拒绝登录",
            client_ip=client_ip,
        )
        raise PermissionError("DISABLED:该账号已被管理员停用，无法登录")

    _clear_login_failures(client_ip, username)
    ts = now_str()
    conn.execute("UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?", (ts, ts, int(row["id"])))
    token = create_session(conn, int(row["id"]), user_agent=user_agent, client_ip=client_ip)
    refreshed = conn.execute("SELECT * FROM users WHERE id = ?", (int(row["id"]),)).fetchone()
    write_audit_log(
        conn,
        actor_username=username,
        action="login_success",
        target_username=username,
        detail="登录成功（待修改初始密码）" if refreshed["must_change_password"] else "登录成功",
        client_ip=client_ip,
    )
    return serialize_user(refreshed, active_sessions=1), token


def change_own_password(
    conn: sqlite3.Connection,
    user_id: int,
    old_password: str,
    new_password: str,
    *,
    keep_raw_token: str | None = None,
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM users WHERE id = ?", (int(user_id),)).fetchone()
    if not row:
        raise ValueError("账号不存在")
    if not verify_password(old_password, str(row["password_hash"] or "")):
        raise ValueError("当前密码不正确")
    clean_new = validate_password(new_password)
    if clean_new == old_password:
        raise ValueError("新密码不能与当前密码相同")
    ts = now_str()
    conn.execute(
        """
        UPDATE users
        SET password_hash = ?, must_change_password = 0, updated_at = ?
        WHERE id = ?
        """,
        (hash_password(clean_new), ts, int(user_id)),
    )
    revoked = revoke_user_sessions(conn, int(user_id), keep_raw_token=keep_raw_token)
    write_audit_log(
        conn,
        actor_username=row["username"],
        action="change_password",
        target_username=row["username"],
        detail=f"用户修改登录密码，已清理其他设备会话 {revoked} 个",
        client_ip=client_ip,
    )
    updated = conn.execute("SELECT * FROM users WHERE id = ?", (int(user_id),)).fetchone()
    return serialize_user(updated, active_sessions=1 if keep_raw_token else 0)


def _count_active_admins(conn: sqlite3.Connection) -> int:
    return int(
        conn.execute(
            "SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1"
        ).fetchone()[0]
    )


def list_users(conn: sqlite3.Connection) -> dict[str, Any]:
    now_t = now_str()
    sess_rows = conn.execute(
        """
        SELECT user_id, COUNT(*) AS cnt
        FROM user_sessions
        WHERE boot_id = ? AND expires_at > ?
        GROUP BY user_id
        """,
        (SERVER_BOOT_ID, now_t),
    ).fetchall()
    sess_map = {int(r["user_id"]): int(r["cnt"]) for r in sess_rows}

    rows = conn.execute(
        "SELECT * FROM users ORDER BY CASE WHEN role='admin' THEN 0 ELSE 1 END, id ASC"
    ).fetchall()
    users = [serialize_user(r, active_sessions=sess_map.get(int(r["id"]), 0)) for r in rows]
    summary = {
        "total_users": len(users),
        "active_users": sum(1 for u in users if u["is_active"]),
        "admin_users": sum(1 for u in users if u["role"] == "admin" and u["is_active"]),
        "active_sessions": sum(u["active_sessions"] for u in users),
    }
    return {"users": users, "summary": summary}


def create_user(
    conn: sqlite3.Connection,
    *,
    username_raw: str,
    display_name: str,
    password_raw: str,
    role: str = "staff",
    role_label: str = "",
    permissions: list[str] | None = None,
    is_active: bool = True,
    must_change_password: bool = False,
    note: str = "",
    actor_username: str = "admin",
    client_ip: str = "",
) -> dict[str, Any]:
    username = normalize_username(username_raw)
    clean_name = str(display_name or "").strip()
    if not clean_name:
        raise ValueError("姓名/设备名称不能为空")
    pwd = validate_password(password_raw)
    clean_role = "admin" if str(role or "staff").strip() == "admin" else "staff"
    clean_label = str(role_label or "").strip() or ("超级管理员" if clean_role == "admin" else "自定义账号")
    norm_perms = normalize_permissions(permissions, role=clean_role)
    dup = conn.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone()
    if dup:
        raise ValueError(f"账号 {username} 已存在，请换一个登录名")
    ts = now_str()
    cur = conn.execute(
        """
        INSERT INTO users (
            username, display_name, password_hash, role, role_label,
            permissions_json, is_active, must_change_password, note,
            last_login_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)
        """,
        (
            username,
            clean_name[:64],
            hash_password(pwd),
            clean_role,
            clean_label[:48],
            json.dumps(norm_perms, ensure_ascii=False),
            1 if is_active else 0,
            1 if must_change_password else 0,
            str(note or "").strip()[:200],
            ts,
            ts,
        ),
    )
    uid = int(cur.lastrowid)
    write_audit_log(
        conn,
        actor_username=actor_username,
        action="create_user",
        target_username=username,
        detail=f"新建账号：{clean_name}（{clean_label}，权限 {len(norm_perms)} 项）",
        client_ip=client_ip,
    )
    row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
    return serialize_user(row, active_sessions=0)


def update_user(
    conn: sqlite3.Connection,
    user_id: int,
    *,
    display_name: str | None = None,
    role: str | None = None,
    role_label: str | None = None,
    permissions: list[str] | None = None,
    is_active: bool | None = None,
    must_change_password: bool | None = None,
    note: str | None = None,
    actor_user_id: int,
    actor_username: str,
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM users WHERE id = ?", (int(user_id),)).fetchone()
    if not row:
        raise LookupError("账号不存在")

    old_role = str(row["role"])
    old_active = bool(row["is_active"])
    new_role = ("admin" if str(role).strip() == "admin" else "staff") if role is not None else old_role
    new_active = bool(is_active) if is_active is not None else old_active

    if int(user_id) == int(actor_user_id):
        if not new_active:
            raise ValueError("不能停用当前登录的管理员自身账号")
        if new_role != "admin":
            raise ValueError("不能取消当前登录管理员自身的管理员身份")

    if old_role == "admin" and old_active and (new_role != "admin" or not new_active):
        if _count_active_admins(conn) <= 1:
            raise ValueError("系统至少需要保留 1 个启用状态的管理员账号")

    new_name = str(display_name).strip()[:64] if display_name is not None else row["display_name"]
    if not new_name:
        raise ValueError("姓名/设备名称不能为空")
    new_label = (
        str(role_label).strip()[:48]
        if role_label is not None
        else (row["role_label"] or ("超级管理员" if new_role == "admin" else "自定义账号"))
    )
    if not new_label:
        new_label = "超级管理员" if new_role == "admin" else "自定义账号"

    if permissions is not None:
        new_perms = normalize_permissions(permissions, role=new_role)
    else:
        try:
            old_perms = json.loads(row["permissions_json"] or "[]")
        except (json.JSONDecodeError, TypeError):
            old_perms = []
        new_perms = normalize_permissions(old_perms, role=new_role)

    new_must_change = bool(must_change_password) if must_change_password is not None else bool(row["must_change_password"])
    new_note = str(note).strip()[:200] if note is not None else (row["note"] or "")
    ts = now_str()

    conn.execute(
        """
        UPDATE users
        SET display_name = ?, role = ?, role_label = ?, permissions_json = ?,
            is_active = ?, must_change_password = ?, note = ?, updated_at = ?
        WHERE id = ?
        """,
        (
            new_name,
            new_role,
            new_label,
            json.dumps(new_perms, ensure_ascii=False),
            1 if new_active else 0,
            1 if new_must_change else 0,
            new_note,
            ts,
            int(user_id),
        ),
    )

    kicked = 0
    if not new_active:
        kicked = revoke_user_sessions(conn, int(user_id))

    detail = f"更新账号：{new_name}（{new_label}，{'启用' if new_active else '停用'}，权限 {len(new_perms)} 项）"
    if kicked:
        detail += f"，已下线 {kicked} 个会话"
    write_audit_log(
        conn,
        actor_username=actor_username,
        action="update_user",
        target_username=row["username"],
        detail=detail,
        client_ip=client_ip,
    )
    updated = conn.execute("SELECT * FROM users WHERE id = ?", (int(user_id),)).fetchone()
    sess_cnt = int(
        conn.execute(
            "SELECT COUNT(*) FROM user_sessions WHERE user_id = ? AND boot_id = ? AND expires_at > ?",
            (int(user_id), SERVER_BOOT_ID, ts),
        ).fetchone()[0]
    )
    return serialize_user(updated, active_sessions=sess_cnt)


def reset_user_password(
    conn: sqlite3.Connection,
    user_id: int,
    new_password: str,
    *,
    must_change_password: bool = True,
    actor_user_id: int,
    actor_username: str,
    keep_raw_token: str | None = None,
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM users WHERE id = ?", (int(user_id),)).fetchone()
    if not row:
        raise LookupError("账号不存在")
    clean_pwd = validate_password(new_password)
    ts = now_str()
    conn.execute(
        """
        UPDATE users
        SET password_hash = ?, must_change_password = ?, updated_at = ?
        WHERE id = ?
        """,
        (hash_password(clean_pwd), 1 if must_change_password else 0, ts, int(user_id)),
    )
    keep = keep_raw_token if int(user_id) == int(actor_user_id) else None
    kicked = revoke_user_sessions(conn, int(user_id), keep_raw_token=keep)
    write_audit_log(
        conn,
        actor_username=actor_username,
        action="reset_password",
        target_username=row["username"],
        detail=f"重置密码并强制下线 {kicked} 个会话",
        client_ip=client_ip,
    )
    updated = conn.execute("SELECT * FROM users WHERE id = ?", (int(user_id),)).fetchone()
    return serialize_user(updated, active_sessions=1 if keep else 0)


def delete_user(
    conn: sqlite3.Connection,
    user_id: int,
    *,
    actor_user_id: int,
    actor_username: str,
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM users WHERE id = ?", (int(user_id),)).fetchone()
    if not row:
        raise LookupError("账号不存在")
    if int(user_id) == int(actor_user_id):
        raise ValueError("不能删除当前登录的管理员自身账号")
    if row["role"] == "admin" and row["is_active"] and _count_active_admins(conn) <= 1:
        raise ValueError("系统至少需要保留 1 个启用状态的管理员账号")
    revoke_user_sessions(conn, int(user_id))
    conn.execute("DELETE FROM users WHERE id = ?", (int(user_id),))
    write_audit_log(
        conn,
        actor_username=actor_username,
        action="delete_user",
        target_username=row["username"],
        detail=f"删除账号：{row['display_name']}",
        client_ip=client_ip,
    )
    return {"ok": True, "deleted_username": row["username"]}


def list_audit_logs(conn: sqlite3.Connection, limit: int = 50) -> list[dict[str, Any]]:
    safe_limit = max(1, min(int(limit or 50), 200))
    rows = conn.execute(
        "SELECT * FROM auth_audit_logs ORDER BY id DESC LIMIT ?",
        (safe_limit,),
    ).fetchall()
    return [dict(r) for r in rows]


def resolve_required_permission(method: str, path: str) -> str | tuple[str, ...] | None:
    """
    集中式路由权限映射（默认 fail-closed）。
    返回值：
    - None: 公开路由
    - 'AUTH_ALLOW_PWD_CHANGE': 已登录即可（允许待改密状态）
    - 'AUTH_ANY': 已登录且已完成改密即可
    - 'ADMIN_ONLY': 仅管理员可访问
    - tuple[str, ...]: 拥有任意一项权限即可（管理员自动放行）
    """
    m = (method or "GET").upper()
    p = path or "/"

    if m == "OPTIONS":
        return None
    if p == "/" or p == "/favicon.ico" or p.startswith("/static/"):
        return None
    if p == "/api/health" and m == "GET":
        return None
    if p == "/api/auth/status" and m == "GET":
        return None
    if p == "/api/auth/login" and m == "POST":
        return None
    if p == "/api/auth/logout" and m == "POST":
        return None

    if p == "/api/auth/me" and m == "GET":
        return "AUTH_ALLOW_PWD_CHANGE"
    if p == "/api/auth/change-password" and m == "POST":
        return "AUTH_ALLOW_PWD_CHANGE"
    if p == "/api/auth/bootstrap" and m == "GET":
        return "AUTH_ANY"

    # Dashboard
    if p == "/api/dashboard" and m == "GET":
        return ("dashboard:view",)

    # Market
    if p == "/api/market/prices" and m == "GET":
        return ("market:view", "pricing:view")
    if p == "/api/market/history" and m == "GET":
        return ("market:view",)
    if p in ("/api/market/refresh", "/api/market/load-mock", "/api/market/import-csv", "/api/market/favorite") and m == "POST":
        return ("market:edit",)

    # Pricing & Fruit Cut BOM
    if p in ("/api/fruit-cut/recipes", "/api/fruit-cut/loss-presets") and m == "GET":
        return ("pricing:view",)
    if p in ("/api/fruit-cut/calculate", "/api/pricing/calculate") and m == "POST":
        return ("pricing:view",)
    if p == "/api/fruit-cut/purchase-prices" and m == "GET":
        return ("pricing:view", "purchase:view")
    if p in ("/api/fruit-cut/recipes", "/api/fruit-cut/loss-presets") and m == "POST":
        return ("pricing:edit",)
    if re.match(r"^/api/fruit-cut/recipes/\d+$", p):
        if m == "PUT":
            return ("pricing:edit",)
        if m == "DELETE":
            return ("pricing:delete",)

    # Purchase ledger
    if p == "/api/purchase-ledger/records" and m == "GET":
        return ("purchase:view",)
    if p == "/api/purchase-ledger/records" and m == "POST":
        return ("purchase:edit",)
    if p == "/api/purchase-ledger/import-backup" and m == "POST":
        return ("purchase:edit",)
    if re.match(r"^/api/purchase-ledger/records/\d+$", p):
        if m == "PUT":
            return ("purchase:edit",)
        if m == "DELETE":
            return ("purchase:delete",)
    if p == "/api/purchase-ledger/export.xlsx" and m == "GET":
        return ("purchase:export",)

    # Snacks
    if p in ("/api/snacks/overview", "/api/snacks/lookup") and m == "GET":
        return ("snacks:view",)
    if p in ("/api/snacks/stock-in", "/api/snacks/import-excel") and m == "POST":
        return ("snacks:edit",)
    if re.match(r"^/api/snacks/products/\d+$", p):
        if m == "PUT":
            return ("snacks:edit",)
        if m == "DELETE":
            return ("snacks:delete",)
    if re.match(r"^/api/snacks/batches/\d+/consume$", p) and m == "POST":
        return ("snacks:edit",)
    if p == "/api/snacks/export-miniprogram.xlsx" and m == "GET":
        return ("snacks:export",)

    # Settlements
    if p in ("/api/settlements/preview", "/api/settlements", "/api/settlements/product-costs") and m == "GET":
        return ("settlement:view",)
    if p in (
        "/api/settlements",
        "/api/settlements/import-orders",
        "/api/settlements/import-sales",
        "/api/settlements/product-costs",
    ) and m == "POST":
        return ("settlement:edit",)

    # Inventory / Fruit Shrinkage
    if p == "/api/inventory/batches" and m == "GET":
        return ("inventory:view",)
    if p in ("/api/inventory/batches", "/api/inventory/shrinkage") and m == "POST":
        return ("inventory:edit",)
    if re.match(r"^/api/inventory/batches/\d+/clear$", p) and m == "POST":
        return ("inventory:edit",)

    # Monthly P&L
    if p == "/api/pnl" and m == "GET":
        return ("pnl:view",)
    if p == "/api/pnl/expenses" and m == "PUT":
        return ("pnl:edit",)
    if p == "/api/pnl/export-csv" and m == "GET":
        return ("pnl:export",)

    # Settings & System
    if p in ("/api/settings", "/api/system/update/status", "/api/system/update/check") and m == "GET":
        return ("settings:view",)
    if p in ("/api/settings", "/api/system/update/config") and m == "PUT":
        return ("settings:edit",)
    if p == "/api/system/backup-db" and m == "GET":
        return ("settings:backup",)
    if p in (
        "/api/system/create-local-backup",
        "/api/system/restore-db",
        "/api/system/clear-demo",
        "/api/system/reseed-demo",
        "/api/system/update/apply",
    ) and m == "POST":
        return ("settings:backup",)

    # Admin OA & Legacy Member endpoints & Fail-closed default for /api/*
    if p.startswith("/api/admin/") or p.startswith("/api/members") or p.startswith("/api/"):
        return "ADMIN_ONLY"

    return None
