from __future__ import annotations

import io
import json
import sqlite3
from datetime import date
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from app.database import now_str
from app.ledger import (
    PRICE_UNIT_LABELS,
    PRICE_UNIT_TO_GRAMS,
    QTY_UNIT_LABELS,
    WEIGHT_TO_GRAMS,
    calculate_fruit_cut_bom,
    compute_pricing_metrics,
    list_fruit_cut_recipes,
    normalize_bom_item_raw,
)

RECIPE_CATEGORIES = ("果切/拼盘", "整果/盒装", "酸奶/拌果")
RETAIL_CATEGORIES = ("精品礼盒", "高毛利零食", "伴手礼组合")


def normalize_recipe_category(raw: str | None) -> str:
    cat = str(raw or "").strip()
    return cat if cat else "果切/拼盘"


def normalize_retail_category(raw: str | None) -> str:
    cat = str(raw or "").strip()
    return cat if cat else "精品礼盒"


def _fmt_num_compact(val: float) -> str:
    num = float(val or 0.0)
    if abs(num - round(num)) < 1e-6:
        return str(int(round(num)))
    return f"{num:.3f}".rstrip("0").rstrip(".")


def build_recipe_item_db_tuple(recipe_id: int, raw_item: dict[str, Any]) -> tuple[Any, ...]:
    """将新版多单位原料或旧版克重原料统一转换为安全写入 fruit_cut_recipe_items 的字段元组。"""
    norm = normalize_bom_item_raw(raw_item)
    qty = float(norm["qty"])
    qty_unit = norm["qty_unit"]
    unit_price = float(norm["unit_price"])
    price_unit = norm["price_unit"]

    if qty_unit == "piece":
        p_src = "manual"
        db_grams = max(0.001, round(qty, 3))
        db_price_per_kg = max(0.0, round(unit_price, 4))
    else:
        raw_src = str(raw_item.get("price_source") or "").strip()
        if raw_src in ("manual", "purchase", "market"):
            p_src = raw_src
        else:
            p_src = "market" if bool(raw_item.get("use_market_price", False)) else "manual"
        db_grams = max(0.001, round(qty * WEIGHT_TO_GRAMS[qty_unit], 2))
        db_price_per_kg = max(0.0, round(unit_price * (1000.0 / PRICE_UNIT_TO_GRAMS[price_unit]), 4))

    market_fruit = str(raw_item.get("market_fruit_name") or "").strip() if p_src in ("market", "purchase") else ""
    loss_pct = round(float(raw_item.get("process_loss_pct") or 0.0), 1)
    return (
        recipe_id,
        str(raw_item.get("fruit_name") or "").strip(),
        market_fruit,
        db_grams,
        db_price_per_kg,
        round(qty, 3),
        qty_unit,
        round(unit_price, 4),
        price_unit,
        1 if p_src == "market" else 0,
        p_src,
        loss_pct,
    )


def insert_recipe_items(conn: sqlite3.Connection, recipe_id: int, items: list[dict[str, Any]]) -> None:
    for item in items:
        fruit_name = str(item.get("fruit_name") or "").strip()
        if not fruit_name:
            continue
        conn.execute(
            """
            INSERT INTO fruit_cut_recipe_items (
                recipe_id, fruit_name, market_fruit_name, grams, price_per_kg,
                qty, qty_unit, unit_price, price_unit,
                use_market_price, price_source, process_loss_pct
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            build_recipe_item_db_tuple(recipe_id, item),
        )


def _load_raw_recipe_snapshot(conn: sqlite3.Connection, recipe_id: int) -> dict[str, Any] | None:
    row = conn.execute("SELECT * FROM fruit_cut_recipes WHERE id = ?", (recipe_id,)).fetchone()
    if not row:
        return None
    rd = dict(row)
    items = [
        dict(it)
        for it in conn.execute(
            "SELECT * FROM fruit_cut_recipe_items WHERE recipe_id = ? ORDER BY id ASC",
            (recipe_id,),
        ).fetchall()
    ]
    clean_items = []
    for it in items:
        norm = normalize_bom_item_raw(it)
        clean_items.append(
            {
                "fruit_name": it["fruit_name"],
                "market_fruit_name": it.get("market_fruit_name") or "",
                "grams": float(it.get("grams") or 0.0),
                "price_per_kg": float(it.get("price_per_kg") or 0.0),
                "qty": round(norm["qty"], 3),
                "qty_unit": norm["qty_unit"],
                "unit_price": round(norm["unit_price"], 4),
                "price_unit": norm["price_unit"],
                "use_market_price": bool(it.get("use_market_price")),
                "price_source": str(it.get("price_source") or "manual"),
                "process_loss_pct": float(it.get("process_loss_pct") or 0.0),
            }
        )
    return {
        "id": rd["id"],
        "name": rd["name"],
        "category": normalize_recipe_category(rd.get("category")),
        "box_spec": rd.get("box_spec") or "标准果切盒",
        "packaging_cost": 0.0,
        "target_margin_pct": float(rd.get("target_margin_pct") or 50.0),
        "pricing_mode": str(rd.get("pricing_mode") or "margin"),
        "custom_price": float(rd["custom_price"]) if rd.get("custom_price") is not None else None,
        "note": rd.get("note") or "",
        "created_at": str(rd.get("created_at") or ""),
        "updated_at": str(rd.get("updated_at") or ""),
        "items": clean_items,
    }


def snapshot_recipe_history(
    conn: sqlite3.Connection,
    recipe_id: int,
    action: str,
    actor_user: dict[str, Any] | None = None,
) -> int:
    if action not in ("UPDATE", "DELETE"):
        raise ValueError("历史操作类型无效")
    snap = _load_raw_recipe_snapshot(conn, recipe_id)
    if not snap:
        raise ValueError("未找到要备份的单品配方")
    actor_username = str((actor_user or {}).get("username") or "system")
    actor_name = str((actor_user or {}).get("display_name") or actor_username)
    cur = conn.execute(
        """
        INSERT INTO pricing_recipe_history (
            recipe_id, recipe_name, action, snapshot_json, actor_username, actor_name, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (
            recipe_id,
            snap["name"],
            action,
            json.dumps(snap, ensure_ascii=False),
            actor_username,
            actor_name,
            now_str(),
        ),
    )
    return int(cur.lastrowid)


def _format_snapshot_summary(snap: dict[str, Any], include_financial: bool) -> str:
    cat = normalize_recipe_category(snap.get("category"))
    items = snap.get("items") or []
    parts = [f"分类: {cat}", f"{len(items)} 种原料"]
    item_brief = " + ".join(
        f"{it.get('fruit_name', '')}{_fmt_num_compact(it.get('qty', 0))}{QTY_UNIT_LABELS.get(it.get('qty_unit', 'g'), 'g')}"
        for it in items[:3]
    )
    if len(items) > 3:
        item_brief += " 等"
    if item_brief:
        parts.append(item_brief)
    if include_financial:
        pm = snap.get("pricing_mode") or "margin"
        if pm == "custom_price" and snap.get("custom_price") is not None:
            parts.append(f"售价 ¥{float(snap['custom_price']):.2f}")
        else:
            parts.append(f"毛利率 {float(snap.get('target_margin_pct') or 0):.1f}%")
    return " | ".join(parts)


def list_recipe_history(
    conn: sqlite3.Connection,
    recipe_id: int | None = None,
    action: str = "",
    limit: int = 30,
    include_financial: bool = True,
) -> list[dict[str, Any]]:
    where: list[str] = []
    params: list[Any] = []
    if recipe_id is not None:
        where.append("recipe_id = ?")
        params.append(int(recipe_id))
    act = str(action or "").strip().upper()
    if act in ("UPDATE", "DELETE"):
        where.append("action = ?")
        params.append(act)
    sql = "SELECT * FROM pricing_recipe_history"
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += " ORDER BY id DESC LIMIT ?"
    params.append(max(1, min(100, int(limit))))

    rows = conn.execute(sql, params).fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        try:
            snap = json.loads(r["snapshot_json"])
        except (json.JSONDecodeError, TypeError):
            snap = {}
        entry: dict[str, Any] = {
            "id": int(r["id"]),
            "recipe_id": r["recipe_id"],
            "recipe_name": r["recipe_name"],
            "action": r["action"],
            "action_label": "修改前快照" if r["action"] == "UPDATE" else "删除前快照",
            "actor_username": r["actor_username"],
            "actor_name": r["actor_name"],
            "created_at": r["created_at"],
            "category": normalize_recipe_category(snap.get("category")),
            "box_spec": snap.get("box_spec") or "",
            "item_count": len(snap.get("items") or []),
            "summary": _format_snapshot_summary(snap, include_financial=include_financial),
        }
        if include_financial:
            entry["snapshot"] = snap
        else:
            masked_snap = dict(snap)
            masked_snap["target_margin_pct"] = None
            masked_snap["packaging_cost"] = None
            masked_snap["items"] = [
                {
                    "fruit_name": it.get("fruit_name"),
                    "qty": it.get("qty"),
                    "qty_unit": it.get("qty_unit"),
                    "process_loss_pct": it.get("process_loss_pct"),
                }
                for it in (snap.get("items") or [])
            ]
            entry["snapshot"] = masked_snap
        out.append(entry)
    return out


def _unique_recipe_name(conn: sqlite3.Connection, base_name: str, suffix: str, exclude_id: int | None = None) -> str:
    candidate = base_name.strip() or "未命名单品"

    def exists(name: str) -> bool:
        if exclude_id is not None:
            row = conn.execute(
                "SELECT id FROM fruit_cut_recipes WHERE name = ? AND id != ?",
                (name, exclude_id),
            ).fetchone()
        else:
            row = conn.execute("SELECT id FROM fruit_cut_recipes WHERE name = ?", (name,)).fetchone()
        return row is not None

    if not exists(candidate):
        return candidate
    idx = 1
    while True:
        tag = f" ({suffix})" if idx == 1 else f" ({suffix} {idx})"
        cand = f"{candidate}{tag}"
        if not exists(cand):
            return cand
        idx += 1


def restore_recipe_from_history(
    conn: sqlite3.Connection,
    history_id: int,
    actor_user: dict[str, Any] | None = None,
) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM pricing_recipe_history WHERE id = ?", (history_id,)).fetchone()
    if not row:
        raise ValueError("未找到指定历史快照记录")
    try:
        snap = json.loads(row["snapshot_json"])
    except (json.JSONDecodeError, TypeError) as exc:
        raise ValueError("历史快照内容损坏，无法恢复") from exc

    items = snap.get("items") or []
    if not items:
        raise ValueError("历史快照中没有原料明细，无法恢复")

    target_id = row["recipe_id"]
    action = str(row["action"])
    ts = now_str()
    pm = str(snap.get("pricing_mode") or "margin")
    if pm not in ("margin", "markup", "custom_price"):
        pm = "margin"
    cp = snap.get("custom_price")
    margin_val = min(99.0, max(0.0, float(snap.get("target_margin_pct") or 50.0)))
    category = normalize_recipe_category(snap.get("category"))
    box_spec = str(snap.get("box_spec") or "标准果切盒").strip() or "标准果切盒"
    note = str(snap.get("note") or "")
    created_at = str(snap.get("created_at") or ts[:10]) or ts[:10]

    existing = (
        conn.execute("SELECT id FROM fruit_cut_recipes WHERE id = ?", (target_id,)).fetchone()
        if (action == "UPDATE" and target_id is not None)
        else None
    )

    if existing:
        # 撤销前把当前版本也留一次快照，确保操作可再次反悔
        snapshot_recipe_history(conn, int(target_id), "UPDATE", actor_user)
        restore_name = _unique_recipe_name(conn, str(snap.get("name") or row["recipe_name"]), "恢复", exclude_id=int(target_id))
        conn.execute(
            """
            UPDATE fruit_cut_recipes
            SET name = ?, category = ?, box_spec = ?, packaging_cost = 0.0,
                target_margin_pct = ?, pricing_mode = ?, custom_price = ?, note = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                restore_name,
                category,
                box_spec,
                margin_val,
                pm,
                round(float(cp), 2) if cp is not None else None,
                note,
                ts,
                int(target_id),
            ),
        )
        conn.execute("DELETE FROM fruit_cut_recipe_items WHERE recipe_id = ?", (int(target_id),))
        insert_recipe_items(conn, int(target_id), items)
        restored_id = int(target_id)
    else:
        restore_name = _unique_recipe_name(conn, str(snap.get("name") or row["recipe_name"]), "回收站恢复")
        cur = conn.execute(
            """
            INSERT INTO fruit_cut_recipes (
                name, category, box_spec, packaging_cost, target_margin_pct,
                pricing_mode, custom_price, note, created_at, updated_at
            ) VALUES (?, ?, ?, 0.0, ?, ?, ?, ?, ?, ?)
            """,
            (
                restore_name,
                category,
                box_spec,
                margin_val,
                pm,
                round(float(cp), 2) if cp is not None else None,
                note,
                created_at,
                ts,
            ),
        )
        restored_id = int(cur.lastrowid)
        insert_recipe_items(conn, restored_id, items)

    restored = next((r for r in list_fruit_cut_recipes(conn) if r["id"] == restored_id), None)
    return {
        "ok": True,
        "restored_from_history_id": int(history_id),
        "action": action,
        "recipe": restored,
    }


def _display_width(text: Any) -> int:
    s = str(text or "")
    width = 0
    for ch in s:
        width += 2 if ord(ch) > 127 else 1
    return width


def _style_sheet(ws: Any, headers: list[str], rows: list[list[Any]], num_cols: dict[int, str]) -> None:
    thin = Side(style="thin", color="D9C9BC")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    header_fill = PatternFill(fill_type="solid", start_color="FFF3E8", end_color="FFF3E8")
    zebra_fill = PatternFill(fill_type="solid", start_color="FCFAF7", end_color="FCFAF7")
    header_font = Font(name="微软雅黑", size=10, bold=True, color="4A2E1A")
    body_font = Font(name="微软雅黑", size=10, color="2B211A")

    ws.append(headers)
    for col_idx in range(1, len(headers) + 1):
        cell = ws.cell(row=1, column=col_idx)
        cell.font = header_font
        cell.fill = header_fill
        cell.border = border
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    ws.row_dimensions[1].height = 24

    for r_idx, row_vals in enumerate(rows, start=2):
        ws.append(row_vals)
        fill = zebra_fill if r_idx % 2 == 1 else None
        for col_idx in range(1, len(headers) + 1):
            cell = ws.cell(row=r_idx, column=col_idx)
            cell.font = body_font
            cell.border = border
            if fill is not None:
                cell.fill = fill
            if col_idx in num_cols and cell.value is not None:
                cell.number_format = num_cols[col_idx]
                cell.alignment = Alignment(horizontal="right", vertical="center")
            else:
                cell.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
        ws.row_dimensions[r_idx].height = 21

    ws.freeze_panes = "A2"
    for col_idx in range(1, len(headers) + 1):
        max_w = _display_width(headers[col_idx - 1])
        for r_idx in range(2, len(rows) + 2):
            max_w = max(max_w, _display_width(ws.cell(row=r_idx, column=col_idx).value))
        ws.column_dimensions[get_column_letter(col_idx)].width = min(48, max(12, max_w + 4))


def build_pricing_excel(
    conn: sqlite3.Connection,
    include_financial: bool = True,
    shop_name: str = "TATA果物商店",
) -> tuple[bytes, str]:
    recipes = list_fruit_cut_recipes(conn)
    wb = Workbook()
    ws_summary = wb.active
    ws_detail = wb.create_sheet()

    summary_rows: list[list[Any]] = []
    detail_rows: list[list[Any]] = []

    if include_financial:
        ws_summary.title = "单品定价总表"
        ws_detail.title = "原料配方明细表"
        sum_headers = [
            "单品名称",
            "分类",
            "规格说明",
            "原料明细摘要",
            "原料总成本(元)",
            "建议/实际售价(元)",
            "销售毛利率(%)",
            "成本加价率(%)",
            "单份毛利(元)",
            "更新日期",
        ]
        det_headers = [
            "单品名称",
            "分类",
            "原料名称",
            "进价及单位",
            "用量及单位",
            "去皮损耗(%)",
            "单行成本(元)",
        ]
        for r in recipes:
            c = r.get("costing") or {}
            items = c.get("items") or []
            item_summary = " / ".join(
                f"{it['fruit_name']} {_fmt_num_compact(it['qty'])}{it['qty_unit_label']}"
                for it in items
            )
            spec_str = str(r.get("box_spec") or "")
            spec_sum = str(c.get("spec_summary") or "")
            full_spec = f"{spec_str} ({spec_sum})" if (spec_str and spec_sum) else (spec_str or spec_sum)
            upd = str(r.get("updated_at") or r.get("created_at") or "")[:10]
            summary_rows.append([
                r["name"],
                r.get("category") or "果切/拼盘",
                full_spec,
                item_summary,
                float(c.get("total_cost") or 0.0),
                float(c.get("suggested_price") or 0.0),
                float(c.get("target_margin_pct") or 0.0),
                float(c.get("markup_pct") or 0.0),
                float(c.get("gross_profit") or 0.0),
                upd,
            ])
            for it in items:
                detail_rows.append([
                    r["name"],
                    r.get("category") or "果切/拼盘",
                    it["fruit_name"],
                    f"¥{float(it['unit_price']):.2f} {it['price_unit_label']}",
                    f"{_fmt_num_compact(it['qty'])} {it['qty_unit_label']}",
                    float(it.get("process_loss_pct") or 0.0),
                    float(it.get("item_cost") or 0.0),
                ])
        _style_sheet(ws_summary, sum_headers, summary_rows, {5: "0.00", 6: "0.00", 7: "0.0", 8: "0.0", 9: "0.00"})
        _style_sheet(ws_detail, det_headers, detail_rows, {6: "0.0", 7: "0.00"})
        filename = f"{shop_name}_商品定价与配方表_{date.today().strftime('%Y%m%d')}.xlsx"
    else:
        ws_summary.title = "门店标准出品表"
        ws_detail.title = "标准配方明细表"
        sum_headers = ["单品名称", "分类", "规格说明", "原料明细摘要", "建议零售价(元)", "更新日期"]
        det_headers = ["单品名称", "分类", "原料名称", "标准用量", "备注"]
        for r in recipes:
            c = r.get("costing") or {}
            items = c.get("items") or []
            item_summary = " / ".join(
                f"{it['fruit_name']} {_fmt_num_compact(it['qty'])}{it['qty_unit_label']}"
                for it in items
            )
            spec_str = str(r.get("box_spec") or "")
            spec_sum = str(c.get("spec_summary") or "")
            full_spec = f"{spec_str} ({spec_sum})" if (spec_str and spec_sum) else (spec_str or spec_sum)
            upd = str(r.get("updated_at") or r.get("created_at") or "")[:10]
            summary_rows.append([
                r["name"],
                r.get("category") or "果切/拼盘",
                full_spec,
                item_summary,
                float(c.get("suggested_price") or 0.0),
                upd,
            ])
            for it in items:
                detail_rows.append([
                    r["name"],
                    r.get("category") or "果切/拼盘",
                    it["fruit_name"],
                    f"{_fmt_num_compact(it['qty'])} {it['qty_unit_label']}",
                    r.get("note") or "",
                ])
        _style_sheet(ws_summary, sum_headers, summary_rows, {5: "0.00"})
        _style_sheet(ws_detail, det_headers, detail_rows, {})
        filename = f"{shop_name}_标准制作配方表_{date.today().strftime('%Y%m%d')}.xlsx"

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue(), filename


# -------------------- Tab 2: Retail / Gift / Snack Pricing Items --------------------


def list_retail_pricing_items(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    rows = conn.execute("SELECT * FROM pricing_retail_items ORDER BY updated_at DESC, id DESC").fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        rd = dict(r)
        unit_cost = float(rd.get("unit_cost") or 0.0)
        pkg_cost = float(rd.get("packaging_cost") or 0.0)
        eff_cost = round(unit_cost + pkg_cost, 2)
        pm = str(rd.get("pricing_mode") or "margin")
        cp = rd.get("custom_price")
        metrics = compute_pricing_metrics(
            effective_cost=eff_cost,
            rate_mode="markup" if pm == "markup" else "margin",
            target_margin_pct=float(rd.get("target_margin_pct") or 50.0),
            target_markup_pct=float(rd.get("target_markup_pct") or 100.0),
            custom_price=float(cp) if (pm == "custom_price" and cp is not None) else None,
        )
        out.append(
            {
                "id": int(rd["id"]),
                "name": rd["name"],
                "category": normalize_retail_category(rd.get("category")),
                "unit_cost": round(unit_cost, 2),
                "packaging_cost": round(pkg_cost, 2),
                "effective_cost": eff_cost,
                "pricing_mode": metrics["pricing_mode"],
                "target_margin_pct": metrics["target_margin_pct"],
                "target_markup_pct": metrics["markup_pct"],
                "markup_pct": metrics["markup_pct"],
                "custom_price": round(float(cp), 2) if cp is not None else None,
                "suggested_price": metrics["suggested_price"],
                "gross_profit": metrics["gross_profit"],
                "is_below_cost": metrics["is_below_cost"],
                "note": rd.get("note") or "",
                "created_at": str(rd.get("created_at") or ""),
                "updated_at": str(rd.get("updated_at") or ""),
            }
        )
    return out


def create_retail_pricing_item(conn: sqlite3.Connection, data: dict[str, Any]) -> dict[str, Any]:
    name = str(data.get("name") or "").strip()
    if not name:
        raise ValueError("礼盒/零食名称不能为空")
    category = normalize_retail_category(data.get("category"))
    unit_cost = max(0.0, float(data.get("unit_cost") or 0.0))
    pkg_cost = max(0.0, float(data.get("packaging_cost") or 0.0))
    pm = str(data.get("pricing_mode") or "margin")
    if pm not in ("margin", "markup", "custom_price"):
        pm = "margin"
    cp = data.get("custom_price")
    cp_val = round(float(cp), 2) if (pm == "custom_price" and cp is not None and str(cp).strip() != "") else None
    metrics = compute_pricing_metrics(
        effective_cost=unit_cost + pkg_cost,
        rate_mode="markup" if pm == "markup" else "margin",
        target_margin_pct=min(99.0, max(0.0, float(data.get("target_margin_pct") or 50.0))),
        target_markup_pct=max(0.0, float(data.get("target_markup_pct") or 100.0)),
        custom_price=cp_val,
    )
    ts = now_str()
    try:
        cur = conn.execute(
            """
            INSERT INTO pricing_retail_items (
                name, category, unit_cost, packaging_cost, pricing_mode,
                target_margin_pct, target_markup_pct, custom_price, note, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                name,
                category,
                round(unit_cost, 2),
                round(pkg_cost, 2),
                metrics["pricing_mode"],
                min(99.0, max(0.0, float(metrics["target_margin_pct"]))),
                max(0.0, float(metrics["markup_pct"])),
                cp_val,
                str(data.get("note") or "").strip(),
                ts[:10],
                ts,
            ),
        )
    except sqlite3.IntegrityError as exc:
        raise ValueError(f"已存在同名礼盒/零食定价【{name}】") from exc
    rid = int(cur.lastrowid)
    return next(it for it in list_retail_pricing_items(conn) if it["id"] == rid)


def update_retail_pricing_item(conn: sqlite3.Connection, item_id: int, data: dict[str, Any]) -> dict[str, Any]:
    exists = conn.execute("SELECT id FROM pricing_retail_items WHERE id = ?", (item_id,)).fetchone()
    if not exists:
        raise KeyError("未找到指定礼盒/零食定价记录")
    name = str(data.get("name") or "").strip()
    if not name:
        raise ValueError("礼盒/零食名称不能为空")
    category = normalize_retail_category(data.get("category"))
    unit_cost = max(0.0, float(data.get("unit_cost") or 0.0))
    pkg_cost = max(0.0, float(data.get("packaging_cost") or 0.0))
    pm = str(data.get("pricing_mode") or "margin")
    if pm not in ("margin", "markup", "custom_price"):
        pm = "margin"
    cp = data.get("custom_price")
    cp_val = round(float(cp), 2) if (pm == "custom_price" and cp is not None and str(cp).strip() != "") else None
    metrics = compute_pricing_metrics(
        effective_cost=unit_cost + pkg_cost,
        rate_mode="markup" if pm == "markup" else "margin",
        target_margin_pct=min(99.0, max(0.0, float(data.get("target_margin_pct") or 50.0))),
        target_markup_pct=max(0.0, float(data.get("target_markup_pct") or 100.0)),
        custom_price=cp_val,
    )
    try:
        conn.execute(
            """
            UPDATE pricing_retail_items
            SET name = ?, category = ?, unit_cost = ?, packaging_cost = ?, pricing_mode = ?,
                target_margin_pct = ?, target_markup_pct = ?, custom_price = ?, note = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                name,
                category,
                round(unit_cost, 2),
                round(pkg_cost, 2),
                metrics["pricing_mode"],
                min(99.0, max(0.0, float(metrics["target_margin_pct"]))),
                max(0.0, float(metrics["markup_pct"])),
                cp_val,
                str(data.get("note") or "").strip(),
                now_str(),
                item_id,
            ),
        )
    except sqlite3.IntegrityError as exc:
        raise ValueError(f"已存在同名礼盒/零食定价【{name}】") from exc
    return next(it for it in list_retail_pricing_items(conn) if it["id"] == item_id)


def delete_retail_pricing_item(conn: sqlite3.Connection, item_id: int) -> bool:
    cur = conn.execute("DELETE FROM pricing_retail_items WHERE id = ?", (item_id,))
    return cur.rowcount > 0


# -------------------- JSON Full Backup Export / Import --------------------


def export_pricing_json(conn: sqlite3.Connection, shop_name: str = "TATA果物商店") -> tuple[bytes, str]:
    recipes_raw: list[dict[str, Any]] = []
    rows = conn.execute("SELECT id FROM fruit_cut_recipes ORDER BY created_at DESC, id DESC").fetchall()
    for row in rows:
        snap = _load_raw_recipe_snapshot(conn, int(row["id"]))
        if snap:
            recipes_raw.append(snap)
    retail_items = list_retail_pricing_items(conn)
    payload = {
        "schema_version": "4.2.0",
        "exported_at": now_str(),
        "shop_name": shop_name,
        "recipe_count": len(recipes_raw),
        "retail_count": len(retail_items),
        "recipes": recipes_raw,
        "retail_items": retail_items,
    }
    raw_bytes = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
    filename = f"{shop_name}_定价中心完整备份_{date.today().strftime('%Y%m%d')}.json"
    return raw_bytes, filename


def import_pricing_json(
    conn: sqlite3.Connection,
    payload: dict[str, Any],
    mode: str = "append",
    actor_user: dict[str, Any] | None = None,
) -> dict[str, Any]:
    if mode not in ("append", "overwrite"):
        raise ValueError("导入模式仅支持 append（仅追加）或 overwrite（按名称覆盖）")
    recipes = payload.get("recipes")
    retail_items = payload.get("retail_items")
    if recipes is None and retail_items is None:
        raise ValueError("备份文件格式无效：缺少 recipes 或 retail_items 字段")
    if recipes is not None and not isinstance(recipes, list):
        raise ValueError("备份文件 recipes 字段必须为数组")
    if retail_items is not None and not isinstance(retail_items, list):
        raise ValueError("备份文件 retail_items 字段必须为数组")

    created_recipes = 0
    updated_recipes = 0
    skipped_recipes = 0
    created_retail = 0
    updated_retail = 0
    skipped_retail = 0
    ts = now_str()

    for rec in (recipes or []):
        if not isinstance(rec, dict):
            skipped_recipes += 1
            continue
        r_name = str(rec.get("name") or "").strip()
        r_items = rec.get("items") or []
        if not r_name or not isinstance(r_items, list) or len(r_items) == 0:
            skipped_recipes += 1
            continue
        pm = str(rec.get("pricing_mode") or "margin")
        if pm not in ("margin", "markup", "custom_price"):
            pm = "margin"
        cp = rec.get("custom_price")
        cp_val = float(cp) if (pm == "custom_price" and cp is not None) else None
        calc = calculate_fruit_cut_bom(
            conn,
            items=r_items,
            packaging_cost=0.0,
            target_margin_pct=float(rec.get("target_margin_pct") or 50.0),
            rate_mode="markup" if pm == "markup" else "margin",
            target_markup_pct=float(rec.get("target_markup_pct") or 100.0),
            custom_price=cp_val,
        )
        stored_margin = min(99.0, max(0.0, float(calc["target_margin_pct"])))
        category = normalize_recipe_category(rec.get("category"))
        box_spec = str(rec.get("box_spec") or "标准果切盒").strip() or "标准果切盒"
        note = str(rec.get("note") or "").strip()

        existing = conn.execute("SELECT id FROM fruit_cut_recipes WHERE name = ?", (r_name,)).fetchone()
        if existing:
            if mode == "append":
                skipped_recipes += 1
                continue
            rid = int(existing["id"])
            snapshot_recipe_history(conn, rid, "UPDATE", actor_user)
            conn.execute(
                """
                UPDATE fruit_cut_recipes
                SET category = ?, box_spec = ?, packaging_cost = 0.0,
                    target_margin_pct = ?, pricing_mode = ?, custom_price = ?, note = ?, updated_at = ?
                WHERE id = ?
                """,
                (category, box_spec, stored_margin, pm, round(cp_val, 2) if cp_val is not None else None, note, ts, rid),
            )
            conn.execute("DELETE FROM fruit_cut_recipe_items WHERE recipe_id = ?", (rid,))
            insert_recipe_items(conn, rid, r_items)
            updated_recipes += 1
        else:
            created_at = str(rec.get("created_at") or ts[:10]) or ts[:10]
            cur = conn.execute(
                """
                INSERT INTO fruit_cut_recipes (
                    name, category, box_spec, packaging_cost, target_margin_pct,
                    pricing_mode, custom_price, note, created_at, updated_at
                ) VALUES (?, ?, ?, 0.0, ?, ?, ?, ?, ?, ?)
                """,
                (r_name, category, box_spec, stored_margin, pm, round(cp_val, 2) if cp_val is not None else None, note, created_at, ts),
            )
            insert_recipe_items(conn, int(cur.lastrowid), r_items)
            created_recipes += 1

    for it in (retail_items or []):
        if not isinstance(it, dict):
            skipped_retail += 1
            continue
        name = str(it.get("name") or "").strip()
        if not name:
            skipped_retail += 1
            continue
        existing = conn.execute("SELECT id FROM pricing_retail_items WHERE name = ?", (name,)).fetchone()
        if existing:
            if mode == "append":
                skipped_retail += 1
                continue
            update_retail_pricing_item(conn, int(existing["id"]), it)
            updated_retail += 1
        else:
            create_retail_pricing_item(conn, it)
            created_retail += 1

    return {
        "ok": True,
        "mode": mode,
        "created_recipes": created_recipes,
        "updated_recipes": updated_recipes,
        "skipped_recipes": skipped_recipes,
        "created_retail": created_retail,
        "updated_retail": updated_retail,
        "skipped_retail": skipped_retail,
    }
