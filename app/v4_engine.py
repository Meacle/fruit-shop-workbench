from __future__ import annotations

import json
import secrets
import sqlite3
from datetime import datetime
from typing import Any

from app.auth import can_view_cost_and_margin, mask_gift_order, mask_stocktake_session, mask_suppliers_overview, write_business_audit
from app.database import get_settings, now_str
from app.ledger import list_fruit_cut_recipes
from datetime import date, timedelta

GIFT_STATUSES = ("PENDING", "PREPARING", "READY", "COMPLETED")
GIFT_STATUS_LABELS = {
    "PENDING": "待配货",
    "PREPARING": "配货中",
    "READY": "待自提/配送",
    "COMPLETED": "已完成",
}
GIFT_DELIVERY_TYPES = ("PICKUP", "DELIVERY")
GIFT_PAYMENT_STATUSES = ("UNPAID", "DEPOSIT", "PAID")


def _parse_delivery_dt(val: str) -> datetime | None:
    raw = (val or "").strip().replace("T", " ")
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            return datetime.strptime(raw, fmt)
        except ValueError:
            continue
    return None


def _normalize_delivery_str(val: str) -> str:
    dt = _parse_delivery_dt(val)
    if not dt:
        raise ValueError("约定交付时间格式不正确，请使用 YYYY-MM-DD HH:MM")
    return dt.strftime("%Y-%m-%d %H:%M")


def _normalize_gift_items(items: Any) -> list[dict[str, Any]]:
    if not isinstance(items, list):
        return []
    out: list[dict[str, Any]] = []
    for raw in items:
        if not isinstance(raw, dict):
            continue
        name = str(raw.get("name") or "").strip()
        if not name:
            continue
        try:
            qty = round(float(raw.get("qty", 1)), 2)
        except (TypeError, ValueError):
            qty = 1.0
        if qty <= 0:
            qty = 1.0
        unit = str(raw.get("unit") or "份").strip() or "份"
        out.append({"name": name, "qty": qty, "unit": unit})
    return out


def _enrich_gift_order(row: sqlite3.Row | dict[str, Any], now_dt: datetime | None = None) -> dict[str, Any]:
    ref = now_dt or datetime.now()
    rec = dict(row)
    try:
        items = json.loads(rec.get("items_json") or "[]")
        if not isinstance(items, list):
            items = []
    except (json.JSONDecodeError, TypeError):
        items = []

    budget = round(float(rec.get("budget_amount") or 0.0), 2)
    cost = round(float(rec.get("internal_cost") or 0.0), 2)
    profit = round(budget - cost, 2)
    margin_pct = round(profit / budget * 100.0, 1) if budget > 0 else 0.0

    dt = _parse_delivery_dt(str(rec.get("delivery_at") or ""))
    minutes_left: int | None = None
    is_urgent = False
    is_overdue = False
    if dt is not None and rec.get("status") != "COMPLETED":
        minutes_left = int((dt - ref).total_seconds() // 60)
        if minutes_left < 0:
            is_overdue = True
            is_urgent = True
        elif minutes_left <= 120:
            is_urgent = True

    return {
        "id": int(rec["id"]),
        "order_no": rec["order_no"],
        "customer_name": rec["customer_name"],
        "customer_phone": rec.get("customer_phone") or "",
        "delivery_type": rec.get("delivery_type") or "PICKUP",
        "delivery_at": rec.get("delivery_at") or "",
        "budget_amount": budget,
        "payment_status": rec.get("payment_status") or "DEPOSIT",
        "deposit_amount": round(float(rec.get("deposit_amount") or 0.0), 2),
        "status": rec.get("status") or "PENDING",
        "status_label": GIFT_STATUS_LABELS.get(rec.get("status") or "PENDING", "待配货"),
        "items": items,
        "greeting_card": rec.get("greeting_card") or "",
        "internal_note": rec.get("internal_note") or "",
        "internal_cost": cost,
        "estimated_profit": profit,
        "estimated_margin_pct": margin_pct,
        "minutes_left": minutes_left,
        "is_urgent": is_urgent,
        "is_overdue": is_overdue,
        "sales_staff_id": rec.get("sales_staff_id"),
        "sales_staff_name": rec.get("sales_staff_name") or "",
        "created_by": rec.get("created_by"),
        "created_by_name": rec.get("created_by_name") or "",
        "created_at": rec.get("created_at") or "",
        "updated_at": rec.get("updated_at") or "",
    }


def _gen_gift_order_no() -> str:
    return f"GF{datetime.now().strftime('%Y%m%d%H%M%S')}{secrets.token_hex(2).upper()}"


def count_urgent_gift_orders(conn: sqlite3.Connection) -> int:
    rows = conn.execute(
        "SELECT id, status, delivery_at, budget_amount, internal_cost, order_no, customer_name FROM gift_orders WHERE status != 'COMPLETED'"
    ).fetchall()
    now_dt = datetime.now()
    cnt = 0
    for r in rows:
        dt = _parse_delivery_dt(str(r["delivery_at"] or ""))
        if dt is not None and (dt - now_dt).total_seconds() <= 120 * 60:
            cnt += 1
    return cnt


def list_gift_orders(conn: sqlite3.Connection, user: dict[str, Any], status: str = "") -> dict[str, Any]:
    can_fin = can_view_cost_and_margin(user)
    clean_status = (status or "").strip().upper()
    if clean_status and clean_status in GIFT_STATUSES:
        rows = conn.execute(
            "SELECT * FROM gift_orders WHERE status = ? ORDER BY delivery_at ASC, id DESC",
            (clean_status,),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM gift_orders ORDER BY CASE status WHEN 'PENDING' THEN 1 WHEN 'PREPARING' THEN 2 WHEN 'READY' THEN 3 ELSE 4 END, delivery_at ASC, id DESC"
        ).fetchall()

    now_dt = datetime.now()
    raw_orders = [_enrich_gift_order(r, now_dt) for r in rows]
    orders = raw_orders if can_fin else [mask_gift_order(o) for o in raw_orders]

    counts = {s: 0 for s in GIFT_STATUSES}
    urgent_count = 0
    pending_budget_total = 0.0
    for o in raw_orders:
        counts[o["status"]] = counts.get(o["status"], 0) + 1
        if o["is_urgent"]:
            urgent_count += 1
        if o["status"] != "COMPLETED":
            pending_budget_total += float(o["budget_amount"] or 0.0)

    recipes = conn.execute("SELECT id, name, box_spec FROM fruit_cut_recipes ORDER BY updated_at DESC").fetchall()
    staff_opts = [
        dict(r) for r in conn.execute("SELECT id, display_name, username FROM users WHERE is_active = 1 ORDER BY id ASC").fetchall()
    ]
    summary: dict[str, Any] = {
        "total": len(raw_orders),
        "counts": counts,
        "urgent_count": urgent_count,
        "pending_budget_total": round(pending_budget_total, 2) if can_fin else None,
    }
    return {
        "orders": orders,
        "summary": summary,
        "quick_refs": [dict(r) for r in recipes],
        "staff_options": staff_opts,
        "financial_masked": not can_fin,
    }


def create_gift_order(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    payload: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    customer_name = str(payload.get("customer_name") or "").strip()
    if not customer_name:
        raise ValueError("请填写客户姓名")
    delivery_type = str(payload.get("delivery_type") or "PICKUP").strip().upper()
    if delivery_type not in GIFT_DELIVERY_TYPES:
        raise ValueError("交付方式仅支持自提或闪送")
    delivery_at = _normalize_delivery_str(str(payload.get("delivery_at") or ""))
    payment_status = str(payload.get("payment_status") or "DEPOSIT").strip().upper()
    if payment_status not in GIFT_PAYMENT_STATUSES:
        raise ValueError("收款状态无效")

    budget = max(0.0, round(float(payload.get("budget_amount") or 0.0), 2))
    deposit = max(0.0, round(float(payload.get("deposit_amount") or 0.0), 2))
    can_fin = can_view_cost_and_margin(user)
    internal_cost = max(0.0, round(float(payload.get("internal_cost") or 0.0), 2)) if can_fin else 0.0
    items = _normalize_gift_items(payload.get("items"))
    raw_sid = payload.get("sales_staff_id")
    sales_staff_id: int | None = None
    sales_staff_name = ""
    if raw_sid not in (None, "", 0, "0"):
        u_row = conn.execute("SELECT id, display_name, username FROM users WHERE id = ?", (int(raw_sid),)).fetchone()
        if u_row:
            sales_staff_id = int(u_row["id"])
            sales_staff_name = u_row["display_name"] or u_row["username"]
    order_no = _gen_gift_order_no()
    ts = now_str()

    cur = conn.execute(
        """
        INSERT INTO gift_orders (
            order_no, customer_name, customer_phone, delivery_type, delivery_at,
            budget_amount, payment_status, deposit_amount, status, items_json,
            greeting_card, internal_note, internal_cost, sales_staff_id, sales_staff_name,
            created_by, created_by_name, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            order_no,
            customer_name,
            str(payload.get("customer_phone") or "").strip(),
            delivery_type,
            delivery_at,
            budget,
            payment_status,
            deposit,
            json.dumps(items, ensure_ascii=False),
            str(payload.get("greeting_card") or "").strip(),
            str(payload.get("internal_note") or "").strip(),
            internal_cost,
            sales_staff_id,
            sales_staff_name,
            int(user["id"]),
            user.get("display_name") or user.get("username") or "",
            ts,
            ts,
        ),
    )
    row = conn.execute("SELECT * FROM gift_orders WHERE id = ?", (cur.lastrowid,)).fetchone()
    order = _enrich_gift_order(row)
    write_business_audit(
        conn,
        actor_user=user,
        module="gifts",
        action="create_gift_order",
        target=order_no,
        summary=f"新建礼盒预订：{customer_name}，约定 {delivery_at}，预算 {budget:.2f} 元",
        client_ip=client_ip,
    )
    return order if can_fin else mask_gift_order(order)


def update_gift_order(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    order_id: int,
    payload: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM gift_orders WHERE id = ?", (int(order_id),)).fetchone()
    if not row:
        raise ValueError("未找到该礼盒订单")
    customer_name = str(payload.get("customer_name") or row["customer_name"]).strip()
    if not customer_name:
        raise ValueError("请填写客户姓名")
    delivery_type = str(payload.get("delivery_type") or row["delivery_type"]).strip().upper()
    if delivery_type not in GIFT_DELIVERY_TYPES:
        raise ValueError("交付方式仅支持自提或闪送")
    delivery_at = _normalize_delivery_str(str(payload.get("delivery_at") or row["delivery_at"]))
    payment_status = str(payload.get("payment_status") or row["payment_status"]).strip().upper()
    if payment_status not in GIFT_PAYMENT_STATUSES:
        raise ValueError("收款状态无效")

    budget = max(0.0, round(float(payload.get("budget_amount", row["budget_amount"])), 2))
    deposit = max(0.0, round(float(payload.get("deposit_amount", row["deposit_amount"])), 2))
    can_fin = can_view_cost_and_margin(user)
    internal_cost = (
        max(0.0, round(float(payload.get("internal_cost", row["internal_cost"])), 2))
        if can_fin
        else float(row["internal_cost"] or 0.0)
    )
    items_raw = payload.get("items")
    items_json = (
        json.dumps(_normalize_gift_items(items_raw), ensure_ascii=False)
        if items_raw is not None
        else row["items_json"]
    )
    status = str(payload.get("status") or row["status"]).strip().upper()
    if status not in GIFT_STATUSES:
        raise ValueError("订单状态无效")

    sales_staff_id = row["sales_staff_id"] if "sales_staff_id" in row.keys() else None
    sales_staff_name = row["sales_staff_name"] if "sales_staff_name" in row.keys() else ""
    if "sales_staff_id" in payload:
        raw_sid = payload.get("sales_staff_id")
        if raw_sid in (None, "", 0, "0"):
            sales_staff_id = None
            sales_staff_name = ""
        else:
            u_row = conn.execute("SELECT id, display_name, username FROM users WHERE id = ?", (int(raw_sid),)).fetchone()
            if u_row:
                sales_staff_id = int(u_row["id"])
                sales_staff_name = u_row["display_name"] or u_row["username"]

    conn.execute(
        """
        UPDATE gift_orders SET
            customer_name = ?, customer_phone = ?, delivery_type = ?, delivery_at = ?,
            budget_amount = ?, payment_status = ?, deposit_amount = ?, status = ?,
            items_json = ?, greeting_card = ?, internal_note = ?, internal_cost = ?,
            sales_staff_id = ?, sales_staff_name = ?, updated_at = ?
        WHERE id = ?
        """,
        (
            customer_name,
            str(payload.get("customer_phone", row["customer_phone"])).strip(),
            delivery_type,
            delivery_at,
            budget,
            payment_status,
            deposit,
            status,
            items_json,
            str(payload.get("greeting_card", row["greeting_card"])).strip(),
            str(payload.get("internal_note", row["internal_note"])).strip(),
            internal_cost,
            sales_staff_id,
            sales_staff_name,
            now_str(),
            int(order_id),
        ),
    )
    updated = conn.execute("SELECT * FROM gift_orders WHERE id = ?", (int(order_id),)).fetchone()
    order = _enrich_gift_order(updated)
    write_business_audit(
        conn,
        actor_user=user,
        module="gifts",
        action="update_gift_order",
        target=order["order_no"],
        summary=f"更新礼盒订单：{customer_name}（{GIFT_STATUS_LABELS.get(status, status)}）",
        client_ip=client_ip,
    )
    return order if can_fin else mask_gift_order(order)


def transition_gift_status(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    order_id: int,
    new_status: str,
    client_ip: str = "",
) -> dict[str, Any]:
    target = (new_status or "").strip().upper()
    if target not in GIFT_STATUSES:
        raise ValueError("不支持的目标状态")
    row = conn.execute("SELECT * FROM gift_orders WHERE id = ?", (int(order_id),)).fetchone()
    if not row:
        raise ValueError("未找到该礼盒订单")
    old_status = row["status"]
    conn.execute(
        "UPDATE gift_orders SET status = ?, updated_at = ? WHERE id = ?",
        (target, now_str(), int(order_id)),
    )
    updated = conn.execute("SELECT * FROM gift_orders WHERE id = ?", (int(order_id),)).fetchone()
    order = _enrich_gift_order(updated)
    write_business_audit(
        conn,
        actor_user=user,
        module="gifts",
        action="transition_gift_status",
        target=order["order_no"],
        summary=f"礼盒状态流转：{GIFT_STATUS_LABELS.get(old_status, old_status)} -> {GIFT_STATUS_LABELS.get(target, target)}",
        client_ip=client_ip,
    )
    return order if can_view_cost_and_margin(user) else mask_gift_order(order)


def delete_gift_order(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    order_id: int,
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT id, order_no, customer_name FROM gift_orders WHERE id = ?", (int(order_id),)).fetchone()
    if not row:
        raise ValueError("未找到该礼盒订单")
    conn.execute("DELETE FROM gift_orders WHERE id = ?", (int(order_id),))
    write_business_audit(
        conn,
        actor_user=user,
        module="gifts",
        action="delete_gift_order",
        target=row["order_no"],
        summary=f"删除礼盒订单：{row['customer_name']}",
        client_ip=client_ip,
    )
    return {"ok": True, "deleted_id": int(order_id)}


def get_label_catalog(conn: sqlite3.Connection) -> dict[str, Any]:
    """Return non-sensitive label print catalog (zero cost or margin fields)."""
    settings = get_settings(conn)
    shop_name = str(settings.get("shop_name") or "TATA果物商店")
    recipes = list_fruit_cut_recipes(conn)
    items: list[dict[str, Any]] = []

    for r in recipes:
        costing = r.get("costing") or {}
        total_grams = float(costing.get("total_net_grams") or 0.0)
        spec_summary = str(costing.get("spec_summary") or "").strip()
        base_spec = str(r.get("box_spec") or "标准果切盒").strip()
        if total_grams <= 0 and spec_summary:
            spec_text = f"{base_spec} ({spec_summary})"
            net_weight_g = 0
        else:
            spec_text = base_spec
            net_weight_g = int(round(total_grams)) if total_grams > 0 else 350
        suggested = r.get("custom_price") if r.get("pricing_mode") == "custom_price" and r.get("custom_price") else costing.get("suggested_price", 0.0)
        items.append(
            {
                "uid": f"recipe-{r['id']}",
                "source_type": "fruitcut",
                "source_label": str(r.get("category") or "果切配方"),
                "name": r["name"],
                "spec": spec_text,
                "net_weight_g": net_weight_g,
                "price": round(float(suggested or 0.0), 2),
                "unit": "盒",
                "shelf_life_days": 1,
                "origin_note": "每日鲜切 0-4 摄氏度冷藏",
                "barcode": "",
            }
        )

    snacks = conn.execute(
        "SELECT id, barcode, name, category, spec, unit, retail_price, default_shelf_life_days FROM snack_products ORDER BY id DESC"
    ).fetchall()
    for s in snacks:
        items.append(
            {
                "uid": f"snack-{s['id']}",
                "source_type": "snack",
                "source_label": "预包装零食",
                "name": s["name"],
                "spec": s["spec"] or "袋装",
                "net_weight_g": 0,
                "price": round(float(s["retail_price"] or 0.0), 2),
                "unit": s["unit"] or "件",
                "shelf_life_days": int(s["default_shelf_life_days"] or 180),
                "origin_note": s["category"] or "精选零食",
                "barcode": s["barcode"] or "",
            }
        )

    fruits = conn.execute(
        """
        SELECT id, item_name, category, unit, expiry_date, remaining_qty
        FROM inventory_batches
        WHERE status = 'ACTIVE' AND remaining_qty > 0
        ORDER BY expiry_date ASC, id DESC
        """
    ).fetchall()
    for f in fruits:
        items.append(
            {
                "uid": f"fruit-{f['id']}",
                "source_type": "fruit",
                "source_label": "鲜果批次",
                "name": f["item_name"],
                "spec": f"散装/{f['unit'] or '斤'}",
                "net_weight_g": 500,
                "price": 0.0,
                "unit": f["unit"] or "斤",
                "shelf_life_days": 3,
                "origin_note": f"最佳赏味期至 {f['expiry_date']}",
                "barcode": "",
            }
        )

    return {
        "shop_name": shop_name,
        "items": items,
    }


# -------------------- Phase 3: Suppliers & Price Radar --------------------


def _price_to_kg(unit_price: float, spec: str) -> float | None:
    s = (spec or "").strip().lower()
    if s in ("斤", "市斤", "500g", "半公斤"):
        return round(float(unit_price) * 2.0, 2)
    if s in ("kg", "公斤", "千克", "1kg", "1000g"):
        return round(float(unit_price), 2)
    return None


def _match_market_avg_kg(food_name: str, market_map: dict[str, dict[str, Any]]) -> tuple[str, float] | None:
    clean = (food_name or "").strip()
    if not clean:
        return None
    if clean in market_map:
        return clean, float(market_map[clean]["avg_price"])
    best_key = ""
    best_len = 0
    for k in market_map:
        if (k in clean or clean in k) and len(k) > best_len:
            best_key = k
            best_len = len(k)
    if best_key:
        return best_key, float(market_map[best_key]["avg_price"])
    return None


def get_suppliers_overview(conn: sqlite3.Connection, user: dict[str, Any]) -> dict[str, Any]:
    can_fin = can_view_cost_and_margin(user)
    cutoff = (date.today() - timedelta(days=30)).isoformat()

    sup_rows = [dict(r) for r in conn.execute("SELECT * FROM suppliers ORDER BY id DESC").fetchall()]
    ledger_30d = conn.execute(
        """
        SELECT supplier, food_name, spec, quantity, unit_price, amount, purchase_date
        FROM purchase_ledger
        WHERE purchase_date >= ?
        ORDER BY purchase_date DESC, id DESC
        """,
        (cutoff,),
    ).fetchall()

    spend_by_sup: dict[str, dict[str, Any]] = {}
    for row in ledger_30d:
        sup_name = str(row["supplier"] or "").strip() or "未命名供应商"
        st = spend_by_sup.setdefault(sup_name, {"order_count_30d": 0, "total_spend_30d": 0.0, "last_date": ""})
        st["order_count_30d"] += 1
        st["total_spend_30d"] += float(row["amount"] or 0.0)
        if not st["last_date"] or str(row["purchase_date"]) > st["last_date"]:
            st["last_date"] = str(row["purchase_date"])

    registered_names = {s["name"] for s in sup_rows}
    suppliers_out: list[dict[str, Any]] = []
    for s in sup_rows:
        st = spend_by_sup.get(s["name"], {"order_count_30d": 0, "total_spend_30d": 0.0, "last_date": ""})
        suppliers_out.append(
            {
                **s,
                "registered": True,
                "order_count_30d": st["order_count_30d"],
                "total_spend_30d": round(st["total_spend_30d"], 2),
                "last_purchase_date": st["last_date"],
            }
        )
    for name, st in spend_by_sup.items():
        if name not in registered_names:
            suppliers_out.append(
                {
                    "id": None,
                    "name": name,
                    "contact_name": "",
                    "phone": "",
                    "address": "",
                    "main_categories": "台账自动识别",
                    "settlement_cycle": "现结",
                    "quality_rating": 5,
                    "note": "",
                    "registered": False,
                    "order_count_30d": st["order_count_30d"],
                    "total_spend_30d": round(st["total_spend_30d"], 2),
                    "last_purchase_date": st["last_date"],
                }
            )

    # Latest Lingjiatang market price per fruit
    latest_date_row = conn.execute("SELECT MAX(price_date) FROM market_prices").fetchone()
    latest_market_date = latest_date_row[0] if latest_date_row and latest_date_row[0] else ""
    market_map: dict[str, dict[str, Any]] = {}
    if latest_market_date:
        for mr in conn.execute(
            "SELECT name, avg_price, price_date FROM market_prices WHERE price_date = ?",
            (latest_market_date,),
        ).fetchall():
            market_map[mr["name"]] = dict(mr)

    # 30-day supplier/item price radar
    agg: dict[tuple[str, str, str], list[float]] = {}
    for row in ledger_30d:
        sup_name = str(row["supplier"] or "").strip() or "未命名"
        food = str(row["food_name"] or "").strip()
        spec = str(row["spec"] or "斤").strip()
        up = float(row["unit_price"] or 0.0)
        if not food or up <= 0:
            continue
        agg.setdefault((sup_name, food, spec), []).append(up)

    radar: list[dict[str, Any]] = []
    overpriced_count = 0
    for (sup_name, food, spec), prices in agg.items():
        avg_raw = round(sum(prices) / len(prices), 2)
        avg_kg = _price_to_kg(avg_raw, spec)
        match = _match_market_avg_kg(food, market_map) if avg_kg is not None else None
        market_name = match[0] if match else ""
        market_avg_kg = round(match[1], 2) if match else None
        diff_pct: float | None = None
        is_alert = False
        if avg_kg is not None and market_avg_kg is not None and market_avg_kg > 0:
            diff_pct = round((avg_kg - market_avg_kg) / market_avg_kg * 100.0, 1)
            is_alert = diff_pct > 15.0
            if is_alert:
                overpriced_count += 1
        radar.append(
            {
                "supplier": sup_name,
                "food_name": food,
                "spec": spec,
                "sample_count": len(prices),
                "avg_unit_price_raw": avg_raw,
                "avg_unit_price_kg": avg_kg,
                "market_name": market_name,
                "market_avg_kg": market_avg_kg,
                "diff_pct": diff_pct,
                "is_overpriced_alert": is_alert,
            }
        )

    radar.sort(key=lambda x: (not x["is_overpriced_alert"], -(x["diff_pct"] if x["diff_pct"] is not None else -999)))
    total_spend_30d = round(sum(v["total_spend_30d"] for v in spend_by_sup.values()), 2)
    payload = {
        "suppliers": suppliers_out,
        "radar": radar,
        "summary": {
            "supplier_count": len(suppliers_out),
            "registered_count": len(sup_rows),
            "total_spend_30d": total_spend_30d,
            "overpriced_count": overpriced_count,
            "market_date": latest_market_date,
        },
        "financial_masked": False,
    }
    return payload if can_fin else mask_suppliers_overview(payload)


def create_supplier(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    payload: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    name = str(payload.get("name") or "").strip()
    if not name:
        raise ValueError("请填写供应商名称")
    dup = conn.execute("SELECT id FROM suppliers WHERE name = ?", (name,)).fetchone()
    if dup:
        raise ValueError(f"供应商「{name}」已存在")
    ts = now_str()
    try:
        quality_rating = max(1, min(5, int(payload.get("quality_rating", 5))))
    except (TypeError, ValueError):
        quality_rating = 5
    cur = conn.execute(
        """
        INSERT INTO suppliers (name, contact_name, phone, address, main_categories, settlement_cycle, quality_rating, note, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            name,
            str(payload.get("contact_name") or "").strip(),
            str(payload.get("phone") or "").strip(),
            str(payload.get("address") or "").strip(),
            str(payload.get("main_categories") or "").strip(),
            str(payload.get("settlement_cycle") or "现结").strip(),
            quality_rating,
            str(payload.get("note") or "").strip(),
            ts,
            ts,
        ),
    )
    row = dict(conn.execute("SELECT * FROM suppliers WHERE id = ?", (cur.lastrowid,)).fetchone())
    write_business_audit(
        conn,
        actor_user=user,
        module="suppliers",
        action="create_supplier",
        target=name,
        summary=f"新增供应商档案：{name}",
        client_ip=client_ip,
    )
    return row


def update_supplier(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    supplier_id: int,
    payload: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM suppliers WHERE id = ?", (int(supplier_id),)).fetchone()
    if not row:
        raise ValueError("未找到该供应商档案")
    name = str(payload.get("name") or row["name"]).strip()
    if not name:
        raise ValueError("供应商名称不能为空")
    dup = conn.execute("SELECT id FROM suppliers WHERE name = ? AND id != ?", (name, int(supplier_id))).fetchone()
    if dup:
        raise ValueError(f"供应商名称「{name}」已被占用")
    try:
        quality_rating = max(1, min(5, int(payload.get("quality_rating", row["quality_rating"] if "quality_rating" in row.keys() else 5))))
    except (TypeError, ValueError):
        quality_rating = 5
    conn.execute(
        """
        UPDATE suppliers SET
            name = ?, contact_name = ?, phone = ?, address = ?,
            main_categories = ?, settlement_cycle = ?, quality_rating = ?, note = ?, updated_at = ?
        WHERE id = ?
        """,
        (
            name,
            str(payload.get("contact_name", row["contact_name"])).strip(),
            str(payload.get("phone", row["phone"])).strip(),
            str(payload.get("address", row["address"])).strip(),
            str(payload.get("main_categories", row["main_categories"])).strip(),
            str(payload.get("settlement_cycle", row["settlement_cycle"])).strip(),
            quality_rating,
            str(payload.get("note", row["note"])).strip(),
            now_str(),
            int(supplier_id),
        ),
    )
    updated = dict(conn.execute("SELECT * FROM suppliers WHERE id = ?", (int(supplier_id),)).fetchone())
    write_business_audit(
        conn,
        actor_user=user,
        module="suppliers",
        action="update_supplier",
        target=name,
        summary=f"更新供应商档案：{name}",
        client_ip=client_ip,
    )
    return updated


def delete_supplier(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    supplier_id: int,
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT id, name FROM suppliers WHERE id = ?", (int(supplier_id),)).fetchone()
    if not row:
        raise ValueError("未找到该供应商档案")
    conn.execute("DELETE FROM suppliers WHERE id = ?", (int(supplier_id),))
    write_business_audit(
        conn,
        actor_user=user,
        module="suppliers",
        action="delete_supplier",
        target=row["name"],
        summary=f"删除供应商档案：{row['name']}",
        client_ip=client_ip,
    )
    return {"ok": True, "deleted_id": int(supplier_id)}


# -------------------- Phase 3: Periodic Stocktake --------------------


def list_stocktake_sessions(conn: sqlite3.Connection, user: dict[str, Any]) -> dict[str, Any]:
    can_fin = can_view_cost_and_margin(user)
    rows = conn.execute("SELECT * FROM stocktake_sessions ORDER BY id DESC LIMIT 40").fetchall()
    sessions = []
    for r in rows:
        d = dict(r)
        if not can_fin:
            d["total_variance_amount"] = None
            d["financial_masked"] = True
        sessions.append(d)
    return {"sessions": sessions, "financial_masked": not can_fin}


def get_stocktake_session(conn: sqlite3.Connection, user: dict[str, Any], session_id: int) -> dict[str, Any]:
    can_fin = can_view_cost_and_margin(user)
    row = conn.execute("SELECT * FROM stocktake_sessions WHERE id = ?", (int(session_id),)).fetchone()
    if not row:
        raise ValueError("未找到该盘点单")
    items = [
        dict(r)
        for r in conn.execute(
            "SELECT * FROM stocktake_items WHERE session_id = ? ORDER BY batch_type ASC, expiry_date ASC, id ASC",
            (int(session_id),),
        ).fetchall()
    ]
    data = {**dict(row), "items": items, "financial_masked": False}
    return data if can_fin else mask_stocktake_session(data)


def create_stocktake_session(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    title: str = "",
    note: str = "",
    client_ip: str = "",
) -> dict[str, Any]:
    ts = now_str()
    session_no = f"ST{datetime.now().strftime('%Y%m%d%H%M%S')}{secrets.token_hex(2).upper()}"
    final_title = (title or "").strip() or f"{date.today().isoformat()} 周期全店盘点"
    cur = conn.execute(
        """
        INSERT INTO stocktake_sessions (session_no, title, status, note, created_by, created_by_name, created_at)
        VALUES (?, ?, 'DRAFT', ?, ?, ?, ?)
        """,
        (session_no, final_title, (note or "").strip(), int(user["id"]), user.get("display_name") or user.get("username") or "", ts),
    )
    sid = int(cur.lastrowid)

    count = 0
    fruit_batches = conn.execute(
        "SELECT id, item_name, category, unit, expiry_date, remaining_qty, unit_cost FROM inventory_batches WHERE status = 'ACTIVE' AND remaining_qty > 0 ORDER BY expiry_date ASC"
    ).fetchall()
    for fb in fruit_batches:
        sys_qty = round(float(fb["remaining_qty"] or 0.0), 3)
        conn.execute(
            """
            INSERT INTO stocktake_items (
                session_id, batch_type, batch_id, item_name, category, unit, expiry_date,
                system_qty, actual_qty, variance_qty, unit_cost, variance_amount, note
            ) VALUES (?, 'fruit', ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, '')
            """,
            (sid, fb["id"], fb["item_name"], fb["category"], fb["unit"], fb["expiry_date"], sys_qty, sys_qty, float(fb["unit_cost"] or 0.0)),
        )
        count += 1

    snack_batches = conn.execute(
        """
        SELECT sb.id, sp.name, sp.category, sp.unit, sb.expiry_date, sb.remaining_qty, sb.cost_price
        FROM snack_batches sb
        JOIN snack_products sp ON sp.id = sb.product_id
        WHERE sb.status = 'ACTIVE' AND sb.remaining_qty > 0
        ORDER BY sb.expiry_date ASC
        """
    ).fetchall()
    for sb in snack_batches:
        sys_qty = round(float(sb["remaining_qty"] or 0.0), 3)
        conn.execute(
            """
            INSERT INTO stocktake_items (
                session_id, batch_type, batch_id, item_name, category, unit, expiry_date,
                system_qty, actual_qty, variance_qty, unit_cost, variance_amount, note
            ) VALUES (?, 'snack', ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, '')
            """,
            (sid, sb["id"], sb["name"], sb["category"] or "零食", sb["unit"] or "件", sb["expiry_date"], sys_qty, sys_qty, float(sb["cost_price"] or 0.0)),
        )
        count += 1

    conn.execute("UPDATE stocktake_sessions SET total_items = ? WHERE id = ?", (count, sid))
    write_business_audit(
        conn,
        actor_user=user,
        module="stocktake",
        action="create_stocktake",
        target=session_no,
        summary=f"发起库存盘点：{final_title}（共 {count} 个在库批次）",
        client_ip=client_ip,
    )
    return get_stocktake_session(conn, user, sid)


def update_stocktake_items(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    session_id: int,
    items: list[dict[str, Any]],
    client_ip: str = "",
) -> dict[str, Any]:
    sess = conn.execute("SELECT * FROM stocktake_sessions WHERE id = ?", (int(session_id),)).fetchone()
    if not sess:
        raise ValueError("未找到该盘点单")
    if sess["status"] != "DRAFT":
        raise ValueError("已确认校准的盘点单不可再修改")

    for upd in items:
        item_id = upd.get("id")
        if item_id is None:
            continue
        row = conn.execute(
            "SELECT id, system_qty, unit_cost FROM stocktake_items WHERE id = ? AND session_id = ?",
            (int(item_id), int(session_id)),
        ).fetchone()
        if not row:
            continue
        actual_raw = upd.get("actual_qty")
        if actual_raw is None or str(actual_raw).strip() == "":
            actual_qty = float(row["system_qty"])
        else:
            actual_qty = max(0.0, round(float(actual_raw), 3))
        var_qty = round(actual_qty - float(row["system_qty"]), 3)
        var_amt = round(var_qty * float(row["unit_cost"]), 2)
        conn.execute(
            "UPDATE stocktake_items SET actual_qty = ?, variance_qty = ?, variance_amount = ?, note = ? WHERE id = ?",
            (actual_qty, var_qty, var_amt, str(upd.get("note") or "").strip(), int(item_id)),
        )

    totals = conn.execute(
        """
        SELECT COUNT(*) AS total_cnt,
               SUM(CASE WHEN ABS(variance_qty) > 0.0005 THEN 1 ELSE 0 END) AS var_cnt,
               COALESCE(SUM(variance_amount), 0) AS var_amt
        FROM stocktake_items
        WHERE session_id = ?
        """,
        (int(session_id),),
    ).fetchone()
    conn.execute(
        "UPDATE stocktake_sessions SET total_items = ?, variance_items = ?, total_variance_amount = ? WHERE id = ?",
        (int(totals["total_cnt"] or 0), int(totals["var_cnt"] or 0), round(float(totals["var_amt"] or 0.0), 2), int(session_id)),
    )
    write_business_audit(
        conn,
        actor_user=user,
        module="stocktake",
        action="save_stocktake_draft",
        target=sess["session_no"],
        summary=f"保存盘点草稿：差异项 {int(totals['var_cnt'] or 0)} 条",
        client_ip=client_ip,
    )
    return get_stocktake_session(conn, user, session_id)


def confirm_stocktake_session(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    session_id: int,
    client_ip: str = "",
) -> dict[str, Any]:
    sess = conn.execute("SELECT * FROM stocktake_sessions WHERE id = ?", (int(session_id),)).fetchone()
    if not sess:
        raise ValueError("未找到该盘点单")
    if sess["status"] != "DRAFT":
        raise ValueError("该盘点单已完成校准")

    rows = conn.execute("SELECT * FROM stocktake_items WHERE session_id = ?", (int(session_id),)).fetchall()
    calibrated = 0
    for it in rows:
        actual_qty = float(it["actual_qty"] if it["actual_qty"] is not None else it["system_qty"])
        actual_qty = max(0.0, round(actual_qty, 3))
        new_status = "CLEARED" if actual_qty <= 0.001 else "ACTIVE"
        if it["batch_type"] == "fruit":
            conn.execute(
                "UPDATE inventory_batches SET remaining_qty = ?, status = ? WHERE id = ?",
                (actual_qty, new_status, int(it["batch_id"])),
            )
        else:
            conn.execute(
                "UPDATE snack_batches SET remaining_qty = ?, status = ? WHERE id = ?",
                (actual_qty, new_status, int(it["batch_id"])),
            )
        calibrated += 1

    ts = now_str()
    conn.execute(
        """
        UPDATE stocktake_sessions SET
            status = 'CONFIRMED',
            confirmed_by = ?,
            confirmed_by_name = ?,
            confirmed_at = ?
        WHERE id = ?
        """,
        (int(user["id"]), user.get("display_name") or user.get("username") or "", ts, int(session_id)),
    )
    write_business_audit(
        conn,
        actor_user=user,
        module="stocktake",
        action="confirm_stocktake",
        target=sess["session_no"],
        summary=f"确认盘点并校准库存：共校准 {calibrated} 个批次",
        client_ip=client_ip,
    )
    return get_stocktake_session(conn, user, session_id)


# -------------------- Phase 4: SOP Knowledge Base & Daily Brief --------------------


KNOWLEDGE_CATEGORIES = ("鲜果储存", "果切标准", "礼盒包装", "收银话术", "通用规范")


def list_knowledge_docs(
    conn: sqlite3.Connection,
    category: str = "",
    search: str = "",
) -> dict[str, Any]:
    clauses = ["1=1"]
    params: list[Any] = []
    clean_cat = (category or "").strip()
    if clean_cat and clean_cat != "ALL":
        clauses.append("category = ?")
        params.append(clean_cat)
    clean_q = (search or "").strip()
    if clean_q:
        like = f"%{clean_q}%"
        clauses.append("(title LIKE ? OR content_md LIKE ? OR tags LIKE ?)")
        params.extend([like, like, like])
    rows = conn.execute(
        f"SELECT * FROM oa_knowledge_docs WHERE {' AND '.join(clauses)} ORDER BY id ASC",
        tuple(params),
    ).fetchall()
    cat_rows = conn.execute(
        "SELECT category, COUNT(*) AS cnt FROM oa_knowledge_docs GROUP BY category ORDER BY category ASC"
    ).fetchall()
    return {
        "docs": [dict(r) for r in rows],
        "categories": [{"category": r["category"], "count": int(r["cnt"])} for r in cat_rows],
    }


def create_knowledge_doc(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    payload: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    title = str(payload.get("title") or "").strip()
    content_md = str(payload.get("content_md") or "").strip()
    if not title:
        raise ValueError("请填写 SOP 文档标题")
    if not content_md:
        raise ValueError("请填写 Markdown 正文内容")
    category = str(payload.get("category") or "通用规范").strip() or "通用规范"
    tags = str(payload.get("tags") or "").strip()
    ts = now_str()
    cur = conn.execute(
        """
        INSERT INTO oa_knowledge_docs (category, title, content_md, tags, updated_by, updated_by_name, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (category, title, content_md, tags, int(user["id"]), user.get("display_name") or user.get("username") or "", ts, ts),
    )
    doc = dict(conn.execute("SELECT * FROM oa_knowledge_docs WHERE id = ?", (cur.lastrowid,)).fetchone())
    write_business_audit(
        conn,
        actor_user=user,
        module="oa",
        action="create_knowledge_doc",
        target=title,
        summary=f"新增 SOP 知识文档：{title}（{category}）",
        client_ip=client_ip,
    )
    return doc


def update_knowledge_doc(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    doc_id: int,
    payload: dict[str, Any],
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM oa_knowledge_docs WHERE id = ?", (int(doc_id),)).fetchone()
    if not row:
        raise ValueError("未找到该 SOP 文档")
    title = str(payload.get("title", row["title"]) or "").strip()
    content_md = str(payload.get("content_md", row["content_md"]) or "").strip()
    if not title or not content_md:
        raise ValueError("标题和正文均不能为空")
    category = str(payload.get("category", row["category"]) or "通用规范").strip()
    tags = str(payload.get("tags", row["tags"]) or "").strip()
    conn.execute(
        """
        UPDATE oa_knowledge_docs SET
            category = ?, title = ?, content_md = ?, tags = ?,
            updated_by = ?, updated_by_name = ?, updated_at = ?
        WHERE id = ?
        """,
        (category, title, content_md, tags, int(user["id"]), user.get("display_name") or user.get("username") or "", now_str(), int(doc_id)),
    )
    updated = dict(conn.execute("SELECT * FROM oa_knowledge_docs WHERE id = ?", (int(doc_id),)).fetchone())
    write_business_audit(
        conn,
        actor_user=user,
        module="oa",
        action="update_knowledge_doc",
        target=title,
        summary=f"更新 SOP 知识文档：{title}",
        client_ip=client_ip,
    )
    return updated


def delete_knowledge_doc(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    doc_id: int,
    client_ip: str = "",
) -> dict[str, Any]:
    row = conn.execute("SELECT id, title FROM oa_knowledge_docs WHERE id = ?", (int(doc_id),)).fetchone()
    if not row:
        raise ValueError("未找到该 SOP 文档")
    conn.execute("DELETE FROM oa_knowledge_docs WHERE id = ?", (int(doc_id),))
    write_business_audit(
        conn,
        actor_user=user,
        module="oa",
        action="delete_knowledge_doc",
        target=row["title"],
        summary=f"删除 SOP 知识文档：{row['title']}",
        client_ip=client_ip,
    )
    return {"ok": True, "deleted_id": int(doc_id)}


def generate_daily_brief(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    report_date: str = "",
) -> dict[str, Any]:
    from app.ledger import list_expiring_batches
    from app.oa import get_sop_checklist
    from app.snacks import list_snack_overview

    target_date = (report_date or "").strip() or date.today().isoformat()
    can_fin = can_view_cost_and_margin(user)
    settings = get_settings(conn)
    shop_name = str(settings.get("shop_name") or "TATA果物商店")

    settle_row = conn.execute(
        "SELECT * FROM daily_settlements WHERE settle_date = ?",
        (target_date,),
    ).fetchone()
    has_settle = settle_row is not None
    revenue = round(float(settle_row["true_total_revenue"] or 0.0), 2) if settle_row else 0.0
    goods_cost = round(float(settle_row["goods_cost"] or 0.0), 2) if settle_row else 0.0
    gross_profit = round(float(settle_row["gross_profit"] or 0.0), 2) if settle_row else 0.0
    gross_margin_pct = round(float(settle_row["gross_margin_pct"] or 0.0), 1) if settle_row else 0.0

    shrink_row = conn.execute(
        "SELECT COUNT(*) AS cnt, COALESCE(SUM(loss_amount), 0) AS amt FROM shrinkage_records WHERE loss_date = ?",
        (target_date,),
    ).fetchone()
    shrink_count = int(shrink_row["cnt"] or 0)
    shrink_amount = round(float(shrink_row["amt"] or 0.0), 2)

    fruit_exp = len(list_expiring_batches(conn, within_days=1))
    snack_ov = list_snack_overview(conn)
    snack_red = int(snack_ov["summary"].get("expired_count", 0)) + int(snack_ov["summary"].get("red_count", 0))
    snack_yellow = int(snack_ov["summary"].get("yellow_count", 0))

    gift_pending = int(conn.execute("SELECT COUNT(*) FROM gift_orders WHERE status != 'COMPLETED'").fetchone()[0])
    gift_urgent = count_urgent_gift_orders(conn)
    restock_pending = int(conn.execute("SELECT COUNT(*) FROM oa_restock_requests WHERE status = 'PENDING'").fetchone()[0])

    sop_info = get_sop_checklist(conn, target_date)
    sop_sum = sop_info.get("summary") or {}
    sop_done = int(sop_sum.get("open_done", 0)) + int(sop_sum.get("close_done", 0))
    sop_total = int(sop_sum.get("open_total", 0)) + int(sop_sum.get("close_total", 0))

    # Build WeChat-friendly Emoji text ONLY on backend Python so frontend files stay Emoji-free
    lines = [
        f"🍊 {shop_name} · 每日经营日报",
        f"📅 统计日期：{target_date}",
        "------------------------------",
    ]
    if can_fin:
        if has_settle:
            lines.extend(
                [
                    f"💰 当日总营收：¥{revenue:,.2f}",
                    f"🧾 当日货品成本：¥{goods_cost:,.2f}",
                    f"📈 当日毛利额：¥{gross_profit:,.2f}（毛利率 {gross_margin_pct:.1f}%）",
                ]
            )
        else:
            lines.append("💰 当日总营收：尚未录入打烊对账")
        lines.append(f"🗑️ 当日报损：{shrink_count} 笔（损失 ¥{shrink_amount:,.2f}）")
    else:
        lines.extend(
            [
                "🔒 财务数据：【财务脱敏】",
                f"🗑️ 当日报损：{shrink_count} 笔（金额已脱敏）",
            ]
        )

    lines.extend(
        [
            f"🎁 礼盒预订：待交付 {gift_pending} 单（急单 {gift_urgent} 单）",
            f"🍓 鲜果临期（1天内）：{fruit_exp} 批",
            f"🍿 零食预警：红标/过期 {snack_red} 批 · 黄标 {snack_yellow} 批",
            f"🛒 待采购缺货提报：{restock_pending} 项",
            f"✅ 开闭店 SOP 完成：{sop_done}/{sop_total}",
            "------------------------------",
            "📌 辛苦各位伙伴，明日早班请优先核对临期果切与急单礼盒！",
        ]
    )

    poster_data: dict[str, Any] = {
        "shop_name": shop_name,
        "report_date": target_date,
        "has_settlement": has_settle,
        "revenue": revenue if can_fin else None,
        "goods_cost": goods_cost if can_fin else None,
        "gross_profit": gross_profit if can_fin else None,
        "gross_margin_pct": gross_margin_pct if can_fin else None,
        "shrink_count": shrink_count,
        "shrink_amount": shrink_amount if can_fin else None,
        "gift_pending": gift_pending,
        "gift_urgent": gift_urgent,
        "fruit_expiring": fruit_exp,
        "snack_red": snack_red,
        "snack_yellow": snack_yellow,
        "restock_pending": restock_pending,
        "sop_done": sop_done,
        "sop_total": sop_total,
        "financial_masked": not can_fin,
    }
    return {
        "report_date": target_date,
        "text_report": "\n".join(lines),
        "poster_data": poster_data,
        "financial_masked": not can_fin,
    }


# -------------------- Phase 5: Daily Auto-Backup & System Health --------------------


import shutil
import threading
import time
from pathlib import Path


def run_auto_backup(
    retention_days: int = 30,
    db_path: Path | None = None,
    backup_dir: Path | None = None,
    actor_user: dict[str, Any] | None = None,
    client_ip: str = "",
) -> dict[str, Any]:
    import app.database as dbmod

    target_db = Path(db_path) if db_path is not None else Path(dbmod.DB_PATH)
    target_bk_root = Path(backup_dir) if backup_dir is not None else Path(dbmod.BACKUP_DIR)
    auto_dir = target_bk_root / "auto"
    auto_dir.mkdir(parents=True, exist_ok=True)

    if not target_db.exists():
        dbmod.init_schema(target_db)

    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    dst_file = auto_dir / f"fruit_shop_auto_{stamp}.db"
    # Ensure unique name if called twice in the same second
    suffix = 1
    while dst_file.exists():
        dst_file = auto_dir / f"fruit_shop_auto_{stamp}_{suffix}.db"
        suffix += 1

    src = sqlite3.connect(str(target_db))
    dst = sqlite3.connect(str(dst_file))
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()

    cutoff_ts = time.time() - max(1, int(retention_days)) * 86400.0
    pruned: list[str] = []
    for p in auto_dir.glob("fruit_shop_auto_*.db"):
        try:
            if p != dst_file and p.stat().st_mtime < cutoff_ts:
                p.unlink()
                pruned.append(p.name)
        except OSError:
            continue

    ts = now_str()
    with dbmod.get_db(target_db) as conn:
        dbmod.update_settings(
            conn,
            {
                "last_auto_backup_at": ts,
                "last_auto_backup_file": dst_file.name,
            },
        )
        write_business_audit(
            conn,
            actor_user=actor_user,
            actor_username="system" if not actor_user else "",
            actor_name="自动备份任务" if not actor_user else "",
            module="system",
            action="auto_backup",
            target=dst_file.name,
            summary=f"生成自动备份快照 {dst_file.name}（清理过期 {len(pruned)} 份）",
            client_ip=client_ip,
        )

    size_kb = round(dst_file.stat().st_size / 1024.0, 1) if dst_file.exists() else 0.0
    return {
        "ok": True,
        "file_name": dst_file.name,
        "file_path": str(dst_file),
        "size_kb": size_kb,
        "created_at": ts,
        "pruned_count": len(pruned),
        "pruned_files": pruned,
        "retention_days": int(retention_days),
    }


def get_system_health_detail() -> dict[str, Any]:
    import app.database as dbmod
    import app.oa as oamod
    from app.updater import APP_VERSION

    db_file = Path(dbmod.DB_PATH)
    bk_root = Path(dbmod.BACKUP_DIR)
    auto_dir = bk_root / "auto"
    upload_dir = Path(oamod.UPLOAD_DIR)

    db_size_kb = round(db_file.stat().st_size / 1024.0, 1) if db_file.exists() else 0.0

    manual_backups = list(bk_root.glob("fruit_shop_*.db")) if bk_root.exists() else []
    auto_backups = list(auto_dir.glob("fruit_shop_auto_*.db")) if auto_dir.exists() else []
    auto_backups.sort(key=lambda p: p.stat().st_mtime, reverse=True)

    upload_count = 0
    upload_bytes = 0
    if upload_dir.exists():
        for p in upload_dir.rglob("*"):
            if p.is_file():
                upload_count += 1
                try:
                    upload_bytes += p.stat().st_size
                except OSError:
                    pass

    disk_target = db_file.parent if db_file.parent.exists() else Path.cwd()
    du = shutil.disk_usage(str(disk_target))
    gb = 1024.0 ** 3

    last_auto_at = ""
    last_auto_file = ""
    try:
        with dbmod.get_db(db_file) as conn:
            st = dbmod.get_settings(conn)
            last_auto_at = str(st.get("last_auto_backup_at") or "")
            last_auto_file = str(st.get("last_auto_backup_file") or "")
    except Exception:
        pass

    if not last_auto_file and auto_backups:
        last_auto_file = auto_backups[0].name
        last_auto_at = datetime.fromtimestamp(auto_backups[0].stat().st_mtime).strftime("%Y-%m-%d %H:%M:%S")

    return {
        "app_version": APP_VERSION,
        "server_time": now_str(),
        "db_file": db_file.name,
        "db_size_kb": db_size_kb,
        "db_size_mb": round(db_size_kb / 1024.0, 2),
        "upload_file_count": upload_count,
        "upload_size_mb": round(upload_bytes / (1024.0 ** 2), 2),
        "manual_backup_count": len(manual_backups),
        "auto_backup_count": len(auto_backups),
        "last_auto_backup_at": last_auto_at,
        "last_auto_backup_file": last_auto_file,
        "auto_backup_schedule": "每日 03:00 自动备份（保留 30 天）",
        "disk_total_gb": round(du.total / gb, 2),
        "disk_used_gb": round(du.used / gb, 2),
        "disk_free_gb": round(du.free / gb, 2),
        "disk_used_pct": round((du.used / du.total) * 100.0, 1) if du.total > 0 else 0.0,
    }


class AutoBackupScheduler:
    """Background daemon running daily online SQLite backup between 03:00 and 03:09."""

    def __init__(self) -> None:
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None
        self._last_run_date = ""

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._loop, name="tata-auto-backup", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=2.0)

    def _loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                now = datetime.now()
                today = now.strftime("%Y-%m-%d")
                hm = now.strftime("%H:%M")
                if now.hour == 3 and now.minute < 10 and self._last_run_date != today:
                    run_auto_backup(retention_days=30)
                    self._last_run_date = today

                # v4.1.0 Scheduled Webhook morning/evening pushes
                import app.database as dbmod
                from app.v41_engine import build_evening_push_content, build_morning_push_content, send_webhook_notification

                with dbmod.get_db(dbmod.DB_PATH) as conn:
                    st = dbmod.get_settings(conn)
                    wh_on = bool(st.get("webhook_enabled")) and bool(str(st.get("webhook_url") or "").strip())
                    m_on = bool(st.get("webhook_morning_enabled", True))
                    m_time = str(st.get("webhook_morning_time") or "08:00").strip()
                    m_last = str(st.get("last_webhook_morning_date") or "")
                    e_on = bool(st.get("webhook_evening_enabled", True))
                    e_time = str(st.get("webhook_evening_time") or "22:00").strip()
                    e_last = str(st.get("last_webhook_evening_date") or "")
                    morning_job = None
                    evening_job = None
                    if wh_on and m_on and hm == m_time and m_last != today:
                        morning_job = build_morning_push_content(conn)
                        dbmod.update_settings(conn, {"last_webhook_morning_date": today})
                    if wh_on and e_on and hm == e_time and e_last != today:
                        evening_job = build_evening_push_content(conn)
                        dbmod.update_settings(conn, {"last_webhook_evening_date": today})
                if morning_job:
                    send_webhook_notification("morning_digest", morning_job[0], morning_job[1])
                if evening_job:
                    send_webhook_notification("evening_digest", evening_job[0], evening_job[1])
            except Exception:
                pass
            if self._stop_event.wait(60.0):
                break
