from __future__ import annotations

import csv
import io
import re
import sqlite3
from datetime import datetime
from typing import Any

import openpyxl
import xlrd
from openpyxl.styles import Alignment, Font

EXCLUDED_ORDER_STATUS_TOKENS = ("取消", "退款", "退单", "已关闭", "无效")

MINIPROGRAM_TEMPLATE_INSTRUCTIONS = [
    "商品导入说明",
    "1.商品名称、商品主图，价格等字段为必填字段，排序是按升序排列的，即排序的数字越小显示越在前面",
    "2.商品一级分类可以填写分类id（此id为在系统后台添加的分类的id，若查不到此id对应的分类，会使用默认商品分类）和文字的分类名称（后台没有此分类时会自动创建分类），",
    "3.商品主图需要使用网络图片链接",
    "4.商品单位的默认值为份，包装费默认值为0，商品库存默认值为999；商品导入只导入商品的基本信息，请在商品导入完成后进入系统后台进行设置商品的规格、属性等信息",
]

MINIPROGRAM_TEMPLATE_HEADERS = [
    "一级分类",
    "商品名称",
    "商品简介",
    "商品主图",
    "商品单位",
    "价格",
    "包装费",
    "库存",
    "排序",
]


def _to_float(val: Any, default: float = 0.0) -> float:
    if val is None or val == "":
        return default
    if isinstance(val, (int, float)) and not isinstance(val, bool):
        return float(val)
    s = str(val).strip().replace(",", "").replace("¥", "").replace("￥", "")
    if not s:
        return default
    try:
        return float(s)
    except ValueError:
        return default


def _cell_str(val: Any) -> str:
    if val is None:
        return ""
    if isinstance(val, float) and val.is_integer():
        return str(int(val))
    return str(val).strip()


def extract_date_from_filename(filename: str) -> str | None:
    if not filename:
        return None
    m = re.search(r"(\d{4})[.\-/](\d{2})[.\-/](\d{2})", filename)
    if not m:
        return None
    return f"{m.group(1)}-{m.group(2)}-{m.group(3)}"


def read_table_rows(raw_bytes: bytes, filename: str = "") -> list[list[Any]]:
    if not raw_bytes:
        raise ValueError("上传的文件为空")

    # OLE2 BIFF (.xls) 魔数优先识别（兼容 WPS 导出或扩展名误标的 .xlsx）
    if raw_bytes[:8] == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1":
        wb = xlrd.open_workbook(file_contents=raw_bytes)
        if wb.nsheets == 0:
            raise ValueError("Excel 文件不包含任何工作表")
        sh = wb.sheet_by_index(0)
        return [[sh.cell_value(r, c) for c in range(sh.ncols)] for r in range(sh.nrows)]

    # OOXML (.xlsx)
    if raw_bytes[:2] == b"PK":
        wb = openpyxl.load_workbook(io.BytesIO(raw_bytes), data_only=True)
        ws = wb.active
        return [list(row) for row in ws.iter_rows(values_only=True)]

    # CSV 回退（UTF-8-SIG / GB18030）
    text = None
    for enc in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            text = raw_bytes.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        raise ValueError("无法识别文件编码，请上传 .xls / .xlsx / .csv 文件")
    reader = csv.reader(io.StringIO(text))
    return [list(row) for row in reader]


def _find_header_index(rows: list[list[Any]], required_tokens: tuple[str, ...]) -> tuple[int, list[str]]:
    for idx, row in enumerate(rows[:20]):
        headers = [_cell_str(c) for c in row]
        joined = " ".join(headers)
        if all(any(tok in h for h in headers) for tok in required_tokens) or all(tok in joined for tok in required_tokens):
            return idx, headers
    raise ValueError(f"未识别到包含字段 {required_tokens} 的表头行，请确认上传了正确的小程序报表")


def _col_index(headers: list[str], candidates: tuple[str, ...]) -> int | None:
    for cand in candidates:
        for i, h in enumerate(headers):
            if h.strip() == cand:
                return i
    for cand in candidates:
        for i, h in enumerate(headers):
            if cand in h:
                return i
    return None


def parse_miniprogram_order_report(raw_bytes: bytes, filename: str = "") -> dict[str, Any]:
    rows = read_table_rows(raw_bytes, filename)
    h_idx, headers = _find_header_index(rows, ("订单序号", "预计收入"))

    i_no = _col_index(headers, ("订单序号", "订单号"))
    i_src = _col_index(headers, ("订单来源", "渠道"))
    i_receivable = _col_index(headers, ("应收金额",))
    i_discount = _col_index(headers, ("优惠金额",))
    i_paid = _col_index(headers, ("实付金额",))
    i_fee = _col_index(headers, ("平台服务费", "服务费"))
    i_expected = _col_index(headers, ("预计收入",))
    i_status = _col_index(headers, ("订单状态", "状态"))

    orders: list[dict[str, Any]] = []
    valid_count = 0
    excluded_count = 0
    receivable_total = 0.0
    discount_total = 0.0
    paid_total = 0.0
    service_fee_total = 0.0
    expected_income_total = 0.0

    for row in rows[h_idx + 1 :]:
        if not row or not any(_cell_str(c) for c in row):
            continue
        order_no = _cell_str(row[i_no]) if i_no is not None and i_no < len(row) else ""
        if not order_no or order_no in ("合计", "总计"):
            continue
        status = _cell_str(row[i_status]) if i_status is not None and i_status < len(row) else ""
        source = _cell_str(row[i_src]) if i_src is not None and i_src < len(row) else ""
        receivable = round(_to_float(row[i_receivable]) if i_receivable is not None and i_receivable < len(row) else 0.0, 2)
        discount = round(_to_float(row[i_discount]) if i_discount is not None and i_discount < len(row) else 0.0, 2)
        paid = round(_to_float(row[i_paid]) if i_paid is not None and i_paid < len(row) else 0.0, 2)
        fee = round(_to_float(row[i_fee]) if i_fee is not None and i_fee < len(row) else 0.0, 2)
        expected = round(_to_float(row[i_expected]) if i_expected is not None and i_expected < len(row) else paid - fee, 2)

        excluded = any(tok in status for tok in EXCLUDED_ORDER_STATUS_TOKENS)
        if excluded:
            excluded_count += 1
        else:
            valid_count += 1
            receivable_total += receivable
            discount_total += discount
            paid_total += paid
            service_fee_total += fee
            expected_income_total += expected

        orders.append(
            {
                "order_no": order_no,
                "source": source,
                "receivable": receivable,
                "discount": discount,
                "paid": paid,
                "service_fee": fee,
                "expected_income": expected,
                "status": status,
                "excluded": excluded,
            }
        )

    return {
        "ok": True,
        "filename": filename,
        "detected_date": extract_date_from_filename(filename),
        "valid_count": valid_count,
        "excluded_count": excluded_count,
        "receivable_total": round(receivable_total, 2),
        "discount_total": round(discount_total, 2),
        "paid_total": round(paid_total, 2),
        "service_fee_total": round(service_fee_total, 2),
        "expected_income_total": round(expected_income_total, 2),
        "orders": orders,
    }


def _match_unit_cost(conn: sqlite3.Connection, product_name: str) -> tuple[float, str, str]:
    """按优先级自动匹配单件成本：果切配方 -> 零食库 -> 进货台账最近单价 -> 成本对照表。"""
    from app.ledger import calculate_fruit_cut_bom

    key = product_name.strip()
    key_lower = key.lower()

    # 1. 果切配方库
    rec_rows = conn.execute("SELECT id, name, packaging_cost, target_margin_pct FROM fruit_cut_recipes").fetchall()
    for r in rec_rows:
        if str(r["name"] or "").strip().lower() == key_lower:
            raw_items = [
                dict(it)
                for it in conn.execute(
                    "SELECT * FROM fruit_cut_recipe_items WHERE recipe_id = ? ORDER BY id ASC",
                    (r["id"],),
                ).fetchall()
            ]
            if raw_items:
                calc = calculate_fruit_cut_bom(
                    conn,
                    items=raw_items,
                    packaging_cost=0.0,
                    target_margin_pct=float(r["target_margin_pct"] or 50.0),
                )
                return round(float(calc["total_cost"]), 2), "recipe", f"果切配方:{r['name']}"

    # 2. 零食商品库
    snack = conn.execute(
        "SELECT name, cost_price FROM snack_products WHERE LOWER(TRIM(name)) = ? LIMIT 1",
        (key_lower,),
    ).fetchone()
    if snack and float(snack["cost_price"] or 0) > 0:
        return round(float(snack["cost_price"]), 2), "snack", f"零食库:{snack['name']}"

    # 3. 食品进货台账最近一条匹配单价
    pl_rows = conn.execute(
        """
        SELECT food_name, variety, unit_price, amount, quantity, spec, purchase_date
        FROM purchase_ledger
        ORDER BY purchase_date DESC, id DESC
        """
    ).fetchall()
    for pl in pl_rows:
        fn = str(pl["food_name"] or "").strip()
        vr = str(pl["variety"] or "").strip()
        combined = f"{fn} {vr}".strip()
        if fn.lower() == key_lower or (vr and combined.lower() == key_lower):
            u_price = float(pl["unit_price"] or 0)
            if u_price <= 0 and float(pl["quantity"] or 0) > 0:
                u_price = float(pl["amount"] or 0) / float(pl["quantity"])
            return round(u_price, 2), "purchase_ledger", f"进货台账({pl['purchase_date']}/{pl['spec']})"

    # 4. 已记住的手动成本对照表
    cm = conn.execute(
        "SELECT unit_cost, source FROM product_cost_map WHERE LOWER(TRIM(product_name)) = ? LIMIT 1",
        (key_lower,),
    ).fetchone()
    if cm:
        return round(float(cm["unit_cost"] or 0), 2), "cost_map", "已记忆成本"

    return 0.0, "unmatched", "未匹配，请填入单件成本"


def parse_miniprogram_sales_report(
    conn: sqlite3.Connection,
    raw_bytes: bytes,
    filename: str = "",
) -> dict[str, Any]:
    rows = read_table_rows(raw_bytes, filename)
    h_idx, headers = _find_header_index(rows, ("商品名称", "销量"))

    i_rank = _col_index(headers, ("排名",))
    i_cat = _col_index(headers, ("商品分类", "分类"))
    i_name = _col_index(headers, ("商品名称", "名称"))
    i_qty = _col_index(headers, ("销量", "销售数量"))
    i_sales = _col_index(headers, ("销售额(元)", "销售额（元）", "销售额"))

    items: list[dict[str, Any]] = []
    total_qty = 0.0
    total_sales_amount = 0.0
    total_goods_cost = 0.0
    matched_count = 0
    unmatched_count = 0

    for row in rows[h_idx + 1 :]:
        if not row or not any(_cell_str(c) for c in row):
            continue
        name = _cell_str(row[i_name]) if i_name is not None and i_name < len(row) else ""
        if not name or name in ("合计", "总计"):
            continue
        qty = _to_float(row[i_qty]) if i_qty is not None and i_qty < len(row) else 0.0
        if qty <= 0:
            continue
        category = _cell_str(row[i_cat]) if i_cat is not None and i_cat < len(row) else ""
        sales_amt = round(_to_float(row[i_sales]) if i_sales is not None and i_sales < len(row) else 0.0, 2)
        rank_val = _cell_str(row[i_rank]) if i_rank is not None and i_rank < len(row) else ""

        unit_cost, cost_source, source_label = _match_unit_cost(conn, name)
        matched = cost_source != "unmatched"
        if matched:
            matched_count += 1
        else:
            unmatched_count += 1

        line_cost = round(qty * unit_cost, 2)
        line_profit = round(sales_amt - line_cost, 2)
        total_qty += qty
        total_sales_amount += sales_amt
        total_goods_cost += line_cost

        items.append(
            {
                "rank": rank_val,
                "category": category,
                "product_name": name,
                "qty": round(qty, 4),
                "sales_amount": sales_amt,
                "unit_cost": unit_cost,
                "cost_source": cost_source,
                "source_label": source_label,
                "matched": matched,
                "line_cost": line_cost,
                "line_profit": line_profit,
            }
        )

    total_sales_amount = round(total_sales_amount, 2)
    total_goods_cost = round(total_goods_cost, 2)
    total_gross_profit = round(total_sales_amount - total_goods_cost, 2)
    gross_margin_pct = round((total_gross_profit / total_sales_amount) * 100.0, 2) if total_sales_amount > 0 else 0.0

    return {
        "ok": True,
        "filename": filename,
        "detected_date": extract_date_from_filename(filename),
        "total_qty": round(total_qty, 4),
        "total_sales_amount": total_sales_amount,
        "total_goods_cost": total_goods_cost,
        "total_gross_profit": total_gross_profit,
        "gross_margin_pct": gross_margin_pct,
        "matched_count": matched_count,
        "unmatched_count": unmatched_count,
        "items": items,
    }


def build_miniprogram_product_template_xlsx(
    products: list[dict[str, Any]],
    default_image_url: str = "",
) -> tuple[bytes, str]:
    """严格按照小程序后台《商品导入模板》结构生成 9 列 .xlsx 文件（体积须小于 200KB）。"""
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Sheet1"

    note_font = Font(name="微软雅黑", size=10, color="333333")
    title_font = Font(name="微软雅黑", size=12, bold=True, color="000000")
    header_font = Font(name="微软雅黑", size=10, bold=True, color="000000")
    body_font = Font(name="微软雅黑", size=10, color="000000")
    wrap_left = Alignment(horizontal="left", vertical="center", wrap_text=True)
    center = Alignment(horizontal="center", vertical="center")

    for row_idx, text in enumerate(MINIPROGRAM_TEMPLATE_INSTRUCTIONS, start=1):
        ws.merge_cells(start_row=row_idx, start_column=1, end_row=row_idx, end_column=9)
        cell = ws.cell(row=row_idx, column=1, value=text)
        cell.font = title_font if row_idx == 1 else note_font
        cell.alignment = wrap_left
        ws.row_dimensions[row_idx].height = 24 if row_idx == 1 else 20

    for col_idx, h in enumerate(MINIPROGRAM_TEMPLATE_HEADERS, start=1):
        c = ws.cell(row=6, column=col_idx, value=h)
        c.font = header_font
        c.alignment = center
    ws.row_dimensions[6].height = 24

    fallback_img = (default_image_url or "").strip()
    for offset, prod in enumerate(products, start=7):
        cat = str(prod.get("category") or "零食").strip() or "零食"
        name = str(prod.get("name") or "").strip()
        summary = str(prod.get("summary") or prod.get("spec") or "").strip()
        img = str(prod.get("image_url") or "").strip() or fallback_img
        unit = str(prod.get("unit") or "份").strip() or "份"
        price = round(float(prod.get("retail_price") or 0.0), 2)
        pkg_fee = round(float(prod.get("packaging_fee") or 0.0), 2)
        raw_stock = float(prod.get("total_stock") if prod.get("total_stock") is not None else prod.get("stock", 0))
        stock_val = int(round(raw_stock)) if raw_stock > 0 else 999
        sort_order = int(prod.get("sort_order") if prod.get("sort_order") is not None else 100)

        row_vals = [cat, name, summary, img, unit, price, pkg_fee, stock_val, sort_order]
        for col_idx, v in enumerate(row_vals, start=1):
            cell = ws.cell(row=offset, column=col_idx, value=v)
            cell.font = body_font

    widths = [16, 22, 24, 48, 10, 10, 10, 10, 8]
    for col_idx, w in enumerate(widths, start=1):
        ws.column_dimensions[openpyxl.utils.get_column_letter(col_idx)].width = w

    buf = io.BytesIO()
    wb.save(buf)
    data = buf.getvalue()
    if len(data) > 200 * 1024:
        raise ValueError(f"生成的导入模板超过小程序 200KB 上限（当前 {len(data)/1024:.1f}KB），请筛选后分批导出")

    filename = f"小程序商品导入模板_{datetime.now().strftime('%Y%m%d')}.xlsx"
    return data, filename
