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
    miniprogram_in: float | None = None,
    goods_cost: float | None = None,
) -> dict[str, Any]:
    """每日打烊收支与日成本毛利核算（已移除会员剥离拦截，支持小程序订单/销量报表与进货台账参考）。"""
    import json as _json

    existing = conn.execute(
        "SELECT * FROM daily_settlements WHERE settle_date = ?",
        (settle_date,),
    ).fetchone()
    ex_dict = dict(existing) if existing else {}

    a_val = round(float(alipay_in if alipay_in is not None else ex_dict.get("alipay_in", 0.0)), 2)
    w_val = round(float(wechat_in if wechat_in is not None else ex_dict.get("wechat_in", 0.0)), 2)
    c_val = round(float(cash_in if cash_in is not None else ex_dict.get("cash_in", 0.0)), 2)
    mp_val = round(float(miniprogram_in if miniprogram_in is not None else ex_dict.get("miniprogram_in", 0.0)), 2)

    day_pl_row = conn.execute(
        "SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0.0) AS total_amt FROM purchase_ledger WHERE purchase_date = ?",
        (settle_date,),
    ).fetchone()
    day_purchase_ledger_total = round(float(day_pl_row["total_amt"] or 0.0), 2)
    day_purchase_ledger_count = int(day_pl_row["cnt"] or 0)

    total_cash_in = round(a_val + w_val + c_val + mp_val, 2)
    true_total_revenue = total_cash_in

    if goods_cost is not None:
        g_cost = round(float(goods_cost), 2)
    elif existing:
        g_cost = round(float(ex_dict.get("goods_cost", 0.0) or 0.0), 2)
    else:
        g_cost = day_purchase_ledger_total

    gross_profit = round(true_total_revenue - g_cost, 2)
    gross_margin_pct = round((gross_profit / true_total_revenue) * 100.0, 2) if true_total_revenue > 0 else 0.0
    awaiting_input = (not existing) and all(v is None for v in (alipay_in, wechat_in, cash_in, miniprogram_in))

    sales_report = None
    if ex_dict.get("sales_report_json"):
        try:
            sales_report = _json.loads(ex_dict["sales_report_json"])
        except Exception:
            sales_report = None
    order_report = None
    if ex_dict.get("order_report_json"):
        try:
            order_report = _json.loads(ex_dict["order_report_json"])
        except Exception:
            order_report = None

    return {
        "settle_date": settle_date,
        "exists": existing is not None,
        "awaiting_input": awaiting_input,
        "needs_resync": False,
        "alipay_in": a_val,
        "wechat_in": w_val,
        "cash_in": c_val,
        "miniprogram_in": mp_val,
        "total_cash_in": total_cash_in,
        "member_recharge_total": 0.0,
        "member_consume_total": 0.0,
        "walkin_revenue": true_total_revenue,
        "true_total_revenue": true_total_revenue,
        "day_purchase_ledger_total": day_purchase_ledger_total,
        "day_purchase_ledger_count": day_purchase_ledger_count,
        "goods_cost": g_cost,
        "gross_profit": gross_profit,
        "gross_margin_pct": gross_margin_pct,
        "cost_source": ex_dict.get("cost_source", "manual") or "manual",
        "sales_report": sales_report,
        "order_report": order_report,
        "is_valid": True,
        "shortfall": 0.0,
        "error_message": "",
        "operator": ex_dict.get("operator", "店长") or "店长",
        "note": ex_dict.get("note", "") or "",
        "updated_at": ex_dict.get("updated_at"),
    }


def save_daily_settlement(
    conn: sqlite3.Connection,
    settle_date: str,
    alipay_in: float,
    wechat_in: float,
    cash_in: float,
    miniprogram_in: float = 0.0,
    goods_cost: float = 0.0,
    cost_source: str = "manual",
    sales_report_json: str = "",
    order_report_json: str = "",
    operator: str = "店长",
    note: str = "",
) -> dict[str, Any]:
    if alipay_in < 0 or wechat_in < 0 or cash_in < 0 or miniprogram_in < 0 or goods_cost < 0:
        raise ValueError("收款金额与货品成本不能为负数")

    a_val = round(float(alipay_in), 2)
    w_val = round(float(wechat_in), 2)
    c_val = round(float(cash_in), 2)
    mp_val = round(float(miniprogram_in), 2)
    g_cost = round(float(goods_cost), 2)
    total_cash_in = round(a_val + w_val + c_val + mp_val, 2)
    gross_profit = round(total_cash_in - g_cost, 2)
    gross_margin_pct = round((gross_profit / total_cash_in) * 100.0, 2) if total_cash_in > 0 else 0.0
    ts = now_str()

    conn.execute(
        """
        INSERT INTO daily_settlements (
            settle_date, alipay_in, wechat_in, cash_in, miniprogram_in, total_cash_in,
            member_recharge_total, member_consume_total, walkin_revenue, true_total_revenue,
            goods_cost, gross_profit, gross_margin_pct, cost_source,
            sales_report_json, order_report_json, operator, note, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0.0, 0.0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(settle_date) DO UPDATE SET
            alipay_in = excluded.alipay_in,
            wechat_in = excluded.wechat_in,
            cash_in = excluded.cash_in,
            miniprogram_in = excluded.miniprogram_in,
            total_cash_in = excluded.total_cash_in,
            walkin_revenue = excluded.walkin_revenue,
            true_total_revenue = excluded.true_total_revenue,
            goods_cost = excluded.goods_cost,
            gross_profit = excluded.gross_profit,
            gross_margin_pct = excluded.gross_margin_pct,
            cost_source = excluded.cost_source,
            sales_report_json = CASE WHEN excluded.sales_report_json != '' THEN excluded.sales_report_json ELSE daily_settlements.sales_report_json END,
            order_report_json = CASE WHEN excluded.order_report_json != '' THEN excluded.order_report_json ELSE daily_settlements.order_report_json END,
            operator = excluded.operator,
            note = excluded.note,
            updated_at = excluded.updated_at
        """,
        (
            settle_date,
            a_val,
            w_val,
            c_val,
            mp_val,
            total_cash_in,
            total_cash_in,
            total_cash_in,
            g_cost,
            gross_profit,
            gross_margin_pct,
            (cost_source or "manual").strip(),
            sales_report_json or "",
            order_report_json or "",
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
    rows = conn.execute(
        "SELECT * FROM daily_settlements WHERE settle_date BETWEEN ? AND ?",
        (start_date, end_date),
    ).fetchall()
    total_cash_in = round(sum(float(r["total_cash_in"] or 0.0) for r in rows), 2)
    true_revenue = round(sum(float(r["true_total_revenue"] or r["total_cash_in"] or 0.0) for r in rows), 2)
    goods_cost = round(sum(float((dict(r).get("goods_cost") or 0.0)) for r in rows), 2)
    return {
        "true_revenue": true_revenue,
        "walkin_revenue": true_revenue,
        "member_consume": 0.0,
        "member_recharge": 0.0,
        "total_cash_in": total_cash_in,
        "goods_cost": goods_cost,
        "settled_days": len(rows),
    }


def compute_pricing_metrics(
    effective_cost: float,
    rate_mode: str = "margin",
    target_margin_pct: float = 45.0,
    target_markup_pct: float = 100.0,
    custom_price: float | None = None,
) -> dict[str, Any]:
    """双口径 + 售价反推核心核算（销售毛利率 0-99% 与成本加价率 0%+ 不封顶同屏互算）。"""
    cost = max(0.0, float(effective_cost or 0.0))
    if custom_price is not None:
        price = round(max(0.0, float(custom_price)), 2)
        profit = round(price - cost, 2)
        margin_pct = round((profit / price) * 100.0, 2) if price > 0 else 0.0
        markup_pct = round((profit / cost) * 100.0, 2) if cost > 0 else 0.0
        applied_mode = "custom_price"
    elif rate_mode == "markup":
        mk = float(target_markup_pct)
        if mk < 0:
            raise ValueError("成本加价率不能为负数")
        price = round(cost * (1.0 + mk / 100.0), 2)
        profit = round(price - cost, 2)
        margin_pct = round((profit / price) * 100.0, 2) if price > 0 else 0.0
        markup_pct = round(mk, 2)
        applied_mode = "markup"
    else:
        mg = float(target_margin_pct)
        if not (0.0 <= mg <= 99.0):
            raise ValueError("销售毛利率须在 0% - 99% 之间；如需 100% 以上（如 600%+）请切换至「成本加价率」模式")
        price = round(cost / (1.0 - mg / 100.0), 2) if cost > 0 else 0.0
        profit = round(price - cost, 2)
        margin_pct = round(mg, 2)
        markup_pct = round((profit / cost) * 100.0, 2) if cost > 0 else 0.0
        applied_mode = "margin"

    return {
        "pricing_mode": applied_mode,
        "suggested_price": price,
        "gross_profit": profit,
        "target_margin_pct": margin_pct,
        "markup_pct": markup_pct,
        "is_below_cost": price + 1e-6 < cost,
    }


def calculate_dynamic_pricing(
    mode: str = "bulk_fruit",
    unit_cost: float = 0.0,
    loss_rate_pct: float = 8.0,
    packaging_cost: float = 0.0,
    target_margin_pct: float = 45.0,
    rate_mode: str = "margin",
    target_markup_pct: float = 100.0,
    custom_price: float | None = None,
) -> dict[str, Any]:
    """
    双口径动态定价计算器：
    - 销售毛利率: (售价 - 成本) / 售价，支持 0% ~ 99%
    - 成本加价率: (售价 - 成本) / 成本，不封顶，支持 600%+
    - 自定义售价反推: 输入零售价同时算出实际销售毛利率与成本加价率
    """
    if unit_cost < 0:
        raise ValueError("进货单价不能为负数")
    if packaging_cost < 0:
        raise ValueError("包材成本不能为负数")

    if mode == "bulk_fruit":
        if not (0.0 <= loss_rate_pct < 95.0):
            raise ValueError("预估损耗率须在 0% - 95% 之间")
        loss_ratio = loss_rate_pct / 100.0
        effective_cost = unit_cost / (1.0 - loss_ratio)
        unit_label = "元/斤"
    else:
        loss_rate_pct = 0.0
        effective_cost = unit_cost + packaging_cost
        unit_label = "元/份"

    breakeven_price = round(effective_cost, 2)
    metrics = compute_pricing_metrics(
        effective_cost=effective_cost,
        rate_mode=rate_mode,
        target_margin_pct=target_margin_pct,
        target_markup_pct=target_markup_pct,
        custom_price=custom_price,
    )

    if rate_mode == "markup":
        ladder = [
            {
                "rate_mode": "markup",
                "pct": pct,
                "margin_pct": round((pct / (100.0 + pct)) * 100.0, 1),
                "price": round(effective_cost * (1.0 + pct / 100.0), 2),
                "profit": round(effective_cost * (pct / 100.0), 2),
            }
            for pct in [50, 100, 200, 400, 600]
        ]
    else:
        ladder = [
            {
                "rate_mode": "margin",
                "pct": pct,
                "margin_pct": pct,
                "price": round(effective_cost / (1.0 - pct / 100.0), 2),
                "profit": round(effective_cost / (1.0 - pct / 100.0) - effective_cost, 2),
            }
            for pct in [30, 40, 50, 60, 75]
        ]

    return {
        "mode": mode,
        "rate_mode": rate_mode,
        "pricing_mode": metrics["pricing_mode"],
        "unit_label": unit_label,
        "unit_cost": round(unit_cost, 2),
        "loss_rate_pct": round(loss_rate_pct, 2),
        "packaging_cost": round(packaging_cost if mode != "bulk_fruit" else 0.0, 2),
        "target_margin_pct": metrics["target_margin_pct"],
        "markup_pct": metrics["markup_pct"],
        "effective_cost": round(effective_cost, 2),
        "breakeven_price": breakeven_price,
        "suggested_price": metrics["suggested_price"],
        "gross_profit": metrics["gross_profit"],
        "is_below_cost": metrics["is_below_cost"],
        "ladder": ladder,
    }


def get_latest_purchase_price_map(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    """读取食品进货台账每种食品最近一笔采购价，并尽量折算为 元/KG 供果切引用。"""
    rows = conn.execute(
        """
        SELECT id, purchase_date, supplier, food_name, variety, spec, quantity, unit_price, amount
        FROM purchase_ledger
        ORDER BY purchase_date DESC, id DESC
        """
    ).fetchall()
    seen: set[str] = set()
    items: list[dict[str, Any]] = []
    for r in rows:
        fn = str(r["food_name"] or "").strip()
        vr = str(r["variety"] or "").strip()
        key = f"{fn}|{vr}".lower()
        if not fn or key in seen:
            continue
        seen.add(key)
        spec = str(r["spec"] or "").strip()
        u_price = float(r["unit_price"] or 0.0)
        if u_price <= 0 and float(r["quantity"] or 0.0) > 0:
            u_price = float(r["amount"] or 0.0) / float(r["quantity"])
        if spec == "斤":
            price_per_kg = round(u_price * 2.0, 2)
            note = "按元/斤 ×2 折算"
        elif spec.upper() == "KG":
            price_per_kg = round(u_price, 2)
            note = "原价即为元/KG"
        else:
            price_per_kg = round(u_price, 2)
            note = f"原规格({spec or '件'})，请确认折算"
        label = f"{fn} ({vr})" if vr else fn
        items.append(
            {
                "key": f"{fn} ({vr})" if vr else fn,
                "label": label,
                "food_name": fn,
                "variety": vr,
                "spec": spec,
                "unit_price": round(u_price, 2),
                "price_per_kg": price_per_kg,
                "note": note,
                "purchase_date": r["purchase_date"],
                "supplier": r["supplier"],
            }
        )
    return items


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


WEIGHT_TO_GRAMS: dict[str, float] = {"g": 1.0, "jin": 500.0, "kg": 1000.0}
PRICE_UNIT_TO_GRAMS: dict[str, float] = {"g": 1.0, "jin": 500.0, "kg": 1000.0}
QTY_UNIT_LABELS: dict[str, str] = {"g": "g", "jin": "斤", "kg": "kg", "piece": "个"}
PRICE_UNIT_LABELS: dict[str, str] = {"kg": "元/kg", "jin": "元/斤", "g": "元/g", "piece": "元/个"}


def _fmt_qty_clean(val: float) -> str:
    num = float(val or 0.0)
    if abs(num - round(num)) < 1e-6:
        return str(int(round(num)))
    return f"{num:.3f}".rstrip("0").rstrip(".")


def normalize_bom_item_raw(raw: dict[str, Any]) -> dict[str, Any]:
    """向后兼容地规范化原料行（兼容旧版仅 grams/price_per_kg 的数据与新版多单位数据）。"""
    raw_qty = raw.get("qty")
    raw_grams = raw.get("grams")
    has_new_qty = raw_qty is not None and float(raw_qty or 0.0) > 0.0

    qty_unit = str(raw.get("qty_unit") or "g").strip().lower()
    if qty_unit not in QTY_UNIT_LABELS:
        qty_unit = "g"

    price_unit = str(raw.get("price_unit") or "kg").strip().lower()
    if price_unit not in PRICE_UNIT_LABELS:
        price_unit = "kg"

    if has_new_qty:
        qty = float(raw_qty)
    else:
        qty = float(raw_grams or 0.0)
        if not raw.get("qty_unit"):
            qty_unit = "g"

    if qty_unit == "piece" or price_unit == "piece":
        qty_unit = "piece"
        price_unit = "piece"

    raw_unit_price = raw.get("unit_price")
    raw_price_kg = raw.get("price_per_kg")
    if has_new_qty and raw_unit_price is not None:
        unit_price = float(raw_unit_price)
    elif raw_unit_price is not None and (raw.get("price_unit") is not None or raw_price_kg is None or float(raw_unit_price or 0.0) > 0.0):
        unit_price = float(raw_unit_price)
    else:
        unit_price = float(raw_price_kg or 0.0)
        if qty_unit != "piece" and not raw.get("price_unit"):
            price_unit = "kg"

    return {
        "qty": qty,
        "qty_unit": qty_unit,
        "unit_price": unit_price,
        "price_unit": price_unit,
    }


def format_bom_spec_summary(computed_items: list[dict[str, Any]], total_net_grams: float) -> str:
    piece_items = [it for it in computed_items if it.get("qty_unit") == "piece"]
    weight_items = [it for it in computed_items if it.get("qty_unit") != "piece"]
    if piece_items and weight_items:
        piece_named = " + ".join(f"{it['fruit_name']} {_fmt_qty_clean(it['qty'])}个" for it in piece_items)
        return f"净重 {round(total_net_grams):.0f}g + {piece_named}"
    if piece_items:
        if len(piece_items) == 1:
            return f"{_fmt_qty_clean(piece_items[0]['qty'])}个"
        return " + ".join(f"{it['fruit_name']} {_fmt_qty_clean(it['qty'])}个" for it in piece_items)
    return f"总净重 {round(total_net_grams):.0f}g"


def calculate_fruit_cut_bom(
    conn: sqlite3.Connection,
    items: list[dict[str, Any]],
    packaging_cost: float = 0.0,
    target_margin_pct: float = 50.0,
    rate_mode: str = "margin",
    target_markup_pct: float = 100.0,
    custom_price: float | None = None,
) -> dict[str, Any]:
    """
    鲜果 / 果切单品 BOM 成本精准核算（支持 kg/斤/g/个 多单位、手动/进货台账/凌家塘行情联动，双口径与售价反推）：
    """
    if packaging_cost < 0:
        raise ValueError("包材成本不能为负数")

    market_map = _latest_market_price_map(conn)
    purchase_list = get_latest_purchase_price_map(conn)
    purchase_map = {p["key"]: p for p in purchase_list}
    purchase_by_food = {}
    for p in purchase_list:
        purchase_by_food.setdefault(p["food_name"], p)

    computed_items: list[dict[str, Any]] = []
    total_net_grams = 0.0
    total_raw_grams = 0.0
    total_fruit_cost = 0.0
    total_piece_qty = 0.0
    has_piece_items = False

    for raw in items:
        fruit_name = str(raw.get("fruit_name") or "").strip()
        if not fruit_name:
            continue
        norm = normalize_bom_item_raw(raw)
        qty = norm["qty"]
        qty_unit = norm["qty_unit"]
        unit_price = norm["unit_price"]
        price_unit = norm["price_unit"]

        is_piece = qty_unit == "piece"
        if qty <= 0:
            unit_lbl = QTY_UNIT_LABELS.get(qty_unit, qty_unit)
            raise ValueError(f"原料【{fruit_name}】用量必须大于 0{unit_lbl}")
        loss_pct = float(raw.get("process_loss_pct") or 0.0)
        if not (0.0 <= loss_pct < 95.0):
            raise ValueError(f"原料【{fruit_name}】加工损耗率须在 0% - 95% 之间")
        if unit_price < 0:
            raise ValueError(f"原料【{fruit_name}】进价不能为负数")

        p_source = str(raw.get("price_source") or "").strip()
        if p_source not in ("manual", "purchase", "market"):
            p_source = "market" if bool(raw.get("use_market_price", False)) else "manual"

        market_key = str(raw.get("market_fruit_name") or "").strip()

        if is_piece:
            has_piece_items = True
            price_source_out = "manual"
            market_date = None
            eff_unit_price = unit_price
            eff_price_kg = eff_unit_price
            price_per_gram = 0.0
            net_grams = 0.0
            raw_grams = 0.0
            raw_qty = qty / (1.0 - loss_pct / 100.0)
            item_cost = raw_qty * eff_unit_price
            unit_cost_label = f"¥{eff_unit_price:.2f}/个"
            total_piece_qty += qty
        else:
            matched_market = market_map.get(market_key or fruit_name) if p_source == "market" else None
            matched_purchase = (purchase_map.get(market_key) or purchase_by_food.get(fruit_name)) if p_source == "purchase" else None

            if matched_market:
                eff_price_kg = float(matched_market["max_price"])
                eff_unit_price = eff_price_kg * (PRICE_UNIT_TO_GRAMS[price_unit] / 1000.0)
                market_date = matched_market["price_date"]
                price_source_out = "market"
            elif matched_purchase:
                eff_price_kg = float(matched_purchase["price_per_kg"])
                eff_unit_price = eff_price_kg * (PRICE_UNIT_TO_GRAMS[price_unit] / 1000.0)
                market_date = matched_purchase["purchase_date"]
                price_source_out = "purchase"
            else:
                eff_unit_price = unit_price
                eff_price_kg = eff_unit_price * (1000.0 / PRICE_UNIT_TO_GRAMS[price_unit])
                market_date = None
                price_source_out = p_source if p_source in ("manual", "purchase", "market") else "manual"

            price_per_gram = eff_price_kg / 1000.0
            net_grams = qty * WEIGHT_TO_GRAMS[qty_unit]
            raw_grams = net_grams / (1.0 - loss_pct / 100.0)
            raw_qty = qty / (1.0 - loss_pct / 100.0)
            item_cost = raw_grams * price_per_gram
            unit_cost_label = f"¥{price_per_gram:.4f}/g"
            total_net_grams += net_grams
            total_raw_grams += raw_grams

        total_fruit_cost += item_cost

        computed_items.append(
            {
                "fruit_name": fruit_name,
                "market_fruit_name": market_key if price_source_out in ("market", "purchase") else "",
                "qty": round(qty, 3),
                "qty_unit": qty_unit,
                "qty_unit_label": QTY_UNIT_LABELS[qty_unit],
                "raw_qty": round(raw_qty, 3),
                "unit_price": round(eff_unit_price, 4),
                "price_unit": price_unit,
                "price_unit_label": PRICE_UNIT_LABELS[price_unit],
                "unit_cost_label": unit_cost_label,
                "grams": round(net_grams, 1),
                "raw_grams": round(raw_grams, 1),
                "process_loss_pct": round(loss_pct, 1),
                "use_market_price": price_source_out == "market",
                "price_source": price_source_out,
                "price_per_kg": round(eff_price_kg, 4),
                "price_per_gram": round(price_per_gram, 4),
                "item_cost": round(item_cost, 2),
                "market_date": market_date,
            }
        )

    total_fruit_cost = round(total_fruit_cost, 2)
    pkg = round(float(packaging_cost), 2)
    total_cost = round(total_fruit_cost + pkg, 2)

    metrics = compute_pricing_metrics(
        effective_cost=total_cost,
        rate_mode=rate_mode,
        target_margin_pct=target_margin_pct,
        target_markup_pct=target_markup_pct,
        custom_price=custom_price,
    )
    cost_per_500g = round((total_cost / total_net_grams) * 500.0, 2) if (total_net_grams > 0 and not has_piece_items) else 0.0
    spec_summary = format_bom_spec_summary(computed_items, total_net_grams)

    for ci in computed_items:
        ci["cost_share_pct"] = round((ci["item_cost"] / total_cost) * 100.0, 1) if total_cost > 0 else 0.0

    return {
        "items": computed_items,
        "total_net_grams": round(total_net_grams, 1),
        "total_raw_grams": round(total_raw_grams, 1),
        "total_piece_qty": round(total_piece_qty, 3),
        "has_piece_items": has_piece_items,
        "spec_summary": spec_summary,
        "total_fruit_cost": total_fruit_cost,
        "packaging_cost": pkg,
        "total_cost": total_cost,
        "breakeven_price": total_cost,
        "pricing_mode": metrics["pricing_mode"],
        "target_margin_pct": metrics["target_margin_pct"],
        "markup_pct": metrics["markup_pct"],
        "custom_price": round(custom_price, 2) if custom_price is not None else None,
        "suggested_price": metrics["suggested_price"],
        "gross_profit": metrics["gross_profit"],
        "is_below_cost": metrics["is_below_cost"],
        "cost_per_500g": cost_per_500g,
    }


def list_fruit_cut_recipes(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    recipes = conn.execute("SELECT * FROM fruit_cut_recipes ORDER BY created_at DESC, id DESC").fetchall()
    result: list[dict[str, Any]] = []
    for r in recipes:
        rd = dict(r)
        raw_items = [
            dict(row)
            for row in conn.execute(
                "SELECT * FROM fruit_cut_recipe_items WHERE recipe_id = ? ORDER BY id ASC",
                (rd["id"],),
            ).fetchall()
        ]
        pm = str(rd.get("pricing_mode") or "margin")
        cp = rd.get("custom_price")
        calc = calculate_fruit_cut_bom(
            conn,
            items=raw_items,
            packaging_cost=0.0,
            target_margin_pct=float(rd.get("target_margin_pct") or 50.0),
            rate_mode="margin" if pm != "markup" else "markup",
            custom_price=float(cp) if (pm == "custom_price" and cp is not None) else None,
        )
        created_at = str(rd.get("created_at") or "") or str(rd.get("updated_at") or "")[:10]
        result.append(
            {
                "id": rd["id"],
                "name": rd["name"],
                "category": str(rd.get("category") or "果切/拼盘"),
                "box_spec": rd["box_spec"],
                "packaging_cost": 0.0,
                "target_margin_pct": calc["target_margin_pct"],
                "markup_pct": calc["markup_pct"],
                "pricing_mode": pm,
                "custom_price": float(cp) if cp is not None else None,
                "note": rd["note"],
                "created_at": created_at,
                "updated_at": rd["updated_at"],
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
    from app.snacks import list_snack_overview

    settings = get_settings(conn)
    warn_ratio = float(settings.get("shrinkage_warn_ratio", 0.10))

    today = date.today()
    today_str = today.isoformat()
    month_start = today.replace(day=1).isoformat()
    month_end = today_str
    week_start = (today - timedelta(days=6)).isoformat()

    month_rev = _compute_period_revenue(conn, month_start, month_end)
    pl_month = conn.execute(
        "SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0.0) AS total_amt FROM purchase_ledger WHERE purchase_date BETWEEN ? AND ?",
        (month_start, month_end),
    ).fetchone()
    month_pl_total = round(float(pl_month["total_amt"] or 0.0), 2)
    month_pl_count = int(pl_month["cnt"] or 0)

    month_goods_cost = round(float(month_rev["goods_cost"] or 0.0), 2)
    month_gross_profit = round(month_rev["true_revenue"] - month_goods_cost, 2)
    month_gross_margin_pct = (
        round((month_gross_profit / month_rev["true_revenue"]) * 100.0, 2)
        if month_rev["true_revenue"] > 0
        else 0.0
    )

    week_shrink = float(
        conn.execute(
            "SELECT COALESCE(SUM(loss_amount), 0.0) FROM shrinkage_records WHERE loss_date BETWEEN ? AND ? AND COALESCE(loss_type, 'SPOILAGE') = 'SPOILAGE'",
            (week_start, today_str),
        ).fetchone()[0]
    )
    week_sampling = float(
        conn.execute(
            "SELECT COALESCE(SUM(loss_amount), 0.0) FROM shrinkage_records WHERE loss_date BETWEEN ? AND ? AND loss_type = 'SAMPLING'",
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
        r["settle_date"]: dict(r)
        for r in conn.execute(
            "SELECT * FROM daily_settlements WHERE settle_date BETWEEN ? AND ?",
            (trend_start_str, today_str),
        ).fetchall()
    }
    pl_14 = {
        r["purchase_date"]: float(r["amt"])
        for r in conn.execute(
            "SELECT purchase_date, COALESCE(SUM(amount), 0.0) AS amt FROM purchase_ledger WHERE purchase_date BETWEEN ? AND ? GROUP BY purchase_date",
            (trend_start_str, today_str),
        ).fetchall()
    }
    shrink_14 = {
        r["loss_date"]: float(r["loss_total"])
        for r in conn.execute(
            "SELECT loss_date, COALESCE(SUM(loss_amount), 0.0) AS loss_total FROM shrinkage_records WHERE loss_date BETWEEN ? AND ? AND COALESCE(loss_type, 'SPOILAGE') = 'SPOILAGE' GROUP BY loss_date",
            (trend_start_str, today_str),
        ).fetchall()
    }

    labels: list[str] = []
    full_dates: list[str] = []
    rev_series: list[float] = []
    cost_series: list[float] = []
    profit_series: list[float] = []
    shrinkage_series: list[float] = []

    for i in range(14):
        d = trend_start + timedelta(days=i)
        d_str = d.isoformat()
        full_dates.append(d_str)
        labels.append(d.strftime("%m-%d"))
        st = settlements_14.get(d_str)
        r_val = float(st.get("true_total_revenue") or st.get("total_cash_in") or 0.0) if st else 0.0
        c_val = float(st.get("goods_cost") or 0.0) if st else float(pl_14.get(d_str, 0.0))
        rev_series.append(round(r_val, 2))
        cost_series.append(round(c_val, 2))
        profit_series.append(round(r_val - c_val, 2))
        shrinkage_series.append(round(shrink_14.get(d_str, 0.0), 2))

    today_settlement = preview_daily_settlement(conn, today_str)
    expiring = list_expiring_batches(conn, within_days=1)
    snack_ov = list_snack_overview(conn)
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
            "month_true_revenue": month_rev["true_revenue"],
            "month_cash_in": month_rev["total_cash_in"],
            "month_settled_days": int(month_rev["settled_days"]),
            "month_purchase_ledger_total": month_pl_total,
            "month_purchase_ledger_count": month_pl_count,
            "month_goods_cost": month_goods_cost,
            "month_gross_profit": month_gross_profit,
            "month_gross_margin_pct": month_gross_margin_pct,
            "week_shrinkage_cost": round(week_shrink, 2),
            "week_sampling_cost": round(week_sampling, 2),
            "week_purchase_cost": round(week_purchase, 2),
            "week_shrinkage_rate_pct": week_shrink_rate,
            "shrinkage_warn_threshold_pct": round(warn_ratio * 100, 1),
            "is_shrinkage_alert": week_shrink_rate > round(warn_ratio * 100, 2),
            "fruit_expiring_count": len(expiring),
            "snack_total_skus": snack_ov["summary"]["total_skus"],
            "snack_expiring_expired": snack_ov["summary"]["expired_count"],
            "snack_expiring_red": snack_ov["summary"]["red_count"],
            "snack_expiring_yellow": snack_ov["summary"]["yellow_count"],
        },
        "trends_14d": {
            "labels": labels,
            "dates": full_dates,
            "true_revenue": rev_series,
            "goods_cost": cost_series,
            "gross_profit": profit_series,
            "cash_inflow": cost_series,
            "shrinkage_amount": shrinkage_series,
        },
        "expiring_today": expiring,
        "snack_expiring": snack_ov["expiring_batches"][:10],
        "today_settlement": today_settlement,
    }


def get_monthly_pnl(conn: sqlite3.Connection, month: str) -> dict[str, Any]:
    """门店月度经营损益表 (P&L) - 移除会员与备付金，聚焦营收、进货台账/货品成本、损耗、固定开支与净利润。"""
    settings = get_settings(conn)
    default_rent = float(settings.get("default_rent", 833.0))
    default_elec_rate = float(settings.get("elec_unit_price", 0.70))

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

    pl_total = round(
        float(
            conn.execute(
                "SELECT COALESCE(SUM(amount), 0.0) FROM purchase_ledger WHERE purchase_date BETWEEN ? AND ?",
                (start_date, end_date),
            ).fetchone()[0]
        ),
        2,
    )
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
    batch_total = round(sum(cost_by_cat.values()), 2)
    settlement_goods_cost = round(float(rev.get("goods_cost") or 0.0), 2)
    purchase_total = pl_total if pl_total > 0 else batch_total

    loss_rows = conn.execute(
        """
        SELECT COALESCE(NULLIF(loss_type, ''), 'SPOILAGE') AS ltype, COALESCE(SUM(loss_amount), 0.0) AS amt
        FROM shrinkage_records
        WHERE loss_date BETWEEN ? AND ?
        GROUP BY COALESCE(NULLIF(loss_type, ''), 'SPOILAGE')
        """,
        (start_date, end_date),
    ).fetchall()
    loss_map = {str(r["ltype"]): round(float(r["amt"] or 0.0), 2) for r in loss_rows}
    spoilage_total = loss_map.get("SPOILAGE", 0.0)
    sampling_total = loss_map.get("SAMPLING", 0.0)
    staff_perk_total = loss_map.get("STAFF_PERK", 0.0)
    total_loss_and_sampling = round(spoilage_total + sampling_total + staff_perk_total, 2)

    net_profit = round(rev["true_revenue"] - purchase_total - total_loss_and_sampling - fixed_total, 2)
    gross_margin_pct = (
        round(((rev["true_revenue"] - purchase_total - spoilage_total) / rev["true_revenue"]) * 100.0, 2)
        if rev["true_revenue"] > 0
        else 0.0
    )
    net_margin_pct = round((net_profit / rev["true_revenue"]) * 100.0, 2) if rev["true_revenue"] > 0 else 0.0

    return {
        "month": month,
        "period": {"start": start_date, "end": end_date},
        "revenue": rev,
        "purchase_cost": {
            "total": purchase_total,
            "purchase_ledger_total": pl_total,
            "inventory_batch_total": batch_total,
            "settlement_goods_cost_total": settlement_goods_cost,
            "by_category": {
                "水果": cost_by_cat.get("水果", 0.0),
                "果切": cost_by_cat.get("果切", 0.0),
                "零食": cost_by_cat.get("零食", 0.0),
                "包材": cost_by_cat.get("包材", 0.0),
            },
        },
        "shrinkage_loss": spoilage_total,
        "sampling_marketing_cost": sampling_total,
        "staff_perk_cost": staff_perk_total,
        "total_loss_and_sampling": total_loss_and_sampling,
        "expenses": expenses,
        "fixed_expenses_total": fixed_total,
        "net_profit": net_profit,
        "gross_margin_pct": gross_margin_pct,
        "net_margin_pct": net_margin_pct,
    }
