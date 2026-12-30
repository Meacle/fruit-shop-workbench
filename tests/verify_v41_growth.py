from __future__ import annotations

import io
import os
import re
import shutil
import sqlite3
import sys
import tempfile
from datetime import date, timedelta
from pathlib import Path
from unittest.mock import MagicMock, patch

from openpyxl import load_workbook

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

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
EMOJI_RE = re.compile(
    "[\U0001F300-\U0001F9FF\U00002600-\U000027BF\U0001FA00-\U0001FAFF]+",
    flags=re.UNICODE,
)


def run() -> None:
    td = Path(tempfile.mkdtemp(prefix="tata_v41_growth_"))
    test_db = td / "v41.db"
    test_backups = td / "backups"
    test_backups.mkdir(parents=True, exist_ok=True)
    live_db = ROOT / "fruit_shop.db"
    if live_db.exists():
        s = sqlite3.connect(str(live_db))
        d = sqlite3.connect(str(test_db))
        s.backup(d)
        d.close()
        s.close()

    os.environ["DB_PATH"] = str(test_db)
    os.environ["BACKUP_DIR"] = str(test_backups)
    os.environ["DISABLE_AUTO_BACKUP_SCHEDULER"] = "1"

    import app.auth as auth_mod
    import app.database as db_mod
    from fastapi.testclient import TestClient
    from app.main import app

    db_mod.DB_PATH = test_db
    db_mod.BACKUP_DIR = test_backups
    auth_mod.clear_rate_limits()

    try:
        # Static preflight on new v4.1 frontend files
        for rel in ["static/js/views-growth.js", "static/js/views-foodsafety.js", "static/sw.js", "static/index.html", "README.md"]:
            txt = (ROOT / rel).read_text(encoding="utf-8")
            assert "\u2014" not in txt and "\u2013" not in txt, f"禁用破折号: {rel}"
            assert EMOJI_RE.search(txt) is None, f"禁用 Emoji: {rel}"
            for term in FORBIDDEN_TERMS:
                assert term not in txt, f"敏感词 {term}: {rel}"
        print("[PASS] 1. v4.1.0 新增前端模块与文档静态规范预检通过")

        db_mod.init_schema(test_db)
        today = date.today()
        today_str = today.isoformat()
        month_str = today_str[:7]
        with db_mod.get_db(test_db) as c:
            c.execute("DELETE FROM user_sessions")
            c.execute("DELETE FROM users")
            c.execute("DELETE FROM shrinkage_records")
            auth_mod.ensure_default_admin(c)
            c.execute(
                "INSERT INTO inventory_batches (item_name, category, weight_qty, remaining_qty, unit, unit_cost, total_cost, purchase_date, shelf_life_days, expiry_date, status, note, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                ("测试红颜草莓", "水果", 30, 30, "斤", 15.0, 450.0, today_str, 1, today_str, "ACTIVE", "", db_mod.now_str()),
            )
            batch_id = c.execute("SELECT last_insert_rowid()").fetchone()[0]

        with TestClient(app) as admin:
            assert admin.get("/api/auth/status").json()["app_version"] == "4.1.0"
            for ep in ["/api/b2b/receivables", "/api/clearance/candidates", "/api/crm/customers", "/api/oa/cold-chain", "/api/advisor/overview", "/api/system/webhook/config", "/api/oa/commissions"]:
                assert admin.get(ep).status_code == 401, ep
            assert admin.post("/api/auth/login", json={"username": "admin", "password": auth_mod.DEFAULT_ADMIN_FALLBACK_PASSWORD}).status_code == 200
            assert admin.post("/api/auth/change-password", json={"old_password": auth_mod.DEFAULT_ADMIN_FALLBACK_PASSWORD, "new_password": "V41Admin@2026"}).status_code == 200

            cashier_perms = next(p["permissions"] for p in auth_mod.ROLE_PRESETS if p["key"] == "cashier")
            u1 = admin.post("/api/admin/users", json={"username": "stf1", "display_name": "小林", "password": "Staff@1234", "role": "staff", "hourly_rate": 22, "health_cert_no": "CZ8801", "health_cert_expiry": (today + timedelta(days=12)).isoformat(), "permissions": cashier_perms}).json()["user"]
            u2 = admin.post("/api/admin/users", json={"username": "stf2", "display_name": "小周", "password": "Staff@1234", "role": "staff", "hourly_rate": 20, "permissions": cashier_perms}).json()["user"]
            staff = TestClient(app)
            assert staff.post("/api/auth/login", json={"username": "stf1", "password": "Staff@1234"}).status_code == 200

            # 2. B2B A/R
            overdue_date = (today - timedelta(days=2)).isoformat()
            rb = admin.post("/api/b2b/receivables", json={"org_name": "常州中医院", "contact_name": "吴主任", "contact_phone": "13900008888", "total_amount": 1200, "paid_amount": 200, "due_date": overdue_date}).json()
            bid = rb["receivable"]["id"]
            assert rb["receivable"]["is_overdue"] is True and rb["receivable"]["outstanding_amount"] == 1000.0
            rp = admin.post(f"/api/b2b/receivables/{bid}/payments", json={"amount": 400, "pay_date": today_str}).json()
            assert rp["receivable"]["status"] == "PARTIAL" and rp["receivable"]["outstanding_amount"] == 600.0
            assert staff.get("/api/b2b/receivables").status_code == 403
            print("[PASS] 2. B2B 应收账款创建、部分回款、逾期预警与权限隔离通过")

            # 3. Evening clearance & CRM (phone masked + purchase arrival match)
            cl_adm = admin.get("/api/clearance/candidates").json()
            assert cl_adm["financial_masked"] is False and any(x["breakeven_price"] == 15.0 for x in cl_adm["candidates"])
            cl_stf = staff.get("/api/clearance/candidates").json()
            assert cl_stf["financial_masked"] is True and all(x["unit_cost"] is None and x["breakeven_price"] is None for x in cl_stf["candidates"])
            cp = staff.post("/api/clearance/copy", json={}).json()
            assert "晚市鲜果清仓接龙" in cp["copy_text"] and "🔥" in cp["copy_text"]

            admin.post("/api/crm/customers", json={"nickname": "苏女士", "phone": "13766669999", "favorite_tags": "草莓, 蓝莓"})
            s_crm = staff.get("/api/crm/customers").json()
            assert s_crm["customers"][0]["phone"] == "137****9999"
            pl = admin.post("/api/purchase-ledger/records", json={"purchaseDate": today_str, "supplier": "测试档口", "foodName": "丹东草莓", "variety": "奶油", "spec": "斤", "quantity": 6, "unitPrice": 18, "freight": 0, "amount": 108}).json()
            assert len(pl["crm_matches"]) == 1 and pl["crm_matches"][0]["nickname"] == "苏女士"
            print("[PASS] 3. 晚市清仓接龙、进价脱敏与 CRM 进货命中+手机号脱敏通过")

            # 4. Sampling vs Spoilage separation in Dashboard & P&L
            assert admin.post("/api/inventory/shrinkage", json={"batch_id": batch_id, "loss_qty": 2, "loss_date": today_str, "loss_type": "SPOILAGE", "reason": "坏果"}).status_code == 200
            assert admin.post("/api/inventory/shrinkage", json={"batch_id": batch_id, "loss_qty": 4, "loss_date": today_str, "loss_type": "SAMPLING", "reason": "试吃"}).status_code == 200
            assert admin.post("/api/inventory/shrinkage", json={"batch_id": batch_id, "loss_qty": 1, "loss_date": today_str, "loss_type": "STAFF_PERK", "reason": "员工福利"}).status_code == 200
            dash = admin.get("/api/dashboard").json()
            assert dash["kpis"]["week_shrinkage_cost"] == 30.0 and dash["kpis"]["week_sampling_cost"] == 60.0
            pnl = admin.get(f"/api/pnl?month={month_str}").json()
            assert pnl["shrinkage_loss"] == 30.0 and pnl["sampling_marketing_cost"] == 60.0 and pnl["staff_perk_cost"] == 15.0
            print("[PASS] 4. 试吃营销 / 员工福利 / 自然腐烂损耗分离核算通过")

            # 5. Cold chain temp alert, health cert 30d alert & Excel export
            cc = admin.post("/api/oa/cold-chain", json={"log_date": today_str, "shift": "morning", "cabinet_temp": 9.2, "freezer_temp": 5.1, "disinfected": True}).json()
            assert cc["log"]["is_alert"] == 1 and "风幕柜超温" in cc["log"]["alert_reason"] and "冷库超温" in cc["log"]["alert_reason"]
            assert admin.get("/api/oa/health-certs").json()["expiring_count"] == 1
            x_resp = admin.get(f"/api/oa/cold-chain/export.xlsx?month={month_str}")
            assert x_resp.status_code == 200
            wb = load_workbook(io.BytesIO(x_resp.content))
            assert "冷链温度与食安自查备查表" in str(wb.active["A1"].value)
            print("[PASS] 5. 冷链超温预警、健康证到期提醒与食安备查 Excel 导出通过")

            # 6. Weather cache/fallback & marketing calendar & Webhook async mock
            tmr = (today + timedelta(days=1)).isoformat()
            fake_get = MagicMock(status_code=200, raise_for_status=lambda: None)
            fake_get.json.return_value = {"daily": {"time": [today_str, tmr], "weathercode": [0, 63], "temperature_2m_max": [18, 10], "temperature_2m_min": [9, 4], "precipitation_probability_max": [10, 75], "precipitation_sum": [0, 10]}}
            with patch("httpx.get", return_value=fake_get) as mg:
                w1 = admin.get("/api/advisor/overview").json()["weather"]
                w2 = admin.get("/api/advisor/overview").json()["weather"]
                assert w1["from_cache"] is False and w2["from_cache"] is True and mg.call_count == 1
                assert "降雨" in w1["advice"]
            with patch("httpx.get", side_effect=Exception("offline")):
                w3 = admin.get("/api/advisor/overview?refresh=true").json()["weather"]
                assert w3["degraded"] is True
            assert len(admin.get("/api/advisor/events").json()["events"]) == 7

            admin.put("/api/system/webhook/config", json={"webhook_enabled": True, "webhook_platform": "wecom", "webhook_url": "https://example.com/wh?key=TOPSECRETKEY", "webhook_on_approval": True})
            with patch("httpx.post", return_value=MagicMock(status_code=200)) as mp:
                assert staff.post("/api/oa/approvals", json={"approval_type": "petty_cash", "title": "冰袋垫付", "amount": 30}).status_code == 201
                assert mp.call_count == 1
            logs = admin.get("/api/system/webhook/logs").json()["logs"]
            assert logs and all("TOPSECRETKEY" not in l["detail"] for l in logs)
            print("[PASS] 6. 天气 3h 缓存/超时降级、医院营销日历与 Webhook 异步推送通过")

            # 7. Commission calculation, anonymization & payroll sync
            with db_mod.get_db(test_db) as c:
                c.execute("INSERT INTO oa_attendance (user_id, work_date, clock_in_at, clock_out_at, hours, status, updated_at) VALUES (?,?,?,?,?,?,?)", (u1["id"], today_str, today_str + " 08:00:00", today_str + " 12:00:00", 4.0, "COMPLETED", db_mod.now_str()))
            admin.put("/api/oa/commissions/rules", json={"gift_mode": "fixed", "gift_threshold": 200, "gift_fixed_bonus": 15, "gift_rate_pct": 3, "clearance_rate_pct": 5})
            g = admin.post("/api/gifts/orders", json={"customer_name": "周女士", "delivery_type": "PICKUP", "delivery_at": today_str + " 18:00", "budget_amount": 300, "payment_status": "PAID", "sales_staff_id": u1["id"]}).json()["order"]
            admin.post(f"/api/gifts/orders/{g['id']}/status", json={"status": "COMPLETED"})
            admin.post("/api/oa/commissions/sales", json={"sale_date": today_str, "sale_type": "clearance", "item_name": "清仓礼盒", "sale_amount": 200, "sales_staff_id": u1["id"]})
            admin.post("/api/oa/commissions/sales", json={"sale_date": today_str, "sale_type": "high_margin", "item_name": "零食组合", "sale_amount": 100, "sales_staff_id": u2["id"]})

            s_comm = staff.get(f"/api/oa/commissions?month={month_str}").json()
            assert s_comm["my_summary"]["commission_amount"] == 25.0 and s_comm["total_commission"] is None
            assert all(e["sales_staff_id"] == u1["id"] for e in s_comm["entries"])
            att = admin.get(f"/api/oa/attendance?month={month_str}").json()
            p1 = next(x for x in att["payroll_summary"] if x["user_id"] == u1["id"])
            assert p1["base_payable_amount"] == 88.0 and p1["commission_amount"] == 25.0 and p1["payable_amount"] == 113.0
            admin.post("/api/oa/attendance/sync-pnl", json={"month": month_str})
            assert admin.get(f"/api/pnl?month={month_str}").json()["expenses"]["part_time_labor"] == 118.0
            print("[PASS] 7. 销售提成规则、匿名榜单与考勤薪资/P&L 联动通过")

        print("\n[SUCCESS] v4.1.0 全量增收与合规测试全部通过！")
    finally:
        auth_mod.clear_rate_limits()
        shutil.rmtree(td, ignore_errors=True)


if __name__ == "__main__":
    run()
