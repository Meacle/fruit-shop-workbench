from __future__ import annotations

import sqlite3
from datetime import date, timedelta
from typing import Any

from app.database import get_settings, now_str


def get_day_member_totals(conn: sqlite3.Connection, target_date: str) -> dict[str, Any]:
    """查询指定营业日期的会员充值总额（负债流入）与会员核销总额（权责发生制营收）。"""
    row = conn.execute(
        """
        SELECT
            COALESCE(SUM(CASE WHEN tx_type = 'RECHARGE' THEN amount ELSE 0 END), 0.0) AS recharge_total,
            COALESCE(SUM(CASE WHEN tx_type = 'CONSUME' THEN amount ELSE 0 END), 0.0) AS consume_total,
            COALESCE(SUM(CASE WHEN tx_type = 'RECHARGE' THEN 1 ELSE 0 END), 0) AS recharge_count,
            COALESCE(SUM(CASE WHEN tx_type = 'CONSUME' THEN 1 ELSE 0 END), 0) AS consume_count
        FROM member_transactions
        WHERE tx_date = ?
        """,
        (target_date,),
    ).fetchone()
    return {
        "date": target_date,
        "recharge_total": round(float(row["recharge_total"]), 2),
        "consume_total": round(float(row["consume_total"]), 2),
        "recharge_count": int(row["recharge_count"]),
        "consume_count": int(row["consume_count"]),
    }


def preview_daily_settlement(
    conn: sqlite3.Connection,
    settle_date: str,
    alipay_in: float | None = None,
    wechat_in: float | None = None,
    cash_in: float | None = None,
) -> dict[str, Any]:
    """每日打烊对账实时剥离计算与防呆红线校验（区分未录入初始态与真实不足拦截态）。"""
    existing = conn.execute(
        "SELECT * FROM daily_settlements WHERE settle_date = ?",
        (settle_date,),
    ).fetchone()

    a_val = round(float(alipay_in if alipay_in is not None else (existing["alipay_in"] if existing else 0.0)), 2)
    w_val = round(float(wechat_in if wechat_in is not None else (existing["wechat_in"] if existing else 0.0)), 2)
    c_val = round(float(cash_in if cash_in is not None else (existing["cash_in"] if existing else 0.0)), 2)

    member_day = get_day_member_totals(conn, settle_date)
    recharge_total = member_day["recharge_total"]
    consume_total = member_day["consume_total"]

    total_cash_in = round(a_val + w_val + c_val, 2)
    has_input = (alipay_in is not None) or (wechat_in is not None) or (cash_in is not None) or (existing is not None)
    awaiting_input = (not existing) and (alipay_in is None and wechat_in is None and cash_in is None)

    shortfall = round(max(0.0, recharge_total - total_cash_in), 2)
    is_valid = total_cash_in + 1e-6 >= recharge_total

    walkin_revenue = round(total_cash_in - recharge_total, 2) if is_valid else 0.0
    true_total_revenue = round(walkin_revenue + consume_total, 2) if is_valid else 0.0

    error_message = ""
    if not is_valid and has_input:
        error_message = (
            f"防呆红线拦截：当日三端总收款 (¥{total_cash_in:.2f}) 小于当日会员充卡总额 "
            f"(¥{recharge_total:.2f})，差额 ¥{shortfall:.2f}。请核查是否漏填收款码入账，或充卡资金误入私人账户。"
        )

    needs_resync = False
    if existing:
        if (
            abs(float(existing["member_recharge_total"]) - recharge_total) > 0.009
            or abs(float(existing["member_consume_total"]) - consume_total) > 0.009
        ):
            needs_resync = True

    return {
        "settle_date": settle_date,
        "exists": existing is not None,
        "awaiting_input": awaiting_input,
        "needs_resync": needs_resync,
        "alipay_in": a_val,
        "wechat_in": w_val,
        "cash_in": c_val,
        "total_cash_in": total_cash_in,
        "member_recharge_total": recharge_total,
        "member_consume_total": consume_total,
        "recharge_count": member_day["recharge_count"],
        "consume_count": member_day["consume_count"],
        "walkin_revenue": walkin_revenue,
        "true_total_revenue": true_total_revenue,
        "is_valid": is_valid,
        "shortfall": shortfall,
        "error_message": error_message,
        "operator": existing["operator"] if existing else "店长",
        "note": existing["note"] if existing else "",
        "updated_at": existing["updated_at"] if existing else None,
    }


def save_daily_settlement(
    conn: sqlite3.Connection,
    settle_date: str,
    alipay_in: float,
    wechat_in: float,
    cash_in: float,
    operator: str = "店长",
    note: str = "",
) -> dict[str, Any]:
    if alipay_in < 0 or wechat_in < 0 or cash_in < 0:
        raise ValueError("收款金额不能为负数")

    preview = preview_daily_settlement(conn, settle_date, alipay_in, wechat_in, cash_in)
    if not preview["is_valid"]:
        raise ValueError(preview["error_message"])

    ts = now_str()
    conn.execute(
        """
        INSERT INTO daily_settlements (
            settle_date, alipay_in, wechat_in, cash_in, total_cash_in,
            member_recharge_total, member_consume_total, walkin_revenue, true_total_revenue,
            operator, note, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(settle_date) DO UPDATE SET
            alipay_in = excluded.alipay_in,
            wechat_in = excluded.wechat_in,
            cash_in = excluded.cash_in,
            total_cash_in = excluded.total_cash_in,
            member_recharge_total = excluded.member_recharge_total,
            member_consume_total = excluded.member_consume_total,
            walkin_revenue = excluded.walkin_revenue,
            true_total_revenue = excluded.true_total_revenue,
            operator = excluded.operator,
            note = excluded.note,
            updated_at = excluded.updated_at
        """,
        (
            settle_date,
            preview["alipay_in"],
            preview["wechat_in"],
            preview["cash_in"],
            preview["total_cash_in"],
            preview["member_recharge_total"],
            preview["member_consume_total"],
            preview["walkin_revenue"],
            preview["true_total_revenue"],
            operator.strip() or "店长",
            note.strip(),
            ts,
        ),
    )
    return preview_daily_settlement(conn, settle_date)


def sync_settlement_after_member_tx(conn: sqlite3.Connection, tx_date: str) -> str | None:
    """当已打烊日期发生补录充卡/核销时，自动重算该日剥离账单；若总收款不足以覆盖充卡则返回告警提示。"""
    existing = conn.execute(
        "SELECT * FROM daily_settlements WHERE settle_date = ?",
        (tx_date,),
    ).fetchone()
    if not existing:
        return None
    preview = preview_daily_settlement(
        conn, tx_date, existing["alipay_in"], existing["wechat_in"], existing["cash_in"]
    )
    if not preview["is_valid"]:
        return (
            f"注意：{tx_date} 已有打烊对账单，本次补录充卡后当日总收款小于充卡总额，"
            "请前往【每日打烊对账】修正当日三端收款金额。"
        )
    save_daily_settlement(
        conn,
        settle_date=tx_date,
        alipay_in=existing["alipay_in"],
        wechat_in=existing["wechat_in"],
        cash_in=existing["cash_in"],
        operator=existing["operator"],
        note=existing["note"],
    )
    return None


def _compute_period_revenue(conn: sqlite3.Connection, start_date: str, end_date: str) -> dict[str, float]:
    settlements = {
        r["settle_date"]: r
        for r in conn.execute(
            "SELECT * FROM daily_settlements WHERE settle_date BETWEEN ? AND ?",
            (start_date, end_date),
        ).fetchall()
    }
    tx_by_day = {
        r["tx_date"]: r
        for r in conn.execute(
            """
            SELECT
                tx_date,
                COALESCE(SUM(CASE WHEN tx_type = 'RECHARGE' THEN amount ELSE 0 END), 0.0) AS recharge,
                COALESCE(SUM(CASE WHEN tx_type = 'CONSUME' THEN amount ELSE 0 END), 0.0) AS consume
            FROM member_transactions
            WHERE tx_date BETWEEN ? AND ?
            GROUP BY tx_date
            """,
            (start_date, end_date),
        ).fetchall()
    }

    all_days = sorted(set(settlements.keys()) | set(tx_by_day.keys()))
    total_cash_in = 0.0
    walkin_revenue = 0.0
    member_consume = 0.0
    member_recharge = 0.0

    for d in all_days:
        tx = tx_by_day.get(d)
        day_rec = float(tx["recharge"]) if tx else 0.0
        day_con = float(tx["consume"]) if tx else 0.0
        st = settlements.get(d)
        if st:
            day_cash = float(st["total_cash_in"])
            day_walkin = max(0.0, round(day_cash - day_rec, 2))
        else:
            day_cash = day_rec
            day_walkin = 0.0

        total_cash_in += day_cash
        walkin_revenue += day_walkin
        member_consume += day_con
        member_recharge += day_rec

    true_revenue = round(walkin_revenue + member_consume, 2)
    return {
        "true_revenue": true_revenue,
        "walkin_revenue": round(walkin_revenue, 2),
        "member_consume": round(member_consume, 2),
        "member_recharge": round(member_recharge, 2),
        "total_cash_in": round(total_cash_in, 2),
        "settled_days": len(settlements),
    }


def calculate_dynamic_pricing(
    mode: str = "bulk_fruit",
    unit_cost: float = 0.0,
    loss_rate_pct: float = 8.0,
    packaging_cost: float = 0.0,
    target_margin_pct: float = 45.0,
) -> dict[str, Any]:
    """
    动态毛利定价计算器（10% ~ 85% 自由调节）：
    - bulk_fruit（散装鲜果定价）：按批发进价(元/斤)与自然损耗率折算保本底价，再按目标毛利率计算每斤建议价。
    - snack_gift（零食/礼盒定价）：不关联水果批发行情，直接按单品进价 + 包材成本与目标毛利率计算每份建议价。
    """
    if unit_cost < 0:
        raise ValueError("进货单价不能为负数")
    if packaging_cost < 0:
        raise ValueError("包材成本不能为负数")
    if not (10.0 <= target_margin_pct <= 85.0):
        raise ValueError("目标毛利率须在 10% - 85% 之间")

    if mode == "bulk_fruit":
        if not (0.0 <= loss_rate_pct < 95.0):
            raise ValueError("预估损耗率须在 0% - 95% 之间")
        loss_ratio = loss_rate_pct / 100.0
        effective_cost = unit_cost / (1.0 - loss_ratio)
        breakeven_price = round(effective_cost, 2)
        unit_label = "元/斤"
    else:
        loss_rate_pct = 0.0
        effective_cost = unit_cost + packaging_cost
        breakeven_price = round(effective_cost, 2)
        unit_label = "元/份"

    margin_ratio = target_margin_pct / 100.0
    suggested_price = round(effective_cost / (1.0 - margin_ratio), 2)
    gross_profit = round(suggested_price - effective_cost, 2)

    # 梯度参考标尺，方便店长横向比价
    ladder_pcts = [30, 40, 50, 60, 70]
    ladder = [
        {
            "margin_pct": pct,
            "price": round(effective_cost / (1.0 - pct / 100.0), 2),
            "profit": round(effective_cost / (1.0 - pct / 100.0) - effective_cost, 2),
        }
        for pct in ladder_pcts
    ]

    return {
        "mode": mode,
        "unit_label": unit_label,
        "unit_cost": round(unit_cost, 2),
        "loss_rate_pct": round(loss_rate_pct, 2),
        "packaging_cost": round(packaging_cost if mode != "bulk_fruit" else 0.0, 2),
        "target_margin_pct": round(target_margin_pct, 1),
        "effective_cost": round(effective_cost, 2),
        "breakeven_price": breakeven_price,
        "suggested_price": suggested_price,
        "gross_profit": gross_profit,
        "ladder": ladder,
    }


def _latest_market_price_map(conn: sqlite3.Connection) -> dict[str, dict[str, Any]]:
    """获取本地 market_prices 库中每种果品最新日期的最高价 (元/KG)。"""
    rows = conn.execute(
        """
        SELECT m.name, m.max_price, m.avg_price, m.price_date, m.source
        FROM market_prices m
        INNER JOIN (
            SELECT name, MAX(price_date) AS max_d
            FROM market_prices
            GROUP BY name
        ) latest ON m.name = latest.name AND m.price_date = latest.max_d
        """
    ).fetchall()
    return {
        r["name"]: {
            "max_price": round(float(r["max_price"]), 2),
            "avg_price": round(float(r["avg_price"]), 2),
            "price_date": r["price_date"],
            "source": r["source"],
        }
        for r in rows
    }


def calculate_fruit_cut_bom(
    conn: sqlite3.Connection,
    items: list[dict[str, Any]],
    packaging_cost: float = 1.80,
    target_margin_pct: float = 50.0,
) -> dict[str, Any]:
    """
    多果品果切拼盘 BOM 成本精准核算：
    - 克重 (g) 为盒内成品可食净重
    - 原料损耗率 L (如西瓜去皮 35%、蓝莓挑拣 5%) -> 需消耗毛果克重 = grams / (1 - L)
    - 凌家塘行情联动：每克进价 = 凌家塘当日最高价 (元/KG) / 1000
    """
    if packaging_cost < 0:
        raise ValueError("包材成本不能为负数")
    if not (10.0 <= target_margin_pct <= 85.0):
        raise ValueError("目标毛利率须在 10% - 85% 之间")

    market_map = _latest_market_price_map(conn)
    computed_items: list[dict[str, Any]] = []
    total_net_grams = 0.0
    total_raw_grams = 0.0
    total_fruit_cost = 0.0

    for raw in items:
        fruit_name = str(raw.get("fruit_name") or "").strip()
        if not fruit_name:
            continue
        grams = float(raw.get("grams") or 0.0)
        if grams <= 0:
            raise ValueError(f"原料【{fruit_name}】克重必须大于 0g")
        loss_pct = float(raw.get("process_loss_pct") or 0.0)
        if not (0.0 <= loss_pct < 95.0):
            raise ValueError(f"原料【{fruit_name}】加工损耗率须在 0% - 95% 之间")

        use_market = bool(raw.get("use_market_price", True))
        market_key = str(raw.get("market_fruit_name") or "").strip()
        manual_kg = float(raw.get("price_per_kg") or 0.0)
        if manual_kg < 0:
            raise ValueError(f"原料【{fruit_name}】进价不能为负数")

        matched_market = market_map.get(market_key or fruit_name) if use_market else None
        if matched_market:
            eff_price_kg = matched_market["max_price"]
            market_date = matched_market["price_date"]
            price_source = "market"
        else:
            eff_price_kg = round(manual_kg, 2)
            market_date = None
            price_source = "manual"

        price_per_gram = eff_price_kg / 1000.0
        raw_grams = grams / (1.0 - loss_pct / 100.0)
        item_cost = raw_grams * price_per_gram

        total_net_grams += grams
        total_raw_grams += raw_grams
        total_fruit_cost += item_cost

        computed_items.append(
            {
                "fruit_name": fruit_name,
                "market_fruit_name": market_key if use_market else "",
                "grams": round(grams, 1),
                "raw_grams": round(raw_grams, 1),
                "process_loss_pct": round(loss_pct, 1),
                "use_market_price": use_market,
                "price_per_kg": round(eff_price_kg, 2),
                "price_per_gram": round(price_per_gram, 4),
                "item_cost": round(item_cost, 2),
                "price_source": price_source,
                "market_date": market_date,
            }
        )

    total_fruit_cost = round(total_fruit_cost, 2)
    pkg = round(float(packaging_cost), 2)
    total_cost = round(total_fruit_cost + pkg, 2)
    margin_ratio = target_margin_pct / 100.0
    suggested_price = round(total_cost / (1.0 - margin_ratio), 2) if total_cost > 0 else 0.0
    gross_profit = round(suggested_price - total_cost, 2)
    cost_per_500g = round((total_cost / total_net_grams) * 500.0, 2) if total_net_grams > 0 else 0.0

    # 为每项补充成本占比
    for ci in computed_items:
        ci["cost_share_pct"] = round((ci["item_cost"] / total_cost) * 100.0, 1) if total_cost > 0 else 0.0

    return {
        "items": computed_items,
        "total_net_grams": round(total_net_grams, 1),
        "total_raw_grams": round(total_raw_grams, 1),
        "total_fruit_cost": total_fruit_cost,
        "packaging_cost": pkg,
        "total_cost": total_cost,
        "breakeven_price": total_cost,
        "target_margin_pct": round(target_margin_pct, 1),
        "suggested_price": suggested_price,
        "gross_profit": gross_profit,
        "cost_per_500g": cost_per_500g,
    }


def list_fruit_cut_recipes(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    recipes = conn.execute("SELECT * FROM fruit_cut_recipes ORDER BY updated_at DESC, id DESC").fetchall()
    result: list[dict[str, Any]] = []
    for r in recipes:
        raw_items = [
            dict(row)
            for row in conn.execute(
                "SELECT * FROM fruit_cut_recipe_items WHERE recipe_id = ? ORDER BY id ASC",
                (r["id"],),
            ).fetchall()
        ]
        calc = calculate_fruit_cut_bom(
            conn,
            items=raw_items,
            packaging_cost=float(r["packaging_cost"]),
            target_margin_pct=float(r["target_margin_pct"]),
        )
        result.append(
            {
                "id": r["id"],
                "name": r["name"],
                "box_spec": r["box_spec"],
                "packaging_cost": round(float(r["packaging_cost"]), 2),
                "target_margin_pct": round(float(r["target_margin_pct"]), 1),
                "note": r["note"],
                "updated_at": r["updated_at"],
                "costing": calc,
            }
        )
    return result


def list_expiring_batches(conn: sqlite3.Connection, within_days: int = 1) -> list[dict[str, Any]]:
    today = date.today()
    cutoff = (today + timedelta(days=within_days)).isoformat()
    rows = conn.execute(
        """
        SELECT * FROM inventory_batches
        WHERE status = 'ACTIVE' AND remaining_qty > 0.001 AND category != '包材' AND expiry_date <= ?
        ORDER BY expiry_date ASC, remaining_qty DESC
        """,
        (cutoff,),
    ).fetchall()
    result = []
    for r in rows:
        exp = date.fromisoformat(r["expiry_date"])
        days_left = (exp - today).days
        if days_left < 0:
            advice = "已超期 - 立即下架盘点并录入报损，严禁售卖"
            severity = "critical"
        elif days_left == 0:
            advice = "今日到期 - 优先现切果盘引流或晚市折扣出清"
            severity = "urgent"
        else:
            advice = f"剩 {days_left} 天到期 - 优先排入今日果切拼盘原料"
            severity = "warning"
        item = dict(r)
        item["days_left"] = days_left
        item["estimated_value"] = round(float(r["remaining_qty"]) * float(r["unit_cost"]), 2)
        item["advice"] = advice
        item["severity"] = severity
        result.append(item)
    return result


def get_dashboard_summary(conn: sqlite3.Connection) -> dict[str, Any]:
    settings = get_settings(conn)
    reserve_ratio = float(settings.get("reserve_ratio", 0.65))
    warn_ratio = float(settings.get("shrinkage_warn_ratio", 0.10))

    today = date.today()
    today_str = today.isoformat()
    month_start = today.replace(day=1).isoformat()
    month_end = today_str
    week_start = (today - timedelta(days=6)).isoformat()

    mem_row = conn.execute(
        """
        SELECT
            COUNT(*) AS member_count,
            COALESCE(SUM(CASE WHEN balance > 0.01 THEN 1 ELSE 0 END), 0) AS active_count,
            COALESCE(SUM(balance), 0.0) AS total_liability,
            COALESCE(SUM(total_recharged), 0.0) AS lifetime_recharged,
            COALESCE(SUM(total_consumed), 0.0) AS lifetime_consumed
        FROM members
        """
    ).fetchone()

    total_liability = round(float(mem_row["total_liability"]), 2)
    reserve_redline = round(total_liability * reserve_ratio, 2)

    month_rev = _compute_period_revenue(conn, month_start, month_end)

    week_shrink = float(
        conn.execute(
            "SELECT COALESCE(SUM(loss_amount), 0.0) FROM shrinkage_records WHERE loss_date BETWEEN ? AND ?",
            (week_start, today_str),
        ).fetchone()[0]
    )
    week_purchase = float(
        conn.execute(
            "SELECT COALESCE(SUM(total_cost), 0.0) FROM inventory_batches WHERE purchase_date BETWEEN ? AND ?",
            (week_start, today_str),
        ).fetchone()[0]
    )
    week_shrink_rate = round((week_shrink / week_purchase) * 100.0, 2) if week_purchase > 0 else 0.0

    trend_start = today - timedelta(days=13)
    trend_start_str = trend_start.isoformat()
    settlements_14 = {
        r["settle_date"]: r
        for r in conn.execute(
            "SELECT * FROM daily_settlements WHERE settle_date BETWEEN ? AND ?",
            (trend_start_str, today_str),
        ).fetchall()
    }
    tx_14 = {
        r["tx_date"]: r
        for r in conn.execute(
            """
            SELECT
                tx_date,
                COALESCE(SUM(CASE WHEN tx_type = 'RECHARGE' THEN amount ELSE 0 END), 0.0) AS recharge,
                COALESCE(SUM(CASE WHEN tx_type = 'CONSUME' THEN amount ELSE 0 END), 0.0) AS consume
            FROM member_transactions
            WHERE tx_date BETWEEN ? AND ?
            GROUP BY tx_date
            """,
            (trend_start_str, today_str),
        ).fetchall()
    }
    shrink_14 = {
        r["loss_date"]: float(r["loss_total"])
        for r in conn.execute(
            """
            SELECT loss_date, COALESCE(SUM(loss_amount), 0.0) AS loss_total
            FROM shrinkage_records
            WHERE loss_date BETWEEN ? AND ?
            GROUP BY loss_date
            """,
            (trend_start_str, today_str),
        ).fetchall()
    }

    labels = []
    full_dates = []
    true_rev_series = []
    cash_in_series = []
    recharge_series = []
    shrinkage_series = []

    for i in range(14):
        d = trend_start + timedelta(days=i)
        d_str = d.isoformat()
        full_dates.append(d_str)
        labels.append(d.strftime("%m-%d"))
        tx = tx_14.get(d_str)
        rec = float(tx["recharge"]) if tx else 0.0
        con = float(tx["consume"]) if tx else 0.0
        st = settlements_14.get(d_str)
        if st:
            cash_val = float(st["total_cash_in"])
            walkin_val = max(0.0, cash_val - rec)
            true_val = walkin_val + con
        else:
            cash_val = rec
            true_val = con
        true_rev_series.append(round(true_val, 2))
        cash_in_series.append(round(cash_val, 2))
        recharge_series.append(round(rec, 2))
        shrinkage_series.append(round(shrink_14.get(d_str, 0.0), 2))

    today_settlement = preview_daily_settlement(conn, today_str)
    expiring = list_expiring_batches(conn, within_days=1)
    recipe_count = conn.execute("SELECT COUNT(*) FROM fruit_cut_recipes").fetchone()[0]
    market_latest_row = conn.execute(
        "SELECT MAX(price_date) AS latest_date, COUNT(*) AS cnt FROM market_prices"
    ).fetchone()

    return {
        "shop_name": settings.get("shop_name", "TATA果物商店"),
        "is_demo_data": bool(settings.get("is_demo_data", False)),
        "as_of_date": today_str,
        "current_month": today.strftime("%Y-%m"),
        "market_meta": {
            "latest_date": market_latest_row["latest_date"] if market_latest_row else None,
            "total_records": int(market_latest_row["cnt"]) if market_latest_row else 0,
        },
        "recipe_count": int(recipe_count),
        "kpis": {
            "prepaid_liability": total_liability,
            "member_count": int(mem_row["member_count"]),
            "active_card_count": int(mem_row["active_count"]),
            "reserve_redline": reserve_redline,
            "reserve_ratio_pct": round(reserve_ratio * 100, 0),
            "month_true_revenue": month_rev["true_revenue"],
            "month_walkin_revenue": month_rev["walkin_revenue"],
            "month_member_consume": month_rev["member_consume"],
            "month_member_recharge": month_rev["member_recharge"],
            "month_cash_in": month_rev["total_cash_in"],
            "week_shrinkage_cost": round(week_shrink, 2),
            "week_purchase_cost": round(week_purchase, 2),
            "week_shrinkage_rate_pct": week_shrink_rate,
            "shrinkage_warn_threshold_pct": round(warn_ratio * 100, 1),
            "is_shrinkage_alert": week_shrink_rate > round(warn_ratio * 100, 2),
        },
        "trends_14d": {
            "labels": labels,
            "dates": full_dates,
            "true_revenue": true_rev_series,
            "cash_inflow": cash_in_series,
            "member_recharge": recharge_series,
            "shrinkage_amount": shrinkage_series,
        },
        "expiring_today": expiring,
        "today_settlement": today_settlement,
    }


def get_monthly_pnl(conn: sqlite3.Connection, month: str) -> dict[str, Any]:
    """门店月度经营损益表 (P&L) - 仅聚焦营收、成本、损耗、固定开支与净利润。"""
    settings = get_settings(conn)
    default_rent = float(settings.get("default_rent", 833.0))
    default_elec_rate = float(settings.get("elec_unit_price", 0.70))
    reserve_ratio = float(settings.get("reserve_ratio", 0.65))

    year, mon = [int(x) for x in month.split("-")]
    start_date = date(year, mon, 1).isoformat()
    if mon == 12:
        end_date = (date(year + 1, 1, 1) - timedelta(days=1)).isoformat()
    else:
        end_date = (date(year, mon + 1, 1) - timedelta(days=1)).isoformat()

    exp_row = conn.execute("SELECT * FROM monthly_expenses WHERE month = ?", (month,)).fetchone()
    if exp_row:
        expenses = dict(exp_row)
    else:
        expenses = {
            "month": month,
            "rent": default_rent,
            "elec_kwh": 0.0,
            "elec_rate": default_elec_rate,
            "elec_cost": 0.0,
            "water_cost": 0.0,
            "full_time_salary": 4500.0,
            "part_time_labor": 1200.0,
            "misc_cost": 300.0,
            "note": "",
            "updated_at": None,
        }

    fixed_total = round(
        float(expenses["rent"])
        + float(expenses["elec_cost"])
        + float(expenses["water_cost"])
        + float(expenses["full_time_salary"])
        + float(expenses["part_time_labor"])
        + float(expenses["misc_cost"]),
        2,
    )

    rev = _compute_period_revenue(conn, start_date, end_date)

    cost_rows = conn.execute(
        """
        SELECT category, COALESCE(SUM(total_cost), 0.0) AS cat_cost
        FROM inventory_batches
        WHERE purchase_date BETWEEN ? AND ?
        GROUP BY category
        """,
        (start_date, end_date),
    ).fetchall()
    cost_by_cat = {r["category"]: round(float(r["cat_cost"]), 2) for r in cost_rows}
    purchase_total = round(sum(cost_by_cat.values()), 2)

    shrinkage_total = round(
        float(
            conn.execute(
                "SELECT COALESCE(SUM(loss_amount), 0.0) FROM shrinkage_records WHERE loss_date BETWEEN ? AND ?",
                (start_date, end_date),
            ).fetchone()[0]
        ),
        2,
    )

    net_profit = round(rev["true_revenue"] - purchase_total - shrinkage_total - fixed_total, 2)
    gross_margin_pct = (
        round(((rev["true_revenue"] - purchase_total - shrinkage_total) / rev["true_revenue"]) * 100.0, 2)
        if rev["true_revenue"] > 0
        else 0.0
    )
    net_margin_pct = round((net_profit / rev["true_revenue"]) * 100.0, 2) if rev["true_revenue"] > 0 else 0.0

    total_liability = round(
        float(conn.execute("SELECT COALESCE(SUM(balance), 0.0) FROM members").fetchone()[0]),
        2,
    )
    reserve_redline = round(total_liability * reserve_ratio, 2)

    return {
        "month": month,
        "period": {"start": start_date, "end": end_date},
        "revenue": rev,
        "purchase_cost": {
            "total": purchase_total,
            "by_category": {
                "水果": cost_by_cat.get("水果", 0.0),
                "果切": cost_by_cat.get("果切", 0.0),
                "零食": cost_by_cat.get("零食", 0.0),
                "包材": cost_by_cat.get("包材", 0.0),
            },
        },
        "shrinkage_loss": shrinkage_total,
        "expenses": expenses,
        "fixed_expenses_total": fixed_total,
        "net_profit": net_profit,
        "gross_margin_pct": gross_margin_pct,
        "net_margin_pct": net_margin_pct,
        "prepaid_liability": total_liability,
        "reserve_redline": reserve_redline,
    }
