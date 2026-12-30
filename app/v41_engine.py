from __future__ import annotations

import re
import secrets
import sqlite3
from datetime import date, datetime, timedelta
from typing import Any

from app.auth import can_manage_oa, can_view_cost_and_margin, mask_phone, write_business_audit
from app.database import get_settings, now_str

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
TAG_SPLIT_RE = re.compile(r"[,，、;；\s/|]+")

# -------------------- Phase 1.1: B2B Accounts Receivable (A/R) --------------------


def _gen_bill_no() -> str:
    return f"AR{datetime.now().strftime('%Y%m%d%H%M%S')}{secrets.token_hex(2).upper()}"


def _enrich_b2b(row: sqlite3.Row | dict[str, Any], payments: list[dict[str, Any]], today_d: date | None = None) -> dict[str, Any]:
    ref = today_d or date.today()
    rec = dict(row)
    total = round(float(rec.get("total_amount") or 0.0), 2)
    paid = round(float(rec.get("paid_amount") or 0.0), 2)
    outstanding = round(max(0.0, total - paid), 2)
    status = rec.get("status") or ("PAID" if outstanding <= 0.005 else ("PARTIAL" if paid > 0 else "UNPAID"))
    due_str = str(rec.get("due_date") or "").strip()
    days_left: int | None = None
    is_overdue = False
    is_due_soon = False
    if due_str and DATE_RE.match(due_str) and status != "PAID":
        due_d = date.fromisoformat(due_str)
        days_left = (due_d - ref).days
        if days_left < 0:
            is_overdue = True
        elif days_left <= 3:
            is_due_soon = True
    return {
        **rec,
        "total_amount": total,
        "paid_amount": paid,
        "outstanding_amount": outstanding,
        "status": status,
        "days_left": days_left,
        "is_overdue": is_overdue,
        "is_due_soon": is_due_soon,
        "payments": payments,
    }


def count_b2b_alerts(conn: sqlite3.Connection) -> dict[str, int]:
    today_d = date.today()
    rows = conn.execute(
        "SELECT due_date, status, total_amount, paid_amount FROM b2b_receivables WHERE status != 'PAID'"
    ).fetchall()
    overdue = 0
    due_soon = 0
    for r in rows:
        due_str = str(r["due_date"] or "")
        if not DATE_RE.match(due_str):
            continue
        days_left = (date.fromisoformat(due_str) - today_d).days
        if days_left < 0:
            overdue += 1
        elif days_left <= 3:
            due_soon += 1
    return {"overdue": overdue, "due_soon": due_soon, "total": overdue + due_soon}


def list_b2b_receivables(conn: sqlite3.Connection, status: str = "") -> dict[str, Any]:
    clean_st = (status or "").strip().upper()
    if clean_st in ("UNPAID", "PARTIAL", "PAID"):
        rows = conn.execute(
            "SELECT * FROM b2b_receivables WHERE status = ? ORDER BY due_date ASC, id DESC",
            (clean_st,),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM b2b_receivables ORDER BY CASE status WHEN 'PAID' THEN 2 ELSE 1 END, due_date ASC, id DESC"
        ).fetchall()

    pay_rows = conn.execute(
        "SELECT * FROM b2b_payments ORDER BY pay_date DESC, id DESC"
    ).fetchall()
    pay_map: dict[int, list[dict[str, Any]]] = {}
    for pr in pay_rows:
        pay_map.setdefault(int(pr["receivable_id"]), []).append(dict(pr))

    today_d = date.today()
    items = [_enrich_b2b(r, pay_map.get(int(r["id"]), []), today_d) for r in rows]
    total_receivable = round(sum(i["total_amount"] for i in items), 2)
    total_paid = round(sum(i["paid_amount"] for i in items), 2)
    total_outstanding = round(sum(i["outstanding_amount"] for i in items), 2)
    overdue_count = sum(1 for i in items if i["is_overdue"])
    due_soon_count = sum(1 for i in items if i["is_due_soon"])
    return {
        "receivables": items,
        "summary": {
            "total_count": len(items),
            "total_receivable": total_receivable,
            "total_paid": total_paid,
            "total_outstanding": total_outstanding,
            "overdue_count": overdue_count,
            "due_soon_count": due_soon_count,
            "alert_count": overdue_count + due_soon_count,
        },
    }


def create_b2b_receivable(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    payload: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    org_name = str(payload.get("org_name") or "").strip()
    if not org_name:
        raise ValueError("请填写挂账单位名称")
    due_date = str(payload.get("due_date") or "").strip()
    if not DATE_RE.match(due_date):
        raise ValueError("约定回款日格式须为 YYYY-MM-DD")
    total_amount = round(float(payload.get("total_amount") or 0.0), 2)
    if total_amount <= 0:
        raise ValueError("应收总额必须大于 0")
    paid_amount = max(0.0, round(float(payload.get("paid_amount") or 0.0), 2))
    if paid_amount > total_amount:
        raise ValueError("已回款金额不能超过应收总额")
    invoice_status = str(payload.get("invoice_status") or "UNINVOICED").strip().upper()
    if invoice_status not in ("UNINVOICED", "INVOICED"):
        invoice_status = "UNINVOICED"
    status = "PAID" if paid_amount >= total_amount - 0.005 else ("PARTIAL" if paid_amount > 0 else "UNPAID")
    bill_no = _gen_bill_no()
    ts = now_str()

    cur = conn.execute(
        """
        INSERT INTO b2b_receivables (
            bill_no, org_name, contact_name, contact_phone, item_summary,
            total_amount, paid_amount, due_date, invoice_status, status, note,
            created_by, created_by_name, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            bill_no,
            org_name,
            str(payload.get("contact_name") or "").strip(),
            str(payload.get("contact_phone") or "").strip(),
            str(payload.get("item_summary") or "").strip(),
            total_amount,
            paid_amount,
            due_date,
            invoice_status,
            status,
            str(payload.get("note") or "").strip(),
            int(user["id"]),
            user.get("display_name") or user.get("username") or "",
            ts,
            ts,
        ),
    )
    rid = int(cur.lastrowid)
    if paid_amount > 0:
        conn.execute(
            """
            INSERT INTO b2b_payments (receivable_id, amount, pay_date, payment_method, note, recorded_by, recorded_by_name, created_at)
            VALUES (?, ?, ?, '初始回款', '建单时已收款项', ?, ?, ?)
            """,
            (rid, paid_amount, date.today().isoformat(), int(user["id"]), user.get("display_name") or user.get("username") or "", ts),
        )
    row = conn.execute("SELECT * FROM b2b_receivables WHERE id = ?", (rid,)).fetchone()
    payments = [dict(p) for p in conn.execute("SELECT * FROM b2b_payments WHERE receivable_id = ?", (rid,)).fetchall()]
    write_business_audit(
        conn,
        actor_user=user,
        module="b2b_ar",
        action="create_receivable",
        target=bill_no,
        summary=f"新增 B2B 挂账单：{org_name} 应收 ¥{total_amount:.2f}（约定回款 {due_date}）",
        client_ip=client_ip,
    )
    return _enrich_b2b(row, payments)


def update_b2b_receivable(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    receivable_id: int,
    payload: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM b2b_receivables WHERE id = ?", (int(receivable_id),)).fetchone()
    if not row:
        raise ValueError("未找到该应收账款单")
    org_name = str(payload.get("org_name", row["org_name"]) or "").strip()
    if not org_name:
        raise ValueError("单位名称不能为空")
    due_date = str(payload.get("due_date", row["due_date"]) or "").strip()
    if not DATE_RE.match(due_date):
        raise ValueError("约定回款日格式须为 YYYY-MM-DD")
    total_amount = round(float(payload.get("total_amount", row["total_amount"])), 2)
    paid_amount = round(float(row["paid_amount"] or 0.0), 2)
    if total_amount < paid_amount - 0.005:
        raise ValueError("应收总额不能小于已回款金额")
    invoice_status = str(payload.get("invoice_status", row["invoice_status"]) or "UNINVOICED").strip().upper()
    if invoice_status not in ("UNINVOICED", "INVOICED"):
        invoice_status = row["invoice_status"]
    status = "PAID" if paid_amount >= total_amount - 0.005 else ("PARTIAL" if paid_amount > 0 else "UNPAID")
    conn.execute(
        """
        UPDATE b2b_receivables SET
            org_name = ?, contact_name = ?, contact_phone = ?, item_summary = ?,
            total_amount = ?, due_date = ?, invoice_status = ?, status = ?, note = ?, updated_at = ?
        WHERE id = ?
        """,
        (
            org_name,
            str(payload.get("contact_name", row["contact_name"])).strip(),
            str(payload.get("contact_phone", row["contact_phone"])).strip(),
            str(payload.get("item_summary", row["item_summary"])).strip(),
            total_amount,
            due_date,
            invoice_status,
            status,
            str(payload.get("note", row["note"])).strip(),
            now_str(),
            int(receivable_id),
        ),
    )
    updated = conn.execute("SELECT * FROM b2b_receivables WHERE id = ?", (int(receivable_id),)).fetchone()
    payments = [dict(p) for p in conn.execute("SELECT * FROM b2b_payments WHERE receivable_id = ? ORDER BY pay_date DESC, id DESC", (int(receivable_id),)).fetchall()]
    write_business_audit(
        conn,
        actor_user=user,
        module="b2b_ar",
        action="update_receivable",
        target=row["bill_no"],
        summary=f"更新挂账单：{org_name}（开票状态 {invoice_status}）",
        client_ip=client_ip,
    )
    return _enrich_b2b(updated, payments)


def record_b2b_payment(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    receivable_id: int,
    payload: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM b2b_receivables WHERE id = ?", (int(receivable_id),)).fetchone()
    if not row:
        raise ValueError("未找到该应收账款单")
    amount = round(float(payload.get("amount") or 0.0), 2)
    if amount <= 0:
        raise ValueError("回款金额必须大于 0")
    total = round(float(row["total_amount"] or 0.0), 2)
    old_paid = round(float(row["paid_amount"] or 0.0), 2)
    outstanding = round(max(0.0, total - old_paid), 2)
    if amount > outstanding + 0.005:
        raise ValueError(f"回款金额超过待收余额 (¥{outstanding:.2f})")
    pay_date = str(payload.get("pay_date") or date.today().isoformat()).strip()
    if not DATE_RE.match(pay_date):
        raise ValueError("回款日期格式须为 YYYY-MM-DD")
    method = str(payload.get("payment_method") or "对公转账").strip() or "对公转账"
    note = str(payload.get("note") or "").strip()
    ts = now_str()

    conn.execute(
        """
        INSERT INTO b2b_payments (receivable_id, amount, pay_date, payment_method, note, recorded_by, recorded_by_name, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (int(receivable_id), amount, pay_date, method, note, int(user["id"]), user.get("display_name") or user.get("username") or "", ts),
    )
    new_paid = round(old_paid + amount, 2)
    new_status = "PAID" if new_paid >= total - 0.005 else "PARTIAL"
    conn.execute(
        "UPDATE b2b_receivables SET paid_amount = ?, status = ?, updated_at = ? WHERE id = ?",
        (new_paid, new_status, ts, int(receivable_id)),
    )
    updated = conn.execute("SELECT * FROM b2b_receivables WHERE id = ?", (int(receivable_id),)).fetchone()
    payments = [dict(p) for p in conn.execute("SELECT * FROM b2b_payments WHERE receivable_id = ? ORDER BY pay_date DESC, id DESC", (int(receivable_id),)).fetchall()]
    write_business_audit(
        conn,
        actor_user=user,
        module="b2b_ar",
        action="record_payment",
        target=row["bill_no"],
        summary=f"录入回款：{row['org_name']} +¥{amount:.2f}（{method}，状态 {new_status}）",
        client_ip=client_ip,
    )
    return _enrich_b2b(updated, payments)


def delete_b2b_receivable(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    receivable_id: int,
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT id, bill_no, org_name FROM b2b_receivables WHERE id = ?", (int(receivable_id),)).fetchone()
    if not row:
        raise ValueError("未找到该应收账款单")
    conn.execute("DELETE FROM b2b_receivables WHERE id = ?", (int(receivable_id),))
    write_business_audit(
        conn,
        actor_user=user,
        module="b2b_ar",
        action="delete_receivable",
        target=row["bill_no"],
        summary=f"删除 B2B 挂账单：{row['org_name']}",
        client_ip=client_ip,
    )
    return {"ok": True, "deleted_id": int(receivable_id)}


# -------------------- Phase 1.2: Evening Clearance & WeChat Solitaire --------------------


def get_clearance_candidates(conn: sqlite3.Connection, user: dict[str, Any]) -> dict[str, Any]:
    can_fin = can_view_cost_and_margin(user)
    today_d = date.today()
    cutoff = (today_d + timedelta(days=1)).isoformat()

    saved_map = {
        r["item_key"]: dict(r)
        for r in conn.execute("SELECT * FROM clearance_prices").fetchall()
    }
    candidates: list[dict[str, Any]] = []

    fruit_rows = conn.execute(
        """
        SELECT id, item_name, category, remaining_qty, unit, unit_cost, expiry_date
        FROM inventory_batches
        WHERE status = 'ACTIVE' AND remaining_qty > 0 AND expiry_date <= ?
        ORDER BY expiry_date ASC, id DESC
        """,
        (cutoff,),
    ).fetchall()
    for fr in fruit_rows:
        key = f"fruit:{fr['id']}"
        exp = str(fr["expiry_date"] or "")
        days_left = (date.fromisoformat(exp) - today_d).days if DATE_RE.match(exp) else 0
        unit_cost = round(float(fr["unit_cost"] or 0.0), 2)
        est_retail = round(unit_cost * 1.45, 2)
        breakeven = round(unit_cost, 2)
        margin10 = round(unit_cost / 0.9, 2) if unit_cost > 0 else 0.0
        off30 = round(est_retail * 0.7, 2)
        saved = saved_map.get(key)
        active_price = round(float(saved["clearance_price"]), 2) if saved else off30
        tier_mode = saved["tier_mode"] if saved else "off30"
        candidates.append(
            {
                "item_key": key,
                "batch_type": "fruit",
                "name": fr["item_name"],
                "category": fr["category"] or "水果",
                "remaining_qty": round(float(fr["remaining_qty"] or 0.0), 2),
                "unit": fr["unit"] or "斤",
                "expiry_date": exp,
                "days_left": days_left,
                "urgency_label": "今日/超期到期" if days_left <= 0 else "明日到期",
                "retail_price": est_retail,
                "unit_cost": unit_cost if can_fin else None,
                "breakeven_price": breakeven if can_fin else None,
                "margin10_price": margin10 if can_fin else None,
                "off30_price": off30,
                "clearance_price": active_price,
                "tier_mode": tier_mode,
                "financial_masked": not can_fin,
            }
        )

    snack_rows = conn.execute(
        """
        SELECT sb.id, sp.name, sp.category, sp.unit, sp.retail_price, sb.remaining_qty, sb.cost_price, sb.expiry_date
        FROM snack_batches sb
        JOIN snack_products sp ON sp.id = sb.product_id
        WHERE sb.status = 'ACTIVE' AND sb.remaining_qty > 0 AND sb.expiry_date <= ?
        ORDER BY sb.expiry_date ASC, sb.id DESC
        """,
        (cutoff,),
    ).fetchall()
    for sr in snack_rows:
        key = f"snack:{sr['id']}"
        exp = str(sr["expiry_date"] or "")
        days_left = (date.fromisoformat(exp) - today_d).days if DATE_RE.match(exp) else 0
        unit_cost = round(float(sr["cost_price"] or 0.0), 2)
        retail = round(float(sr["retail_price"] or 0.0), 2) or round(unit_cost * 1.4, 2)
        breakeven = round(unit_cost, 2)
        margin10 = round(unit_cost / 0.9, 2) if unit_cost > 0 else 0.0
        off30 = round(retail * 0.7, 2)
        saved = saved_map.get(key)
        active_price = round(float(saved["clearance_price"]), 2) if saved else off30
        tier_mode = saved["tier_mode"] if saved else "off30"
        candidates.append(
            {
                "item_key": key,
                "batch_type": "snack",
                "name": sr["name"],
                "category": sr["category"] or "零食",
                "remaining_qty": round(float(sr["remaining_qty"] or 0.0), 2),
                "unit": sr["unit"] or "件",
                "expiry_date": exp,
                "days_left": days_left,
                "urgency_label": "今日/超期到期" if days_left <= 0 else "明日到期",
                "retail_price": retail,
                "unit_cost": unit_cost if can_fin else None,
                "breakeven_price": breakeven if can_fin else None,
                "margin10_price": margin10 if can_fin else None,
                "off30_price": off30,
                "clearance_price": active_price,
                "tier_mode": tier_mode,
                "financial_masked": not can_fin,
            }
        )

    return {
        "candidates": candidates,
        "count": len(candidates),
        "financial_masked": not can_fin,
    }


def save_clearance_price(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    item_key: str,
    clearance_price: float,
    tier_mode: str = "custom",
    client_ip: str = "",
) -> dict[str, Any]:
    clean_key = str(item_key or "").strip()
    if not clean_key:
        raise ValueError("缺少商品批次标识")
    price = round(max(0.0, float(clearance_price)), 2)
    if not can_view_cost_and_margin(user) and not can_manage_oa(user):
        raise PermissionError("仅管理员或财务可修改清仓定价")
    mode = tier_mode if tier_mode in ("breakeven", "margin10", "off30", "custom") else "custom"
    ts = now_str()
    conn.execute(
        """
        INSERT INTO clearance_prices (item_key, clearance_price, tier_mode, updated_by, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(item_key) DO UPDATE SET
            clearance_price = excluded.clearance_price,
            tier_mode = excluded.tier_mode,
            updated_by = excluded.updated_by,
            updated_at = excluded.updated_at
        """,
        (clean_key, price, mode, int(user["id"]), ts),
    )
    write_business_audit(
        conn,
        actor_user=user,
        module="clearance",
        action="save_clearance_price",
        target=clean_key,
        summary=f"设定晚市清仓价 ¥{price:.2f}（档位 {mode}）",
        client_ip=client_ip,
    )
    return {"ok": True, "item_key": clean_key, "clearance_price": price, "tier_mode": mode}


def generate_clearance_copy(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    selected_items: list[dict[str, Any]] | None = None,
    intro: str = "",
    pickup_time: str = "",
) -> dict[str, Any]:
    """Generate Emoji-rich WeChat group clearance solitaire copy purely in Python."""
    settings = get_settings(conn)
    shop_name = str(settings.get("shop_name") or "TATA果物商店")
    if not selected_items:
        selected_items = get_clearance_candidates(conn, user)["candidates"]
    clean_intro = (intro or "").strip() or "今晚鲜果清仓福利来啦！全部当日精选，售完即止，手慢无！"
    clean_pickup = (pickup_time or "").strip() or "今晚 21:30 前到店自提（支持群内接龙预留）"

    lines = [
        f"🔥 {shop_name} · 晚市鲜果清仓接龙 🔥",
        f"✨ {clean_intro}",
        "------------------------------",
    ]
    if not selected_items:
        lines.append("🍊 今日暂未筛选出临期清仓果品，欢迎私信咨询今日现货！")
    else:
        for idx, it in enumerate(selected_items, start=1):
            name = str(it.get("name") or "鲜果").strip()
            qty = it.get("remaining_qty", "")
            unit = str(it.get("unit") or "份").strip()
            price = float(it.get("clearance_price") or 0.0)
            orig = float(it.get("retail_price") or 0.0)
            orig_hint = f"（原价约 ¥{orig:.2f}）" if orig > price + 0.01 else ""
            lines.append(f"{idx}. 🍓 {name} | 仅剩 {qty}{unit} | 清仓价 ¥{price:.2f}/{unit}{orig_hint}")
    lines.extend(
        [
            "------------------------------",
            f"⏰ 提货时间：{clean_pickup}",
            "📝 接龙格式：序号 + 份数 + 姓名（如：1号 2份 林女士）",
            "💛 新鲜现清，不留隔夜，先接龙先锁定！",
        ]
    )
    return {
        "copy_text": "\n".join(lines),
        "item_count": len(selected_items),
    }


# -------------------- Phase 1.3: Lightweight CRM --------------------


def _split_tags(raw: str) -> list[str]:
    return [t.strip() for t in TAG_SPLIT_RE.split(str(raw or "").strip()) if t.strip()]


def _serialize_crm(row: sqlite3.Row | dict[str, Any], is_admin: bool) -> dict[str, Any]:
    rec = dict(row)
    raw_phone = str(rec.get("phone") or "")
    return {
        **rec,
        "phone": raw_phone if is_admin else mask_phone(raw_phone),
        "phone_masked": (not is_admin) and bool(raw_phone),
        "tags_list": _split_tags(rec.get("favorite_tags") or ""),
    }


def list_crm_customers(conn: sqlite3.Connection, user: dict[str, Any], search: str = "") -> dict[str, Any]:
    is_admin = user.get("role") == "admin"
    clean_q = (search or "").strip()
    if clean_q:
        like = f"%{clean_q}%"
        rows = conn.execute(
            """
            SELECT * FROM crm_customers
            WHERE nickname LIKE ? OR favorite_tags LIKE ? OR avoid_note LIKE ? OR recent_preference LIKE ?
            ORDER BY id DESC
            """,
            (like, like, like, like),
        ).fetchall()
    else:
        rows = conn.execute("SELECT * FROM crm_customers ORDER BY id DESC").fetchall()
    return {
        "customers": [_serialize_crm(r, is_admin) for r in rows],
        "count": len(rows),
        "phone_masked": not is_admin,
    }


def match_crm_by_food(conn: sqlite3.Connection, user: dict[str, Any], food_name: str, variety: str = "") -> list[dict[str, Any]]:
    haystack = f"{food_name or ''} {variety or ''}".strip().lower()
    if not haystack:
        return []
    is_admin = user.get("role") == "admin"
    rows = conn.execute("SELECT * FROM crm_customers ORDER BY id DESC").fetchall()
    matches: list[dict[str, Any]] = []
    for r in rows:
        tags = _split_tags(r["favorite_tags"] or "")
        hit_tags = [t for t in tags if t.lower() in haystack or haystack in t.lower()]
        if hit_tags:
            item = _serialize_crm(r, is_admin)
            item["matched_tags"] = hit_tags
            matches.append(item)
    return matches


def create_crm_customer(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    payload: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    nickname = str(payload.get("nickname") or "").strip()
    if not nickname:
        raise ValueError("请填写熟客称呼")
    ts = now_str()
    cur = conn.execute(
        """
        INSERT INTO crm_customers (
            nickname, phone, favorite_tags, avoid_note, recent_preference, note, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            nickname,
            str(payload.get("phone") or "").strip(),
            str(payload.get("favorite_tags") or "").strip(),
            str(payload.get("avoid_note") or "").strip(),
            str(payload.get("recent_preference") or "").strip(),
            str(payload.get("note") or "").strip(),
            int(user["id"]),
            ts,
            ts,
        ),
    )
    row = conn.execute("SELECT * FROM crm_customers WHERE id = ?", (cur.lastrowid,)).fetchone()
    write_business_audit(
        conn,
        actor_user=user,
        module="crm",
        action="create_customer",
        target=nickname,
        summary=f"新增熟客档案：{nickname}（标签 {str(payload.get('favorite_tags') or '').strip()}）",
        client_ip=client_ip,
    )
    return _serialize_crm(row, user.get("role") == "admin")


def update_crm_customer(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    customer_id: int,
    payload: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM crm_customers WHERE id = ?", (int(customer_id),)).fetchone()
    if not row:
        raise ValueError("未找到该熟客档案")
    nickname = str(payload.get("nickname", row["nickname"]) or "").strip()
    if not nickname:
        raise ValueError("熟客称呼不能为空")
    phone_val = str(row["phone"] or "")
    if "phone" in payload:
        cand_phone = str(payload.get("phone") or "").strip()
        if "****" not in cand_phone:
            phone_val = cand_phone
    conn.execute(
        """
        UPDATE crm_customers SET
            nickname = ?, phone = ?, favorite_tags = ?, avoid_note = ?,
            recent_preference = ?, note = ?, updated_at = ?
        WHERE id = ?
        """,
        (
            nickname,
            phone_val,
            str(payload.get("favorite_tags", row["favorite_tags"])).strip(),
            str(payload.get("avoid_note", row["avoid_note"])).strip(),
            str(payload.get("recent_preference", row["recent_preference"])).strip(),
            str(payload.get("note", row["note"])).strip(),
            now_str(),
            int(customer_id),
        ),
    )
    updated = conn.execute("SELECT * FROM crm_customers WHERE id = ?", (int(customer_id),)).fetchone()
    write_business_audit(
        conn,
        actor_user=user,
        module="crm",
        action="update_customer",
        target=nickname,
        summary=f"更新熟客档案：{nickname}",
        client_ip=client_ip,
    )
    return _serialize_crm(updated, user.get("role") == "admin")


def delete_crm_customer(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    customer_id: int,
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT id, nickname FROM crm_customers WHERE id = ?", (int(customer_id),)).fetchone()
    if not row:
        raise ValueError("未找到该熟客档案")
    conn.execute("DELETE FROM crm_customers WHERE id = ?", (int(customer_id),))
    write_business_audit(
        conn,
        actor_user=user,
        module="crm",
        action="delete_customer",
        target=row["nickname"],
        summary=f"删除熟客档案：{row['nickname']}",
        client_ip=client_ip,
    )
    return {"ok": True, "deleted_id": int(customer_id)}


# -------------------- Phase 2: Cold Chain & Health Cert Compliance --------------------


def list_cold_chain_logs(conn: sqlite3.Connection, month: str = "") -> dict[str, Any]:
    clean_m = (month or "").strip() or date.today().strftime("%Y-%m")
    rows = [
        dict(r)
        for r in conn.execute(
            "SELECT * FROM cold_chain_logs WHERE substr(log_date, 1, 7) = ? ORDER BY log_date DESC, shift DESC, id DESC",
            (clean_m,),
        ).fetchall()
    ]
    alert_count = sum(1 for r in rows if int(r.get("is_alert") or 0) == 1)
    return {
        "month": clean_m,
        "logs": rows,
        "summary": {
            "total": len(rows),
            "alert_count": alert_count,
        },
        "thresholds": {"cabinet_max": 8.0, "freezer_max": 4.0},
    }


def create_cold_chain_log(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    payload: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    log_date = str(payload.get("log_date") or date.today().isoformat()).strip()
    if not DATE_RE.match(log_date):
        raise ValueError("登记日期格式须为 YYYY-MM-DD")
    shift = str(payload.get("shift") or "morning").strip().lower()
    if shift not in ("morning", "evening"):
        shift = "morning"
    cab = round(float(payload.get("cabinet_temp")), 1)
    frz = round(float(payload.get("freezer_temp")), 1)
    disinfected = 1 if bool(payload.get("disinfected", True)) else 0
    reasons: list[str] = []
    if cab > 8.0:
        reasons.append(f"风幕柜超温 ({cab}℃ > 8℃)")
    if frz > 4.0:
        reasons.append(f"冷库超温 ({frz}℃ > 4℃)")
    is_alert = 1 if reasons else 0
    alert_reason = "；".join(reasons)
    ts = now_str()
    cur = conn.execute(
        """
        INSERT INTO cold_chain_logs (
            log_date, shift, cabinet_temp, freezer_temp, disinfected, is_alert, alert_reason,
            operator_id, operator_name, note, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            log_date,
            shift,
            cab,
            frz,
            disinfected,
            is_alert,
            alert_reason,
            int(user["id"]),
            user.get("display_name") or user.get("username") or "",
            str(payload.get("note") or "").strip()[:200],
            ts,
        ),
    )
    rec = dict(conn.execute("SELECT * FROM cold_chain_logs WHERE id = ?", (cur.lastrowid,)).fetchone())
    write_business_audit(
        conn,
        actor_user=user,
        module="food_safety",
        action="create_cold_chain",
        target=f"{log_date} ({shift})",
        summary=f"冷链登记：风幕柜 {cab}℃ / 冷库 {frz}℃ / 消毒 {'完成' if disinfected else '未完成'}" + (f" [预警: {alert_reason}]" if is_alert else ""),
        client_ip=client_ip,
    )
    return rec


def delete_cold_chain_log(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    log_id: int,
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT id, log_date, shift FROM cold_chain_logs WHERE id = ?", (int(log_id),)).fetchone()
    if not row:
        raise ValueError("未找到该冷链记录")
    conn.execute("DELETE FROM cold_chain_logs WHERE id = ?", (int(log_id),))
    write_business_audit(
        conn,
        actor_user=user,
        module="food_safety",
        action="delete_cold_chain",
        target=f"{row['log_date']} ({row['shift']})",
        summary=f"删除冷链温度记录 ID={log_id}",
        client_ip=client_ip,
    )
    return {"ok": True, "deleted_id": int(log_id)}


def list_health_cert_alerts(conn: sqlite3.Connection, within_days: int = 30) -> dict[str, Any]:
    today_d = date.today()
    cols = {r[1] for r in conn.execute("PRAGMA table_info(users)").fetchall()}
    if "health_cert_expiry" not in cols:
        return {"certs": [], "alerts": [], "expiring_count": 0, "expired_count": 0}
    rows = conn.execute(
        "SELECT id, username, display_name, role_label, health_cert_no, health_cert_expiry FROM users WHERE is_active = 1 ORDER BY id ASC"
    ).fetchall()
    certs: list[dict[str, Any]] = []
    alerts: list[dict[str, Any]] = []
    expired_count = 0
    for r in rows:
        exp = str(r["health_cert_expiry"] or "").strip()
        days_left: int | None = None
        status = "unset"
        if exp and DATE_RE.match(exp):
            days_left = (date.fromisoformat(exp) - today_d).days
            if days_left < 0:
                status = "expired"
                expired_count += 1
            elif days_left <= within_days:
                status = "expiring"
            else:
                status = "valid"
        item = {
            "user_id": int(r["id"]),
            "username": r["username"],
            "display_name": r["display_name"],
            "role_label": r["role_label"] or "",
            "health_cert_no": r["health_cert_no"] or "",
            "health_cert_expiry": exp,
            "days_left": days_left,
            "status": status,
        }
        certs.append(item)
        if status in ("expired", "expiring"):
            alerts.append(item)
    return {
        "certs": certs,
        "alerts": alerts,
        "expiring_count": len(alerts),
        "expired_count": expired_count,
    }


def build_cold_chain_excel(conn: sqlite3.Connection, month: str = "") -> tuple[bytes, str]:
    import io
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

    data = list_cold_chain_logs(conn, month=month)
    target_m = data["month"]
    settings = get_settings(conn)
    shop_name = str(settings.get("shop_name") or "TATA果物商店")

    wb = Workbook()
    ws = wb.active
    ws.title = "冷链食安自查"
    ws.page_setup.orientation = ws.ORIENTATION_LANDSCAPE
    ws.page_setup.paperSize = ws.PAPERSIZE_A4

    thin = Side(border_style="thin", color="888888")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    title_font = Font(name="Microsoft YaHei", size=14, bold=True)
    head_font = Font(name="Microsoft YaHei", size=10, bold=True, color="FFFFFF")
    head_fill = PatternFill("solid", fgColor="D45512")
    alert_fill = PatternFill("solid", fgColor="FDE2E1")
    body_font = Font(name="Microsoft YaHei", size=10)
    center = Alignment(horizontal="center", vertical="center")

    ws.merge_cells("A1:H1")
    ws["A1"] = f"{shop_name} 冷链温度与食安自查备查表 ({target_m})"
    ws["A1"].font = title_font
    ws["A1"].alignment = center
    ws.row_dimensions[1].height = 28

    headers = ["日期", "班次", "风幕柜温度(℃)", "冷库温度(℃)", "砧板刀具消毒", "状态评估", "登记人", "备注/异常说明"]
    ws.append(headers)
    for col_idx in range(1, 9):
        cell = ws.cell(row=2, column=col_idx)
        cell.font = head_font
        cell.fill = head_fill
        cell.alignment = center
        cell.border = border
    ws.row_dimensions[2].height = 22

    for log in data["logs"]:
        shift_label = "早班" if log["shift"] == "morning" else "晚班"
        dis_label = "已消毒" if int(log.get("disinfected") or 0) == 1 else "未完成"
        status_label = "超温预警" if int(log.get("is_alert") or 0) == 1 else "正常"
        note_txt = "；".join(x for x in [log.get("alert_reason") or "", log.get("note") or ""] if x)
        ws.append([log["log_date"], shift_label, log["cabinet_temp"], log["freezer_temp"], dis_label, status_label, log["operator_name"], note_txt])
        r_idx = ws.max_row
        for c_idx in range(1, 9):
            cell = ws.cell(row=r_idx, column=c_idx)
            cell.font = body_font
            cell.border = border
            cell.alignment = center if c_idx <= 7 else Alignment(horizontal="left", vertical="center")
            if int(log.get("is_alert") or 0) == 1:
                cell.fill = alert_fill

    ws.append([])
    ws.append([f"合计记录：{data['summary']['total']} 条", f"超温异常：{data['summary']['alert_count']} 条", "阈值：风幕柜<=8℃ / 冷库<=4℃"])
    widths = [14, 10, 16, 14, 14, 12, 12, 34]
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[chr(64 + i)].width = w

    bio = io.BytesIO()
    wb.save(bio)
    filename = f"tata_cold_chain_{target_m}.xlsx"
    return bio.getvalue(), filename


# -------------------- Phase 3: Weather Advisor, Marketing Calendar & Webhook --------------------


def _wmo_label(code: int) -> str:
    if code == 0:
        return "晴"
    if code in (1, 2):
        return "多云"
    if code == 3:
        return "阴"
    if code in (45, 48):
        return "有雾"
    if code in (51, 53, 55, 56, 57):
        return "小雨/毛毛雨"
    if code in (61, 63, 80, 81):
        return "中雨/阵雨"
    if code in (65, 82, 95, 96, 99):
        return "大雨/雷雨"
    if code in (71, 73, 75, 77, 85, 86):
        return "雨夹雪/降雪"
    return "多云"


def _build_weather_advice(days: list[dict[str, Any]]) -> str:
    if not days:
        return "暂未获取实时预报，请按常规日销水平备货。"
    today_w = days[0]
    tomorrow_w = days[1] if len(days) > 1 else today_w
    tips: list[str] = []
    if float(tomorrow_w.get("rain_sum") or 0) >= 5.0 or int(tomorrow_w.get("rain_prob") or 0) >= 60 or int(tomorrow_w.get("code") or 0) in (61, 63, 65, 80, 81, 82, 95, 96, 99):
        tips.append("明日有较明显降雨，建议减少现切果盘备货 30%，主推线上外卖与定制礼盒。")
    elif int(tomorrow_w.get("rain_prob") or 0) >= 40:
        tips.append("明日局地可能阵雨，建议控量切配果切，午后视客流补切。")
    temp_drop = float(today_w.get("temp_max") or 0) - float(tomorrow_w.get("temp_max") or 0)
    if temp_drop >= 6.0:
        tips.append(f"明日最高温骤降约 {temp_drop:.0f}℃，建议适当下调西瓜等凉感果切，主推橙子、苹果、车厘子。")
    elif float(tomorrow_w.get("temp_max") or 0) >= 30.0:
        tips.append("明日气温偏高，建议增加西瓜、蜜瓜及冰爽果切备货，冷链注意控温。")
    if not tips:
        tips.append("天气平稳，按门店常规客流水平正常备货即可。")
    return " ".join(tips)


def get_weather_forecast(conn: sqlite3.Connection, force_refresh: bool = False) -> dict[str, Any]:
    import json
    import httpx

    settings = get_settings(conn)
    lat = float(settings.get("weather_lat", 31.8112))
    lon = float(settings.get("weather_lon", 119.9741))
    city = str(settings.get("weather_city") or "常州").strip()
    cache_key = f"{lat:.4f},{lon:.4f}"

    cached_row = conn.execute("SELECT payload_json, fetched_at FROM weather_cache WHERE cache_key = ?", (cache_key,)).fetchone()
    cached_payload: dict[str, Any] | None = None
    is_fresh = False
    if cached_row:
        try:
            cached_payload = json.loads(cached_row["payload_json"])
            fetched_dt = datetime.strptime(cached_row["fetched_at"], "%Y-%m-%d %H:%M:%S")
            if (datetime.now() - fetched_dt).total_seconds() < 3 * 3600:
                is_fresh = True
        except Exception:
            cached_payload = None

    if cached_payload and is_fresh and not force_refresh:
        return {**cached_payload, "city": city, "from_cache": True, "degraded": False}

    url = (
        f"https://api.open-meteo.com/v1/forecast?latitude={lat:.4f}&longitude={lon:.4f}"
        "&daily=weathercode,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum"
        "&timezone=Asia%2FShanghai&forecast_days=2"
    )
    try:
        resp = httpx.get(url, timeout=4.0)
        resp.raise_for_status()
        raw = resp.json()
        daily = raw.get("daily") or {}
        dates = daily.get("time") or []
        codes = daily.get("weathercode") or []
        tmax = daily.get("temperature_2m_max") or []
        tmin = daily.get("temperature_2m_min") or []
        rprob = daily.get("precipitation_probability_max") or []
        rsum = daily.get("precipitation_sum") or []
        days_list: list[dict[str, Any]] = []
        for idx, d_str in enumerate(dates[:2]):
            code = int(codes[idx]) if idx < len(codes) and codes[idx] is not None else 0
            days_list.append(
                {
                    "date": str(d_str),
                    "label": "今日" if idx == 0 else "明日",
                    "code": code,
                    "weather": _wmo_label(code),
                    "temp_max": round(float(tmax[idx]), 1) if idx < len(tmax) and tmax[idx] is not None else 0.0,
                    "temp_min": round(float(tmin[idx]), 1) if idx < len(tmin) and tmin[idx] is not None else 0.0,
                    "rain_prob": int(rprob[idx]) if idx < len(rprob) and rprob[idx] is not None else 0,
                    "rain_sum": round(float(rsum[idx]), 1) if idx < len(rsum) and rsum[idx] is not None else 0.0,
                }
            )
        ts = now_str()
        payload = {
            "city": city,
            "lat": lat,
            "lon": lon,
            "days": days_list,
            "advice": _build_weather_advice(days_list),
            "fetched_at": ts,
        }
        conn.execute(
            """
            INSERT INTO weather_cache (cache_key, payload_json, fetched_at)
            VALUES (?, ?, ?)
            ON CONFLICT(cache_key) DO UPDATE SET payload_json = excluded.payload_json, fetched_at = excluded.fetched_at
            """,
            (cache_key, json.dumps(payload, ensure_ascii=False), ts),
        )
        return {**payload, "from_cache": False, "degraded": False}
    except Exception as exc:
        if cached_payload:
            return {
                **cached_payload,
                "city": city,
                "from_cache": True,
                "degraded": True,
                "degraded_reason": f"实时天气暂不可用，已使用缓存（{type(exc).__name__}）",
            }
        return {
            "city": city,
            "lat": lat,
            "lon": lon,
            "days": [],
            "advice": "当前处于离线或天气接口超时状态，已自动降级，请按常规客流水平备货。",
            "fetched_at": "",
            "from_cache": False,
            "degraded": True,
            "degraded_reason": type(exc).__name__,
        }


def list_marketing_events(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    today_d = date.today()
    rows = conn.execute("SELECT * FROM marketing_events WHERE is_active = 1 ORDER BY event_month ASC, event_day ASC, id ASC").fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        em = int(r["event_month"])
        ed = int(r["event_day"])
        override = str(r["event_date_override"] or "").strip()
        if override and DATE_RE.match(override):
            next_d = date.fromisoformat(override)
        else:
            try:
                cand = date(today_d.year, em, ed)
            except ValueError:
                cand = date(today_d.year, em, min(28, ed))
            if cand < today_d:
                try:
                    cand = date(today_d.year + 1, em, ed)
                except ValueError:
                    cand = date(today_d.year + 1, em, min(28, ed))
            next_d = cand
        days_until = (next_d - today_d).days
        out.append(
            {
                "id": int(r["id"]),
                "title": r["title"],
                "event_month": em,
                "event_day": ed,
                "next_date": next_d.isoformat(),
                "days_until": days_until,
                "is_upcoming": 0 <= days_until <= 10,
                "category": r["category"] or "礼盒节点",
                "prep_tip": r["prep_tip"] or "",
            }
        )
    out.sort(key=lambda x: x["days_until"])
    return out


def create_marketing_event(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    payload: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    title = str(payload.get("title") or "").strip()
    if not title:
        raise ValueError("请填写节点名称")
    em = max(1, min(12, int(payload.get("event_month") or 1)))
    ed = max(1, min(31, int(payload.get("event_day") or 1)))
    cat = str(payload.get("category") or "医院节点").strip() or "医院节点"
    tip = str(payload.get("prep_tip") or "").strip()
    cur = conn.execute(
        """
        INSERT INTO marketing_events (title, event_month, event_day, event_date_override, category, prep_tip, is_active, created_at)
        VALUES (?, ?, ?, '', ?, ?, 1, ?)
        """,
        (title, em, ed, cat, tip, now_str()),
    )
    write_business_audit(
        conn,
        actor_user=user,
        module="advisor",
        action="create_marketing_event",
        target=title,
        summary=f"新增营销日历节点：{title} ({em}月{ed}日)",
        client_ip=client_ip,
    )
    return dict(conn.execute("SELECT * FROM marketing_events WHERE id = ?", (cur.lastrowid,)).fetchone())


def delete_marketing_event(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    event_id: int,
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT id, title FROM marketing_events WHERE id = ?", (int(event_id),)).fetchone()
    if not row:
        raise ValueError("未找到该营销节点")
    conn.execute("DELETE FROM marketing_events WHERE id = ?", (int(event_id),))
    write_business_audit(
        conn,
        actor_user=user,
        module="advisor",
        action="delete_marketing_event",
        target=row["title"],
        summary=f"删除营销日历节点：{row['title']}",
        client_ip=client_ip,
    )
    return {"ok": True, "deleted_id": int(event_id)}


def _redact_webhook_url(url: str) -> str:
    raw = str(url or "").strip()
    if len(raw) <= 24:
        return "***" if raw else ""
    return raw[:24] + "..."


def build_webhook_payload(platform: str, title: str, markdown_text: str) -> dict[str, Any]:
    pf = (platform or "wecom").strip().lower()
    if pf == "feishu":
        return {
            "msg_type": "text",
            "content": {"text": f"{title}\n{markdown_text}"},
        }
    if pf == "dingtalk":
        return {
            "msgtype": "markdown",
            "markdown": {"title": title, "text": f"### {title}\n\n{markdown_text}"},
        }
    # Default: wecom (企业微信)
    return {
        "msgtype": "markdown",
        "markdown": {"content": f"**{title}**\n{markdown_text}"},
    }


def send_webhook_notification(
    event_type: str,
    title: str,
    markdown_text: str,
    *,
    webhook_url_override: str = "",
    platform_override: str = "",
) -> dict[str, Any]:
    """Safe async webhook sender (timeout=5s, logs outcome, NEVER raises)."""
    import httpx
    import app.database as dbmod

    status = "skipped"
    detail = ""
    platform = (platform_override or "wecom").strip().lower()
    url = (webhook_url_override or "").strip()
    try:
        with dbmod.get_db(dbmod.DB_PATH) as conn:
            settings = dbmod.get_settings(conn)
            if not url:
                if not settings.get("webhook_enabled"):
                    return {"ok": False, "status": "skipped", "detail": "webhook disabled"}
                url = str(settings.get("webhook_url") or "").strip()
            if not platform_override:
                platform = str(settings.get("webhook_platform") or "wecom").strip().lower()
        if not url:
            detail = "Webhook URL 为空"
        else:
            body = build_webhook_payload(platform, title, markdown_text)
            resp = httpx.post(url, json=body, timeout=5.0)
            if 200 <= resp.status_code < 300:
                status = "ok"
                detail = f"HTTP {resp.status_code} ({_redact_webhook_url(url)})"
            else:
                status = "failed"
                detail = f"HTTP {resp.status_code}: {resp.text[:160]}"
    except Exception as exc:
        status = "failed"
        detail = f"{type(exc).__name__}: {str(exc)[:160]}"

    try:
        with dbmod.get_db(dbmod.DB_PATH) as conn:
            conn.execute(
                "INSERT INTO webhook_logs (event_type, platform, status, detail, created_at) VALUES (?, ?, ?, ?, ?)",
                (event_type, platform, status, detail, now_str()),
            )
    except Exception:
        pass
    return {"ok": status == "ok", "status": status, "detail": detail}


def build_morning_push_content(conn: sqlite3.Connection) -> tuple[str, str]:
    from app.ledger import list_expiring_batches
    from app.v4_engine import count_urgent_gift_orders

    settings = get_settings(conn)
    shop = str(settings.get("shop_name") or "TATA果物商店")
    today_str = date.today().isoformat()
    exp_cnt = len(list_expiring_batches(conn, within_days=1))
    gift_pending = int(conn.execute("SELECT COUNT(*) FROM gift_orders WHERE status != 'COMPLETED'").fetchone()[0])
    gift_urgent = count_urgent_gift_orders(conn)
    weather = get_weather_forecast(conn, force_refresh=False)
    lines = [
        f"📅 日期：{today_str}",
        f"🍓 今明两日鲜果临期：{exp_cnt} 批",
        f"🎁 待配礼盒预订：{gift_pending} 单（2 小时急单 {gift_urgent} 单）",
        f"🌤️ 天气备货建议：{weather.get('advice') or '按常规客流备货'}",
    ]
    return f"🌅 {shop} 早间经营提醒", "\n".join(lines)


def build_evening_push_content(conn: sqlite3.Connection) -> tuple[str, str]:
    from app.v4_engine import generate_daily_brief

    fake_admin = {"id": 0, "username": "system", "display_name": "定时推送", "role": "admin", "permissions": ["view_cost_and_margin"]}
    brief = generate_daily_brief(conn, fake_admin, report_date=date.today().isoformat())
    return "🌙 晚间打烊经营简报", brief["text_report"]


# -------------------- Phase 4: Staff Sales Commission & Leaderboard --------------------


def get_commission_rules(conn: sqlite3.Connection) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM commission_rules WHERE id = 1").fetchone()
    if row:
        return dict(row)
    ts = now_str()
    conn.execute(
        "INSERT OR IGNORE INTO commission_rules (id, gift_mode, gift_rate_pct, gift_threshold, gift_fixed_bonus, clearance_rate_pct, updated_at) VALUES (1, 'percent', 3.0, 200.0, 10.0, 2.0, ?)",
        (ts,),
    )
    return dict(conn.execute("SELECT * FROM commission_rules WHERE id = 1").fetchone())


def update_commission_rules(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    payload: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    mode = str(payload.get("gift_mode") or "percent").strip().lower()
    if mode not in ("percent", "fixed"):
        raise ValueError("礼盒提成模式仅支持 percent 或 fixed")
    gift_rate = max(0.0, min(50.0, round(float(payload.get("gift_rate_pct", 3.0)), 2)))
    threshold = max(0.0, round(float(payload.get("gift_threshold", 200.0)), 2))
    fixed_bonus = max(0.0, round(float(payload.get("gift_fixed_bonus", 10.0)), 2))
    clearance_rate = max(0.0, min(50.0, round(float(payload.get("clearance_rate_pct", 2.0)), 2)))
    ts = now_str()
    conn.execute(
        """
        INSERT INTO commission_rules (id, gift_mode, gift_rate_pct, gift_threshold, gift_fixed_bonus, clearance_rate_pct, updated_at)
        VALUES (1, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            gift_mode = excluded.gift_mode,
            gift_rate_pct = excluded.gift_rate_pct,
            gift_threshold = excluded.gift_threshold,
            gift_fixed_bonus = excluded.gift_fixed_bonus,
            clearance_rate_pct = excluded.clearance_rate_pct,
            updated_at = excluded.updated_at
        """,
        (mode, gift_rate, threshold, fixed_bonus, clearance_rate, ts),
    )
    write_business_audit(
        conn,
        actor_user=user,
        module="commission",
        action="update_rules",
        target="commission_rules",
        summary=f"更新提成规则：礼盒模式={mode} ({gift_rate}% / 满{threshold}奖{fixed_bonus})，清仓/高毛利={clearance_rate}%",
        client_ip=client_ip,
    )
    return get_commission_rules(conn)


def create_commission_sale(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    payload: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    sale_date = str(payload.get("sale_date") or date.today().isoformat()).strip()
    if not DATE_RE.match(sale_date):
        raise ValueError("成交日期格式须为 YYYY-MM-DD")
    sale_type = str(payload.get("sale_type") or "clearance").strip().lower()
    if sale_type not in ("clearance", "high_margin"):
        sale_type = "clearance"
    item_name = str(payload.get("item_name") or "").strip()
    if not item_name:
        raise ValueError("请填写成交商品说明")
    sale_amount = round(float(payload.get("sale_amount") or 0.0), 2)
    if sale_amount <= 0:
        raise ValueError("成交金额必须大于 0")
    staff_id = payload.get("sales_staff_id")
    if staff_id:
        u_row = conn.execute("SELECT id, display_name, username FROM users WHERE id = ?", (int(staff_id),)).fetchone()
        if not u_row:
            raise ValueError("未找到指定经手销售员")
        sid = int(u_row["id"])
        sname = u_row["display_name"] or u_row["username"]
    else:
        sid = int(user["id"])
        sname = user.get("display_name") or user.get("username") or ""

    cur = conn.execute(
        """
        INSERT INTO commission_sales (sale_date, sale_type, item_name, sale_amount, sales_staff_id, sales_staff_name, note, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (sale_date, sale_type, item_name, sale_amount, sid, sname, str(payload.get("note") or "").strip()[:200], int(user["id"]), now_str()),
    )
    rec = dict(conn.execute("SELECT * FROM commission_sales WHERE id = ?", (cur.lastrowid,)).fetchone())
    write_business_audit(
        conn,
        actor_user=user,
        module="commission",
        action="create_sale",
        target=item_name,
        summary=f"登记提成成交：{sname} / {item_name} ¥{sale_amount:.2f} ({sale_type})",
        client_ip=client_ip,
    )
    return rec


def delete_commission_sale(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    sale_id: int,
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT id, item_name FROM commission_sales WHERE id = ?", (int(sale_id),)).fetchone()
    if not row:
        raise ValueError("未找到该提成成交记录")
    conn.execute("DELETE FROM commission_sales WHERE id = ?", (int(sale_id),))
    write_business_audit(
        conn,
        actor_user=user,
        module="commission",
        action="delete_sale",
        target=row["item_name"],
        summary=f"删除提成成交记录 ID={sale_id}",
        client_ip=client_ip,
    )
    return {"ok": True, "deleted_id": int(sale_id)}


def _calc_gift_bonus(budget: float, rules: dict[str, Any]) -> float:
    if rules["gift_mode"] == "fixed":
        return round(float(rules["gift_fixed_bonus"]), 2) if budget >= float(rules["gift_threshold"]) else 0.0
    return round(budget * float(rules["gift_rate_pct"]) / 100.0, 2)


def compute_monthly_commissions(conn: sqlite3.Connection, month: str) -> dict[str, Any]:
    clean_m = (month or "").strip() or date.today().strftime("%Y-%m")
    rules = get_commission_rules(conn)
    c_rate = float(rules["clearance_rate_pct"]) / 100.0

    by_uid: dict[int, dict[str, Any]] = {}
    all_entries: list[dict[str, Any]] = []

    def _ensure(uid: int, name: str) -> dict[str, Any]:
        if uid not in by_uid:
            by_uid[uid] = {
                "user_id": uid,
                "display_name": name or f"员工#{uid}",
                "order_count": 0,
                "sales_amount": 0.0,
                "commission_amount": 0.0,
            }
        return by_uid[uid]

    # Completed gift orders with attributed salesperson
    g_cols = {r[1] for r in conn.execute("PRAGMA table_info(gift_orders)").fetchall()}
    if "sales_staff_id" in g_cols:
        gift_rows = conn.execute(
            """
            SELECT id, order_no, customer_name, delivery_at, budget_amount, sales_staff_id, sales_staff_name
            FROM gift_orders
            WHERE status = 'COMPLETED' AND sales_staff_id IS NOT NULL AND substr(delivery_at, 1, 7) = ?
            ORDER BY delivery_at DESC
            """,
            (clean_m,),
        ).fetchall()
        for g in gift_rows:
            uid = int(g["sales_staff_id"])
            budget = round(float(g["budget_amount"] or 0.0), 2)
            bonus = _calc_gift_bonus(budget, rules)
            st = _ensure(uid, g["sales_staff_name"] or "")
            st["order_count"] += 1
            st["sales_amount"] = round(st["sales_amount"] + budget, 2)
            st["commission_amount"] = round(st["commission_amount"] + bonus, 2)
            all_entries.append(
                {
                    "source": "gift_order",
                    "id": int(g["id"]),
                    "date": str(g["delivery_at"] or "")[:10],
                    "title": f"礼盒 {g['order_no']} ({g['customer_name']})",
                    "sale_type": "gift",
                    "sale_amount": budget,
                    "commission_amount": bonus,
                    "sales_staff_id": uid,
                    "sales_staff_name": st["display_name"],
                }
            )

    sale_rows = conn.execute(
        """
        SELECT * FROM commission_sales
        WHERE sales_staff_id IS NOT NULL AND substr(sale_date, 1, 7) = ?
        ORDER BY sale_date DESC, id DESC
        """,
        (clean_m,),
    ).fetchall()
    for s in sale_rows:
        uid = int(s["sales_staff_id"])
        amt = round(float(s["sale_amount"] or 0.0), 2)
        bonus = round(amt * c_rate, 2)
        st = _ensure(uid, s["sales_staff_name"] or "")
        st["order_count"] += 1
        st["sales_amount"] = round(st["sales_amount"] + amt, 2)
        st["commission_amount"] = round(st["commission_amount"] + bonus, 2)
        all_entries.append(
            {
                "source": "commission_sale",
                "id": int(s["id"]),
                "date": s["sale_date"],
                "title": s["item_name"],
                "sale_type": s["sale_type"],
                "sale_amount": amt,
                "commission_amount": bonus,
                "sales_staff_id": uid,
                "sales_staff_name": st["display_name"],
                "note": s["note"] or "",
            }
        )

    ranking = sorted(by_uid.values(), key=lambda x: (-x["commission_amount"], -x["order_count"], x["user_id"]))
    return {
        "month": clean_m,
        "rules": rules,
        "by_user": {u["user_id"]: u for u in ranking},
        "ranking": ranking,
        "entries": all_entries,
        "total_commission": round(sum(u["commission_amount"] for u in ranking), 2),
    }


def get_commission_overview(conn: sqlite3.Connection, user: dict[str, Any], month: str = "") -> dict[str, Any]:
    is_mgr = can_manage_oa(user)
    uid = int(user["id"])
    raw = compute_monthly_commissions(conn, month)
    staff_options = [
        dict(r) for r in conn.execute("SELECT id, display_name, username FROM users WHERE is_active = 1 ORDER BY id ASC").fetchall()
    ]
    if is_mgr:
        return {
            **raw,
            "can_manage": True,
            "my_summary": raw["by_user"].get(uid, {"order_count": 0, "sales_amount": 0.0, "commission_amount": 0.0}),
            "staff_options": staff_options,
        }

    # Ordinary staff: ONLY own entries & anonymized leaderboard
    anon_ranking = []
    for idx, item in enumerate(raw["ranking"], start=1):
        is_me = int(item["user_id"]) == uid
        anon_ranking.append(
            {
                "rank": idx,
                "display_name": f"{item['display_name']} (我)" if is_me else f"门店伙伴 #{idx}",
                "is_me": is_me,
                "order_count": item["order_count"],
                "sales_amount": item["sales_amount"] if is_me else None,
                "commission_amount": item["commission_amount"] if is_me else None,
            }
        )
    my_entries = [e for e in raw["entries"] if int(e["sales_staff_id"]) == uid]
    return {
        "month": raw["month"],
        "rules": raw["rules"],
        "can_manage": False,
        "my_summary": raw["by_user"].get(uid, {"order_count": 0, "sales_amount": 0.0, "commission_amount": 0.0}),
        "ranking": anon_ranking,
        "entries": my_entries,
        "total_commission": None,
        "staff_options": staff_options,
    }
