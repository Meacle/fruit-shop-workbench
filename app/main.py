from __future__ import annotations

import csv
import io
import os
import re
import sqlite3
import tempfile
import threading
import webbrowser
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import quote

from fastapi import Body, FastAPI, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from app.auth import (
    PERMISSION_TREE,
    ROLE_PRESETS,
    SESSION_COOKIE_NAME,
    authenticate_user,
    change_own_password,
    clear_all_sessions,
    create_user,
    delete_user,
    get_user_by_session_token,
    has_default_admin_pending_change,
    list_audit_logs,
    list_users,
    reset_user_password,
    resolve_required_permission,
    revoke_session_token,
    revoke_user_sessions,
    update_user,
    write_audit_log,
)

from app.database import (
    BACKUP_DIR,
    DB_PATH,
    ROOT_DIR,
    create_db_backup,
    get_db,
    get_settings,
    init_schema,
    now_str,
    restore_db_from_file,
    update_settings,
)
from app.ledger import (
    calculate_dynamic_pricing,
    calculate_fruit_cut_bom,
    get_dashboard_summary,
    get_latest_purchase_price_map,
    get_monthly_pnl,
    list_expiring_batches,
    list_fruit_cut_recipes,
    preview_daily_settlement,
    save_daily_settlement,
    sync_settlement_after_member_tx,
)
from app.miniprogram import (
    build_miniprogram_product_template_xlsx,
    parse_miniprogram_order_report,
    parse_miniprogram_sales_report,
)
from app.purchase_ledger import (
    build_purchase_excel,
    create_purchase_record,
    delete_purchase_record,
    import_purchase_backup_records,
    list_purchase_records,
    update_purchase_record,
)
from app.snacks import (
    consume_snack_batch,
    delete_snack_product,
    import_snacks_from_spreadsheet,
    list_snack_overview,
    lookup_snack_by_barcode,
    stock_in_snack,
    update_snack_product,
)
from app.scraper import (
    compute_jin_price,
    fetch_lingjiatang_live,
    generate_mock_market_rows,
    parse_market_csv_text,
    upsert_market_rows,
)
from app.seed import reload_demo_data, reset_and_clear_demo_data, seed_if_empty
from app.updater import (
    APP_VERSION,
    apply_hot_update,
    check_remote_update,
    get_local_version_info,
    parse_github_repo,
)

STATIC_DIR = ROOT_DIR / "static"


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_schema()
    seed_if_empty()
    with get_db() as conn:
        clear_all_sessions(conn)
    open_url = os.environ.get("OPEN_BROWSER", "").strip()
    if open_url:
        threading.Timer(0.8, lambda: webbrowser.open(open_url)).start()
    yield


app = FastAPI(
    title="TATA果物商店 · 本地经营工作台",
    version=APP_VERSION,
    lifespan=lifespan,
)


def _apply_cache_headers(path: str, response: Response) -> Response:
    if path == "/" or path.startswith("/static/js/") or path.startswith("/static/css/"):
        response.headers["Cache-Control"] = "no-cache"
    elif path.startswith("/api/auth/") or path.startswith("/api/admin/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.middleware("http")
async def enforce_auth_and_cache_headers(request: Request, call_next):
    path = request.url.path
    req_perm = resolve_required_permission(request.method, path)
    if req_perm is not None:
        raw_token = request.cookies.get(SESSION_COOKIE_NAME)
        with get_db() as conn:
            user = get_user_by_session_token(conn, raw_token)
        if not user:
            return _apply_cache_headers(
                path,
                JSONResponse(
                    status_code=401,
                    content={"detail": "请先登录账号", "code": "UNAUTHORIZED"},
                ),
            )
        if user["must_change_password"] and req_perm != "AUTH_ALLOW_PWD_CHANGE":
            return _apply_cache_headers(
                path,
                JSONResponse(
                    status_code=403,
                    content={"detail": "首次登录必须先修改初始密码", "code": "PASSWORD_CHANGE_REQUIRED"},
                ),
            )
        if req_perm == "ADMIN_ONLY" and user["role"] != "admin":
            return _apply_cache_headers(
                path,
                JSONResponse(
                    status_code=403,
                    content={"detail": "仅管理员账号可访问该功能", "code": "FORBIDDEN"},
                ),
            )
        if isinstance(req_perm, tuple) and user["role"] != "admin":
            user_perms = set(user["permissions"])
            if not user_perms.intersection(req_perm):
                return _apply_cache_headers(
                    path,
                    JSONResponse(
                        status_code=403,
                        content={
                            "detail": "当前账号缺少操作权限，请联系管理员配置",
                            "code": "FORBIDDEN",
                            "required": list(req_perm),
                        },
                    ),
                )
        request.state.user = user
        request.state.session_token = raw_token

    response = await call_next(request)
    return _apply_cache_headers(path, response)


app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


# -------------------- Pydantic Schemas --------------------


class MarketRefreshReq(BaseModel):
    days: int = Field(default=1, ge=1, le=14)
    keyword: str = ""


class MarketCsvImportReq(BaseModel):
    csv_text: str
    default_date: str | None = None


class MarketFavoriteReq(BaseModel):
    name: str
    favorite: bool | None = None


class MemberCreateReq(BaseModel):
    name: str
    phone: str
    note: str = ""
    initial_recharge: float = Field(default=0.0, ge=0.0)
    payment_method: str = "微信收款码"


class MemberTxReq(BaseModel):
    member_id: int
    tx_type: str = Field(pattern="^(RECHARGE|CONSUME)$")
    amount: float = Field(gt=0.0)
    tx_date: str | None = None
    payment_method: str = ""
    note: str = ""


class SettlementSaveReq(BaseModel):
    settle_date: str
    alipay_in: float = Field(default=0.0, ge=0.0)
    wechat_in: float = Field(default=0.0, ge=0.0)
    cash_in: float = Field(default=0.0, ge=0.0)
    miniprogram_in: float = Field(default=0.0, ge=0.0)
    goods_cost: float = Field(default=0.0, ge=0.0)
    cost_source: str = "manual"
    sales_report_json: str = ""
    order_report_json: str = ""
    operator: str = "店长"
    note: str = ""


class PricingCalcReq(BaseModel):
    mode: str = Field(default="bulk_fruit", pattern="^(bulk_fruit|snack_gift)$")
    rate_mode: str = Field(default="margin", pattern="^(margin|markup)$")
    unit_cost: float = Field(ge=0.0)
    loss_rate_pct: float = Field(default=8.0, ge=0.0, lt=95.0)
    packaging_cost: float = Field(default=0.0, ge=0.0)
    target_margin_pct: float = Field(default=45.0, ge=0.0, le=99.0)
    target_markup_pct: float = Field(default=100.0, ge=0.0)
    custom_price: float | None = Field(default=None, ge=0.0)


class BomItemInput(BaseModel):
    fruit_name: str
    market_fruit_name: str = ""
    grams: float = Field(gt=0.0)
    price_per_kg: float = Field(default=0.0, ge=0.0)
    use_market_price: bool = False
    price_source: str = Field(default="manual", pattern="^(manual|purchase|market)$")
    process_loss_pct: float = Field(default=15.0, ge=0.0, lt=95.0)


class BomCalcReq(BaseModel):
    items: list[BomItemInput] = Field(default_factory=list)
    packaging_cost: float = Field(default=0.0, ge=0.0)
    rate_mode: str = Field(default="margin", pattern="^(margin|markup)$")
    target_margin_pct: float = Field(default=50.0, ge=0.0, le=99.0)
    target_markup_pct: float = Field(default=100.0, ge=0.0)
    custom_price: float | None = Field(default=None, ge=0.0)


class BomRecipeSaveReq(BaseModel):
    name: str
    box_spec: str = "标准果切盒"
    packaging_cost: float = Field(default=0.0, ge=0.0)
    pricing_mode: str = Field(default="margin", pattern="^(margin|markup|custom_price)$")
    target_margin_pct: float = Field(default=50.0, ge=0.0, le=99.0)
    target_markup_pct: float = Field(default=100.0, ge=0.0)
    custom_price: float | None = Field(default=None, ge=0.0)
    note: str = ""
    items: list[BomItemInput] = Field(min_length=1)


class LossPresetSaveReq(BaseModel):
    fruit_name: str
    loss_pct: float = Field(ge=0.0, lt=95.0)
    raw_grams: float = Field(default=0.0, ge=0.0)
    net_grams: float = Field(default=0.0, ge=0.0)


class ProductCostSaveReq(BaseModel):
    product_name: str
    category: str = ""
    unit_cost: float = Field(ge=0.0)


class SnackBatchConsumeReq(BaseModel):
    used_qty: float | None = None
    mark_cleared: bool = True


class BatchCreateReq(BaseModel):
    item_name: str
    category: str = Field(pattern="^(水果|果切|零食|包材)$")
    weight_qty: float = Field(gt=0.0)
    unit: str = "斤"
    unit_cost: float = Field(ge=0.0)
    purchase_date: str | None = None
    shelf_life_days: int = Field(default=3, ge=1, le=1000)
    note: str = ""


class BatchConsumeReq(BaseModel):
    used_qty: float | None = None
    mark_cleared: bool = True


class ShrinkageCreateReq(BaseModel):
    batch_id: int
    loss_qty: float = Field(gt=0.0)
    loss_date: str | None = None
    reason: str = "熟度过高/磕碰烂果"


class MonthlyExpenseReq(BaseModel):
    month: str = Field(pattern=r"^\d{4}-\d{2}$")
    rent: float = Field(default=833.0, ge=0.0)
    elec_kwh: float = Field(default=0.0, ge=0.0)
    elec_rate: float = Field(default=0.70, ge=0.0)
    water_cost: float = Field(default=0.0, ge=0.0)
    full_time_salary: float = Field(default=0.0, ge=0.0)
    part_time_labor: float = Field(default=0.0, ge=0.0)
    misc_cost: float = Field(default=0.0, ge=0.0)
    note: str = ""


class SettingsUpdateReq(BaseModel):
    shop_name: str | None = None
    elec_unit_price: float | None = Field(default=None, ge=0.0)
    default_rent: float | None = Field(default=None, ge=0.0)
    shrinkage_warn_ratio: float | None = Field(default=None, gt=0.0, lt=1.0)
    snack_warn_yellow_days: int | None = Field(default=None, ge=1, le=365)
    snack_warn_red_days: int | None = Field(default=None, ge=1, le=365)
    miniprogram_default_image_url: str | None = None


class ClearDemoReq(BaseModel):
    keep_market_prices: bool = True
    keep_recipes: bool = True


class UpdateConfigReq(BaseModel):
    update_repo_url: str | None = None
    update_branch: str | None = None
    update_proxy: str | None = None


class UpdateApplyReq(BaseModel):
    allow_stash: bool = False


# -------------------- Page & System Health --------------------


@app.get("/", include_in_schema=False)
def serve_index() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/api/health")
def health_check(request: Request) -> dict[str, Any]:
    raw_token = request.cookies.get(SESSION_COOKIE_NAME)
    authed = False
    if raw_token:
        with get_db() as conn:
            authed = get_user_by_session_token(conn, raw_token) is not None
    if not authed:
        return {
            "status": "ok",
            "server_time": now_str(),
        }
    db_size_kb = round(DB_PATH.stat().st_size / 1024.0, 1) if DB_PATH.exists() else 0.0
    return {
        "status": "ok",
        "db_file": DB_PATH.name,
        "db_size_kb": db_size_kb,
        "server_time": now_str(),
    }


# -------------------- Module 1: Comprehensive Dashboard --------------------


@app.get("/api/dashboard")
def api_dashboard() -> dict[str, Any]:
    with get_db() as conn:
        return get_dashboard_summary(conn)


# -------------------- Module 2: Lingjiatang Market Tracker (Preserved) --------------------


@app.get("/api/market/prices")
def api_market_prices(
    price_date: str = "",
    search: str = "",
    favorites_only: bool = False,
) -> dict[str, Any]:
    with get_db() as conn:
        dates = [
            r[0]
            for r in conn.execute(
                "SELECT DISTINCT price_date FROM market_prices ORDER BY price_date DESC LIMIT 30"
            ).fetchall()
        ]
        active_date = price_date.strip() or (dates[0] if dates else date.today().isoformat())
        fav_set = {r[0] for r in conn.execute("SELECT name FROM market_favorites").fetchall()}

        sql = "SELECT * FROM market_prices WHERE price_date = ?"
        params: list[Any] = [active_date]
        if search.strip():
            sql += " AND name LIKE ?"
            params.append(f"%{search.strip()}%")
        rows = conn.execute(sql, params).fetchall()

        prev_date_row = conn.execute(
            "SELECT MAX(price_date) FROM market_prices WHERE price_date < ?",
            (active_date,),
        ).fetchone()
        prev_date = prev_date_row[0] if prev_date_row else None
        prev_map: dict[str, float] = {}
        if prev_date:
            prev_map = {
                r["name"]: float(r["max_price"])
                for r in conn.execute(
                    "SELECT name, max_price FROM market_prices WHERE price_date = ?",
                    (prev_date,),
                ).fetchall()
            }

        items: list[dict[str, Any]] = []
        for r in rows:
            is_fav = r["name"] in fav_set
            if favorites_only and not is_fav:
                continue
            max_p = float(r["max_price"])
            prev_max = prev_map.get(r["name"])
            delta_kg = round(max_p - prev_max, 2) if prev_max is not None else None
            items.append(
                {
                    "id": r["id"],
                    "name": r["name"],
                    "category": r["category"],
                    "min_price": round(float(r["min_price"]), 2),
                    "avg_price": round(float(r["avg_price"]), 2),
                    "max_price": round(max_p, 2),
                    "max_price_jin": compute_jin_price(max_p, r["spec"]),
                    "max_price_gram": round(max_p / 1000.0, 4),
                    "avg_price_jin": compute_jin_price(float(r["avg_price"]), r["spec"]),
                    "spec": r["spec"],
                    "price_date": r["price_date"],
                    "source": r["source"],
                    "updated_at": r["updated_at"],
                    "is_favorite": is_fav,
                    "delta_max_kg": delta_kg,
                }
            )

        items.sort(key=lambda x: (0 if x["is_favorite"] else 1, -x["max_price"], x["name"]))
        total_records = conn.execute("SELECT COUNT(*) FROM market_prices").fetchone()[0]

        return {
            "active_date": active_date,
            "prev_date": prev_date,
            "available_dates": dates,
            "total_cached_records": total_records,
            "count": len(items),
            "items": items,
        }


@app.get("/api/market/history")
def api_market_history(name: str = Query(..., min_length=1)) -> dict[str, Any]:
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT price_date, min_price, avg_price, max_price, spec, source
            FROM market_prices
            WHERE name = ?
            ORDER BY price_date ASC
            LIMIT 60
            """,
            (name.strip(),),
        ).fetchall()
        points = [
            {
                "price_date": r["price_date"],
                "min_price": round(float(r["min_price"]), 2),
                "avg_price": round(float(r["avg_price"]), 2),
                "max_price": round(float(r["max_price"]), 2),
                "max_price_jin": compute_jin_price(float(r["max_price"]), r["spec"]),
                "spec": r["spec"],
                "source": r["source"],
            }
            for r in rows
        ]
        return {"name": name.strip(), "points": points}


@app.post("/api/market/refresh")
def api_market_refresh(req: MarketRefreshReq) -> dict[str, Any]:
    with get_db() as conn:
        return fetch_lingjiatang_live(conn, days=req.days, keyword=req.keyword)


@app.post("/api/market/load-mock")
def api_market_load_mock() -> dict[str, Any]:
    with get_db() as conn:
        rows = generate_mock_market_rows(anchor_date=date.today() - timedelta(days=1), days=7)
        saved = upsert_market_rows(conn, rows)
        latest = max(r["price_date"] for r in rows)
        return {
            "ok": True,
            "source": "mock",
            "saved_count": saved,
            "latest_date": latest,
            "message": f"已加载近 7 日凌家塘模拟果品行情（共 {saved} 条，最新日期 {latest}）",
        }


@app.post("/api/market/import-csv")
def api_market_import_csv(req: MarketCsvImportReq) -> dict[str, Any]:
    try:
        rows = parse_market_csv_text(req.csv_text, default_date=req.default_date)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    with get_db() as conn:
        saved = upsert_market_rows(conn, rows)
        latest = max(r["price_date"] for r in rows)
        return {
            "ok": True,
            "source": "manual",
            "saved_count": saved,
            "latest_date": latest,
            "message": f"成功导入 {saved} 条果品行情数据（日期 {latest}）",
        }


@app.post("/api/market/favorite")
def api_market_favorite(req: MarketFavoriteReq) -> dict[str, Any]:
    fruit_name = req.name.strip()
    if not fruit_name:
        raise HTTPException(status_code=400, detail="果品名称不能为空")
    with get_db() as conn:
        exists = conn.execute("SELECT 1 FROM market_favorites WHERE name = ?", (fruit_name,)).fetchone()
        target_state = (not bool(exists)) if req.favorite is None else req.favorite
        if target_state:
            conn.execute(
                "INSERT OR IGNORE INTO market_favorites (name, created_at) VALUES (?, ?)",
                (fruit_name, now_str()),
            )
        else:
            conn.execute("DELETE FROM market_favorites WHERE name = ?", (fruit_name,))
        return {"name": fruit_name, "is_favorite": target_state}


# -------------------- NEW Module: Fruit Cut BOM Costing --------------------


@app.get("/api/fruit-cut/recipes")
def api_list_fruit_cut_recipes() -> dict[str, Any]:
    with get_db() as conn:
        recipes = list_fruit_cut_recipes(conn)
        return {"count": len(recipes), "recipes": recipes}


@app.get("/api/fruit-cut/purchase-prices")
def api_fruit_cut_purchase_prices() -> dict[str, Any]:
    with get_db() as conn:
        items = get_latest_purchase_price_map(conn)
        return {"count": len(items), "items": items}


@app.get("/api/fruit-cut/loss-presets")
def api_list_loss_presets() -> dict[str, Any]:
    with get_db() as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM fruit_loss_presets ORDER BY CASE WHEN source='measured' THEN 0 ELSE 1 END, fruit_name ASC"
            ).fetchall()
        ]
        return {"count": len(rows), "presets": rows}


@app.post("/api/fruit-cut/loss-presets")
def api_save_loss_preset(req: LossPresetSaveReq) -> dict[str, Any]:
    name = req.fruit_name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="水果名称不能为空")
    with get_db() as conn:
        src = "measured" if (req.raw_grams > 0 and req.net_grams > 0) else "manual"
        conn.execute(
            """
            INSERT INTO fruit_loss_presets (fruit_name, loss_pct, source, raw_grams, net_grams, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(fruit_name) DO UPDATE SET
                loss_pct = excluded.loss_pct,
                source = excluded.source,
                raw_grams = excluded.raw_grams,
                net_grams = excluded.net_grams,
                updated_at = excluded.updated_at
            """,
            (name, round(req.loss_pct, 1), src, round(req.raw_grams, 1), round(req.net_grams, 1), now_str()),
        )
        row = dict(conn.execute("SELECT * FROM fruit_loss_presets WHERE fruit_name = ?", (name,)).fetchone())
        return {"ok": True, "preset": row}


@app.post("/api/fruit-cut/calculate")
def api_calculate_fruit_cut_bom(req: BomCalcReq) -> dict[str, Any]:
    with get_db() as conn:
        try:
            return calculate_fruit_cut_bom(
                conn,
                items=[i.model_dump() for i in req.items],
                packaging_cost=0.0,
                target_margin_pct=req.target_margin_pct,
                rate_mode=req.rate_mode,
                target_markup_pct=req.target_markup_pct,
                custom_price=req.custom_price,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/fruit-cut/recipes")
def api_create_fruit_cut_recipe(req: BomRecipeSaveReq) -> dict[str, Any]:
    r_name = req.name.strip()
    if not r_name:
        raise HTTPException(status_code=400, detail="果切配方名称不能为空")
    with get_db() as conn:
        try:
            calc = calculate_fruit_cut_bom(
                conn,
                items=[i.model_dump() for i in req.items],
                packaging_cost=0.0,
                target_margin_pct=req.target_margin_pct,
                rate_mode="markup" if req.pricing_mode == "markup" else "margin",
                target_markup_pct=req.target_markup_pct,
                custom_price=req.custom_price if req.pricing_mode == "custom_price" else None,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        ts = now_str()
        stored_margin = min(99.0, max(0.0, float(calc["target_margin_pct"])))
        try:
            cur = conn.execute(
                """
                INSERT INTO fruit_cut_recipes (
                    name, box_spec, packaging_cost, target_margin_pct, pricing_mode, custom_price, note, created_at, updated_at
                ) VALUES (?, ?, 0.0, ?, ?, ?, ?, ?, ?)
                """,
                (
                    r_name,
                    req.box_spec.strip() or "标准果切盒",
                    stored_margin,
                    req.pricing_mode,
                    round(req.custom_price, 2) if req.custom_price is not None else None,
                    req.note.strip(),
                    ts[:10],
                    ts,
                ),
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=400, detail=f"已存在同名果切配方【{r_name}】，请更换名称或直接更新原配方") from exc

        recipe_id = int(cur.lastrowid)
        for item in req.items:
            p_src = item.price_source if item.price_source in ("manual", "purchase", "market") else ("market" if item.use_market_price else "manual")
            conn.execute(
                """
                INSERT INTO fruit_cut_recipe_items (
                    recipe_id, fruit_name, market_fruit_name, grams, price_per_kg, use_market_price, price_source, process_loss_pct
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    recipe_id,
                    item.fruit_name.strip(),
                    item.market_fruit_name.strip() if p_src in ("market", "purchase") else "",
                    round(item.grams, 1),
                    round(item.price_per_kg, 2),
                    1 if p_src == "market" else 0,
                    p_src,
                    round(item.process_loss_pct, 1),
                ),
            )
        recipes = [r for r in list_fruit_cut_recipes(conn) if r["id"] == recipe_id]
        return recipes[0]


@app.put("/api/fruit-cut/recipes/{recipe_id}")
def api_update_fruit_cut_recipe(recipe_id: int, req: BomRecipeSaveReq) -> dict[str, Any]:
    r_name = req.name.strip()
    if not r_name:
        raise HTTPException(status_code=400, detail="果切配方名称不能为空")
    with get_db() as conn:
        exists = conn.execute("SELECT id FROM fruit_cut_recipes WHERE id = ?", (recipe_id,)).fetchone()
        if not exists:
            raise HTTPException(status_code=404, detail="未找到指定果切配方")
        try:
            calc = calculate_fruit_cut_bom(
                conn,
                items=[i.model_dump() for i in req.items],
                packaging_cost=0.0,
                target_margin_pct=req.target_margin_pct,
                rate_mode="markup" if req.pricing_mode == "markup" else "margin",
                target_markup_pct=req.target_markup_pct,
                custom_price=req.custom_price if req.pricing_mode == "custom_price" else None,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        stored_margin = min(99.0, max(0.0, float(calc["target_margin_pct"])))
        try:
            conn.execute(
                """
                UPDATE fruit_cut_recipes
                SET name = ?, box_spec = ?, packaging_cost = 0.0, target_margin_pct = ?,
                    pricing_mode = ?, custom_price = ?, note = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    r_name,
                    req.box_spec.strip() or "标准果切盒",
                    stored_margin,
                    req.pricing_mode,
                    round(req.custom_price, 2) if req.custom_price is not None else None,
                    req.note.strip(),
                    now_str(),
                    recipe_id,
                ),
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=400, detail=f"已存在同名果切配方【{r_name}】") from exc

        conn.execute("DELETE FROM fruit_cut_recipe_items WHERE recipe_id = ?", (recipe_id,))
        for item in req.items:
            p_src = item.price_source if item.price_source in ("manual", "purchase", "market") else ("market" if item.use_market_price else "manual")
            conn.execute(
                """
                INSERT INTO fruit_cut_recipe_items (
                    recipe_id, fruit_name, market_fruit_name, grams, price_per_kg, use_market_price, price_source, process_loss_pct
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    recipe_id,
                    item.fruit_name.strip(),
                    item.market_fruit_name.strip() if p_src in ("market", "purchase") else "",
                    round(item.grams, 1),
                    round(item.price_per_kg, 2),
                    1 if p_src == "market" else 0,
                    p_src,
                    round(item.process_loss_pct, 1),
                ),
            )
        recipes = [r for r in list_fruit_cut_recipes(conn) if r["id"] == recipe_id]
        return recipes[0]


@app.delete("/api/fruit-cut/recipes/{recipe_id}")
def api_delete_fruit_cut_recipe(recipe_id: int) -> dict[str, Any]:
    with get_db() as conn:
        cur = conn.execute("DELETE FROM fruit_cut_recipes WHERE id = ?", (recipe_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到指定果切配方")
        return {"ok": True, "deleted_id": recipe_id}


# -------------------- Module 3: Prepaid Card Ledger (De-sensitized) --------------------


@app.get("/api/members")
def api_list_members(search: str = "") -> dict[str, Any]:
    with get_db() as conn:
        settings = get_settings(conn)
        reserve_ratio = float(settings.get("reserve_ratio", 0.65))

        sql = "SELECT id, name, phone, referrer_note AS note, balance, total_recharged, total_consumed, created_at FROM members WHERE 1=1"
        params: list[Any] = []
        if search.strip():
            q = f"%{search.strip()}%"
            sql += " AND (name LIKE ? OR phone LIKE ? OR referrer_note LIKE ?)"
            params.extend([q, q, q])
        sql += " ORDER BY balance DESC, id DESC"
        members = [dict(r) for r in conn.execute(sql, params).fetchall()]

        totals = conn.execute(
            """
            SELECT
                COUNT(*) AS total_members,
                COALESCE(SUM(balance), 0.0) AS total_liability,
                COALESCE(SUM(total_recharged), 0.0) AS total_recharged,
                COALESCE(SUM(total_consumed), 0.0) AS total_consumed
            FROM members
            """
        ).fetchone()
        liability = round(float(totals["total_liability"]), 2)
        return {
            "summary": {
                "total_members": int(totals["total_members"]),
                "total_liability": liability,
                "reserve_redline": round(liability * reserve_ratio, 2),
                "reserve_ratio_pct": round(reserve_ratio * 100, 0),
                "total_recharged": round(float(totals["total_recharged"]), 2),
                "total_consumed": round(float(totals["total_consumed"]), 2),
            },
            "members": members,
        }


@app.post("/api/members")
def api_create_member(req: MemberCreateReq) -> dict[str, Any]:
    name = req.name.strip()
    phone = re.sub(r"\s+", "", req.phone.strip())
    if not name or not phone:
        raise HTTPException(status_code=400, detail="会员姓名和手机号不能为空")

    with get_db() as conn:
        settings = get_settings(conn)
        reserve_ratio = float(settings.get("reserve_ratio", 0.65))
        ts = now_str()
        today_str = date.today().isoformat()
        try:
            cur = conn.execute(
                """
                INSERT INTO members (name, phone, channel, referrer_note, balance, total_recharged, total_consumed, created_at)
                VALUES (?, ?, '门店储值', ?, 0.0, 0.0, 0.0, ?)
                """,
                (name, phone, req.note.strip(), ts),
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=400, detail=f"手机号 {phone} 已存在会员档案，请勿重复建档") from exc

        member_id = int(cur.lastrowid)
        locked_added = 0.0
        warning = None
        if req.initial_recharge > 0:
            amt = round(req.initial_recharge, 2)
            conn.execute(
                "UPDATE members SET balance = ?, total_recharged = ? WHERE id = ?",
                (amt, amt, member_id),
            )
            conn.execute(
                """
                INSERT INTO member_transactions (
                    member_id, tx_type, amount, balance_after, tx_date, payment_method, note, created_at
                ) VALUES (?, 'RECHARGE', ?, ?, ?, ?, '新客开卡首充', ?)
                """,
                (member_id, amt, amt, today_str, req.payment_method.strip() or "微信收款码", ts),
            )
            locked_added = round(amt * reserve_ratio, 2)
            warning = sync_settlement_after_member_tx(conn, today_str)

        member = dict(
            conn.execute(
                "SELECT id, name, phone, referrer_note AS note, balance, total_recharged, total_consumed, created_at FROM members WHERE id = ?",
                (member_id,),
            ).fetchone()
        )
        return {
            "member": member,
            "initial_recharge": round(req.initial_recharge, 2),
            "locked_reserve_added": locked_added,
            "settlement_warning": warning,
        }


@app.post("/api/members/transaction")
def api_member_transaction(req: MemberTxReq) -> dict[str, Any]:
    tx_date = (req.tx_date or date.today().isoformat()).strip()
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", tx_date):
        raise HTTPException(status_code=400, detail="交易日期格式须为 YYYY-MM-DD")

    amount = round(float(req.amount), 2)
    with get_db() as conn:
        settings = get_settings(conn)
        reserve_ratio = float(settings.get("reserve_ratio", 0.65))
        member = conn.execute("SELECT * FROM members WHERE id = ?", (req.member_id,)).fetchone()
        if not member:
            raise HTTPException(status_code=404, detail="未找到对应会员档案")

        cur_balance = round(float(member["balance"]), 2)
        if req.tx_type == "CONSUME":
            if amount > cur_balance + 1e-6:
                raise HTTPException(
                    status_code=400,
                    detail=f"余额不足拦截：会员【{member['name']}】当前卡内余额 ¥{cur_balance:.2f}，无法核销 ¥{amount:.2f}",
                )
            new_balance = round(cur_balance - amount, 2)
            new_recharged = round(float(member["total_recharged"]), 2)
            new_consumed = round(float(member["total_consumed"]) + amount, 2)
            pay_method = req.payment_method.strip() or "会员余额核销"
            locked_added = 0.0
        else:
            new_balance = round(cur_balance + amount, 2)
            new_recharged = round(float(member["total_recharged"]) + amount, 2)
            new_consumed = round(float(member["total_consumed"]), 2)
            pay_method = req.payment_method.strip() or "微信收款码"
            locked_added = round(amount * reserve_ratio, 2)

        ts = now_str()
        conn.execute(
            "UPDATE members SET balance = ?, total_recharged = ?, total_consumed = ? WHERE id = ?",
            (new_balance, new_recharged, new_consumed, req.member_id),
        )
        cur = conn.execute(
            """
            INSERT INTO member_transactions (
                member_id, tx_type, amount, balance_after, tx_date, payment_method, note, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (req.member_id, req.tx_type, amount, new_balance, tx_date, pay_method, req.note.strip(), ts),
        )
        warning = sync_settlement_after_member_tx(conn, tx_date)
        total_liability = round(
            float(conn.execute("SELECT COALESCE(SUM(balance), 0.0) FROM members").fetchone()[0]),
            2,
        )
        return {
            "tx_id": int(cur.lastrowid),
            "member_id": req.member_id,
            "member_name": member["name"],
            "tx_type": req.tx_type,
            "amount": amount,
            "balance_after": new_balance,
            "tx_date": tx_date,
            "locked_reserve_added": locked_added,
            "total_liability": total_liability,
            "total_reserve_redline": round(total_liability * reserve_ratio, 2),
            "settlement_warning": warning,
        }


@app.get("/api/members/transactions")
def api_list_member_transactions(
    member_id: int | None = None,
    tx_type: str = "",
    start_date: str = "",
    end_date: str = "",
    search: str = "",
    limit: int = Query(default=150, ge=1, le=1000),
) -> dict[str, Any]:
    with get_db() as conn:
        sql = """
            SELECT
                t.*,
                m.name AS member_name,
                m.phone AS member_phone
            FROM member_transactions t
            JOIN members m ON m.id = t.member_id
            WHERE 1=1
        """
        params: list[Any] = []
        if member_id is not None:
            sql += " AND t.member_id = ?"
            params.append(member_id)
        if tx_type in ("RECHARGE", "CONSUME"):
            sql += " AND t.tx_type = ?"
            params.append(tx_type)
        if start_date.strip():
            sql += " AND t.tx_date >= ?"
            params.append(start_date.strip())
        if end_date.strip():
            sql += " AND t.tx_date <= ?"
            params.append(end_date.strip())
        if search.strip():
            q = f"%{search.strip()}%"
            sql += " AND (m.name LIKE ? OR m.phone LIKE ? OR t.note LIKE ?)"
            params.extend([q, q, q])
        sql += " ORDER BY t.tx_date DESC, t.id DESC LIMIT ?"
        params.append(limit)
        rows = [dict(r) for r in conn.execute(sql, params).fetchall()]

        rec_sum = round(sum(float(r["amount"]) for r in rows if r["tx_type"] == "RECHARGE"), 2)
        con_sum = round(sum(float(r["amount"]) for r in rows if r["tx_type"] == "CONSUME"), 2)
        return {
            "count": len(rows),
            "filtered_recharge_sum": rec_sum,
            "filtered_consume_sum": con_sum,
            "transactions": rows,
        }


# -------------------- Module 4: QR-Code Daily Settlement --------------------


@app.get("/api/settlements/preview")
def api_settlement_preview(
    settle_date: str = "",
    alipay_in: float | None = None,
    wechat_in: float | None = None,
    cash_in: float | None = None,
    miniprogram_in: float | None = None,
    goods_cost: float | None = None,
) -> dict[str, Any]:
    target_date = settle_date.strip() or date.today().isoformat()
    with get_db() as conn:
        preview = preview_daily_settlement(conn, target_date, alipay_in, wechat_in, cash_in, miniprogram_in, goods_cost)
        preview["day_transactions"] = []
        return preview


@app.post("/api/settlements")
def api_save_settlement(req: SettlementSaveReq) -> dict[str, Any]:
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", req.settle_date.strip()):
        raise HTTPException(status_code=400, detail="对账日期格式须为 YYYY-MM-DD")
    with get_db() as conn:
        try:
            return save_daily_settlement(
                conn,
                settle_date=req.settle_date.strip(),
                alipay_in=req.alipay_in,
                wechat_in=req.wechat_in,
                cash_in=req.cash_in,
                miniprogram_in=req.miniprogram_in,
                goods_cost=req.goods_cost,
                cost_source=req.cost_source,
                sales_report_json=req.sales_report_json,
                order_report_json=req.order_report_json,
                operator=req.operator,
                note=req.note,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/settlements/import-orders")
async def api_settlement_import_orders(file: UploadFile = File(...)) -> dict[str, Any]:
    raw = await file.read()
    try:
        return parse_miniprogram_order_report(raw, filename=file.filename or "")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/settlements/import-sales")
async def api_settlement_import_sales(file: UploadFile = File(...)) -> dict[str, Any]:
    raw = await file.read()
    with get_db() as conn:
        try:
            return parse_miniprogram_sales_report(conn, raw, filename=file.filename or "")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/settlements/product-costs")
def api_list_product_costs() -> dict[str, Any]:
    with get_db() as conn:
        rows = [dict(r) for r in conn.execute("SELECT * FROM product_cost_map ORDER BY updated_at DESC").fetchall()]
        return {"count": len(rows), "items": rows}


@app.post("/api/settlements/product-costs")
def api_save_product_cost(req: ProductCostSaveReq) -> dict[str, Any]:
    p_name = req.product_name.strip()
    if not p_name:
        raise HTTPException(status_code=400, detail="商品名称不能为空")
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO product_cost_map (product_name, category, unit_cost, source, updated_at)
            VALUES (?, ?, ?, 'manual', ?)
            ON CONFLICT(product_name) DO UPDATE SET
                category = excluded.category,
                unit_cost = excluded.unit_cost,
                source = 'manual',
                updated_at = excluded.updated_at
            """,
            (p_name, req.category.strip(), round(req.unit_cost, 2), now_str()),
        )
        row = dict(conn.execute("SELECT * FROM product_cost_map WHERE product_name = ?", (p_name,)).fetchone())
        return {"ok": True, "item": row}


@app.get("/api/settlements")
def api_list_settlements(limit: int = Query(default=30, ge=1, le=365)) -> dict[str, Any]:
    with get_db() as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM daily_settlements ORDER BY settle_date DESC LIMIT ?",
                (limit,),
            ).fetchall()
        ]
        return {"count": len(rows), "settlements": rows}


# -------------------- Module 5: Dynamic Pricing, Freshness/Shrinkage & Store P&L --------------------


@app.post("/api/pricing/calculate")
def api_pricing_calc(req: PricingCalcReq) -> dict[str, Any]:
    try:
        return calculate_dynamic_pricing(
            mode=req.mode,
            unit_cost=req.unit_cost,
            loss_rate_pct=req.loss_rate_pct,
            packaging_cost=req.packaging_cost,
            target_margin_pct=req.target_margin_pct,
            rate_mode=req.rate_mode,
            target_markup_pct=req.target_markup_pct,
            custom_price=req.custom_price,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/inventory/batches")
def api_list_batches(status: str = "ACTIVE", category: str = "") -> dict[str, Any]:
    today = date.today()
    with get_db() as conn:
        sql = "SELECT * FROM inventory_batches WHERE 1=1"
        params: list[Any] = []
        if status in ("ACTIVE", "CLEARED"):
            sql += " AND status = ?"
            params.append(status)
        if category.strip():
            sql += " AND category = ?"
            params.append(category.strip())
        sql += " ORDER BY CASE WHEN status='ACTIVE' THEN 0 ELSE 1 END, expiry_date ASC, id DESC"
        raw_batches = conn.execute(sql, params).fetchall()
        batches = []
        for r in raw_batches:
            b = dict(r)
            exp = date.fromisoformat(r["expiry_date"])
            b["days_left"] = (exp - today).days
            b["remaining_value"] = round(float(r["remaining_qty"]) * float(r["unit_cost"]), 2)
            batches.append(b)

        expiring = list_expiring_batches(conn, within_days=1)
        shrinkage = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM shrinkage_records ORDER BY loss_date DESC, id DESC LIMIT 60"
            ).fetchall()
        ]
        return {
            "batches": batches,
            "expiring_clearance": expiring,
            "shrinkage_records": shrinkage,
        }


@app.post("/api/inventory/batches")
def api_create_batch(req: BatchCreateReq) -> dict[str, Any]:
    name = req.item_name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="进货品名不能为空")
    p_date_str = (req.purchase_date or date.today().isoformat()).strip()
    try:
        p_date = date.fromisoformat(p_date_str)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="进货日期格式须为 YYYY-MM-DD") from exc

    e_date = (p_date + timedelta(days=req.shelf_life_days)).isoformat()
    qty = round(float(req.weight_qty), 2)
    cost = round(float(req.unit_cost), 2)
    total_cost = round(qty * cost, 2)

    with get_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO inventory_batches (
                item_name, category, weight_qty, remaining_qty, unit, unit_cost, total_cost,
                purchase_date, shelf_life_days, expiry_date, status, note, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)
            """,
            (
                name,
                req.category,
                qty,
                qty,
                req.unit.strip() or "斤",
                cost,
                total_cost,
                p_date.isoformat(),
                req.shelf_life_days,
                e_date,
                req.note.strip(),
                now_str(),
            ),
        )
        row = dict(conn.execute("SELECT * FROM inventory_batches WHERE id = ?", (cur.lastrowid,)).fetchone())
        return row


@app.post("/api/inventory/batches/{batch_id}/clear")
def api_clear_batch(batch_id: int, req: BatchConsumeReq) -> dict[str, Any]:
    with get_db() as conn:
        batch = conn.execute("SELECT * FROM inventory_batches WHERE id = ?", (batch_id,)).fetchone()
        if not batch:
            raise HTTPException(status_code=404, detail="未找到该进货批次")
        rem = float(batch["remaining_qty"])
        if req.used_qty is not None:
            if req.used_qty <= 0 or req.used_qty > rem + 1e-6:
                raise HTTPException(status_code=400, detail=f"核减数量须在 0 到 {rem:.2f} 之间")
            new_rem = round(max(0.0, rem - req.used_qty), 2)
        else:
            new_rem = 0.0
        new_status = "CLEARED" if (new_rem <= 0.001 or req.mark_cleared) else "ACTIVE"
        if new_status == "CLEARED" and req.used_qty is None:
            new_rem = 0.0
        conn.execute(
            "UPDATE inventory_batches SET remaining_qty = ?, status = ? WHERE id = ?",
            (new_rem, new_status, batch_id),
        )
        return dict(conn.execute("SELECT * FROM inventory_batches WHERE id = ?", (batch_id,)).fetchone())


@app.post("/api/inventory/shrinkage")
def api_record_shrinkage(req: ShrinkageCreateReq) -> dict[str, Any]:
    loss_date = (req.loss_date or date.today().isoformat()).strip()
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", loss_date):
        raise HTTPException(status_code=400, detail="报损日期格式须为 YYYY-MM-DD")

    with get_db() as conn:
        batch = conn.execute("SELECT * FROM inventory_batches WHERE id = ?", (req.batch_id,)).fetchone()
        if not batch:
            raise HTTPException(status_code=404, detail="未找到对应进货批次")
        rem = round(float(batch["remaining_qty"]), 2)
        loss_qty = round(float(req.loss_qty), 2)
        if loss_qty > rem + 1e-6:
            raise HTTPException(
                status_code=400,
                detail=f"报损数量 ({loss_qty}{batch['unit']}) 超过该批次当前剩余库存 ({rem}{batch['unit']})",
            )

        unit_cost = round(float(batch["unit_cost"]), 2)
        loss_amount = round(loss_qty * unit_cost, 2)
        new_rem = round(max(0.0, rem - loss_qty), 2)
        new_status = "CLEARED" if new_rem <= 0.001 else batch["status"]

        conn.execute(
            "UPDATE inventory_batches SET remaining_qty = ?, status = ? WHERE id = ?",
            (new_rem, new_status, req.batch_id),
        )
        cur = conn.execute(
            """
            INSERT INTO shrinkage_records (
                batch_id, item_name, loss_qty, unit_cost, loss_amount, loss_date, reason, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (req.batch_id, batch["item_name"], loss_qty, unit_cost, loss_amount, loss_date, req.reason.strip(), now_str()),
        )
        record = dict(conn.execute("SELECT * FROM shrinkage_records WHERE id = ?", (cur.lastrowid,)).fetchone())
        return {
            "record": record,
            "batch_remaining_qty": new_rem,
            "batch_status": new_status,
        }


@app.get("/api/pnl")
def api_get_pnl(month: str = "") -> dict[str, Any]:
    target_month = month.strip() or date.today().strftime("%Y-%m")
    if not re.match(r"^\d{4}-\d{2}$", target_month):
        raise HTTPException(status_code=400, detail="月份格式须为 YYYY-MM")
    with get_db() as conn:
        return get_monthly_pnl(conn, target_month)


@app.put("/api/pnl/expenses")
def api_save_monthly_expenses(req: MonthlyExpenseReq) -> dict[str, Any]:
    elec_cost = round(req.elec_kwh * req.elec_rate, 2)
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO monthly_expenses (
                month, rent, elec_kwh, elec_rate, elec_cost, water_cost,
                full_time_salary, part_time_labor, misc_cost, note, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(month) DO UPDATE SET
                rent = excluded.rent,
                elec_kwh = excluded.elec_kwh,
                elec_rate = excluded.elec_rate,
                elec_cost = excluded.elec_cost,
                water_cost = excluded.water_cost,
                full_time_salary = excluded.full_time_salary,
                part_time_labor = excluded.part_time_labor,
                misc_cost = excluded.misc_cost,
                note = excluded.note,
                updated_at = excluded.updated_at
            """,
            (
                req.month,
                round(req.rent, 2),
                round(req.elec_kwh, 2),
                round(req.elec_rate, 4),
                elec_cost,
                round(req.water_cost, 2),
                round(req.full_time_salary, 2),
                round(req.part_time_labor, 2),
                round(req.misc_cost, 2),
                req.note.strip(),
                now_str(),
            ),
        )
        return get_monthly_pnl(conn, req.month)


@app.get("/api/pnl/export-csv")
def api_export_pnl_csv(month: str = "") -> Response:
    target_month = month.strip() or date.today().strftime("%Y-%m")
    if not re.match(r"^\d{4}-\d{2}$", target_month):
        raise HTTPException(status_code=400, detail="月份格式须为 YYYY-MM")
    with get_db() as conn:
        pnl = get_monthly_pnl(conn, target_month)
        settings = get_settings(conn)

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([f"{settings.get('shop_name', 'TATA果物商店')} - 月度经营损益表 ({target_month})"])
    writer.writerow(["导出时间", now_str(), "统计周期", f"{pnl['period']['start']} 至 {pnl['period']['end']}"])
    writer.writerow([])
    writer.writerow(["一、月度经营损益核心科目", "金额 (元)", "口径说明"])
    writer.writerow(["1. 本月营业总营收", f"{pnl['revenue']['true_revenue']:.2f}", "每日打烊对账收款汇总（支付宝+微信+现金+小程序）"])
    writer.writerow(["   - 已打烊归档天数", f"{int(pnl['revenue'].get('settled_days', 0))}", "天"])
    writer.writerow(["2. 减：本月进货总成本", f"{pnl['purchase_cost']['total']:.2f}", f"食品进货台账 {pnl['purchase_cost'].get('purchase_ledger_total', 0):.2f} / 批次库 {pnl['purchase_cost'].get('inventory_batch_total', 0):.2f}"])
    for cat_name, cat_val in pnl["purchase_cost"]["by_category"].items():
        writer.writerow([f"   - {cat_name}批次成本", f"{cat_val:.2f}", ""])
    writer.writerow(["3. 减：本月烂果报损金额", f"{pnl['shrinkage_loss']:.2f}", "按对应批次进货单价折算"])
    exp = pnl["expenses"]
    writer.writerow(["4. 减：本月固定开支合计", f"{pnl['fixed_expenses_total']:.2f}", ""])
    writer.writerow(["   - 房租摊销", f"{exp['rent']:.2f}", "月度摊销"])
    writer.writerow(["   - 电费", f"{exp['elec_cost']:.2f}", f"{exp['elec_kwh']} 度 * {exp['elec_rate']} 元/度"])
    writer.writerow(["   - 水费", f"{exp['water_cost']:.2f}", ""])
    writer.writerow(["   - 全职运营底薪", f"{exp['full_time_salary']:.2f}", ""])
    writer.writerow(["   - 兼职人工", f"{exp['part_time_labor']:.2f}", ""])
    writer.writerow(["   - 杂费", f"{exp['misc_cost']:.2f}", exp.get("note", "")])
    writer.writerow(["5. 本月经营净利润", f"{pnl['net_profit']:.2f}", f"净利率 {pnl['net_margin_pct']:.2f}% / 综合毛利率 {pnl['gross_margin_pct']:.2f}%"])

    csv_bytes = ("\ufeff" + buf.getvalue()).encode("utf-8")
    filename = f"tata_fruit_pnl_{target_month}.csv"
    return Response(
        content=csv_bytes,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


# -------------------- Settings & SSOT Database Backup/Reset --------------------


@app.get("/api/settings")
def api_get_settings() -> dict[str, Any]:
    with get_db() as conn:
        settings = get_settings(conn)
    backups = [
        {
            "name": p.name,
            "size_kb": round(p.stat().st_size / 1024.0, 1),
            "created_at": datetime.fromtimestamp(p.stat().st_mtime).strftime("%Y-%m-%d %H:%M:%S"),
        }
        for p in sorted(BACKUP_DIR.glob("fruit_shop_*.db"), key=lambda x: x.stat().st_mtime, reverse=True)[:15]
    ]
    db_size_kb = round(DB_PATH.stat().st_size / 1024.0, 1) if DB_PATH.exists() else 0.0
    return {
        "settings": settings,
        "db_path": str(DB_PATH),
        "db_size_kb": db_size_kb,
        "recent_backups": backups,
    }


@app.put("/api/settings")
def api_update_settings(req: SettingsUpdateReq) -> dict[str, Any]:
    updates: dict[str, Any] = {}
    if req.shop_name is not None and req.shop_name.strip():
        updates["shop_name"] = req.shop_name.strip()
    if req.elec_unit_price is not None:
        updates["elec_unit_price"] = round(req.elec_unit_price, 4)
    if req.default_rent is not None:
        updates["default_rent"] = round(req.default_rent, 2)
    if req.shrinkage_warn_ratio is not None:
        updates["shrinkage_warn_ratio"] = round(req.shrinkage_warn_ratio, 4)
    if req.snack_warn_yellow_days is not None:
        updates["snack_warn_yellow_days"] = int(req.snack_warn_yellow_days)
    if req.snack_warn_red_days is not None:
        updates["snack_warn_red_days"] = int(req.snack_warn_red_days)
    if req.miniprogram_default_image_url is not None:
        updates["miniprogram_default_image_url"] = req.miniprogram_default_image_url.strip()

    with get_db() as conn:
        new_settings = update_settings(conn, updates)
        return {"ok": True, "settings": new_settings}


@app.get("/api/system/backup-db")
def api_download_db_backup() -> StreamingResponse:
    snap = create_db_backup(tag="export")
    download_name = f"tata_fruit_shop_backup_{datetime.now().strftime('%Y%m%d_%H%M%S')}.db"

    def iterfile():
        with open(snap, "rb") as f:
            yield from iter(lambda: f.read(65536), b"")

    return StreamingResponse(
        iterfile(),
        media_type="application/octet-stream",
        headers={"Content-Disposition": f'attachment; filename="{download_name}"'},
    )


@app.post("/api/system/create-local-backup")
def api_create_local_backup() -> dict[str, Any]:
    snap = create_db_backup(tag="snapshot")
    return {
        "ok": True,
        "filename": snap.name,
        "path": str(snap),
        "size_kb": round(snap.stat().st_size / 1024.0, 1),
    }


@app.post("/api/system/restore-db")
async def api_restore_db(file: UploadFile = File(...)) -> dict[str, Any]:
    raw = await file.read()
    if len(raw) < 4096 or not raw.startswith(b"SQLite format 3"):
        raise HTTPException(status_code=400, detail="上传的文件不是有效的 SQLite3 数据库文件")
    with tempfile.NamedTemporaryFile(delete=False, suffix=".db") as tmp:
        tmp.write(raw)
        tmp_path = Path(tmp.name)
    try:
        restore_db_from_file(tmp_path)
    except ValueError as exc:
        tmp_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True, "message": "数据库恢复成功，原库已自动归档至 backups 目录"}


@app.post("/api/system/clear-demo")
def api_clear_demo(req: ClearDemoReq) -> dict[str, Any]:
    info = reset_and_clear_demo_data(
        keep_market_prices=req.keep_market_prices,
        keep_recipes=req.keep_recipes,
    )
    return {
        "ok": True,
        "backup_file": info["backup_file"],
        "message": f"已清空全部演示账务数据并正式启用新账本（原数据已自动备份至 backups/{info['backup_file']}）",
    }


@app.post("/api/system/reseed-demo")
def api_reseed_demo() -> dict[str, Any]:
    reload_demo_data(keep_live_market=True)
    return {"ok": True, "message": "已重新加载 TATA果物商店 演示数据（保留本地凌家塘实盘行情）"}


# -------------------- Module 8: Food Purchase Ledger (食品进货台账) --------------------


@app.get("/api/purchase-ledger/records")
def api_purchase_ledger_list(
    startDate: str = "",
    endDate: str = "",
    supplier: str = "",
    food: str = "",
    variety: str = "",
) -> dict[str, Any]:
    with get_db() as conn:
        return list_purchase_records(
            conn,
            start_date=startDate,
            end_date=endDate,
            supplier=supplier,
            food=food,
            variety=variety,
        )


@app.post("/api/purchase-ledger/records", status_code=201)
def api_purchase_ledger_create(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    with get_db() as conn:
        record, err = create_purchase_record(conn, payload)
        if err or record is None:
            raise HTTPException(status_code=400, detail=err or "保存失败")
        return {"ok": True, "record": record, "message": "保存成功"}


@app.put("/api/purchase-ledger/records/{record_id}")
def api_purchase_ledger_update(record_id: int, payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    with get_db() as conn:
        record, err, not_found = update_purchase_record(conn, record_id, payload)
        if not_found:
            raise HTTPException(status_code=404, detail=err or "该记录已被删除或不存在")
        if err or record is None:
            raise HTTPException(status_code=400, detail=err or "修改失败")
        return {"ok": True, "record": record, "message": "修改已保存"}


@app.delete("/api/purchase-ledger/records/{record_id}")
def api_purchase_ledger_delete(record_id: int) -> dict[str, Any]:
    with get_db() as conn:
        deleted = delete_purchase_record(conn, record_id)
        if not deleted:
            raise HTTPException(status_code=404, detail="该记录不存在或已被删除")
        return {"ok": True, "message": "已删除"}


@app.get("/api/purchase-ledger/export.xlsx")
def api_purchase_ledger_export(
    scope: str = "filtered",
    startDate: str = "",
    endDate: str = "",
    supplier: str = "",
    food: str = "",
    variety: str = "",
) -> Response:
    with get_db() as conn:
        settings = get_settings(conn)
        shop_name = str(settings.get("shop_name") or "TATA果物商店")
        xlsx_bytes, filename = build_purchase_excel(
            conn,
            scope="all" if scope == "all" else "filtered",
            start_date=startDate,
            end_date=endDate,
            supplier=supplier,
            food=food,
            variety=variety,
            shop_name=shop_name,
        )
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": f"attachment; filename=\"tata-ledger.xlsx\"; filename*=UTF-8''{quote(filename)}",
            "Cache-Control": "no-store",
        },
    )


@app.post("/api/purchase-ledger/import-backup")
async def api_purchase_ledger_import_backup(
    file: UploadFile = File(...),
    mode: str = Query(default="dedupe", pattern="^(if_empty|dedupe|replace)$"),
) -> dict[str, Any]:
    import json as _json

    raw = await file.read()
    try:
        payload = _json.loads(raw.decode("utf-8"))
    except Exception as exc:
        raise HTTPException(status_code=400, detail="上传文件不是有效的 UTF-8 JSON 备份文件") from exc

    if mode == "replace":
        create_db_backup(tag="pre_purchase_import")

    with get_db() as conn:
        try:
            result = import_purchase_backup_records(conn, payload, mode=mode)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    return result


# -------------------- System In-App Hot Update --------------------


@app.get("/api/system/update/status")
def api_system_update_status() -> dict[str, Any]:
    with get_db() as conn:
        settings = get_settings(conn)
    return get_local_version_info(ROOT_DIR, settings)


@app.get("/api/system/update/check")
def api_system_update_check() -> dict[str, Any]:
    with get_db() as conn:
        settings = get_settings(conn)
    return check_remote_update(ROOT_DIR, settings)


@app.put("/api/system/update/config")
def api_system_update_config(req: UpdateConfigReq) -> dict[str, Any]:
    updates: dict[str, Any] = {}
    if req.update_repo_url is not None:
        url = req.update_repo_url.strip()
        if url and not parse_github_repo(url):
            raise HTTPException(status_code=400, detail="仓库地址必须是有效的 GitHub 仓库链接")
        if url:
            updates["update_repo_url"] = url
    if req.update_branch is not None:
        branch = req.update_branch.strip()
        if branch:
            updates["update_branch"] = branch
    if req.update_proxy is not None:
        updates["update_proxy"] = req.update_proxy.strip()

    with get_db() as conn:
        new_settings = update_settings(conn, updates)
    return {"ok": True, "status": get_local_version_info(ROOT_DIR, new_settings)}


@app.post("/api/system/update/apply")
def api_system_update_apply(req: UpdateApplyReq) -> dict[str, Any]:
    with get_db() as conn:
        settings = get_settings(conn)
    try:
        return apply_hot_update(ROOT_DIR, settings, allow_stash=req.allow_stash, trigger_restart=True)
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# -------------------- Module: Snacks Management (零食管理 + 扫码入库 + 小程序模板导出) --------------------


@app.get("/api/snacks/overview")
def api_snacks_overview(search: str = "", category: str = "") -> dict[str, Any]:
    with get_db() as conn:
        return list_snack_overview(conn, search=search, category=category)


@app.get("/api/snacks/lookup")
def api_snacks_lookup(barcode: str = "") -> dict[str, Any]:
    with get_db() as conn:
        return lookup_snack_by_barcode(conn, barcode)


@app.post("/api/snacks/stock-in", status_code=201)
def api_snacks_stock_in(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    with get_db() as conn:
        try:
            return stock_in_snack(conn, payload)
        except (ValueError, TypeError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/snacks/products/{product_id}")
def api_snacks_update_product(product_id: int, payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    with get_db() as conn:
        try:
            return {"ok": True, "product": update_snack_product(conn, product_id, payload)}
        except LookupError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except (ValueError, TypeError, sqlite3.IntegrityError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/snacks/products/{product_id}")
def api_snacks_delete_product(product_id: int) -> dict[str, Any]:
    with get_db() as conn:
        if not delete_snack_product(conn, product_id):
            raise HTTPException(status_code=404, detail="未找到该零食商品档案")
        return {"ok": True}


@app.post("/api/snacks/batches/{batch_id}/consume")
def api_snacks_consume_batch(batch_id: int, req: SnackBatchConsumeReq) -> dict[str, Any]:
    with get_db() as conn:
        try:
            return {"ok": True, "batch": consume_snack_batch(conn, batch_id, req.used_qty, req.mark_cleared)}
        except LookupError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/snacks/export-miniprogram.xlsx")
def api_snacks_export_miniprogram(scope: str = "all", default_image_url: str = "") -> Response:
    with get_db() as conn:
        settings = get_settings(conn)
        ov = list_snack_overview(conn)
        products = ov["products"]
        if scope == "in_stock":
            products = [p for p in products if float(p.get("total_stock") or 0) > 0]
        img_url = default_image_url.strip() or str(settings.get("miniprogram_default_image_url") or "")
        try:
            xlsx_bytes, filename = build_miniprogram_product_template_xlsx(products, default_image_url=img_url)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": f"attachment; filename=\"miniprogram-import.xlsx\"; filename*=UTF-8''{quote(filename)}",
            "Cache-Control": "no-store",
        },
    )


@app.post("/api/snacks/import-excel")
async def api_snacks_import_excel(file: UploadFile = File(...)) -> dict[str, Any]:
    raw = await file.read()
    with get_db() as conn:
        try:
            return import_snacks_from_spreadsheet(conn, raw, filename=file.filename or "")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc


# -------------------- Module 9: Auth & Enterprise OA RBAC --------------------


class LoginReq(BaseModel):
    username: str
    password: str


class ChangePasswordReq(BaseModel):
    old_password: str
    new_password: str


class AdminUserCreateReq(BaseModel):
    username: str
    display_name: str
    password: str
    role: str = "staff"
    role_label: str = ""
    permissions: list[str] = Field(default_factory=list)
    is_active: bool = True
    must_change_password: bool = False
    note: str = ""


class AdminUserUpdateReq(BaseModel):
    display_name: str | None = None
    role: str | None = None
    role_label: str | None = None
    permissions: list[str] | None = None
    is_active: bool | None = None
    must_change_password: bool | None = None
    note: str | None = None


class AdminResetPasswordReq(BaseModel):
    new_password: str
    must_change_password: bool = True


def _client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    if fwd:
        return fwd
    return request.client.host if request.client else "unknown"


@app.get("/api/auth/status")
def api_auth_status(request: Request) -> dict[str, Any]:
    raw_token = request.cookies.get(SESSION_COOKIE_NAME)
    with get_db() as conn:
        settings = get_settings(conn)
        user = get_user_by_session_token(conn, raw_token)
        show_hint = has_default_admin_pending_change(conn)
    return {
        "shop_name": settings.get("shop_name", "TATA果物商店"),
        "authenticated": user is not None,
        "must_change_password": bool(user["must_change_password"]) if user else False,
        "show_default_admin_hint": show_hint,
        "app_version": APP_VERSION,
    }


@app.post("/api/auth/login")
def api_auth_login(req: LoginReq, request: Request) -> Response:
    ip = _client_ip(request)
    ua = request.headers.get("user-agent", "")
    try:
        with get_db() as conn:
            user, token = authenticate_user(
                conn,
                req.username,
                req.password,
                client_ip=ip,
                user_agent=ua,
            )
    except PermissionError as exc:
        msg = str(exc)
        if msg.startswith("RATE_LIMITED:"):
            raise HTTPException(status_code=429, detail=msg.split(":", 1)[1]) from exc
        if msg.startswith("DISABLED:"):
            raise HTTPException(status_code=403, detail=msg.split(":", 1)[1]) from exc
        raise HTTPException(status_code=403, detail=msg) from exc
    except ValueError as exc:
        raise HTTPException(status_code=401, detail=str(exc)) from exc

    resp = JSONResponse(
        content={
            "ok": True,
            "user": user,
            "is_admin": user["role"] == "admin",
            "permissions": user["permissions"],
            "must_change_password": user["must_change_password"],
        }
    )
    is_https = request.url.scheme == "https" or request.headers.get("x-forwarded-proto", "").lower() == "https"
    # Strictly session cookie: no max_age / expires so closing the browser invalidates login.
    resp.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        secure=is_https,
        path="/",
    )
    return resp


@app.post("/api/auth/logout")
def api_auth_logout(request: Request) -> Response:
    raw_token = request.cookies.get(SESSION_COOKIE_NAME)
    ip = _client_ip(request)
    with get_db() as conn:
        user = get_user_by_session_token(conn, raw_token)
        revoke_session_token(conn, raw_token)
        if user:
            write_audit_log(
                conn,
                actor_username=user["username"],
                action="logout",
                target_username=user["username"],
                detail="主动退出登录",
                client_ip=ip,
            )
    resp = JSONResponse(content={"ok": True})
    resp.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    return resp


@app.get("/api/auth/me")
def api_auth_me(request: Request) -> dict[str, Any]:
    user = request.state.user
    with get_db() as conn:
        settings = get_settings(conn)
    return {
        "user": user,
        "permissions": user["permissions"],
        "is_admin": user["role"] == "admin",
        "must_change_password": user["must_change_password"],
        "shop_name": settings.get("shop_name", "TATA果物商店"),
        "permissions_tree": PERMISSION_TREE,
        "app_version": APP_VERSION,
    }


@app.post("/api/auth/change-password")
def api_auth_change_password(req: ChangePasswordReq, request: Request) -> dict[str, Any]:
    user = request.state.user
    keep_token = getattr(request.state, "session_token", None)
    ip = _client_ip(request)
    with get_db() as conn:
        try:
            updated = change_own_password(
                conn,
                int(user["id"]),
                req.old_password,
                req.new_password,
                keep_raw_token=keep_token,
                client_ip=ip,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {
        "ok": True,
        "user": updated,
        "is_admin": updated["role"] == "admin",
        "permissions": updated["permissions"],
        "must_change_password": updated["must_change_password"],
    }


@app.get("/api/auth/bootstrap")
def api_auth_bootstrap(request: Request) -> dict[str, Any]:
    user = request.state.user
    is_admin = user["role"] == "admin"
    perms = set(user["permissions"])
    today_iso = date.today().isoformat()

    with get_db() as conn:
        settings = get_settings(conn)
        settle_pending = None
        if is_admin or "settlement:view" in perms:
            row = conn.execute(
                "SELECT 1 FROM daily_settlements WHERE settle_date = ? LIMIT 1",
                (today_iso,),
            ).fetchone()
            settle_pending = row is None

        fruit_expiring = 0
        if is_admin or "inventory:view" in perms:
            fruit_expiring = len(list_expiring_batches(conn, within_days=1))

        snack_urgent = 0
        if is_admin or "snacks:view" in perms:
            ov = list_snack_overview(conn)
            snack_urgent = int(ov["summary"].get("expired_count", 0)) + int(ov["summary"].get("red_count", 0))

    db_size_kb = round(DB_PATH.stat().st_size / 1024.0, 1) if DB_PATH.exists() else 0.0
    return {
        "shop_name": settings.get("shop_name", "TATA果物商店"),
        "is_demo_data": bool(settings.get("is_demo_data", False)),
        "as_of_date": today_iso,
        "db_file": DB_PATH.name,
        "db_size_kb": db_size_kb,
        "app_version": APP_VERSION,
        "badges": {
            "settle_pending": settle_pending,
            "fruit_expiring": fruit_expiring,
            "snack_urgent": snack_urgent,
        },
    }


@app.get("/api/admin/permissions-schema")
def api_admin_permissions_schema() -> dict[str, Any]:
    return {
        "permissions_tree": PERMISSION_TREE,
        "role_presets": ROLE_PRESETS,
    }


@app.get("/api/admin/users")
def api_admin_list_users() -> dict[str, Any]:
    with get_db() as conn:
        data = list_users(conn)
    return {
        **data,
        "permissions_tree": PERMISSION_TREE,
        "role_presets": ROLE_PRESETS,
    }


@app.post("/api/admin/users", status_code=201)
def api_admin_create_user(req: AdminUserCreateReq, request: Request) -> dict[str, Any]:
    actor = request.state.user
    ip = _client_ip(request)
    with get_db() as conn:
        try:
            created = create_user(
                conn,
                username_raw=req.username,
                display_name=req.display_name,
                password_raw=req.password,
                role=req.role,
                role_label=req.role_label,
                permissions=req.permissions,
                is_active=req.is_active,
                must_change_password=req.must_change_password,
                note=req.note,
                actor_username=actor["username"],
                client_ip=ip,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True, "user": created}


@app.put("/api/admin/users/{user_id}")
def api_admin_update_user(user_id: int, req: AdminUserUpdateReq, request: Request) -> dict[str, Any]:
    actor = request.state.user
    ip = _client_ip(request)
    with get_db() as conn:
        try:
            updated = update_user(
                conn,
                user_id,
                display_name=req.display_name,
                role=req.role,
                role_label=req.role_label,
                permissions=req.permissions,
                is_active=req.is_active,
                must_change_password=req.must_change_password,
                note=req.note,
                actor_user_id=int(actor["id"]),
                actor_username=actor["username"],
                client_ip=ip,
            )
        except LookupError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True, "user": updated}


@app.post("/api/admin/users/{user_id}/reset-password")
def api_admin_reset_password(user_id: int, req: AdminResetPasswordReq, request: Request) -> dict[str, Any]:
    actor = request.state.user
    keep_token = getattr(request.state, "session_token", None)
    ip = _client_ip(request)
    with get_db() as conn:
        try:
            updated = reset_user_password(
                conn,
                user_id,
                req.new_password,
                must_change_password=req.must_change_password,
                actor_user_id=int(actor["id"]),
                actor_username=actor["username"],
                keep_raw_token=keep_token,
                client_ip=ip,
            )
        except LookupError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True, "user": updated}


@app.post("/api/admin/users/{user_id}/kick")
def api_admin_kick_user(user_id: int, request: Request) -> dict[str, Any]:
    actor = request.state.user
    keep_token = getattr(request.state, "session_token", None) if int(user_id) == int(actor["id"]) else None
    ip = _client_ip(request)
    with get_db() as conn:
        row = conn.execute("SELECT username FROM users WHERE id = ?", (int(user_id),)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="账号不存在")
        kicked = revoke_user_sessions(conn, int(user_id), keep_raw_token=keep_token)
        write_audit_log(
            conn,
            actor_username=actor["username"],
            action="kick_sessions",
            target_username=row["username"],
            detail=f"管理员强制下线会话 {kicked} 个",
            client_ip=ip,
        )
    return {"ok": True, "kicked": kicked}


@app.delete("/api/admin/users/{user_id}")
def api_admin_delete_user(user_id: int, request: Request) -> dict[str, Any]:
    actor = request.state.user
    ip = _client_ip(request)
    with get_db() as conn:
        try:
            return delete_user(
                conn,
                user_id,
                actor_user_id=int(actor["id"]),
                actor_username=actor["username"],
                client_ip=ip,
            )
        except LookupError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/admin/audit-logs")
def api_admin_audit_logs(limit: int = Query(default=50, ge=1, le=200)) -> dict[str, Any]:
    with get_db() as conn:
        logs = list_audit_logs(conn, limit=limit)
    return {"count": len(logs), "logs": logs}
