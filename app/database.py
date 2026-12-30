from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any, Iterator

ROOT_DIR = Path(__file__).resolve().parent.parent
DB_PATH = ROOT_DIR / "fruit_shop.db"
BACKUP_DIR = ROOT_DIR / "backups"

DEFAULT_SETTINGS: dict[str, Any] = {
    "shop_name": "TATA果物商店",
    "reserve_ratio": 0.65,
    "shrinkage_warn_ratio": 0.10,
    "elec_unit_price": 0.70,
    "default_rent": 833.00,
    "is_demo_data": True,
    "update_repo_url": "https://github.com/Meacle/fruit-shop-workbench",
    "update_branch": "main",
    "update_proxy": "",
}

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS shop_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS market_prices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT '果品',
    min_price REAL NOT NULL,
    avg_price REAL NOT NULL,
    max_price REAL NOT NULL,
    spec TEXT NOT NULL DEFAULT 'KG',
    price_date TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'live',
    updated_at TEXT NOT NULL,
    UNIQUE(name, price_date)
);

CREATE TABLE IF NOT EXISTS market_favorites (
    name TEXT PRIMARY KEY,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    phone TEXT NOT NULL UNIQUE,
    channel TEXT NOT NULL DEFAULT '门店储值',
    referrer_note TEXT NOT NULL DEFAULT '',
    balance REAL NOT NULL DEFAULT 0.0,
    total_recharged REAL NOT NULL DEFAULT 0.0,
    total_consumed REAL NOT NULL DEFAULT 0.0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS member_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    tx_type TEXT NOT NULL CHECK(tx_type IN ('RECHARGE', 'CONSUME')),
    amount REAL NOT NULL CHECK(amount > 0),
    balance_after REAL NOT NULL,
    tx_date TEXT NOT NULL,
    payment_method TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_settlements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    settle_date TEXT NOT NULL UNIQUE,
    alipay_in REAL NOT NULL DEFAULT 0.0,
    wechat_in REAL NOT NULL DEFAULT 0.0,
    cash_in REAL NOT NULL DEFAULT 0.0,
    total_cash_in REAL NOT NULL DEFAULT 0.0,
    member_recharge_total REAL NOT NULL DEFAULT 0.0,
    member_consume_total REAL NOT NULL DEFAULT 0.0,
    walkin_revenue REAL NOT NULL DEFAULT 0.0,
    true_total_revenue REAL NOT NULL DEFAULT 0.0,
    operator TEXT NOT NULL DEFAULT '店长',
    note TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS inventory_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_name TEXT NOT NULL,
    category TEXT NOT NULL CHECK(category IN ('水果', '果切', '零食', '包材')),
    weight_qty REAL NOT NULL CHECK(weight_qty > 0),
    remaining_qty REAL NOT NULL CHECK(remaining_qty >= 0),
    unit TEXT NOT NULL DEFAULT '斤',
    unit_cost REAL NOT NULL CHECK(unit_cost >= 0),
    total_cost REAL NOT NULL,
    purchase_date TEXT NOT NULL,
    shelf_life_days INTEGER NOT NULL CHECK(shelf_life_days >= 1),
    expiry_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'CLEARED')),
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shrinkage_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER NOT NULL REFERENCES inventory_batches(id) ON DELETE CASCADE,
    item_name TEXT NOT NULL,
    loss_qty REAL NOT NULL CHECK(loss_qty > 0),
    unit_cost REAL NOT NULL,
    loss_amount REAL NOT NULL,
    loss_date TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS monthly_expenses (
    month TEXT PRIMARY KEY,
    rent REAL NOT NULL DEFAULT 833.0,
    elec_kwh REAL NOT NULL DEFAULT 0.0,
    elec_rate REAL NOT NULL DEFAULT 0.7,
    elec_cost REAL NOT NULL DEFAULT 0.0,
    water_cost REAL NOT NULL DEFAULT 0.0,
    full_time_salary REAL NOT NULL DEFAULT 0.0,
    part_time_labor REAL NOT NULL DEFAULT 0.0,
    misc_cost REAL NOT NULL DEFAULT 0.0,
    note TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fruit_cut_recipes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    box_spec TEXT NOT NULL DEFAULT '标准果切盒',
    packaging_cost REAL NOT NULL DEFAULT 1.80 CHECK(packaging_cost >= 0),
    target_margin_pct REAL NOT NULL DEFAULT 50.0 CHECK(target_margin_pct >= 10 AND target_margin_pct <= 85),
    note TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fruit_cut_recipe_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recipe_id INTEGER NOT NULL REFERENCES fruit_cut_recipes(id) ON DELETE CASCADE,
    fruit_name TEXT NOT NULL,
    market_fruit_name TEXT NOT NULL DEFAULT '',
    grams REAL NOT NULL CHECK(grams > 0),
    price_per_kg REAL NOT NULL CHECK(price_per_kg >= 0),
    use_market_price INTEGER NOT NULL DEFAULT 1,
    process_loss_pct REAL NOT NULL DEFAULT 15.0 CHECK(process_loss_pct >= 0 AND process_loss_pct < 95)
);

CREATE TABLE IF NOT EXISTS purchase_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    purchase_date TEXT NOT NULL,
    supplier TEXT NOT NULL,
    food_name TEXT NOT NULL,
    variety TEXT NOT NULL DEFAULT '',
    spec TEXT NOT NULL DEFAULT '斤',
    quantity REAL NOT NULL DEFAULT 0,
    unit_price REAL NOT NULL DEFAULT 0,
    freight REAL NOT NULL DEFAULT 0,
    amount REAL NOT NULL DEFAULT 0,
    prod_date TEXT NOT NULL DEFAULT '',
    shelf_life TEXT NOT NULL DEFAULT '',
    receipt_no TEXT NOT NULL DEFAULT '',
    supplier_contact TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_market_date ON market_prices(price_date DESC, name);
CREATE INDEX IF NOT EXISTS idx_market_name ON market_prices(name, price_date ASC);
CREATE INDEX IF NOT EXISTS idx_member_tx_date ON member_transactions(tx_date DESC, tx_type);
CREATE INDEX IF NOT EXISTS idx_member_tx_member ON member_transactions(member_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_batches_expiry ON inventory_batches(status, expiry_date ASC);
CREATE INDEX IF NOT EXISTS idx_shrinkage_date ON shrinkage_records(loss_date DESC);
CREATE INDEX IF NOT EXISTS idx_bom_items_recipe ON fruit_cut_recipe_items(recipe_id);
CREATE INDEX IF NOT EXISTS idx_purchase_ledger_date ON purchase_ledger(purchase_date DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_purchase_ledger_supplier ON purchase_ledger(supplier);
CREATE INDEX IF NOT EXISTS idx_purchase_ledger_food ON purchase_ledger(food_name);
"""


def now_str() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def connect_db(db_path: Path | None = None) -> sqlite3.Connection:
    target_db = db_path if db_path is not None else DB_PATH
    conn = sqlite3.connect(str(target_db), timeout=15.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA synchronous = NORMAL;")
    return conn


@contextmanager
def get_db(db_path: Path | None = None) -> Iterator[sqlite3.Connection]:
    conn = connect_db(db_path)
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _run_incremental_migrations(conn: sqlite3.Connection) -> None:
    """增量迁移既有数据库：保留全部历史行情与业务流水，原位更新品牌名并清理敏感字样。"""
    ts = now_str()

    # 1. 移除历史遗留股权配置项
    conn.execute("DELETE FROM shop_settings WHERE key = 'partners'")

    # 2. 将旧品牌名“青果集”升级为“TATA果物商店”
    row = conn.execute("SELECT value FROM shop_settings WHERE key = 'shop_name'").fetchone()
    if row:
        try:
            cur_name = str(json.loads(row["value"]))
        except (json.JSONDecodeError, TypeError):
            cur_name = str(row["value"])
        if "青果集" in cur_name or not cur_name.strip():
            conn.execute(
                "UPDATE shop_settings SET value = ?, updated_at = ? WHERE key = 'shop_name'",
                (json.dumps("TATA果物商店", ensure_ascii=False), ts),
            )

    # 3. 清洗旧演示会员档案中遗留的敏感渠道/引荐字样，保留会员与余额流水
    sanitized_notes = {
        "顾景行": "偏好智利车厘子与应季礼盒",
        "沈清禾": "常订鲜切果盘，偏好低糖多拼",
        "陆怀瑾": "偏好晴王无籽葡萄与蜜瓜",
        "唐晚舟": "偏好爱媛果冻橙与冻干零食",
        "许知微": "偏好低卡轻体鲜切果切盒",
        "赵孟泽": "晚市高频复购草莓与酸奶果捞",
    }
    sensitive_tokens = ("合伙人", "股东", "人脉", "引荐", "转介绍", "拓客", "拉新", "推荐办卡", "朋友")
    members = conn.execute("SELECT id, name, channel, referrer_note FROM members").fetchall()
    for m in members:
        ch = str(m["channel"] or "")
        note = str(m["referrer_note"] or "")
        need_ch = any(tok in ch for tok in sensitive_tokens)
        need_note = any(tok in note for tok in sensitive_tokens)
        if need_ch or need_note:
            new_ch = "门店储值" if need_ch else ch
            new_note = sanitized_notes.get(m["name"], "门店常客，偏好应季鲜果") if need_note else note
            conn.execute(
                "UPDATE members SET channel = ?, referrer_note = ? WHERE id = ?",
                (new_ch, new_note, m["id"]),
            )

    # 4. 清洗流水备注中的旧敏感词
    txs = conn.execute("SELECT id, note FROM member_transactions").fetchall()
    for t in txs:
        note = str(t["note"] or "")
        if any(tok in note for tok in sensitive_tokens):
            clean = (
                note.replace("老客转介绍储值", "常规储值续卡")
                .replace("股东引荐储值卡", "常规储值开卡")
                .replace("合伙人", "门店")
                .replace("股东", "门店")
            )
            conn.execute("UPDATE member_transactions SET note = ? WHERE id = ?", (clean, t["id"]))


def init_schema(db_path: Path | None = None) -> None:
    target_db = db_path if db_path is not None else DB_PATH
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    with get_db(target_db) as conn:
        conn.executescript(SCHEMA_SQL)
        ts = now_str()
        for key, val in DEFAULT_SETTINGS.items():
            conn.execute(
                "INSERT OR IGNORE INTO shop_settings (key, value, updated_at) VALUES (?, ?, ?)",
                (key, json.dumps(val, ensure_ascii=False), ts),
            )
        _run_incremental_migrations(conn)


def get_settings(conn: sqlite3.Connection) -> dict[str, Any]:
    rows = conn.execute("SELECT key, value FROM shop_settings").fetchall()
    result = dict(DEFAULT_SETTINGS)
    for row in rows:
        if row["key"] not in DEFAULT_SETTINGS:
            continue
        try:
            result[row["key"]] = json.loads(row["value"])
        except (json.JSONDecodeError, TypeError):
            result[row["key"]] = row["value"]
    return result


def update_settings(conn: sqlite3.Connection, updates: dict[str, Any]) -> dict[str, Any]:
    ts = now_str()
    for key, val in updates.items():
        if key not in DEFAULT_SETTINGS:
            continue
        conn.execute(
            """
            INSERT INTO shop_settings (key, value, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
            """,
            (key, json.dumps(val, ensure_ascii=False), ts),
        )
    return get_settings(conn)


def create_db_backup(tag: str = "manual", db_path: Path | None = None) -> Path:
    """使用 SQLite 原生在线备份 API 生成单文件一致性快照（兼容 WAL 模式）。"""
    target_db = db_path if db_path is not None else DB_PATH
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    safe_tag = "".join(c for c in tag if c.isalnum() or c in ("-", "_")) or "backup"
    target = BACKUP_DIR / f"fruit_shop_{safe_tag}_{stamp}.db"
    if not target_db.exists():
        init_schema(target_db)
    src = sqlite3.connect(str(target_db))
    dst = sqlite3.connect(str(target))
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    backups = sorted(BACKUP_DIR.glob("fruit_shop_*.db"), key=lambda p: p.stat().st_mtime, reverse=True)
    for stale in backups[30:]:
        try:
            stale.unlink()
        except OSError:
            pass
    return target


def restore_db_from_file(uploaded_path: Path, db_path: Path | None = None) -> None:
    """校验上传的 SQLite 文件完整性并在恢复前自动备份当前库。"""
    target_db = db_path if db_path is not None else DB_PATH
    check_conn = sqlite3.connect(str(uploaded_path))
    try:
        res = check_conn.execute("PRAGMA integrity_check;").fetchone()
        if not res or res[0] != "ok":
            raise ValueError("数据库完整性校验未通过")
        tables = {
            r[0]
            for r in check_conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        required = {"members", "member_transactions", "daily_settlements", "market_prices"}
        if not required.issubset(tables):
            raise ValueError("备份文件缺少工作台核心数据表")
    finally:
        check_conn.close()

    if target_db.exists():
        create_db_backup(tag="pre_restore", db_path=target_db)

    src = sqlite3.connect(str(uploaded_path))
    dst = sqlite3.connect(str(target_db))
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    uploaded_path.unlink(missing_ok=True)
    init_schema(target_db)
