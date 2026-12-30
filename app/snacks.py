from __future__ import annotations

import re
import sqlite3
from datetime import date, timedelta
from typing import Any

from app.database import get_settings, now_str
from app.miniprogram import _cell_str, _col_index, _to_float, read_table_rows

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _calc_margin_and_markup(cost_price: float, retail_price: float) -> tuple[float, float]:
    c = float(cost_price or 0.0)
    p = float(retail_price or 0.0)
    profit = p - c
    margin_pct = round((profit / p) * 100.0, 2) if p > 0 else 0.0
    markup_pct = round((profit / c) * 100.0, 2) if c > 0 else 0.0
    return margin_pct, markup_pct


def _classify_expiry(days_left: int, yellow_days: int, red_days: int) -> tuple[str, str]:
    if days_left < 0:
        return "expired", f"已过期 {abs(days_left)} 天"
    if days_left <= red_days:
        return "red", f"剩 {days_left} 天 (红标清仓)" if days_left > 0 else "今日到期 (红标)"
    if days_left <= yellow_days:
        return "yellow", f"剩 {days_left} 天 (黄标提醒)"
    return "ok", f"剩 {days_left} 天"


def list_snack_overview(
    conn: sqlite3.Connection,
    search: str = "",
    category: str = "",
) -> dict[str, Any]:
    settings = get_settings(conn)
    yellow_days = int(settings.get("snack_warn_yellow_days", 45))
    red_days = int(settings.get("snack_warn_red_days", 30))
    today = date.today()

    sql = "SELECT * FROM snack_products WHERE 1=1"
    params: list[Any] = []
    if search.strip():
        kw = f"%{search.strip()}%"
        sql += " AND (name LIKE ? OR barcode LIKE ? OR spec LIKE ? OR summary LIKE ?)"
        params.extend([kw, kw, kw, kw])
    if category.strip():
        sql += " AND category = ?"
        params.append(category.strip())
    sql += " ORDER BY sort_order ASC, id DESC"
    prod_rows = conn.execute(sql, params).fetchall()

    # 汇总在库批次
    active_batches = conn.execute(
        """
        SELECT b.*, p.barcode, p.name, p.spec, p.unit, p.category, p.retail_price
        FROM snack_batches b
        JOIN snack_products p ON p.id = b.product_id
        WHERE b.status = 'ACTIVE' AND b.remaining_qty > 0.001
        ORDER BY b.expiry_date ASC, b.id DESC
        """
    ).fetchall()

    stock_by_prod: dict[int, float] = {}
    batches_enriched: list[dict[str, Any]] = []
    expiring_batches: list[dict[str, Any]] = []
    expired_count = 0
    red_count = 0
    yellow_count = 0
    total_stock_qty = 0.0

    for b in active_batches:
        pid = int(b["product_id"])
        rem = round(float(b["remaining_qty"] or 0), 2)
        stock_by_prod[pid] = round(stock_by_prod.get(pid, 0.0) + rem, 2)
        total_stock_qty += rem

        exp_d = date.fromisoformat(b["expiry_date"])
        days_left = (exp_d - today).days
        severity, label = _classify_expiry(days_left, yellow_days, red_days)
        if severity == "expired":
            expired_count += 1
        elif severity == "red":
            red_count += 1
        elif severity == "yellow":
            yellow_count += 1

        b_dict = {
            "id": int(b["id"]),
            "product_id": pid,
            "barcode": b["barcode"],
            "name": b["name"],
            "spec": b["spec"] or "",
            "unit": b["unit"] or "份",
            "category": b["category"] or "零食",
            "batch_qty": round(float(b["batch_qty"]), 2),
            "remaining_qty": rem,
            "cost_price": round(float(b["cost_price"]), 2),
            "retail_price": round(float(b["retail_price"]), 2),
            "prod_date": b["prod_date"],
            "shelf_life_days": int(b["shelf_life_days"]),
            "expiry_date": b["expiry_date"],
            "days_left": days_left,
            "severity": severity,
            "status_label": label,
            "remaining_value": round(rem * float(b["cost_price"]), 2),
            "note": b["note"] or "",
        }
        batches_enriched.append(b_dict)
        if severity in ("expired", "red", "yellow"):
            expiring_batches.append(b_dict)

    products: list[dict[str, Any]] = []
    for p in prod_rows:
        pid = int(p["id"])
        cost_p = round(float(p["cost_price"] or 0), 2)
        retail_p = round(float(p["retail_price"] or 0), 2)
        margin_pct, markup_pct = _calc_margin_and_markup(cost_p, retail_p)
        products.append(
            {
                "id": pid,
                "barcode": p["barcode"],
                "category": p["category"] or "零食",
                "name": p["name"],
                "summary": p["summary"] or "",
                "image_url": p["image_url"] or "",
                "spec": p["spec"] or "",
                "unit": p["unit"] or "份",
                "cost_price": cost_p,
                "retail_price": retail_p,
                "packaging_fee": round(float(p["packaging_fee"] or 0), 2),
                "default_shelf_life_days": int(p["default_shelf_life_days"] or 180),
                "sort_order": int(p["sort_order"] or 100),
                "total_stock": stock_by_prod.get(pid, 0.0),
                "gross_margin_pct": margin_pct,
                "markup_pct": markup_pct,
                "created_at": p["created_at"],
                "updated_at": p["updated_at"],
            }
        )

    return {
        "thresholds": {
            "yellow_days": yellow_days,
            "red_days": red_days,
        },
        "miniprogram_default_image_url": str(settings.get("miniprogram_default_image_url") or ""),
        "summary": {
            "total_skus": len(products),
            "total_stock_qty": round(total_stock_qty, 2),
            "expired_count": expired_count,
            "red_count": red_count,
            "yellow_count": yellow_count,
        },
        "expiring_batches": expiring_batches,
        "products": products,
        "batches": batches_enriched,
    }


def lookup_snack_by_barcode(conn: sqlite3.Connection, barcode: str) -> dict[str, Any]:
    code = (barcode or "").strip()
    if not code:
        return {"found": False, "barcode": "", "product": None, "total_stock": 0.0, "batches": []}
    row = conn.execute("SELECT * FROM snack_products WHERE barcode = ?", (code,)).fetchone()
    if not row:
        return {"found": False, "barcode": code, "product": None, "total_stock": 0.0, "batches": []}
    pid = int(row["id"])
    batches = [
        dict(b)
        for b in conn.execute(
            "SELECT * FROM snack_batches WHERE product_id = ? AND status = 'ACTIVE' AND remaining_qty > 0.001 ORDER BY expiry_date ASC",
            (pid,),
        ).fetchall()
    ]
    total_stock = round(sum(float(b["remaining_qty"] or 0) for b in batches), 2)
    margin_pct, markup_pct = _calc_margin_and_markup(row["cost_price"], row["retail_price"])
    prod = dict(row)
    prod["gross_margin_pct"] = margin_pct
    prod["markup_pct"] = markup_pct
    return {
        "found": True,
        "barcode": code,
        "product": prod,
        "total_stock": total_stock,
        "batches": batches,
    }


def stock_in_snack(conn: sqlite3.Connection, data: dict[str, Any]) -> dict[str, Any]:
    barcode = str(data.get("barcode") or "").strip()
    name = str(data.get("name") or "").strip()
    if not barcode:
        raise ValueError("商品条形码不能为空")
    if not name:
        raise ValueError("零食商品名称不能为空")

    qty = float(data.get("batch_qty") or 0.0)
    if qty <= 0:
        raise ValueError("入库数量必须大于 0")
    cost_price = round(float(data.get("cost_price") or 0.0), 2)
    retail_price = round(float(data.get("retail_price") or 0.0), 2)
    packaging_fee = round(float(data.get("packaging_fee") or 0.0), 2)
    if cost_price < 0 or retail_price < 0 or packaging_fee < 0:
        raise ValueError("进价、零售价和包装费不能为负数")

    shelf_life_days = int(data.get("shelf_life_days") or 180)
    if shelf_life_days < 1:
        raise ValueError("保质期天数须大于等于 1")
    prod_date_str = str(data.get("prod_date") or "").strip() or date.today().isoformat()
    if not DATE_RE.match(prod_date_str):
        raise ValueError("生产日期格式须为 YYYY-MM-DD")
    prod_d = date.fromisoformat(prod_date_str)
    expiry_d = prod_d + timedelta(days=shelf_life_days)

    category = str(data.get("category") or "零食").strip() or "零食"
    summary = str(data.get("summary") or "").strip()[:200]
    image_url = str(data.get("image_url") or "").strip()[:500]
    spec = str(data.get("spec") or "").strip()[:120]
    unit = str(data.get("unit") or "份").strip() or "份"
    sort_order = int(data.get("sort_order") if data.get("sort_order") not in (None, "") else 100)
    note = str(data.get("note") or "").strip()[:200]
    ts = now_str()

    existing = conn.execute("SELECT id FROM snack_products WHERE barcode = ?", (barcode,)).fetchone()
    if existing:
        pid = int(existing["id"])
        conn.execute(
            """
            UPDATE snack_products
            SET category = ?, name = ?, summary = ?, image_url = ?, spec = ?, unit = ?,
                cost_price = ?, retail_price = ?, packaging_fee = ?, default_shelf_life_days = ?,
                sort_order = ?, updated_at = ?
            WHERE id = ?
            """,
            (category, name, summary, image_url, spec, unit, cost_price, retail_price, packaging_fee, shelf_life_days, sort_order, ts, pid),
        )
    else:
        cur = conn.execute(
            """
            INSERT INTO snack_products (
                barcode, category, name, summary, image_url, spec, unit,
                cost_price, retail_price, packaging_fee, default_shelf_life_days,
                sort_order, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (barcode, category, name, summary, image_url, spec, unit, cost_price, retail_price, packaging_fee, shelf_life_days, sort_order, ts, ts),
        )
        pid = int(cur.lastrowid)

    b_cur = conn.execute(
        """
        INSERT INTO snack_batches (
            product_id, batch_qty, remaining_qty, cost_price, prod_date,
            shelf_life_days, expiry_date, status, note, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)
        """,
        (pid, round(qty, 2), round(qty, 2), cost_price, prod_date_str, shelf_life_days, expiry_d.isoformat(), note, ts),
    )

    product = dict(conn.execute("SELECT * FROM snack_products WHERE id = ?", (pid,)).fetchone())
    batch = dict(conn.execute("SELECT * FROM snack_batches WHERE id = ?", (b_cur.lastrowid,)).fetchone())
    return {"ok": True, "product": product, "batch": batch, "is_new_sku": existing is None}


def update_snack_product(conn: sqlite3.Connection, product_id: int, data: dict[str, Any]) -> dict[str, Any]:
    existing = conn.execute("SELECT * FROM snack_products WHERE id = ?", (product_id,)).fetchone()
    if not existing:
        raise LookupError("未找到该零食商品档案")

    name = str(data.get("name") or existing["name"]).strip()
    barcode = str(data.get("barcode") or existing["barcode"]).strip()
    if not name or not barcode:
        raise ValueError("条形码与商品名称不能为空")
    cost_price = round(float(data.get("cost_price") if data.get("cost_price") not in (None, "") else existing["cost_price"]), 2)
    retail_price = round(float(data.get("retail_price") if data.get("retail_price") not in (None, "") else existing["retail_price"]), 2)
    packaging_fee = round(float(data.get("packaging_fee") if data.get("packaging_fee") not in (None, "") else existing["packaging_fee"]), 2)
    if cost_price < 0 or retail_price < 0 or packaging_fee < 0:
        raise ValueError("进价、零售价、包装费不能为负数")

    conn.execute(
        """
        UPDATE snack_products
        SET barcode = ?, category = ?, name = ?, summary = ?, image_url = ?, spec = ?, unit = ?,
            cost_price = ?, retail_price = ?, packaging_fee = ?, default_shelf_life_days = ?,
            sort_order = ?, updated_at = ?
        WHERE id = ?
        """,
        (
            barcode,
            str(data.get("category") if data.get("category") is not None else existing["category"]).strip() or "零食",
            name,
            str(data.get("summary") if data.get("summary") is not None else existing["summary"]).strip()[:200],
            str(data.get("image_url") if data.get("image_url") is not None else existing["image_url"]).strip()[:500],
            str(data.get("spec") if data.get("spec") is not None else existing["spec"]).strip()[:120],
            str(data.get("unit") if data.get("unit") is not None else existing["unit"]).strip() or "份",
            cost_price,
            retail_price,
            packaging_fee,
            int(data.get("default_shelf_life_days") or existing["default_shelf_life_days"] or 180),
            int(data.get("sort_order") if data.get("sort_order") not in (None, "") else existing["sort_order"]),
            now_str(),
            product_id,
        ),
    )
    return dict(conn.execute("SELECT * FROM snack_products WHERE id = ?", (product_id,)).fetchone())


def delete_snack_product(conn: sqlite3.Connection, product_id: int) -> bool:
    cur = conn.execute("DELETE FROM snack_products WHERE id = ?", (product_id,))
    return cur.rowcount > 0


def consume_snack_batch(
    conn: sqlite3.Connection,
    batch_id: int,
    used_qty: float | None = None,
    mark_cleared: bool = True,
) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM snack_batches WHERE id = ?", (batch_id,)).fetchone()
    if not row:
        raise LookupError("未找到指定零食批次")
    rem = float(row["remaining_qty"] or 0.0)
    if used_qty is None:
        new_rem = 0.0
    else:
        if used_qty <= 0 or used_qty > rem + 1e-6:
            raise ValueError(f"核减数量须在 0 至 {rem:.2f} 之间")
        new_rem = round(max(0.0, rem - used_qty), 2)
    new_status = "CLEARED" if (new_rem <= 0.001 or mark_cleared and used_qty is None) else "ACTIVE"
    conn.execute("UPDATE snack_batches SET remaining_qty = ?, status = ? WHERE id = ?", (new_rem, new_status, batch_id))
    return dict(conn.execute("SELECT * FROM snack_batches WHERE id = ?", (batch_id,)).fetchone())


def import_snacks_from_spreadsheet(conn: sqlite3.Connection, raw_bytes: bytes, filename: str = "") -> dict[str, Any]:
    rows = read_table_rows(raw_bytes, filename)
    h_idx = -1
    headers: list[str] = []
    for idx, row in enumerate(rows[:15]):
        hs = [_cell_str(c) for c in row]
        if any("商品名称" in h or "零食名称" in h for h in hs):
            h_idx = idx
            headers = hs
            break
    if h_idx < 0:
        raise ValueError("未找到包含「商品名称」或「零食名称」的表头行")

    i_barcode = _col_index(headers, ("条形码", "条码", "SKU", "编码"))
    i_cat = _col_index(headers, ("一级分类", "分类"))
    i_name = _col_index(headers, ("商品名称", "零食名称", "名称"))
    i_summary = _col_index(headers, ("商品简介", "简介", "备注"))
    i_img = _col_index(headers, ("商品主图", "主图", "图片"))
    i_spec = _col_index(headers, ("规格", "口味"))
    i_unit = _col_index(headers, ("商品单位", "单位"))
    i_cost = _col_index(headers, ("进价", "进货单价", "成本价"))
    i_price = _col_index(headers, ("价格", "零售价", "售价"))
    i_pkg = _col_index(headers, ("包装费",))
    i_stock = _col_index(headers, ("库存", "数量"))
    i_sort = _col_index(headers, ("排序",))
    i_prod_date = _col_index(headers, ("生产日期",))
    i_shelf = _col_index(headers, ("保质期", "保质期天数"))

    imported = 0
    for offset, row in enumerate(rows[h_idx + 1 :], start=1):
        if not row or not any(_cell_str(c) for c in row):
            continue
        name = _cell_str(row[i_name]) if i_name is not None and i_name < len(row) else ""
        if not name:
            continue
        barcode = _cell_str(row[i_barcode]) if i_barcode is not None and i_barcode < len(row) else f"MP-{abs(hash(name)) % 100000000:08d}"
        cat = _cell_str(row[i_cat]) if i_cat is not None and i_cat < len(row) else "零食"
        summary = _cell_str(row[i_summary]) if i_summary is not None and i_summary < len(row) else ""
        img = _cell_str(row[i_img]) if i_img is not None and i_img < len(row) else ""
        spec = _cell_str(row[i_spec]) if i_spec is not None and i_spec < len(row) else ""
        unit = _cell_str(row[i_unit]) if i_unit is not None and i_unit < len(row) else "份"
        cost_p = round(_to_float(row[i_cost]) if i_cost is not None and i_cost < len(row) else 0.0, 2)
        retail_p = round(_to_float(row[i_price]) if i_price is not None and i_price < len(row) else 0.0, 2)
        pkg_fee = round(_to_float(row[i_pkg]) if i_pkg is not None and i_pkg < len(row) else 0.0, 2)
        stock_v = _to_float(row[i_stock]) if i_stock is not None and i_stock < len(row) else 0.0
        sort_v = int(_to_float(row[i_sort], 100) if i_sort is not None and i_sort < len(row) else 100)
        prod_date = _cell_str(row[i_prod_date]) if i_prod_date is not None and i_prod_date < len(row) else date.today().isoformat()
        if not DATE_RE.match(prod_date):
            prod_date = date.today().isoformat()
        shelf_v = int(_to_float(row[i_shelf], 180) if i_shelf is not None and i_shelf < len(row) else 180)
        if shelf_v < 1:
            shelf_v = 180

        if stock_v > 0:
            stock_in_snack(
                conn,
                {
                    "barcode": barcode,
                    "category": cat or "零食",
                    "name": name,
                    "summary": summary,
                    "image_url": img,
                    "spec": spec,
                    "unit": unit or "份",
                    "cost_price": max(0.0, cost_p),
                    "retail_price": max(0.0, retail_p),
                    "packaging_fee": max(0.0, pkg_fee),
                    "batch_qty": stock_v,
                    "prod_date": prod_date,
                    "shelf_life_days": shelf_v,
                    "sort_order": sort_v,
                    "note": f"批量导入 ({filename})",
                },
            )
        else:
            ts = now_str()
            conn.execute(
                """
                INSERT INTO snack_products (
                    barcode, category, name, summary, image_url, spec, unit,
                    cost_price, retail_price, packaging_fee, default_shelf_life_days,
                    sort_order, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(barcode) DO UPDATE SET
                    category = excluded.category,
                    name = excluded.name,
                    summary = excluded.summary,
                    image_url = excluded.image_url,
                    spec = excluded.spec,
                    unit = excluded.unit,
                    cost_price = excluded.cost_price,
                    retail_price = excluded.retail_price,
                    packaging_fee = excluded.packaging_fee,
                    default_shelf_life_days = excluded.default_shelf_life_days,
                    sort_order = excluded.sort_order,
                    updated_at = excluded.updated_at
                """,
                (barcode, cat or "零食", name, summary, img, spec, unit or "份", max(0.0, cost_p), max(0.0, retail_p), max(0.0, pkg_fee), shelf_v, sort_v, ts, ts),
            )
        imported += 1

    return {"ok": True, "imported": imported}
