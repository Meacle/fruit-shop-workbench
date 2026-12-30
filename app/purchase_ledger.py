from __future__ import annotations

import io
import math
import re
import sqlite3
from collections import Counter
from datetime import date, datetime
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from app.database import now_str

HEADERS = [
    "进货日期",
    "供货单位名称",
    "食品名称",
    "品种",
    "规格",
    "数量",
    "单价",
    "运费",
    "金额",
    "生产日期",
    "保质期限",
    "进货凭证编号",
    "供货商地址及联系方式",
]

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "purchaseDate": row["purchase_date"],
        "supplier": row["supplier"],
        "foodName": row["food_name"],
        "variety": row["variety"] or "",
        "spec": row["spec"] or "斤",
        "quantity": float(row["quantity"] or 0),
        "unitPrice": float(row["unit_price"] or 0),
        "freight": round(float(row["freight"] or 0), 2),
        "amount": round(float(row["amount"] or 0), 2),
        "prodDate": row["prod_date"] or "",
        "shelfLife": row["shelf_life"] or "",
        "receiptNo": row["receipt_no"] or "",
        "supplierContact": row["supplier_contact"] or "",
        "createdAt": row["created_at"] or "",
        "updatedAt": row["updated_at"] or "",
    }


def _parse_date_ok(raw: str) -> bool:
    if not DATE_RE.match(raw):
        return False
    try:
        date.fromisoformat(raw)
        return True
    except ValueError:
        return False


def validate_purchase_payload(data: Any) -> tuple[dict[str, Any] | None, str | None]:
    if not isinstance(data, dict):
        return None, "请求数据格式不正确"

    purchase_date = str(data.get("purchaseDate", "") or "").strip()
    supplier = str(data.get("supplier", "") or "").strip()
    food_name = str(data.get("foodName", "") or "").strip()
    spec = str(data.get("spec", "") or "").strip()

    if not _parse_date_ok(purchase_date):
        return None, "请填写正确的进货日期（YYYY-MM-DD）"
    if not supplier:
        return None, "请填写供货单位名称"
    if not food_name:
        return None, "请填写食品名称"
    for value, label in ((supplier, "供货单位"), (food_name, "食品名称"), (spec, "规格")):
        if len(value) > 120:
            return None, f"{label}内容过长"

    qty_raw = data.get("quantity")
    if qty_raw in (None, ""):
        return None, "数量必须大于 0"

    try:
        quantity = float(qty_raw)
        unit_price_raw = data.get("unitPrice")
        unit_price = float(unit_price_raw) if unit_price_raw not in (None, "") else 0.0
        freight_raw = data.get("freight")
        freight = float(freight_raw) if freight_raw not in (None, "") else 0.0
        amount_raw = data.get("amount")
        # 严格保护手动抹零/反推实付金额：只要显式传入非空 amount，绝不用 数量*单价+运费 覆盖
        if amount_raw not in (None, ""):
            amount = round(float(amount_raw), 2)
        else:
            amount = round(quantity * unit_price + freight, 2)
    except (TypeError, ValueError):
        return None, "数量、单价、运费、金额必须是有效数字"

    if not all(math.isfinite(x) for x in (quantity, unit_price, freight, amount)):
        return None, "数量、单价、运费、金额必须是有效数字"
    if quantity <= 0:
        return None, "数量必须大于 0"
    if unit_price < 0 or freight < 0 or amount < 0:
        return None, "单价、运费、金额不能为负数"
    if unit_price <= 0 and amount <= 0:
        return None, "单价与金额至少填写一项（需大于 0）"
    if quantity > 1e9 or unit_price > 1e9 or freight > 1e9 or amount > 1e12:
        return None, "数值超出合理范围"

    clean = {
        "purchase_date": purchase_date,
        "supplier": supplier,
        "food_name": food_name,
        "variety": str(data.get("variety", "") or "").strip()[:80],
        "spec": spec or "斤",
        "quantity": round(quantity, 4),
        "unit_price": round(unit_price, 4),
        "freight": round(freight, 2),
        "amount": round(amount, 2),
        "prod_date": str(data.get("prodDate", "") or "").strip()[:40],
        "shelf_life": str(data.get("shelfLife", "") or "").strip()[:80],
        "receipt_no": str(data.get("receiptNo", "") or "").strip()[:120],
        "supplier_contact": str(data.get("supplierContact", "") or "").strip()[:300],
    }
    return clean, None


def build_filter_where(
    start_date: str = "",
    end_date: str = "",
    supplier: str = "",
    food: str = "",
    variety: str = "",
) -> tuple[str, list[Any]]:
    clauses: list[str] = []
    params: list[Any] = []
    s_date = (start_date or "").strip()
    e_date = (end_date or "").strip()
    sup = (supplier or "").strip()
    fd = (food or "").strip()
    var = (variety or "").strip()

    if s_date and _parse_date_ok(s_date):
        clauses.append("purchase_date >= ?")
        params.append(s_date)
    if e_date and _parse_date_ok(e_date):
        clauses.append("purchase_date <= ?")
        params.append(e_date)
    if sup:
        clauses.append("supplier LIKE ?")
        params.append(f"%{sup}%")
    if fd:
        clauses.append("food_name LIKE ?")
        params.append(f"%{fd}%")
    if var:
        clauses.append("variety LIKE ?")
        params.append(f"%{var}%")

    where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
    return where, params


def list_purchase_records(
    conn: sqlite3.Connection,
    start_date: str = "",
    end_date: str = "",
    supplier: str = "",
    food: str = "",
    variety: str = "",
) -> dict[str, Any]:
    where, params = build_filter_where(
        start_date=start_date,
        end_date=end_date,
        supplier=supplier,
        food=food,
        variety=variety,
    )
    rows = conn.execute(
        f"SELECT * FROM purchase_ledger{where} ORDER BY purchase_date DESC, id DESC",
        params,
    ).fetchall()
    total_count = int(conn.execute("SELECT COUNT(*) FROM purchase_ledger").fetchone()[0])
    suppliers = [
        str(r[0])
        for r in conn.execute(
            "SELECT supplier FROM purchase_ledger GROUP BY supplier ORDER BY MAX(id) DESC LIMIT 30"
        ).fetchall()
    ]
    records = [row_to_dict(r) for r in rows]
    total_freight = round(sum(r["freight"] for r in records), 2)
    total_amount = round(sum(r["amount"] for r in records), 2)
    return {
        "records": records,
        "suppliers": suppliers,
        "totalCount": total_count,
        "filteredCount": len(records),
        "totalFreight": total_freight,
        "totalAmount": total_amount,
    }


def create_purchase_record(conn: sqlite3.Connection, data: Any) -> tuple[dict[str, Any] | None, str | None]:
    clean, err = validate_purchase_payload(data)
    if err or clean is None:
        return None, err or "参数校验失败"
    ts = now_str()
    cur = conn.execute(
        """
        INSERT INTO purchase_ledger (
            purchase_date, supplier, food_name, variety, spec,
            quantity, unit_price, freight, amount,
            prod_date, shelf_life, receipt_no, supplier_contact,
            created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            clean["purchase_date"],
            clean["supplier"],
            clean["food_name"],
            clean["variety"],
            clean["spec"],
            clean["quantity"],
            clean["unit_price"],
            clean["freight"],
            clean["amount"],
            clean["prod_date"],
            clean["shelf_life"],
            clean["receipt_no"],
            clean["supplier_contact"],
            ts,
            ts,
        ),
    )
    row = conn.execute("SELECT * FROM purchase_ledger WHERE id = ?", (cur.lastrowid,)).fetchone()
    return row_to_dict(row), None


def update_purchase_record(
    conn: sqlite3.Connection,
    record_id: int,
    data: Any,
) -> tuple[dict[str, Any] | None, str | None, bool]:
    clean, err = validate_purchase_payload(data)
    if err or clean is None:
        return None, err or "参数校验失败", False
    ts = now_str()
    cur = conn.execute(
        """
        UPDATE purchase_ledger SET
            purchase_date = ?, supplier = ?, food_name = ?, variety = ?, spec = ?,
            quantity = ?, unit_price = ?, freight = ?, amount = ?,
            prod_date = ?, shelf_life = ?, receipt_no = ?, supplier_contact = ?,
            updated_at = ?
        WHERE id = ?
        """,
        (
            clean["purchase_date"],
            clean["supplier"],
            clean["food_name"],
            clean["variety"],
            clean["spec"],
            clean["quantity"],
            clean["unit_price"],
            clean["freight"],
            clean["amount"],
            clean["prod_date"],
            clean["shelf_life"],
            clean["receipt_no"],
            clean["supplier_contact"],
            ts,
            record_id,
        ),
    )
    if cur.rowcount == 0:
        return None, "该记录已被删除或不存在", True
    row = conn.execute("SELECT * FROM purchase_ledger WHERE id = ?", (record_id,)).fetchone()
    return row_to_dict(row), None, False


def delete_purchase_record(conn: sqlite3.Connection, record_id: int) -> bool:
    cur = conn.execute("DELETE FROM purchase_ledger WHERE id = ?", (record_id,))
    return cur.rowcount > 0


def build_purchase_excel(
    conn: sqlite3.Connection,
    scope: str = "filtered",
    start_date: str = "",
    end_date: str = "",
    supplier: str = "",
    food: str = "",
    variety: str = "",
    shop_name: str = "TATA果物商店",
) -> tuple[bytes, str]:
    if scope == "all":
        where, params = "", []
    else:
        where, params = build_filter_where(
            start_date=start_date,
            end_date=end_date,
            supplier=supplier,
            food=food,
            variety=variety,
        )

    rows = conn.execute(
        f"SELECT * FROM purchase_ledger{where} ORDER BY purchase_date ASC, id ASC",
        params,
    ).fetchall()

    wb = Workbook()
    ws = wb.active
    ws.title = "食品进货台账"

    thin = Side(style="thin", color="000000")
    double_side = Side(style="double", color="000000")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    total_border = Border(left=thin, right=thin, top=double_side, bottom=thin)
    title_font = Font(name="微软雅黑", size=16, bold=True, color="000000")
    header_font = Font(name="微软雅黑", size=11, bold=True, color="000000")
    body_font = Font(name="微软雅黑", size=11, color="000000")
    total_font = Font(name="微软雅黑", size=11, bold=True, color="000000")
    header_fill = PatternFill(fill_type="solid", start_color="F2F2F2", end_color="F2F2F2")
    total_fill = PatternFill(fill_type="solid", start_color="F7F7F7", end_color="F7F7F7")
    center = Alignment(horizontal="center", vertical="center", wrap_text=True)
    left_wrap = Alignment(horizontal="left", vertical="center", wrap_text=True)
    right_align = Alignment(horizontal="right", vertical="center", wrap_text=True)

    # 第 1 行：大标题 A1:M1 合并（13 列）
    for col in range(1, 14):
        cell = ws.cell(row=1, column=col)
        cell.font = title_font
        cell.alignment = center
        cell.border = border
    ws.merge_cells("A1:M1")
    clean_shop = (shop_name or "TATA果物商店").strip() or "TATA果物商店"
    ws["A1"] = f"{clean_shop} - 食品进货台账"
    ws.row_dimensions[1].height = 36

    # 第 2 行：13 列表头
    for col, title in enumerate(HEADERS, start=1):
        cell = ws.cell(row=2, column=col, value=title)
        cell.font = header_font
        cell.fill = header_fill
        cell.alignment = center
        cell.border = border
    ws.row_dimensions[2].height = 30

    # 数据行（第 3 行起）
    total_qty = 0.0
    total_freight = 0.0
    total_amount = 0.0
    for idx, r in enumerate(rows, start=3):
        qty = float(r["quantity"] or 0)
        price = float(r["unit_price"] or 0)
        freight = round(float(r["freight"] or 0), 2)
        amt = round(float(r["amount"] or 0), 2)
        total_qty += qty
        total_freight += freight
        total_amount += amt
        values = [
            r["purchase_date"],
            r["supplier"],
            r["food_name"],
            r["variety"] or "",
            r["spec"] or "",
            qty,
            price,
            freight,
            amt,
            r["prod_date"] or "",
            r["shelf_life"] or "",
            r["receipt_no"] or "",
            r["supplier_contact"] or "",
        ]
        for col, val in enumerate(values, start=1):
            cell = ws.cell(row=idx, column=col, value=val)
            cell.font = body_font
            cell.border = border
            if col == 6:
                cell.alignment = right_align
                cell.number_format = "0.##"
            elif col in (7, 8, 9):
                cell.alignment = right_align
                cell.number_format = "0.00"
            elif col in (2, 3, 4, 13):
                cell.alignment = left_wrap
            else:
                cell.alignment = center

    # 底部合计行：无数据时也在第 3 行输出
    tr = max(len(rows) + 3, 3)
    for col in range(1, 14):
        cell = ws.cell(row=tr, column=col)
        cell.font = total_font
        cell.fill = total_fill
        cell.border = total_border
        cell.alignment = right_align if col in (6, 8, 9) else center
        if col == 6:
            cell.number_format = "0.##"
        elif col in (8, 9):
            cell.number_format = "0.00"
    ws.merge_cells(start_row=tr, start_column=1, end_row=tr, end_column=4)
    ws.cell(row=tr, column=1, value=f"合计（共 {len(rows)} 笔）")
    qty_cell = ws.cell(row=tr, column=6, value=round(total_qty, 4))
    qty_cell.number_format = "0.##"
    qty_cell.alignment = right_align
    freight_cell = ws.cell(row=tr, column=8, value=round(total_freight, 2))
    freight_cell.number_format = "0.00"
    freight_cell.alignment = right_align
    amt_cell = ws.cell(row=tr, column=9, value=round(total_amount, 2))
    amt_cell.number_format = "0.00"
    amt_cell.alignment = right_align
    ws.row_dimensions[tr].height = 26

    widths = [13, 26, 20, 16, 10, 11, 11, 11, 15, 13, 14, 20, 34]
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = w

    ws.freeze_panes = "A3"
    ws.page_setup.orientation = ws.ORIENTATION_LANDSCAPE
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.print_title_rows = "1:2"
    ws.print_options.horizontalCentered = True
    ws.page_margins.left = 0.25
    ws.page_margins.right = 0.25
    ws.page_margins.top = 0.45
    ws.page_margins.bottom = 0.45
    ws.page_margins.header = 0.2
    ws.page_margins.footer = 0.2
    ws.print_area = f"A1:M{tr}"

    buf = io.BytesIO()
    wb.save(buf)
    filename = f"TATA食品进货台账_{datetime.now().strftime('%Y%m%d')}_{'全部' if scope == 'all' else '筛选'}.xlsx"
    return buf.getvalue(), filename


def _record_fingerprint(rec: dict[str, Any]) -> tuple[Any, ...]:
    return (
        rec["purchase_date"],
        rec["supplier"],
        rec["food_name"],
        rec["variety"],
        rec["spec"],
        round(float(rec["quantity"]), 4),
        round(float(rec["freight"]), 2),
        round(float(rec["amount"]), 2),
    )


def import_purchase_backup_records(
    conn: sqlite3.Connection,
    payload: Any,
    mode: str = "if_empty",
) -> dict[str, Any]:
    if mode not in ("if_empty", "dedupe", "replace"):
        raise ValueError(f"不支持的导入模式: {mode}")

    if isinstance(payload, dict) and isinstance(payload.get("records"), list):
        raw_items = list(payload["records"])
    elif isinstance(payload, list):
        raw_items = list(payload)
    else:
        raise ValueError("备份 JSON 格式无效：需要包含 records 数组或直接为记录列表")

    def _sort_key(item: Any) -> tuple[int, str]:
        if isinstance(item, dict):
            rid = item.get("id")
            if isinstance(rid, (int, float)) and not isinstance(rid, bool):
                return (int(rid), str(item.get("purchaseDate", "")))
            if isinstance(rid, str) and rid.isdigit():
                return (int(rid), str(item.get("purchaseDate", "")))
            return (10**9, str(item.get("purchaseDate", "")))
        return (10**9, "")

    raw_items.sort(key=_sort_key)

    existing_count = int(conn.execute("SELECT COUNT(*) FROM purchase_ledger").fetchone()[0])
    if mode == "if_empty" and existing_count > 0:
        sums = conn.execute(
            "SELECT COUNT(*), COALESCE(ROUND(SUM(amount), 2), 0), COALESCE(ROUND(SUM(freight), 2), 0) FROM purchase_ledger"
        ).fetchone()
        return {
            "ok": True,
            "mode": mode,
            "imported": 0,
            "skipped": len(raw_items),
            "totalCount": int(sums[0]),
            "totalAmount": float(sums[1]),
            "totalFreight": float(sums[2]),
        }

    # 先校验全部记录，防止部分写入
    validated: list[tuple[dict[str, Any], str, str]] = []
    fallback_ts = now_str()
    for idx, item in enumerate(raw_items, start=1):
        clean, err = validate_purchase_payload(item)
        if err or clean is None:
            raise ValueError(f"第 {idx} 条记录校验失败：{err}")
        updated_at = str(item.get("updatedAt") or "").strip()[:40] or fallback_ts
        created_at = str(item.get("createdAt") or "").strip()[:40] or updated_at
        validated.append((clean, created_at, updated_at))

    if mode == "replace":
        conn.execute("DELETE FROM purchase_ledger")
        existing_fps: Counter[tuple[Any, ...]] = Counter()
    else:
        existing_rows = conn.execute(
            """
            SELECT purchase_date, supplier, food_name, variety, spec, quantity, freight, amount
            FROM purchase_ledger
            """
        ).fetchall()
        existing_fps = Counter(
            (
                r["purchase_date"],
                r["supplier"],
                r["food_name"],
                r["variety"] or "",
                r["spec"] or "斤",
                round(float(r["quantity"] or 0), 4),
                round(float(r["freight"] or 0), 2),
                round(float(r["amount"] or 0), 2),
            )
            for r in existing_rows
        )

    imported = 0
    skipped = 0
    for clean, created_at, updated_at in validated:
        if mode == "dedupe":
            fp = _record_fingerprint(clean)
            if existing_fps[fp] > 0:
                existing_fps[fp] -= 1
                skipped += 1
                continue
        conn.execute(
            """
            INSERT INTO purchase_ledger (
                purchase_date, supplier, food_name, variety, spec,
                quantity, unit_price, freight, amount,
                prod_date, shelf_life, receipt_no, supplier_contact,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                clean["purchase_date"],
                clean["supplier"],
                clean["food_name"],
                clean["variety"],
                clean["spec"],
                clean["quantity"],
                clean["unit_price"],
                clean["freight"],
                clean["amount"],
                clean["prod_date"],
                clean["shelf_life"],
                clean["receipt_no"],
                clean["supplier_contact"],
                created_at,
                updated_at,
            ),
        )
        imported += 1

    sums = conn.execute(
        "SELECT COUNT(*), COALESCE(ROUND(SUM(amount), 2), 0), COALESCE(ROUND(SUM(freight), 2), 0) FROM purchase_ledger"
    ).fetchone()
    return {
        "ok": True,
        "mode": mode,
        "imported": imported,
        "skipped": skipped,
        "totalCount": int(sums[0]),
        "totalAmount": float(sums[1]),
        "totalFreight": float(sums[2]),
    }
