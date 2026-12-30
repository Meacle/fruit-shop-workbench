from __future__ import annotations

import sqlite3
import sys
import tempfile
from datetime import date, timedelta
from pathlib import Path

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import app.auth as auth_mod  # noqa: E402
import app.database as db_mod  # noqa: E402
import app.oa as oa_mod  # noqa: E402
from app.main import app  # noqa: E402

# Minimal valid 1x1 PNG bytes
TINY_PNG = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x06\x00\x00\x00\x1f\x15c4\x00\x00\x00\rIDATx\x9cc\xf8\xcf\xc0\xf0"
    b"\x1f\x00\x05\x00\x01\xff\x89\x99=\x1d\x00\x00\x00\x00IEND\xaeB`\x82"
)


def run_v32_tests() -> None:
    orig_db_path = db_mod.DB_PATH
    orig_backup_dir = db_mod.BACKUP_DIR
    orig_upload_dir = oa_mod.UPLOAD_DIR
    auth_mod.clear_rate_limits()

    with tempfile.TemporaryDirectory(prefix="tata_v32_test_") as td_str:
        td = Path(td_str)
        test_db = td / "v32_copy.db"
        test_backups = td / "backups"
        test_uploads = td / "uploads_oa"
        test_backups.mkdir(parents=True, exist_ok=True)
        test_uploads.mkdir(parents=True, exist_ok=True)

        if orig_db_path.exists():
            src = sqlite3.connect(str(orig_db_path))
            dst = sqlite3.connect(str(test_db))
            src.backup(dst)
            dst.close()
            src.close()

        db_mod.DB_PATH = test_db
        db_mod.BACKUP_DIR = test_backups
        oa_mod.UPLOAD_DIR = test_uploads

        try:
            db_mod.init_schema(test_db)
            # Reset auth tables ONLY inside isolated temp copy so test works after live admin password change
            with db_mod.get_db(test_db) as c:
                c.execute("DELETE FROM user_sessions")
                c.execute("DELETE FROM users")
                auth_mod.ensure_default_admin(c)
            with TestClient(app) as admin:
                # 1. Version & OA nav check
                idx = admin.get("/")
                assert idx.status_code == 200
                assert "?v=4.0.0" in idx.text
                assert 'data-view="oa"' in idx.text
                assert 'id="login-trusted-device"' in idx.text
                assert admin.get("/api/auth/status").json()["app_version"] == "4.0.0"

                # Login & change default admin password
                rl = admin.post(
                    "/api/auth/login",
                    json={"username": "admin", "password": auth_mod.DEFAULT_ADMIN_FALLBACK_PASSWORD, "trusted_device": True},
                )
                assert rl.status_code == 200
                # Admin MUST NEVER receive trusted device max-age cookie
                assert "max-age=" not in rl.headers.get("set-cookie", "").lower()
                assert rl.json()["trusted_device_active"] is False
                admin.post(
                    "/api/auth/change-password",
                    json={"old_password": auth_mod.DEFAULT_ADMIN_FALLBACK_PASSWORD, "new_password": "AdminV32#2026"},
                )

                # Create staff account without view_cost_and_margin, with hourly_rate=25 & allow_trusted_device=True
                r_staff = admin.post(
                    "/api/admin/users",
                    json={
                        "username": "staff_a",
                        "display_name": "兼职小陈",
                        "password": "Staff@2026",
                        "role": "staff",
                        "role_label": "店员 / 收银员",
                        "hourly_rate": 25.0,
                        "allow_trusted_device": True,
                        "permissions": [
                            "oa:view",
                            "dashboard:view",
                            "pricing:view",
                            "purchase:view",
                            "snacks:view",
                            "snacks:edit",
                            "inventory:view",
                        ],
                    },
                )
                assert r_staff.status_code == 201, r_staff.text
                staff_id = r_staff.json()["user"]["id"]

                # Ensure there is a snack product to inspect masking on
                admin.post(
                    "/api/snacks/stock-in",
                    json={
                        "barcode": "6903200000001",
                        "name": "脱敏测试脆片",
                        "batch_qty": 10,
                        "cost_price": 4.5,
                        "retail_price": 12.0,
                        "prod_date": date.today().isoformat(),
                        "shelf_life_days": 180,
                    },
                )

                # Second browser client for staff_a with trusted_device=True
                staff = TestClient(app)
                try:
                    rs_login = staff.post(
                        "/api/auth/login",
                        json={"username": "staff_a", "password": "Staff@2026", "trusted_device": True},
                    )
                    assert rs_login.status_code == 200 and rs_login.json()["trusted_device_active"] is True
                    assert "max-age=" in rs_login.headers.get("set-cookie", "").lower()

                    # 2. Field-level financial masking verification
                    recipes = staff.get("/api/fruit-cut/recipes").json()
                    assert recipes["financial_masked"] is True
                    r0 = recipes["recipes"][0]
                    assert r0["costing"]["total_cost"] is None
                    assert r0["costing"]["target_margin_pct"] is None
                    assert r0["costing"]["items"][0]["price_per_kg"] is None
                    assert r0["costing"]["items"][0]["item_cost"] is None
                    assert r0["costing"]["suggested_price"] is not None
                    assert r0["costing"]["items"][0]["grams"] > 0

                    pr = staff.post(
                        "/api/pricing/calculate",
                        json={"mode": "snack_gift", "unit_cost": 10.0, "target_margin_pct": 50.0},
                    ).json()
                    assert pr["financial_masked"] is True and pr["unit_cost"] is None and pr["suggested_price"] == 20.0

                    pp = staff.get("/api/fruit-cut/purchase-prices").json()
                    assert pp["financial_masked"] is True and pp["items"] == []

                    pl = staff.get("/api/purchase-ledger/records").json()
                    assert pl["financial_masked"] is True and pl["totalAmount"] is None
                    if pl["records"]:
                        assert pl["records"][0]["unitPrice"] is None and pl["records"][0]["amount"] is None

                    sn = staff.get("/api/snacks/overview").json()
                    assert sn["financial_masked"] is True
                    assert sn["products"][0]["cost_price"] is None
                    assert sn["products"][0]["gross_margin_pct"] is None
                    assert sn["products"][0]["retail_price"] > 0

                    inv = staff.get("/api/inventory/batches").json()
                    assert inv["financial_masked"] is True
                    if inv["batches"]:
                        assert inv["batches"][0]["unit_cost"] is None and inv["batches"][0]["total_cost"] is None

                    dash = staff.get("/api/dashboard").json()
                    assert dash["financial_masked"] is True
                    assert dash["kpis"]["month_true_revenue"] is None
                    assert dash["kpis"]["month_gross_profit"] is None
                    assert dash["trends_14d"]["true_revenue"] == []
                    print("[PASS] 1. 普通员工字段级财务脱敏校验通过（果切/定价/进货台账/零食/批次/看板零泄密）")

                    # 3. Trusted device survives restart while admin strict session is cleared
                    with db_mod.get_db(test_db) as conn:
                        auth_mod.rotate_boot_id(conn, clear_trusted=False)
                    assert staff.get("/api/oa/my-workspace").status_code == 200
                    assert admin.get("/api/dashboard").status_code == 401
                    admin.post("/api/auth/login", json={"username": "admin", "password": "AdminV32#2026"})
                    print("[PASS] 2. 普通员工受信任设备 7 天免重登与管理员严格会话策略隔离校验通过")

                    # 4. Attendance clock-in/out, adjust hours & sync payroll to P&L
                    ci = staff.post("/api/oa/attendance/clock-in", json={})
                    assert ci.status_code == 200
                    att_id = ci.json()["record"]["id"]
                    co = staff.post("/api/oa/attendance/clock-out", json={})
                    assert co.status_code == 200

                    today_s = date.today().isoformat()
                    adj = admin.put(
                        f"/api/oa/attendance/{att_id}",
                        json={"clock_in_at": f"{today_s} 09:00:00", "clock_out_at": f"{today_s} 17:00:00", "note": "测试核算8小时"},
                    )
                    assert adj.status_code == 200 and abs(adj.json()["record"]["hours"] - 8.0) < 0.01

                    cur_month = date.today().strftime("%Y-%m")
                    att_ov = admin.get(f"/api/oa/attendance?month={cur_month}").json()
                    assert abs(att_ov["total_part_time_pay"] - 200.0) < 0.01
                    sync = admin.post("/api/oa/attendance/sync-pnl", json={"month": cur_month})
                    assert sync.status_code == 200
                    pnl_after_sync = admin.get(f"/api/pnl?month={cur_month}").json()
                    assert abs(pnl_after_sync["expenses"]["part_time_labor"] - 200.0) < 0.01
                    print("[PASS] 3. 打卡考勤、工时修正、薪资核算与一键同步月度损益表校验通过")

                    # 5. Weekly shifts & copy previous week
                    prev_mon = (date.today() - timedelta(days=date.today().weekday() + 7)).isoformat()
                    this_mon = (date.today() - timedelta(days=date.today().weekday())).isoformat()
                    assert admin.put("/api/oa/shifts", json={"shift_date": prev_mon, "shift_slot": "morning", "user_ids": [staff_id]}).status_code == 200
                    cp = admin.post("/api/oa/shifts/copy-prev-week", json={"week_start": this_mon})
                    assert cp.status_code == 200 and cp.json()["copied_count"] == 1
                    print("[PASS] 4. 周排班与一键复制上周排班校验通过")

                    # 6. SOP Checklist & Shift Handover
                    sop = staff.get(f"/api/oa/sop?sop_date={today_s}").json()
                    assert len(sop["items"]) >= 8
                    tid = sop["items"][0]["id"]
                    toggled = staff.post("/api/oa/sop/toggle", json={"template_id": tid, "sop_date": today_s, "completed": True}).json()
                    assert toggled["items"][0]["completed"] is True

                    ho = staff.post("/api/oa/handovers", json={"title": "明日取礼盒", "content": "王女士15点自提", "priority": "urgent"}).json()
                    assert staff.post(f"/api/oa/handovers/{ho['item']['id']}/handle").status_code == 200
                    print("[PASS] 5. 开闭店 SOP 清单与交接班留言板校验通过")

                    # 7. Approvals (petty cash + large shrinkage with real PNG photo upload + reject)
                    misc_before = pnl_after_sync["expenses"]["misc_cost"]
                    shrink_before = pnl_after_sync["shrinkage_loss"]

                    apr1 = staff.post(
                        "/api/oa/approvals",
                        data={"approval_type": "petty_cash", "title": "买冰袋与胶带", "amount": "35.5", "expense_month": cur_month, "description": "前台急用"},
                        files={"photo": ("receipt.png", TINY_PNG, "image/png")},
                    )
                    assert apr1.status_code == 201, apr1.text
                    a1 = apr1.json()["item"]
                    assert a1["photo_path"].startswith("/static/uploads/oa/")
                    assert staff.post(f"/api/oa/approvals/{a1['id']}/review", json={"decision": "APPROVED"}).status_code == 403
                    assert admin.post(f"/api/oa/approvals/{a1['id']}/review", json={"decision": "APPROVED"}).status_code == 200

                    apr2 = staff.post(
                        "/api/oa/approvals",
                        data={"approval_type": "large_shrinkage", "title": "整箱车厘子碰伤", "amount": "120", "loss_qty": "2.5", "expense_month": cur_month},
                    )
                    assert apr2.status_code == 201
                    assert admin.post(f"/api/oa/approvals/{apr2.json()['item']['id']}/review", json={"decision": "APPROVED"}).status_code == 200

                    pnl_after_apr = admin.get(f"/api/pnl?month={cur_month}").json()
                    assert abs(pnl_after_apr["expenses"]["misc_cost"] - (misc_before + 35.5)) < 0.01
                    assert abs(pnl_after_apr["shrinkage_loss"] - (shrink_before + 120.0)) < 0.01

                    apr3 = staff.post("/api/oa/approvals", json={"approval_type": "petty_cash", "title": "无效报销", "amount": 10}).json()
                    assert admin.post(f"/api/oa/approvals/{apr3['item']['id']}/review", json={"decision": "REJECTED", "review_note": ""}).status_code == 400
                    assert admin.post(f"/api/oa/approvals/{apr3['item']['id']}/review", json={"decision": "REJECTED", "review_note": "缺少凭证"}).status_code == 200
                    print("[PASS] 6. 零星垫付报销与大额报损凭证上传、单级审批自动入账及驳回校验通过")

                    # 8. Announcements & mandatory read receipt + Restock request
                    ann = admin.post("/api/oa/announcements", json={"title": "调价通知", "content": "草莓今日 29.8 元/斤", "require_confirm": True}).json()
                    aid = ann["item"]["id"]
                    ws_before = staff.get("/api/oa/my-workspace").json()
                    assert ws_before["unread_count"] == 1
                    assert staff.post(f"/api/oa/announcements/{aid}/ack").status_code == 200
                    ws_after = staff.get("/api/oa/my-workspace").json()
                    assert ws_after["unread_count"] == 0
                    ann_admin = admin.get("/api/oa/announcements").json()["items"][0]
                    assert ann_admin["read_count"] >= 1

                    rs = staff.post("/api/oa/restock", json={"item_name": "450ml果切盒", "category": "果切盒", "urgency": "urgent", "note": "剩20个"}).json()
                    assert admin.post(f"/api/oa/restock/{rs['item']['id']}/purchase").status_code == 200
                    print("[PASS] 7. 门店公告强制已读回执与缺货耗材提报核销校验通过")

                    # 9. Full persistent business audit logs (no delete endpoint, filterable, paginated)
                    au = admin.get("/api/admin/business-audit-logs?module=oa&page=1&page_size=20")
                    assert au.status_code == 200 and au.json()["total"] >= 10
                    assert admin.delete("/api/admin/business-audit-logs").status_code in (404, 405)
                    assert staff.get("/api/admin/business-audit-logs").status_code == 403
                    print("[PASS] 8. 全量业务审计日志持久化、筛选分页、禁删与权限拦截校验通过")
                finally:
                    staff.close()
        finally:
            db_mod.DB_PATH = orig_db_path
            db_mod.BACKUP_DIR = orig_backup_dir
            oa_mod.UPLOAD_DIR = orig_upload_dir
            auth_mod.clear_rate_limits()


if __name__ == "__main__":
    run_v32_tests()
