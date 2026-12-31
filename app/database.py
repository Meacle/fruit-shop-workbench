from __future__ import annotations

import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any, Iterator

ROOT_DIR = Path(__file__).resolve().parent.parent
DB_PATH = Path(os.environ.get("DB_PATH") or (ROOT_DIR / "fruit_shop.db"))
BACKUP_DIR = Path(os.environ.get("BACKUP_DIR") or (ROOT_DIR / "backups"))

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
    "snack_warn_yellow_days": 45,
    "snack_warn_red_days": 30,
    "miniprogram_default_image_url": "https://cypt.1903it.com/yb_wm/2624/2023/06/08/202306081433066995.png",
    "last_auto_backup_at": "",
    "last_auto_backup_file": "",
    "weather_lat": 31.8112,
    "weather_lon": 119.9741,
    "weather_city": "常州",
    "webhook_enabled": False,
    "webhook_platform": "wecom",
    "webhook_url": "",
    "webhook_on_approval": True,
    "webhook_morning_enabled": True,
    "webhook_morning_time": "08:00",
    "webhook_evening_enabled": True,
    "webhook_evening_time": "22:00",
    "last_webhook_morning_date": "",
    "last_webhook_evening_date": "",
}

DEFAULT_FRUIT_LOSS_PRESETS: list[tuple[str, float]] = [
    ("西瓜", 35.0),
    ("麒麟西瓜", 35.0),
    ("蜜瓜", 30.0),
    ("玉菇蜜瓜", 30.0),
    ("哈密瓜", 32.0),
    ("火龙果", 25.0),
    ("红心火龙果", 25.0),
    ("菠萝", 38.0),
    ("凤梨", 35.0),
    ("芒果", 30.0),
    ("橙子", 22.0),
    ("爱媛橙", 22.0),
    ("柚子", 35.0),
    ("猕猴桃", 18.0),
    ("奇异果", 18.0),
    ("苹果", 12.0),
    ("梨", 15.0),
    ("草莓", 10.0),
    ("葡萄", 8.0),
    ("晴王葡萄", 8.0),
    ("车厘子", 6.0),
    ("蓝莓", 5.0),
    ("芭乐", 8.0),
    ("金桔", 3.0),
    ("榴莲", 65.0),
]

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
    miniprogram_in REAL NOT NULL DEFAULT 0.0,
    total_cash_in REAL NOT NULL DEFAULT 0.0,
    member_recharge_total REAL NOT NULL DEFAULT 0.0,
    member_consume_total REAL NOT NULL DEFAULT 0.0,
    walkin_revenue REAL NOT NULL DEFAULT 0.0,
    true_total_revenue REAL NOT NULL DEFAULT 0.0,
    goods_cost REAL NOT NULL DEFAULT 0.0,
    gross_profit REAL NOT NULL DEFAULT 0.0,
    gross_margin_pct REAL NOT NULL DEFAULT 0.0,
    cost_source TEXT NOT NULL DEFAULT 'manual',
    sales_report_json TEXT NOT NULL DEFAULT '',
    order_report_json TEXT NOT NULL DEFAULT '',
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
    category TEXT NOT NULL DEFAULT '果切/拼盘',
    box_spec TEXT NOT NULL DEFAULT '标准果切盒',
    packaging_cost REAL NOT NULL DEFAULT 0.0 CHECK(packaging_cost >= 0),
    target_margin_pct REAL NOT NULL DEFAULT 50.0 CHECK(target_margin_pct >= 0 AND target_margin_pct < 100),
    pricing_mode TEXT NOT NULL DEFAULT 'margin',
    custom_price REAL,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fruit_cut_recipe_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recipe_id INTEGER NOT NULL REFERENCES fruit_cut_recipes(id) ON DELETE CASCADE,
    fruit_name TEXT NOT NULL,
    market_fruit_name TEXT NOT NULL DEFAULT '',
    grams REAL NOT NULL CHECK(grams > 0),
    price_per_kg REAL NOT NULL CHECK(price_per_kg >= 0),
    qty REAL NOT NULL DEFAULT 0.0,
    qty_unit TEXT NOT NULL DEFAULT 'g',
    unit_price REAL NOT NULL DEFAULT 0.0,
    price_unit TEXT NOT NULL DEFAULT 'kg',
    use_market_price INTEGER NOT NULL DEFAULT 0,
    price_source TEXT NOT NULL DEFAULT 'manual',
    process_loss_pct REAL NOT NULL DEFAULT 15.0 CHECK(process_loss_pct >= 0 AND process_loss_pct < 95)
);

CREATE TABLE IF NOT EXISTS pricing_recipe_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recipe_id INTEGER,
    recipe_name TEXT NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('UPDATE', 'DELETE')),
    snapshot_json TEXT NOT NULL,
    actor_username TEXT NOT NULL DEFAULT '',
    actor_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pricing_retail_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    category TEXT NOT NULL DEFAULT '精品礼盒',
    unit_cost REAL NOT NULL DEFAULT 0.0 CHECK(unit_cost >= 0),
    packaging_cost REAL NOT NULL DEFAULT 0.0 CHECK(packaging_cost >= 0),
    pricing_mode TEXT NOT NULL DEFAULT 'margin',
    target_margin_pct REAL NOT NULL DEFAULT 50.0 CHECK(target_margin_pct >= 0 AND target_margin_pct < 100),
    target_markup_pct REAL NOT NULL DEFAULT 100.0 CHECK(target_markup_pct >= 0),
    custom_price REAL,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fruit_loss_presets (
    fruit_name TEXT PRIMARY KEY,
    loss_pct REAL NOT NULL CHECK(loss_pct >= 0 AND loss_pct < 95),
    source TEXT NOT NULL DEFAULT 'default',
    raw_grams REAL NOT NULL DEFAULT 0,
    net_grams REAL NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS product_cost_map (
    product_name TEXT PRIMARY KEY,
    category TEXT NOT NULL DEFAULT '',
    unit_cost REAL NOT NULL DEFAULT 0.0,
    source TEXT NOT NULL DEFAULT 'manual',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS snack_products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    barcode TEXT NOT NULL UNIQUE,
    category TEXT NOT NULL DEFAULT '零食',
    name TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    image_url TEXT NOT NULL DEFAULT '',
    spec TEXT NOT NULL DEFAULT '',
    unit TEXT NOT NULL DEFAULT '份',
    cost_price REAL NOT NULL DEFAULT 0.0,
    retail_price REAL NOT NULL DEFAULT 0.0,
    packaging_fee REAL NOT NULL DEFAULT 0.0,
    default_shelf_life_days INTEGER NOT NULL DEFAULT 180,
    sort_order INTEGER NOT NULL DEFAULT 100,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS snack_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL REFERENCES snack_products(id) ON DELETE CASCADE,
    batch_qty REAL NOT NULL CHECK(batch_qty > 0),
    remaining_qty REAL NOT NULL CHECK(remaining_qty >= 0),
    cost_price REAL NOT NULL DEFAULT 0.0,
    prod_date TEXT NOT NULL,
    shelf_life_days INTEGER NOT NULL CHECK(shelf_life_days >= 1),
    expiry_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'CLEARED')),
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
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

CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'staff' CHECK(role IN ('admin', 'staff')),
    role_label TEXT NOT NULL DEFAULT '自定义账号',
    permissions_json TEXT NOT NULL DEFAULT '[]',
    is_active INTEGER NOT NULL DEFAULT 1,
    must_change_password INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    last_login_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    boot_id TEXT NOT NULL,
    user_agent TEXT NOT NULL DEFAULT '',
    client_ip TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_username TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL,
    target_username TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '',
    client_ip TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_user_id INTEGER,
    actor_username TEXT NOT NULL DEFAULT '',
    actor_name TEXT NOT NULL DEFAULT '',
    module TEXT NOT NULL DEFAULT 'auth',
    action TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    client_ip TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oa_attendance (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    work_date TEXT NOT NULL,
    clock_in_at TEXT NOT NULL,
    clock_out_at TEXT NOT NULL DEFAULT '',
    clock_in_ip TEXT NOT NULL DEFAULT '',
    clock_out_ip TEXT NOT NULL DEFAULT '',
    hours REAL NOT NULL DEFAULT 0.0,
    status TEXT NOT NULL DEFAULT 'WORKING' CHECK(status IN ('WORKING', 'COMPLETED', 'ADJUSTED')),
    note TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oa_shifts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shift_date TEXT NOT NULL,
    shift_slot TEXT NOT NULL CHECK(shift_slot IN ('morning', 'middle', 'evening')),
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    note TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    UNIQUE(shift_date, shift_slot, user_id)
);

CREATE TABLE IF NOT EXISTS oa_sop_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shift_type TEXT NOT NULL CHECK(shift_type IN ('open', 'close')),
    title TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 100,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oa_sop_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    template_id INTEGER NOT NULL REFERENCES oa_sop_templates(id) ON DELETE CASCADE,
    sop_date TEXT NOT NULL,
    completed_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    completed_by_name TEXT NOT NULL DEFAULT '',
    completed_at TEXT NOT NULL,
    UNIQUE(template_id, sop_date)
);

CREATE TABLE IF NOT EXISTS oa_handovers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('normal', 'urgent')),
    created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_by_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN', 'DONE')),
    handled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    handled_by_name TEXT NOT NULL DEFAULT '',
    handled_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS oa_approvals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    approval_type TEXT NOT NULL CHECK(approval_type IN ('petty_cash', 'large_shrinkage')),
    title TEXT NOT NULL,
    amount REAL NOT NULL CHECK(amount > 0),
    description TEXT NOT NULL DEFAULT '',
    photo_path TEXT NOT NULL DEFAULT '',
    batch_id INTEGER REFERENCES inventory_batches(id) ON DELETE SET NULL,
    loss_qty REAL NOT NULL DEFAULT 0.0,
    expense_month TEXT NOT NULL DEFAULT '',
    applicant_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    applicant_name TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING', 'APPROVED', 'REJECTED')),
    reviewer_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reviewer_name TEXT NOT NULL DEFAULT '',
    review_note TEXT NOT NULL DEFAULT '',
    reviewed_at TEXT NOT NULL DEFAULT '',
    posted_ref TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oa_announcements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    require_confirm INTEGER NOT NULL DEFAULT 1,
    is_pinned INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_by_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oa_announcement_reads (
    announcement_id INTEGER NOT NULL REFERENCES oa_announcements(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    read_at TEXT NOT NULL,
    PRIMARY KEY(announcement_id, user_id)
);

CREATE TABLE IF NOT EXISTS oa_restock_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT '水果',
    urgency TEXT NOT NULL DEFAULT 'normal' CHECK(urgency IN ('normal', 'urgent')),
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING', 'PURCHASED')),
    reported_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reported_by_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    purchased_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    purchased_by_name TEXT NOT NULL DEFAULT '',
    purchased_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS gift_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_no TEXT NOT NULL UNIQUE,
    customer_name TEXT NOT NULL,
    customer_phone TEXT NOT NULL DEFAULT '',
    delivery_type TEXT NOT NULL DEFAULT 'PICKUP' CHECK(delivery_type IN ('PICKUP', 'DELIVERY')),
    delivery_at TEXT NOT NULL,
    budget_amount REAL NOT NULL DEFAULT 0.0 CHECK(budget_amount >= 0),
    payment_status TEXT NOT NULL DEFAULT 'DEPOSIT' CHECK(payment_status IN ('UNPAID', 'DEPOSIT', 'PAID')),
    deposit_amount REAL NOT NULL DEFAULT 0.0 CHECK(deposit_amount >= 0),
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING', 'PREPARING', 'READY', 'COMPLETED')),
    items_json TEXT NOT NULL DEFAULT '[]',
    greeting_card TEXT NOT NULL DEFAULT '',
    internal_note TEXT NOT NULL DEFAULT '',
    internal_cost REAL NOT NULL DEFAULT 0.0 CHECK(internal_cost >= 0),
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_by_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS suppliers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    contact_name TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL DEFAULT '',
    main_categories TEXT NOT NULL DEFAULT '',
    settlement_cycle TEXT NOT NULL DEFAULT '现结',
    quality_rating INTEGER NOT NULL DEFAULT 5 CHECK(quality_rating >= 1 AND quality_rating <= 5),
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stocktake_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_no TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT', 'CONFIRMED')),
    total_items INTEGER NOT NULL DEFAULT 0,
    variance_items INTEGER NOT NULL DEFAULT 0,
    total_variance_amount REAL NOT NULL DEFAULT 0.0,
    note TEXT NOT NULL DEFAULT '',
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_by_name TEXT NOT NULL DEFAULT '',
    confirmed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    confirmed_by_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    confirmed_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS stocktake_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL REFERENCES stocktake_sessions(id) ON DELETE CASCADE,
    batch_type TEXT NOT NULL CHECK(batch_type IN ('fruit', 'snack')),
    batch_id INTEGER NOT NULL,
    item_name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT '',
    unit TEXT NOT NULL DEFAULT '斤',
    expiry_date TEXT NOT NULL DEFAULT '',
    system_qty REAL NOT NULL DEFAULT 0.0,
    actual_qty REAL,
    variance_qty REAL NOT NULL DEFAULT 0.0,
    unit_cost REAL NOT NULL DEFAULT 0.0,
    variance_amount REAL NOT NULL DEFAULT 0.0,
    note TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS oa_knowledge_docs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category TEXT NOT NULL DEFAULT '鲜果储存',
    title TEXT NOT NULL,
    content_md TEXT NOT NULL,
    tags TEXT NOT NULL DEFAULT '',
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_by_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS b2b_receivables (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bill_no TEXT NOT NULL UNIQUE,
    org_name TEXT NOT NULL,
    contact_name TEXT NOT NULL DEFAULT '',
    contact_phone TEXT NOT NULL DEFAULT '',
    item_summary TEXT NOT NULL DEFAULT '',
    total_amount REAL NOT NULL CHECK(total_amount >= 0),
    paid_amount REAL NOT NULL DEFAULT 0.0 CHECK(paid_amount >= 0),
    due_date TEXT NOT NULL,
    invoice_status TEXT NOT NULL DEFAULT 'UNINVOICED' CHECK(invoice_status IN ('UNINVOICED', 'INVOICED')),
    status TEXT NOT NULL DEFAULT 'UNPAID' CHECK(status IN ('UNPAID', 'PARTIAL', 'PAID')),
    note TEXT NOT NULL DEFAULT '',
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_by_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS b2b_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    receivable_id INTEGER NOT NULL REFERENCES b2b_receivables(id) ON DELETE CASCADE,
    amount REAL NOT NULL CHECK(amount > 0),
    pay_date TEXT NOT NULL,
    payment_method TEXT NOT NULL DEFAULT '对公转账',
    note TEXT NOT NULL DEFAULT '',
    recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    recorded_by_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS crm_customers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nickname TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    favorite_tags TEXT NOT NULL DEFAULT '',
    avoid_note TEXT NOT NULL DEFAULT '',
    recent_preference TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS clearance_prices (
    item_key TEXT PRIMARY KEY,
    clearance_price REAL NOT NULL CHECK(clearance_price >= 0),
    tier_mode TEXT NOT NULL DEFAULT 'off30',
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cold_chain_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    log_date TEXT NOT NULL,
    shift TEXT NOT NULL DEFAULT 'morning' CHECK(shift IN ('morning', 'evening')),
    cabinet_temp REAL NOT NULL,
    freezer_temp REAL NOT NULL,
    disinfected INTEGER NOT NULL DEFAULT 1,
    is_alert INTEGER NOT NULL DEFAULT 0,
    alert_reason TEXT NOT NULL DEFAULT '',
    operator_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    operator_name TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS weather_cache (
    cache_key TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    fetched_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS marketing_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    event_month INTEGER NOT NULL CHECK(event_month >= 1 AND event_month <= 12),
    event_day INTEGER NOT NULL CHECK(event_day >= 1 AND event_day <= 31),
    event_date_override TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '礼盒节点',
    prep_tip TEXT NOT NULL DEFAULT '',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS webhook_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type TEXT NOT NULL,
    platform TEXT NOT NULL,
    status TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS commission_rules (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    gift_mode TEXT NOT NULL DEFAULT 'percent' CHECK(gift_mode IN ('percent', 'fixed')),
    gift_rate_pct REAL NOT NULL DEFAULT 3.0,
    gift_threshold REAL NOT NULL DEFAULT 200.0,
    gift_fixed_bonus REAL NOT NULL DEFAULT 10.0,
    clearance_rate_pct REAL NOT NULL DEFAULT 2.0,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS commission_sales (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sale_date TEXT NOT NULL,
    sale_type TEXT NOT NULL DEFAULT 'clearance' CHECK(sale_type IN ('clearance', 'high_margin')),
    item_name TEXT NOT NULL,
    sale_amount REAL NOT NULL CHECK(sale_amount >= 0),
    sales_staff_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    sales_staff_name TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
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
CREATE INDEX IF NOT EXISTS idx_snack_products_barcode ON snack_products(barcode);
CREATE INDEX IF NOT EXISTS idx_snack_batches_product ON snack_batches(product_id, status);
CREATE INDEX IF NOT EXISTS idx_snack_batches_expiry ON snack_batches(status, expiry_date ASC);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_auth_audit_created ON auth_audit_logs(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_module ON audit_logs(module, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON audit_logs(actor_username, id DESC);
CREATE INDEX IF NOT EXISTS idx_oa_attendance_user_date ON oa_attendance(user_id, work_date DESC);
CREATE INDEX IF NOT EXISTS idx_oa_shifts_date ON oa_shifts(shift_date, shift_slot);
CREATE INDEX IF NOT EXISTS idx_oa_approvals_status ON oa_approvals(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_oa_restock_status ON oa_restock_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gift_orders_status ON gift_orders(status, delivery_at ASC);
CREATE INDEX IF NOT EXISTS idx_stocktake_items_sess ON stocktake_items(session_id, batch_type);
CREATE INDEX IF NOT EXISTS idx_b2b_due ON b2b_receivables(status, due_date ASC);
CREATE INDEX IF NOT EXISTS idx_b2b_pay_rec ON b2b_payments(receivable_id, pay_date DESC);
CREATE INDEX IF NOT EXISTS idx_crm_tags ON crm_customers(favorite_tags);
CREATE INDEX IF NOT EXISTS idx_cold_chain_date ON cold_chain_logs(log_date DESC, shift);
CREATE INDEX IF NOT EXISTS idx_pricing_history_recipe ON pricing_recipe_history(recipe_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_pricing_history_created ON pricing_recipe_history(id DESC);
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

    # 5. v3.0.0 平滑升级 fruit_cut_recipes（放开毛利率 CHECK 上限至 <100%，新增 created_at/pricing_mode/custom_price）
    recipe_sql_row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='fruit_cut_recipes'"
    ).fetchone()
    recipe_cols = {r[1] for r in conn.execute("PRAGMA table_info(fruit_cut_recipes)").fetchall()}
    recipe_sql_txt = str(recipe_sql_row["sql"] if recipe_sql_row else "")
    if "<= 85" in recipe_sql_txt or "created_at" not in recipe_cols or "pricing_mode" not in recipe_cols:
        has_pricing_mode = "pricing_mode" in recipe_cols
        has_custom_price = "custom_price" in recipe_cols
        has_created_at = "created_at" in recipe_cols
        pm_expr = "COALESCE(NULLIF(pricing_mode, ''), 'margin')" if has_pricing_mode else "'margin'"
        cp_expr = "custom_price" if has_custom_price else "NULL"
        ca_expr = "COALESCE(NULLIF(created_at, ''), NULLIF(SUBSTR(updated_at, 1, 10), ''), date('now'))" if has_created_at else "COALESCE(NULLIF(SUBSTR(updated_at, 1, 10), ''), date('now'))"
        saved_item_count = conn.execute("SELECT COUNT(*) FROM fruit_cut_recipe_items").fetchone()[0]
        # SQLite ignores PRAGMA foreign_keys = OFF inside an active transaction, so commit first.
        conn.commit()
        conn.execute("PRAGMA foreign_keys = OFF;")
        fk_state = conn.execute("PRAGMA foreign_keys;").fetchone()[0]
        if fk_state != 0:
            raise RuntimeError("未能关闭 SQLite 外键检查，已中止 fruit_cut_recipes 表重建以防级联删除")
        try:
            conn.execute("DROP TABLE IF EXISTS fruit_cut_recipes_v3")
            conn.execute(
                """
                CREATE TABLE fruit_cut_recipes_v3 (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL UNIQUE,
                    box_spec TEXT NOT NULL DEFAULT '标准果切盒',
                    packaging_cost REAL NOT NULL DEFAULT 0.0 CHECK(packaging_cost >= 0),
                    target_margin_pct REAL NOT NULL DEFAULT 50.0 CHECK(target_margin_pct >= 0 AND target_margin_pct < 100),
                    pricing_mode TEXT NOT NULL DEFAULT 'margin',
                    custom_price REAL,
                    note TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL DEFAULT '',
                    updated_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                f"""
                INSERT INTO fruit_cut_recipes_v3 (
                    id, name, box_spec, packaging_cost, target_margin_pct,
                    pricing_mode, custom_price, note, created_at, updated_at
                )
                SELECT
                    id, name, box_spec, packaging_cost, target_margin_pct,
                    {pm_expr}, {cp_expr}, note, {ca_expr}, updated_at
                FROM fruit_cut_recipes
                """
            )
            conn.execute("DROP TABLE fruit_cut_recipes")
            conn.execute("ALTER TABLE fruit_cut_recipes_v3 RENAME TO fruit_cut_recipes")
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.execute("PRAGMA foreign_keys = ON;")
        after_item_count = conn.execute("SELECT COUNT(*) FROM fruit_cut_recipe_items").fetchone()[0]
        if after_item_count != saved_item_count:
            raise RuntimeError(
                f"fruit_cut_recipes 重建后原料明细数量不一致: {saved_item_count} -> {after_item_count}"
            )

    # 6. v3.0.0 补齐 fruit_cut_recipe_items.price_source
    item_cols = {r[1] for r in conn.execute("PRAGMA table_info(fruit_cut_recipe_items)").fetchall()}
    if "price_source" not in item_cols:
        conn.execute("ALTER TABLE fruit_cut_recipe_items ADD COLUMN price_source TEXT NOT NULL DEFAULT 'manual'")
        conn.execute(
            "UPDATE fruit_cut_recipe_items SET price_source = CASE WHEN use_market_price = 1 THEN 'market' ELSE 'manual' END"
        )

    # 7. v3.0.0 补齐 daily_settlements 新列（小程序收款、当日货品成本、毛利与报表快照）
    settle_cols = {r[1] for r in conn.execute("PRAGMA table_info(daily_settlements)").fetchall()}
    new_settle_cols = [
        ("miniprogram_in", "REAL NOT NULL DEFAULT 0.0"),
        ("goods_cost", "REAL NOT NULL DEFAULT 0.0"),
        ("gross_profit", "REAL NOT NULL DEFAULT 0.0"),
        ("gross_margin_pct", "REAL NOT NULL DEFAULT 0.0"),
        ("cost_source", "TEXT NOT NULL DEFAULT 'manual'"),
        ("sales_report_json", "TEXT NOT NULL DEFAULT ''"),
        ("order_report_json", "TEXT NOT NULL DEFAULT ''"),
    ]
    for col_name, col_def in new_settle_cols:
        if col_name not in settle_cols:
            conn.execute(f"ALTER TABLE daily_settlements ADD COLUMN {col_name} {col_def}")

    # 8. 初始化常见水果去皮损耗预设（仅在不存在时插入，绝不覆盖门店实测值）
    for f_name, loss_val in DEFAULT_FRUIT_LOSS_PRESETS:
        conn.execute(
            """
            INSERT OR IGNORE INTO fruit_loss_presets (fruit_name, loss_pct, source, raw_grams, net_grams, updated_at)
            VALUES (?, ?, 'default', 0, 0, ?)
            """,
            (f_name, loss_val, ts),
        )

    # 9. v3.2.0 补齐 users 时薪与受信任设备字段、user_sessions 信任标记
    user_cols = {r[1] for r in conn.execute("PRAGMA table_info(users)").fetchall()}
    if "hourly_rate" not in user_cols:
        conn.execute("ALTER TABLE users ADD COLUMN hourly_rate REAL NOT NULL DEFAULT 0.0")
    if "allow_trusted_device" not in user_cols:
        conn.execute("ALTER TABLE users ADD COLUMN allow_trusted_device INTEGER NOT NULL DEFAULT 0")

    sess_cols = {r[1] for r in conn.execute("PRAGMA table_info(user_sessions)").fetchall()}
    if "is_trusted_device" not in sess_cols:
        conn.execute("ALTER TABLE user_sessions ADD COLUMN is_trusted_device INTEGER NOT NULL DEFAULT 0")

    # 10. 迁移历史安全审计日志到持久化全量审计表 audit_logs（仅当 audit_logs 为空）
    audit_cnt = conn.execute("SELECT COUNT(*) FROM audit_logs").fetchone()[0]
    if audit_cnt == 0:
        old_logs = conn.execute(
            "SELECT actor_username, action, target_username, detail, client_ip, created_at FROM auth_audit_logs ORDER BY id ASC"
        ).fetchall()
        for ol in old_logs:
            conn.execute(
                """
                INSERT INTO audit_logs (
                    actor_user_id, actor_username, actor_name, module, action, target, summary, client_ip, created_at
                ) VALUES (NULL, ?, ?, 'auth', ?, ?, ?, ?, ?)
                """,
                (
                    ol["actor_username"] or "system",
                    ol["actor_username"] or "system",
                    ol["action"],
                    ol["target_username"] or "",
                    ol["detail"] or "",
                    ol["client_ip"] or "",
                    ol["created_at"],
                ),
            )

    # 11. 初始化默认开闭店 SOP 检查模板（仅当为空）
    sop_cnt = conn.execute("SELECT COUNT(*) FROM oa_sop_templates").fetchone()[0]
    if sop_cnt == 0:
        default_sops = [
            ("open", "检查风幕柜与冷柜温度（2 到 6 摄氏度）", 10),
            ("open", "核对 30 天临期零食与今日临期鲜果", 20),
            ("open", "果切台、砧板与刀具清洁消毒", 30),
            ("open", "检查收款码、果切盒、冰袋与手提袋余量", 40),
            ("close", "完成当日打烊对账并核对四渠道收款", 50),
            ("close", "果切台清洁收尾并将原料密封冷藏", 60),
            ("close", "登记烂果报损与缺货耗材提报", 70),
            ("close", "关闭门店照明与非制冷电源并锁门", 80),
        ]
        for s_type, s_title, s_order in default_sops:
            conn.execute(
                """
                INSERT INTO oa_sop_templates (shift_type, title, sort_order, is_active, created_at)
                VALUES (?, ?, ?, 1, ?)
                """,
                (s_type, s_title, s_order, ts),
            )

    # 12. v4.0.0 补齐 suppliers.quality_rating 并初始化默认 SOP 知识库文档（仅当为空）
    sup_cols = {r[1] for r in conn.execute("PRAGMA table_info(suppliers)").fetchall()}
    if "quality_rating" not in sup_cols:
        conn.execute("ALTER TABLE suppliers ADD COLUMN quality_rating INTEGER NOT NULL DEFAULT 5")
    # 13. v4.1.0 增量补齐 shrinkage_records.loss_type 与 users 健康证字段
    sh_cols = {r[1] for r in conn.execute("PRAGMA table_info(shrinkage_records)").fetchall()}
    if "loss_type" not in sh_cols:
        conn.execute("ALTER TABLE shrinkage_records ADD COLUMN loss_type TEXT NOT NULL DEFAULT 'SPOILAGE'")
    g_cols_v41 = {r[1] for r in conn.execute("PRAGMA table_info(gift_orders)").fetchall()}
    if "sales_staff_id" not in g_cols_v41:
        conn.execute("ALTER TABLE gift_orders ADD COLUMN sales_staff_id INTEGER REFERENCES users(id) ON DELETE SET NULL")
    if "sales_staff_name" not in g_cols_v41:
        conn.execute("ALTER TABLE gift_orders ADD COLUMN sales_staff_name TEXT NOT NULL DEFAULT ''")
    conn.execute(
        """
        INSERT OR IGNORE INTO commission_rules (id, gift_mode, gift_rate_pct, gift_threshold, gift_fixed_bonus, clearance_rate_pct, updated_at)
        VALUES (1, 'percent', 3.0, 200.0, 10.0, 2.0, ?)
        """,
        (ts,),
    )
    u_cols_v41 = {r[1] for r in conn.execute("PRAGMA table_info(users)").fetchall()}
    if "health_cert_no" not in u_cols_v41:
        conn.execute("ALTER TABLE users ADD COLUMN health_cert_no TEXT NOT NULL DEFAULT ''")
    if "health_cert_expiry" not in u_cols_v41:
        conn.execute("ALTER TABLE users ADD COLUMN health_cert_expiry TEXT NOT NULL DEFAULT ''")
    # 14. v4.1.0 初始化常州医院周边营销日历（仅当为空）
    ev_cnt = conn.execute("SELECT COUNT(*) FROM marketing_events").fetchone()[0]
    if ev_cnt == 0:
        default_events = [
            ("新春年货节", 2, 10, "礼盒节点", "提前备足车厘子礼盒、手提袋与红金贺卡，主推医院科室与企事业单位拜年单"),
            ("三八妇女节", 3, 8, "医院节点", "提前 10 天锁单高颜值草莓/蓝莓礼盒与丝带包材，面向医院女医护与科室定向推新"),
            ("母亲节", 5, 10, "礼盒节点", "主推低糖温润果篮（苹果、爱媛橙、蓝莓），提前准备感恩贺卡模板"),
            ("国际护士节", 5, 12, "医院节点", "常州医院核心高毛利节点！提前备足果切茶歇拼盘盒与冰袋，沟通科室团购月结挂账"),
            ("中国医师节", 8, 19, "医院节点", "提前对接医生科室预订精品果篮与阳光玫瑰礼盒，备齐发票与手写祝福卡"),
            ("教师节", 9, 10, "礼盒节点", "提前准备 198/298/398 元三档标准礼盒报价单，便于家长群快速预订"),
            ("中秋佳节", 9, 25, "礼盒节点", "全年礼盒高峰期，提前锁定精品柚子、晴王葡萄与高端礼箱包材"),
        ]
        for title, em, ed, cat, tip in default_events:
            conn.execute(
                """
                INSERT INTO marketing_events (title, event_month, event_day, event_date_override, category, prep_tip, is_active, created_at)
                VALUES (?, ?, ?, '', ?, ?, 1, ?)
                """,
                (title, em, ed, cat, tip, ts),
            )
    kb_cnt = conn.execute("SELECT COUNT(*) FROM oa_knowledge_docs").fetchone()[0]
    if kb_cnt == 0:
        default_docs = [
            (
                "鲜果储存",
                "鲜果储存规范与温湿度标准",
                """# 鲜果储存核心原则

- 浆果类（草莓、蓝莓、树莓）：0 到 2 摄氏度冷藏，严禁提前水洗，底部垫吸水纸。
- 热带果类（香蕉、芒果、木瓜、牛油果）：12 到 16 摄氏度常温避光保存，严禁进风幕柜低温冻伤。
- 柑橘与仁果类（橙子、苹果、梨）：2 到 6 摄氏度冷藏，按先进先出顺序摆台，每日早班翻筐挑拣。
- 瓜类切开后必须覆双层保鲜膜并张贴切配时间与赏味截止标签。

## 每日巡检动作
1. 开店核对冷柜温度表并登记异常。
2. 将剩余 1 天内到期的批次移至特价出清或果切加工区。
3. 发现渗水或霉点立即下架隔离，避免交叉传染。""",
                "冷藏,温控,防损",
            ),
            (
                "果切标准",
                "果切切配卫生与出品标准",
                """# 果切台卫生与切配流程

1. 切配前必须完成手部清洁消毒、佩戴一次性手套与口罩。
2. 生熟工具分离：果切砧板与刀具仅限鲜果使用，每 2 小时用食品级酒精擦拭一次。
3. 去皮损耗执行门店基准：西瓜 35%、蜜瓜 30%、草莓 10%、蓝莓 5%，如新到货果品差异大，请通知店长实测更新。

## 装盒与贴签要求
- 控水装盒，重果垫底、娇嫩浆果（草莓、蓝莓）置顶。
- 封盖后立即使用「价签贴纸打印」出具 50x30mm 合规标签，核对品名、净重、切配时间与赏味期限。
- 成品冷藏保存不超过 24 小时，临期前 2 小时及时下架或报损。""",
                "果切,卫生,贴标",
            ),
            (
                "礼盒包装",
                "定制礼盒与果篮包装教程",
                """# 高颜值果篮与礼盒封装步骤

- 核对礼盒看板：先确认客户姓名、交付方式（自提/闪送）、约定交付时间与贺卡祝福语。
- 底层缓冲：铺设拉菲草与防震网套，重果（柚子、橙子、苹果）靠内侧稳固摆放。
- 视觉焦距：高颜值主果（车厘子、阳光玫瑰、草莓）置于正中偏上位置，留出饱满层次感。
- 冷链配件：同城闪送订单一律随箱放置 1 到 2 枚冰袋，并在箱外张贴轻拿轻放提示。

## 交付前复核
1. 核对贺卡文字无错别字并放入显著位置。
2. 提前 30 分钟在看板将订单状态流转为「待自提/配送」。
3. 交付后及时更新为「已完成」，方便核算当日订单进度。""",
                "礼盒,果篮,贺卡",
            ),
            (
                "收银话术",
                "收银核对与客诉应对标准话术",
                """# 收银与核对规范

- 四渠道核对：主动引导顾客确认支付宝、微信、现金或小程序订单状态，避免漏单错单。
- 鲜果称重前去皮清零，装袋后礼貌提醒顾客核对份数与小票。

## 常见客诉快速处理话术
1. 顾客反馈果品有坏果：先诚恳致歉，不争辩原因，确认照片或实物后优先给予换货或按比例补差。
2. 顾客反馈口感偏酸：耐心说明自然农产批差异并推荐今日甜度更高的替代款，赠送试吃或做好下次备注。
3. 闪送延误或包装受损：第一时间安抚顾客并联系骑手核实，保留凭证并在协同 OA 提交售后报损记录。""",
                "收银,售后,客诉",
            ),
        ]
        for cat, title, md, tags in default_docs:
            conn.execute(
                """
                INSERT INTO oa_knowledge_docs (category, title, content_md, tags, updated_by, updated_by_name, created_at, updated_at)
                VALUES (?, ?, ?, ?, NULL, '系统预置', ?, ?)
                """,
                (cat, title, md, tags, ts, ts),
            )

    # 15. v4.2.0 商品定价中心增量迁移（仅新增字段与安全回填，严禁重建表或清空已有数据）
    r_cols_v42 = {r[1] for r in conn.execute("PRAGMA table_info(fruit_cut_recipes)").fetchall()}
    if "category" not in r_cols_v42:
        conn.execute("ALTER TABLE fruit_cut_recipes ADD COLUMN category TEXT NOT NULL DEFAULT '果切/拼盘'")

    ri_cols_v42 = {r[1] for r in conn.execute("PRAGMA table_info(fruit_cut_recipe_items)").fetchall()}
    for col_name, col_def in (
        ("qty", "REAL NOT NULL DEFAULT 0.0"),
        ("qty_unit", "TEXT NOT NULL DEFAULT 'g'"),
        ("unit_price", "REAL NOT NULL DEFAULT 0.0"),
        ("price_unit", "TEXT NOT NULL DEFAULT 'kg'"),
    ):
        if col_name not in ri_cols_v42:
            conn.execute(f"ALTER TABLE fruit_cut_recipe_items ADD COLUMN {col_name} {col_def}")
    conn.execute(
        """
        UPDATE fruit_cut_recipe_items
        SET qty = grams, qty_unit = 'g', unit_price = price_per_kg, price_unit = 'kg'
        WHERE qty <= 0
        """
    )


def _backup_before_pricing_v42_upgrade(target_db: Path) -> Path | None:
    """升级至定价中心 v4.2.0 结构前，自动通过 SQLite 在线备份 API 保存 pre_pricing_upgrade_*.db。"""
    if not target_db.exists() or target_db.stat().st_size == 0:
        return None
    check_conn = sqlite3.connect(str(target_db), timeout=15.0)
    try:
        tables = {
            r[0]
            for r in check_conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        if "fruit_cut_recipes" not in tables:
            return None
        r_cols = {r[1] for r in check_conn.execute("PRAGMA table_info(fruit_cut_recipes)").fetchall()}
        ri_cols = {r[1] for r in check_conn.execute("PRAGMA table_info(fruit_cut_recipe_items)").fetchall()}
        need_backup = (
            "category" not in r_cols
            or "qty_unit" not in ri_cols
            or "price_unit" not in ri_cols
            or "pricing_recipe_history" not in tables
        )
        if not need_backup:
            return None
        backup_dir = target_db.parent / "backups"
        backup_dir.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        target = backup_dir / f"pre_pricing_upgrade_{stamp}.db"
        suffix = 1
        while target.exists():
            target = backup_dir / f"pre_pricing_upgrade_{stamp}_{suffix}.db"
            suffix += 1
        dst_conn = sqlite3.connect(str(target))
        try:
            check_conn.backup(dst_conn)
        finally:
            dst_conn.close()
        return target
    finally:
        check_conn.close()


def init_schema(db_path: Path | None = None) -> None:
    target_db = db_path if db_path is not None else DB_PATH
    target_db.parent.mkdir(parents=True, exist_ok=True)
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    _backup_before_pricing_v42_upgrade(target_db)
    with get_db(target_db) as conn:
        conn.executescript(SCHEMA_SQL)
        ts = now_str()
        for key, val in DEFAULT_SETTINGS.items():
            conn.execute(
                "INSERT OR IGNORE INTO shop_settings (key, value, updated_at) VALUES (?, ?, ?)",
                (key, json.dumps(val, ensure_ascii=False), ts),
            )
        _run_incremental_migrations(conn)
        from app.auth import ensure_default_admin

        ensure_default_admin(conn)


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
    with get_db(target_db) as conn:
        conn.execute("DELETE FROM user_sessions")
