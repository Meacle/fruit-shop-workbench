from __future__ import annotations

import csv
import importlib.util
import io
import json
import re
import sqlite3
from datetime import date, timedelta
from typing import Any

import httpx
from bs4 import BeautifulSoup

from app.database import now_str

LJTSC_BASE_URL = "http://marketprice.ljtsc.cn"
LJTSC_API_URL = f"{LJTSC_BASE_URL}/api/web/info/jghq"
LJTSC_FRUIT_CATE_ID = 3

WECHAT_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/TQ3A.230901.001; wv) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/116.0.0.0 "
        "Mobile Safari/537.36 MicroMessenger/8.0.42.2460(0x28002A58) "
        "NetType/WIFI Language/zh_CN"
    ),
    "Accept": "application/json, text/html, */*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9",
    "Referer": f"{LJTSC_BASE_URL}/list.html?cate=3",
    "X-Requested-With": "XMLHttpRequest",
}

DEFAULT_FAVORITE_FRUITS = [
    "车厘子",
    "晴王葡萄",
    "阳光玫瑰葡萄",
    "爱媛橙",
    "阿克苏苹果",
    "草莓",
    "蓝莓",
    "榴莲",
    "甜橙",
    "秋月梨",
    "麒麟西瓜",
    "富士苹果",
]


def _safe_float(val: Any, default: float = 0.0) -> float:
    if val is None:
        return default
    text = str(val).strip().replace("￥", "").replace("¥", "").replace("元", "")
    if not text:
        return default
    try:
        return round(float(text), 2)
    except ValueError:
        return default


def _normalize_spec(spec: Any) -> str:
    s = str(spec or "").strip()
    return s if s else "KG"


def compute_jin_price(price_kg: float, spec: str = "KG") -> float:
    """将凌家塘批发报价(默认元/KG)折合为元/斤（最高价 ÷ 2）。"""
    return round(price_kg / 2.0, 2)


def _merge_daily_rows(raw_rows: list[dict[str, Any]], source: str) -> list[dict[str, Any]]:
    """按 (name, price_date) 合并同一天重复条目，保留真实最低价、最高价与均值。"""
    grouped: dict[tuple[str, str], dict[str, Any]] = {}
    for row in raw_rows:
        name = str(row.get("name") or "").strip()
        p_date = str(row.get("price_date") or row.get("post_date") or "").strip()[:10]
        if not name or not re.match(r"^\d{4}-\d{2}-\d{2}$", p_date):
            continue
        min_p = _safe_float(row.get("min_price"))
        avg_p = _safe_float(row.get("avg_price", row.get("price")))
        max_p = _safe_float(row.get("max_price"))
        if max_p <= 0 and avg_p <= 0 and min_p <= 0:
            continue
        if max_p < min_p:
            min_p, max_p = max_p, min_p
        if avg_p <= 0:
            avg_p = round((min_p + max_p) / 2.0, 2)

        key = (name, p_date)
        spec = _normalize_spec(row.get("spec", row.get("specification")))
        if key not in grouped:
            grouped[key] = {
                "name": name,
                "category": "果品",
                "min_price": min_p,
                "avg_sum": avg_p,
                "avg_count": 1,
                "max_price": max_p,
                "spec": spec,
                "price_date": p_date,
                "source": source,
            }
        else:
            g = grouped[key]
            g["min_price"] = min(g["min_price"], min_p) if min_p > 0 else g["min_price"]
            g["max_price"] = max(g["max_price"], max_p)
            g["avg_sum"] += avg_p
            g["avg_count"] += 1

    merged: list[dict[str, Any]] = []
    for g in grouped.values():
        merged.append(
            {
                "name": g["name"],
                "category": g["category"],
                "min_price": round(g["min_price"], 2),
                "avg_price": round(g["avg_sum"] / g["avg_count"], 2),
                "max_price": round(g["max_price"], 2),
                "spec": g["spec"],
                "price_date": g["price_date"],
                "source": g["source"],
            }
        )
    return merged


def upsert_market_rows(conn: sqlite3.Connection, rows: list[dict[str, Any]]) -> int:
    if not rows:
        return 0
    ts = now_str()
    conn.executemany(
        """
        INSERT INTO market_prices (name, category, min_price, avg_price, max_price, spec, price_date, source, updated_at)
        VALUES (:name, :category, :min_price, :avg_price, :max_price, :spec, :price_date, :source, :updated_at)
        ON CONFLICT(name, price_date) DO UPDATE SET
            min_price = excluded.min_price,
            avg_price = excluded.avg_price,
            max_price = excluded.max_price,
            spec = excluded.spec,
            source = excluded.source,
            updated_at = excluded.updated_at
        """,
        [{**r, "updated_at": ts} for r in rows],
    )
    return len(rows)


def _probe_home_html(client: httpx.Client) -> tuple[int, str]:
    """用 BeautifulSoup4 解析凌家塘 H5 首页更新公告与果品分类 ID。"""
    cate_id = LJTSC_FRUIT_CATE_ID
    notice_text = ""
    resp = client.get(LJTSC_BASE_URL)
    resp.raise_for_status()
    soup = BeautifulSoup(resp.text, "html.parser")
    notice_el = soup.select_one(".notice")
    if notice_el:
        notice_text = " ".join(notice_el.get_text(" ", strip=True).split())
    for script in soup.find_all("script"):
        content = script.string or ""
        match = re.search(r"\{\s*id\s*:\s*(\d+)\s*,\s*name\s*:\s*[\"']果品[\"']\s*\}", content)
        if match:
            cate_id = int(match.group(1))
            break
    return cate_id, notice_text


def _parse_html_table_fallback(html_text: str) -> list[dict[str, Any]]:
    """当页面返回静态/渲染后 HTML 表格时的 BeautifulSoup4 解析回退。"""
    soup = BeautifulSoup(html_text, "html.parser")
    extracted: list[dict[str, Any]] = []
    for li in soup.select(".tableBox .tr li"):
        cols = [c.get_text(strip=True) for c in li.select(".td")]
        if len(cols) >= 6 and "[%" not in cols[0]:
            extracted.append(
                {
                    "name": cols[0],
                    "min_price": cols[1],
                    "price": cols[2],
                    "max_price": cols[3],
                    "specification": cols[4] or "KG",
                    "post_date": cols[5],
                }
            )
    return extracted


def _playwright_fallback_if_available() -> list[dict[str, Any]]:
    """可选动态渲染降级：仅在环境安装了 playwright 且常规接口被拦截时触发。"""
    if importlib.util.find_spec("playwright") is None:
        return []
    try:
        from playwright.sync_api import sync_playwright  # type: ignore

        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(user_agent=WECHAT_HEADERS["User-Agent"])
            page = context.new_page()
            page.goto(f"{LJTSC_BASE_URL}/list.html?cate=3", timeout=15000, wait_until="networkidle")
            html = page.content()
            browser.close()
            return _parse_html_table_fallback(html)
    except Exception:
        return []


def fetch_lingjiatang_live(
    conn: sqlite3.Connection,
    days: int = 1,
    keyword: str = "",
) -> dict[str, Any]:
    """
    真实抓取江苏凌家塘批发市场 (http://marketprice.ljtsc.cn) 果品行情。
    1. 模拟微信内置浏览器 MicroMessenger UA；
    2. 优先直连 (trust_env=False 规避本地系统代理对国内 HTTP 站点的 502 干扰)，失败回退系统代理；
    3. 使用 BeautifulSoup4 解析首页更新提示与果品分类 ID；
    4. 调用底层分页接口 /api/web/info/jghq (遵循服务端单页 limit=20 上限) 拉取最近 N 天果品报价。
    """
    days = max(1, min(days, 14))
    max_pages = min(days * 6 + 3, 50)
    last_error = ""

    for trust_env in (False, True):
        try:
            with httpx.Client(
                timeout=12.0,
                follow_redirects=True,
                headers=WECHAT_HEADERS,
                trust_env=trust_env,
            ) as client:
                cate_id, notice_text = _probe_home_html(client)
                raw_rows: list[dict[str, Any]] = []
                seen_dates: set[str] = set()

                for page in range(1, max_pages + 1):
                    api_resp = client.get(
                        LJTSC_API_URL,
                        params={
                            "page": page,
                            "limit": 20,  # 凌家塘服务端强制约束：每页数量只能在 1 - 20 之间
                            "p_type": cate_id,
                            "post_date": "",
                            "name": keyword.strip(),
                        },
                    )
                    api_resp.raise_for_status()
                    payload = json.loads(api_resp.text)
                    if payload.get("code") != 200 or not payload.get("data"):
                        break

                    page_items = payload["data"].get("data") or []
                    if not page_items:
                        break

                    stop_paging = False
                    for item in page_items:
                        p_date = str(item.get("post_date") or "").strip()[:10]
                        if p_date not in seen_dates and len(seen_dates) >= days:
                            stop_paging = True
                            break
                        if p_date:
                            seen_dates.add(p_date)
                        raw_rows.append(item)

                    if stop_paging or len(page_items) < 20:
                        break

                if not raw_rows:
                    list_resp = client.get(f"{LJTSC_BASE_URL}/list.html?cate={cate_id}")
                    raw_rows = _parse_html_table_fallback(list_resp.text)

                if not raw_rows:
                    raw_rows = _playwright_fallback_if_available()

                merged = _merge_daily_rows(raw_rows, source="live")
                if not merged:
                    raise RuntimeError("接口连接成功，但未解析到有效果品报价记录")

                saved_count = upsert_market_rows(conn, merged)
                dates_sorted = sorted({r["price_date"] for r in merged}, reverse=True)
                return {
                    "ok": True,
                    "source": "live",
                    "saved_count": saved_count,
                    "latest_date": dates_sorted[0],
                    "dates_covered": dates_sorted,
                    "notice": notice_text or f"已同步凌家塘果品区 {dates_sorted[0]} 最新行情",
                    "message": f"成功从凌家塘官网同步 {saved_count} 条果品行情（最新日期 {dates_sorted[0]}）",
                }
        except Exception as exc:
            last_error = f"{type(exc).__name__}: {exc}"

    cached_count = conn.execute("SELECT COUNT(*) FROM market_prices").fetchone()[0]
    latest_row = conn.execute("SELECT MAX(price_date) FROM market_prices").fetchone()
    return {
        "ok": False,
        "source": "cache_fallback",
        "saved_count": 0,
        "cached_count": cached_count,
        "latest_date": latest_row[0] if latest_row else None,
        "error": last_error,
        "message": (
            f"凌家塘实时抓取暂不可达（{last_error}）。"
            "已自动保留本地缓存数据，您也可点击【加载内置模拟行情】或【手动粘贴/CSV导入】。"
        ),
    }


def generate_mock_market_rows(anchor_date: date | None = None, days: int = 7) -> list[dict[str, Any]]:
    """内置常州凌家塘高端与常驻果品多日模拟行情，供离线/拦截场景一键兜底。"""
    base_day = anchor_date or (date.today() - timedelta(days=1))
    catalog = [
        ("车厘子", 68.0, 88.0, 116.0),
        ("晴王葡萄", 32.0, 44.0, 58.0),
        ("阳光玫瑰葡萄", 16.0, 24.0, 36.0),
        ("爱媛橙", 7.6, 10.5, 14.8),
        ("阿克苏苹果", 9.0, 12.6, 17.6),
        ("草莓", 26.0, 36.0, 48.0),
        ("蓝莓", 56.0, 72.0, 92.0),
        ("榴莲", 38.0, 46.0, 56.0),
        ("山竹", 24.0, 31.0, 40.0),
        ("甜橙", 3.8, 8.2, 24.0),
        ("富士苹果", 6.0, 11.0, 22.0),
        ("秋月梨", 7.2, 10.4, 14.0),
        ("麒麟西瓜", 6.4, 7.6, 9.2),
        ("玉菇蜜瓜", 8.0, 11.2, 15.0),
        ("新西兰猕猴桃", 22.0, 29.0, 38.0),
        ("红心火龙果", 7.6, 10.2, 13.6),
        ("褚橙", 14.0, 18.5, 24.0),
        ("沙糖桔", 5.6, 7.2, 9.2),
    ]
    deltas = [-0.04, -0.02, 0.01, -0.01, 0.03, 0.02, 0.0]
    rows: list[dict[str, Any]] = []
    for offset in range(days - 1, -1, -1):
        d_str = (base_day - timedelta(days=offset)).isoformat()
        factor = 1.0 + deltas[offset % len(deltas)]
        for idx, (name, min_p, avg_p, max_p) in enumerate(catalog):
            jitter = ((idx + offset) % 3 - 1) * 0.2
            rows.append(
                {
                    "name": name,
                    "category": "果品",
                    "min_price": round(max(1.0, min_p * factor + jitter), 2),
                    "avg_price": round(max(1.2, avg_p * factor + jitter), 2),
                    "max_price": round(max(1.5, max_p * factor + jitter), 2),
                    "spec": "KG",
                    "price_date": d_str,
                    "source": "mock",
                }
            )
    return rows


def parse_market_csv_text(raw_text: str, default_date: str | None = None) -> list[dict[str, Any]]:
    """
    解析手动粘贴或 CSV 上传的行情文本。
    支持列顺序：品名, 最低价, 平均价, 最高价, [规格(KG)], [日期(YYYY-MM-DD)]
    兼容英文逗号、中文逗号、制表符分隔及可选表头。
    """
    fallback_date = default_date or date.today().isoformat()
    cleaned_lines = []
    for line in raw_text.splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        if "\t" in s:
            s = ",".join(part.strip() for part in s.split("\t"))
        else:
            s = s.replace("，", ",")
        cleaned_lines.append(s)

    if not cleaned_lines:
        raise ValueError("未检测到可导入的行情文本内容")

    reader = csv.reader(io.StringIO("\n".join(cleaned_lines)))
    parsed_raw: list[dict[str, Any]] = []
    for idx, row in enumerate(reader, start=1):
        cols = [c.strip() for c in row if c is not None]
        if not cols or all(not c for c in cols):
            continue
        first = cols[0]
        if idx == 1 and any(h in first for h in ("品名", "名称", "name", "品种")):
            continue
        if len(cols) < 4:
            raise ValueError(f"第 {idx} 行字段不足（至少需要：品名,最低价,平均价,最高价）")

        name = cols[0]
        min_p = _safe_float(cols[1], -1)
        avg_p = _safe_float(cols[2], -1)
        max_p = _safe_float(cols[3], -1)
        if min_p < 0 or avg_p < 0 or max_p <= 0:
            raise ValueError(f"第 {idx} 行【{name}】价格格式无效，请填写大于 0 的数字")

        spec = "KG"
        p_date = fallback_date
        if len(cols) >= 5 and cols[4]:
            if re.match(r"^\d{4}[-/]\d{1,2}[-/]\d{1,2}$", cols[4]):
                p_date = _normalize_date_str(cols[4], fallback_date)
            else:
                spec = cols[4]
        if len(cols) >= 6 and cols[5]:
            p_date = _normalize_date_str(cols[5], fallback_date)

        parsed_raw.append(
            {
                "name": name,
                "min_price": min_p,
                "avg_price": avg_p,
                "max_price": max_p,
                "spec": spec,
                "price_date": p_date,
            }
        )

    merged = _merge_daily_rows(parsed_raw, source="manual")
    if not merged:
        raise ValueError("未解析出任何有效行情数据，请检查格式")
    return merged


def _normalize_date_str(raw: str, fallback: str) -> str:
    parts = re.split(r"[-/]", raw.strip())
    if len(parts) == 3:
        try:
            d = date(int(parts[0]), int(parts[1]), int(parts[2]))
            return d.isoformat()
        except ValueError:
            return fallback
    return fallback
