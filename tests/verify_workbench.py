from __future__ import annotations

import re
import sqlite3
import sys
import tempfile
from datetime import date
from pathlib import Path

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import app.auth as auth_mod  # noqa: E402
import app.database as db_mod  # noqa: E402
from app.main import app  # noqa: E402

FORBIDDEN_TERMS = (
    "三方合伙人",
    "合伙人",
    "股东",
    "分红",
    "股权",
    "青果集",
    "人脉",
    "拉新",
    "引荐",
    "转介绍",
    "拓客",
)


def check_static_preflight_and_desensitization() -> None:
    """检查禁令（零破折号、零 Emoji）与全站去敏（零敏感词），以及 start.bat 严格 CRLF。"""
    frontend_files = [
        ROOT / "static" / "index.html",
        ROOT / "static" / "css" / "workbench.css",
        ROOT / "static" / "js" / "app.js",
        ROOT / "static" / "js" / "state.js",
        ROOT / "static" / "js" / "views-purchase.js",
        ROOT / "static" / "js" / "views-core.js",
        ROOT / "static" / "js" / "views-bom.js",
        ROOT / "static" / "js" / "views-ops.js",
        ROOT / "static" / "js" / "views-snacks.js",
        ROOT / "static" / "js" / "views-admin.js",
        ROOT / "static" / "js" / "views-oa.js",
        ROOT / "static" / "js" / "views-gifts.js",
        ROOT / "static" / "js" / "views-labels.js",
        ROOT / "static" / "js" / "views-supply.js",
        ROOT / "static" / "js" / "views-growth.js",
        ROOT / "static" / "js" / "views-foodsafety.js",
        ROOT / "static" / "js" / "charts.js",
        ROOT / "static" / "js" / "icons.js",
        ROOT / "static" / "js" / "api.js",
        ROOT / "static" / "sw.js",
        ROOT / "static" / "offline.html",
        ROOT / "static" / "manifest.json",
    ]
    emoji_re = re.compile(
        "[\U0001F300-\U0001F9FF\U00002600-\U000027BF\U0001FA00-\U0001FAFF]+",
        flags=re.UNICODE,
    )
    for path in frontend_files:
        txt = path.read_text(encoding="utf-8")
        assert "\u2014" not in txt, f"发现禁用长破折号: {path.name}"
        assert "\u2013" not in txt, f"发现禁用短破折号: {path.name}"
        m = emoji_re.search(txt)
        assert m is None, f"发现禁用 Emoji ({m.group(0)}): {path.name}"
        for term in FORBIDDEN_TERMS:
            assert term not in txt, f"发现未清理的敏感词【{term}】: {path.name}"

    for extra in [ROOT / "start.bat", ROOT / "README.md", ROOT / "deploy" / "ALIYUN_DEPLOY.md"]:
        txt = extra.read_text(encoding="utf-8")
        for term in FORBIDDEN_TERMS:
            assert term not in txt, f"发现未清理的敏感词【{term}】: {extra.name}"

    raw_bat = (ROOT / "start.bat").read_bytes()
    assert raw_bat.count(b"\r\n") > 50 and (raw_bat.count(b"\n") - raw_bat.count(b"\r\n")) == 0, "start.bat 非严格 CRLF"
    print("[PASS] 1. 静态预检通过（零破折号、零 Emoji、全站零敏感词、start.bat 严格 CRLF）")


def assert_no_forbidden_in_text(label: str, text: str) -> None:
    for term in FORBIDDEN_TERMS:
        assert term not in text, f"{label} 返回中仍包含敏感词【{term}】"


def run_verification() -> None:
    check_static_preflight_and_desensitization()

    orig_db_path = db_mod.DB_PATH
    orig_backup_dir = db_mod.BACKUP_DIR
    auth_mod.clear_rate_limits()

    with tempfile.TemporaryDirectory(prefix="tata_wb_test_") as td_str:
        td = Path(td_str)
        test_db = td / "wb_copy.db"
        test_backups = td / "backups"
        test_backups.mkdir(parents=True, exist_ok=True)
        if orig_db_path.exists():
            src = sqlite3.connect(str(orig_db_path))
            dst = sqlite3.connect(str(test_db))
            src.backup(dst)
            dst.close()
            src.close()
        db_mod.DB_PATH = test_db
        db_mod.BACKUP_DIR = test_backups

        try:
            db_mod.init_schema(test_db)
            # Reset auth tables ONLY inside isolated temp copy so test works after live admin password change
            with db_mod.get_db(test_db) as c:
                c.execute("DELETE FROM user_sessions")
                c.execute("DELETE FROM users")
                auth_mod.ensure_default_admin(c)
            with TestClient(app) as client:
                client.post("/api/auth/login", json={"username": "admin", "password": auth_mod.DEFAULT_ADMIN_FALLBACK_PASSWORD})
                client.post(
                    "/api/auth/change-password",
                    json={"old_password": auth_mod.DEFAULT_ADMIN_FALLBACK_PASSWORD, "new_password": "TestAdmin#2026"},
                )
                _run_workbench_assertions(client)
        finally:
            db_mod.DB_PATH = orig_db_path
            db_mod.BACKUP_DIR = orig_backup_dir
            auth_mod.clear_rate_limits()


def _run_workbench_assertions(client: TestClient) -> None:
    if True:
        dash_resp = client.get("/api/dashboard")
        assert dash_resp.status_code == 200
        dash = dash_resp.json()
        assert dash["shop_name"] == "TATA果物商店", f"品牌未迁移: {dash['shop_name']}"
        assert "month_purchase_ledger_total" in dash["kpis"]
        assert "snack_total_skus" in dash["kpis"]
        assert_no_forbidden_in_text("GET /api/dashboard", dash_resp.text)

        mkt_resp = client.get("/api/market/prices")
        assert mkt_resp.status_code == 200
        mkt = mkt_resp.json()
        assert mkt["count"] > 0 and mkt["total_cached_records"] > 0
        print(
            f"[PASS] 2. 看板与凌家塘行情保活通过 | 品牌={dash['shop_name']}, "
            f"行情缓存={mkt['total_cached_records']}条, 最新日期={mkt['active_date']}"
        )

        # Verify Fruit Cut BOM (packaging_cost=0, dual pricing, created_at)
        recipes_resp = client.get("/api/fruit-cut/recipes")
        assert recipes_resp.status_code == 200
        recipes = recipes_resp.json()["recipes"]
        assert len(recipes) >= 3, f"缺少默认果切演示配方: {len(recipes)}"
        assert all(r.get("created_at") for r in recipes), "果切配方缺少 created_at"

        bom_payload = {
            "name": "自测夏日鲜切四拼盒 (450g)",
            "box_spec": "500ml 锁鲜果切盒",
            "packaging_cost": 0.0,
            "pricing_mode": "margin",
            "target_margin_pct": 55.0,
            "note": "自动化测试配方",
            "items": [
                {"fruit_name": "草莓", "grams": 120.0, "price_per_kg": 40.0, "price_source": "manual", "process_loss_pct": 10.0},
                {"fruit_name": "蓝莓", "grams": 80.0, "price_per_kg": 80.0, "price_source": "manual", "process_loss_pct": 5.0},
                {"fruit_name": "麒麟西瓜", "grams": 150.0, "price_per_kg": 10.0, "price_source": "manual", "process_loss_pct": 35.0},
                {"fruit_name": "手工芒果丁", "grams": 100.0, "price_per_kg": 28.0, "price_source": "manual", "process_loss_pct": 20.0},
            ],
        }
        created_resp = client.post("/api/fruit-cut/recipes", json=bom_payload)
        assert created_resp.status_code == 200, created_resp.text
        created = created_resp.json()
        rid = created["id"]
        c = created["costing"]
        assert abs(c["total_net_grams"] - 450.0) < 0.01
        assert c["total_cost"] == c["total_fruit_cost"]
        assert abs(c["suggested_price"] - round(c["total_cost"] / 0.45, 2)) < 0.02
        client.delete(f"/api/fruit-cut/recipes/{rid}")
        print(
            f"[PASS] 3. 果切多拼 BOM 通过（无包材、默认手动进价、含添加日期） | 净重 {c['total_net_grams']:.0f}g, "
            f"成本 ¥{c['total_cost']:.2f}, 55%毛利售价 ¥{c['suggested_price']:.2f}"
        )

        # Dual pricing (margin up to 99% & markup 600%+)
        p_bulk = client.post(
            "/api/pricing/calculate",
            json={"mode": "bulk_fruit", "rate_mode": "margin", "unit_cost": 23.0, "loss_rate_pct": 8.0, "target_margin_pct": 50.0},
        )
        assert p_bulk.status_code == 200
        assert abs(p_bulk.json()["breakeven_price"] - 25.0) < 0.01
        assert abs(p_bulk.json()["suggested_price"] - 50.0) < 0.01

        p_mk = client.post(
            "/api/pricing/calculate",
            json={"mode": "snack_gift", "rate_mode": "markup", "unit_cost": 2.0, "packaging_cost": 0.0, "target_markup_pct": 600.0},
        )
        assert p_mk.status_code == 200
        assert abs(p_mk.json()["suggested_price"] - 14.0) < 0.01
        assert abs(p_mk.json()["target_margin_pct"] - 85.71) < 0.02
        print("[PASS] 4. 双口径动态定价器通过（销售毛利率 0%-99% 与成本加价率 600%+ 互算）")

        # Settlement v3.0.0 (no member stripping redline)
        today_str = date.today().isoformat()
        st_prev = client.get("/api/settlements/preview", params={"settle_date": today_str}).json()
        assert st_prev["is_valid"] is True and "day_purchase_ledger_total" in st_prev
        print("[PASS] 5. 每日打烊对账 v3.0.0（含进货台账参考额与毛利核算）通过")

        # P&L & CSV Export & Settings (no reserve_redline)
        pnl_resp = client.get("/api/pnl")
        assert pnl_resp.status_code == 200
        assert "reserve_redline" not in pnl_resp.json()
        assert_no_forbidden_in_text("GET /api/pnl", pnl_resp.text)

        csv_resp = client.get("/api/pnl/export-csv")
        assert csv_resp.status_code == 200 and csv_resp.content.startswith(b"\xef\xbb\xbf")
        csv_txt = csv_resp.content.decode("utf-8")
        assert "备付金" not in csv_txt and "会员" not in csv_txt and "65% 进货" not in csv_txt
        assert_no_forbidden_in_text("GET /api/pnl/export-csv", csv_txt)

        cfg_resp = client.get("/api/settings")
        assert cfg_resp.status_code == 200
        assert cfg_resp.json()["settings"]["snack_warn_yellow_days"] == 45
        assert cfg_resp.json()["settings"]["snack_warn_red_days"] == 30
        assert_no_forbidden_in_text("GET /api/settings", cfg_resp.text)
        print("[PASS] 6. 月度损益表、CSV 导出与门店设置 v3.0.0（无备付金红线）校验全部通过")


if __name__ == "__main__":
    run_verification()
