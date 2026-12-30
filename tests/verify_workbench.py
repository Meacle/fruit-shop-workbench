from __future__ import annotations

import re
import sys
from datetime import date
from pathlib import Path

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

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
    """检查 taste-skill 禁令（零破折号、零 Emoji）与全站去敏（零合伙人/股东/分红/股权/青果集等字样）。"""
    frontend_files = [
        ROOT / "static" / "index.html",
        ROOT / "static" / "css" / "workbench.css",
        ROOT / "static" / "js" / "app.js",
        ROOT / "static" / "js" / "state.js",
        ROOT / "static" / "js" / "views-purchase.js",
        ROOT / "static" / "js" / "views-core.js",
        ROOT / "static" / "js" / "views-bom.js",
        ROOT / "static" / "js" / "views-ops.js",
        ROOT / "static" / "js" / "charts.js",
        ROOT / "static" / "js" / "icons.js",
        ROOT / "static" / "js" / "api.js",
    ]
    emoji_re = re.compile(
        "[\U0001F300-\U0001F9FF\U00002600-\U000027BF\U0001FA00-\U0001FAFF]+",
        flags=re.UNICODE,
    )
    for path in frontend_files:
        txt = path.read_text(encoding="utf-8")
        assert "\u2014" not in txt, f"发现禁用长破折号 (—): {path.name}"
        assert "\u2013" not in txt, f"发现禁用短破折号 (–): {path.name}"
        m = emoji_re.search(txt)
        assert m is None, f"发现禁用 Emoji ({m.group(0)}): {path.name}"
        for term in FORBIDDEN_TERMS:
            assert term not in txt, f"发现未清理的敏感词【{term}】: {path.name}"

    for extra in [ROOT / "start.bat", ROOT / "README.md"]:
        txt = extra.read_text(encoding="utf-8")
        for term in FORBIDDEN_TERMS:
            assert term not in txt, f"发现未清理的敏感词【{term}】: {extra.name}"

    # Verify start.bat still has strict Windows CRLF line endings
    raw_bat = (ROOT / "start.bat").read_bytes()
    assert raw_bat.count(b"\r\n") > 50 and (raw_bat.count(b"\n") - raw_bat.count(b"\r\n")) == 0, "start.bat 非严格 CRLF"
    print("[PASS] 1. 静态预检通过（零破折号、零 Emoji、全站零敏感词、start.bat 严格 CRLF）")


def assert_no_forbidden_in_text(label: str, text: str) -> None:
    for term in FORBIDDEN_TERMS:
        assert term not in text, f"{label} 返回中仍包含敏感词【{term}】"


def run_verification() -> None:
    check_static_preflight_and_desensitization()

    with TestClient(app) as client:
        # 1. Verify existing DB incremental migration preserved Lingjiatang history & updated brand to TATA果物商店
        dash_resp = client.get("/api/dashboard")
        assert dash_resp.status_code == 200
        dash = dash_resp.json()
        assert dash["shop_name"] == "TATA果物商店", f"品牌未迁移: {dash['shop_name']}"
        assert "channel_contributions" not in dash
        assert_no_forbidden_in_text("GET /api/dashboard", dash_resp.text)

        # 2. Verify Lingjiatang Market Tracker data preserved & live readable
        mkt_resp = client.get("/api/market/prices")
        assert mkt_resp.status_code == 200
        mkt = mkt_resp.json()
        assert mkt["count"] > 0 and mkt["total_cached_records"] > 0
        print(
            f"[PASS] 2. 增量迁移与凌家塘数据保活通过 | 品牌={dash['shop_name']}, "
            f"行情缓存={mkt['total_cached_records']}条, 最新日期={mkt['active_date']}"
        )

        # 3. Verify Members API is completely de-sensitized
        mem_resp = client.get("/api/members")
        assert mem_resp.status_code == 200
        assert "channel_stats" not in mem_resp.json()
        assert_no_forbidden_in_text("GET /api/members", mem_resp.text)
        print(f"[PASS] 3. 会员账本去敏校验通过 | 共 {len(mem_resp.json()['members'])} 位会员，无推荐渠道字段")

        # 4. Verify Fruit Cut BOM Costing (List Seed Recipes + Create + Live Market Cost + Update + Delete)
        recipes_resp = client.get("/api/fruit-cut/recipes")
        assert recipes_resp.status_code == 200
        recipes = recipes_resp.json()["recipes"]
        assert len(recipes) >= 3, f"缺少默认果切演示配方: {len(recipes)}"

        bom_payload = {
            "name": "自测夏日鲜切四拼盒 (450g)",
            "box_spec": "500ml 锁鲜果切盒 + 冰袋",
            "packaging_cost": 2.0,
            "target_margin_pct": 55.0,
            "note": "自动化测试配方",
            "items": [
                {"fruit_name": "草莓", "market_fruit_name": "草莓", "grams": 120.0, "price_per_kg": 40.0, "use_market_price": True, "process_loss_pct": 10.0},
                {"fruit_name": "蓝莓", "market_fruit_name": "蓝莓", "grams": 80.0, "price_per_kg": 80.0, "use_market_price": True, "process_loss_pct": 5.0},
                {"fruit_name": "麒麟西瓜", "market_fruit_name": "麒麟西瓜", "grams": 150.0, "price_per_kg": 10.0, "use_market_price": True, "process_loss_pct": 35.0},
                {"fruit_name": "手工芒果丁", "market_fruit_name": "", "grams": 100.0, "price_per_kg": 28.0, "use_market_price": False, "process_loss_pct": 20.0},
            ],
        }
        created_resp = client.post("/api/fruit-cut/recipes", json=bom_payload)
        assert created_resp.status_code == 200, created_resp.text
        created = created_resp.json()
        rid = created["id"]
        c = created["costing"]
        assert abs(c["total_net_grams"] - 450.0) < 0.01
        assert c["total_cost"] == round(c["total_fruit_cost"] + 2.0, 2)
        assert abs(c["suggested_price"] - round(c["total_cost"] / 0.45, 2)) < 0.02

        # Clean up test recipe
        del_resp = client.delete(f"/api/fruit-cut/recipes/{rid}")
        assert del_resp.status_code == 200
        print(
            f"[PASS] 4. 果切多拼 BOM 核算通过 | 默认配方 {len(recipes)} 款, "
            f"测试四拼盒净重 {c['total_net_grams']:.0f}g, 含包材成本 ¥{c['total_cost']:.2f}, 55%毛利建议售价 ¥{c['suggested_price']:.2f}"
        )

        # 5. Verify Dynamic Margin Slider Calculator (Bulk Fruit vs Snack/Gift Separation)
        p_bulk = client.post(
            "/api/pricing/calculate",
            json={"mode": "bulk_fruit", "unit_cost": 23.0, "loss_rate_pct": 8.0, "target_margin_pct": 50.0},
        )
        assert p_bulk.status_code == 200
        assert abs(p_bulk.json()["breakeven_price"] - 25.0) < 0.01
        assert abs(p_bulk.json()["suggested_price"] - 50.0) < 0.01

        p_snack = client.post(
            "/api/pricing/calculate",
            json={"mode": "snack_gift", "unit_cost": 12.0, "packaging_cost": 2.0, "target_margin_pct": 65.0},
        )
        assert p_snack.status_code == 200
        assert abs(p_snack.json()["breakeven_price"] - 14.0) < 0.01
        assert abs(p_snack.json()["suggested_price"] - round(14.0 / 0.35, 2)) < 0.01
        print("[PASS] 5. 动态毛利滑块定价器通过（散装鲜果与零食/礼盒双模式精准核算）")

        # 6. Verify Daily Settlement Neutral Initial State + Redline Interception
        today_str = date.today().isoformat()
        st_prev = client.get("/api/settlements/preview", params={"settle_date": today_str}).json()
        if not st_prev["exists"]:
            assert st_prev["awaiting_input"] is True and st_prev["error_message"] == "", f"初始态不应报错: {st_prev}"
        if st_prev["member_recharge_total"] > 0:
            bad = client.post(
                "/api/settlements",
                json={"settle_date": today_str, "alipay_in": 10.0, "wechat_in": 10.0, "cash_in": 0.0},
            )
            assert bad.status_code == 400 and "防呆红线拦截" in bad.json()["detail"]
        print("[PASS] 6. 每日打烊对账初始中性态与不足充卡拦截校验通过")

        # 7. Verify P&L, CSV Export & Settings completely de-sensitized
        pnl_resp = client.get("/api/pnl")
        assert pnl_resp.status_code == 200
        assert "partners" not in pnl_resp.json()
        assert_no_forbidden_in_text("GET /api/pnl", pnl_resp.text)

        csv_resp = client.get("/api/pnl/export-csv")
        assert csv_resp.status_code == 200 and csv_resp.content.startswith(b"\xef\xbb\xbf")
        assert_no_forbidden_in_text("GET /api/pnl/export-csv", csv_resp.content.decode("utf-8"))

        cfg_resp = client.get("/api/settings")
        assert cfg_resp.status_code == 200
        assert "partners" not in cfg_resp.json()["settings"]
        assert_no_forbidden_in_text("GET /api/settings", cfg_resp.text)
        print("[PASS] 7. 月度经营损益表、CSV 导出与门店设置去敏校验全部通过")


if __name__ == "__main__":
    run_verification()
