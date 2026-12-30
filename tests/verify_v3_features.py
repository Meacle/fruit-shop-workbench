from __future__ import annotations

import io
import os
import sqlite3
import sys
import tempfile
from datetime import date, timedelta
from pathlib import Path

import openpyxl
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import app.auth as auth_mod  # noqa: E402
import app.database as db_mod  # noqa: E402
from app.main import app  # noqa: E402
from app.miniprogram import MINIPROGRAM_TEMPLATE_HEADERS, MINIPROGRAM_TEMPLATE_INSTRUCTIONS  # noqa: E402


def _make_order_xlsx() -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(["订单序号", "订单来源", "应收金额", "优惠金额", "实付金额", "平台服务费", "预计收入", "订单状态"])
    ws.append(["#1", "快餐", 60, 0, 60, 2, 58, "制作中"])
    ws.append(["#2", "快餐", 20, 0, 20, 1, 19, "已完成"])
    ws.append(["#3", "快餐", 30, 0, 30, 0, 30, "已退款"])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _make_sales_xlsx() -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(["排名", "商品分类", "商品名称", "销量", "销售额(元)"])
    ws.append([1, "零食", "测试零食A", 3, 45])
    ws.append([2, "未知", "待补成本品", 2, 40])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def run_v3_tests() -> None:
    orig_db_path = db_mod.DB_PATH
    orig_backup_dir = db_mod.BACKUP_DIR

    with tempfile.TemporaryDirectory(prefix="tata_v3_test_") as tmp_dir_str:
        tmp_dir = Path(tmp_dir_str)
        test_db = tmp_dir / "v3_copy.db"
        test_backups = tmp_dir / "backups"
        test_backups.mkdir(parents=True, exist_ok=True)

        # Copy current production DB snapshot to preserve real 20 purchase_ledger rows in test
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
                # 1. Navigation & member removal
                idx_resp = client.get("/")
                assert idx_resp.status_code == 200
                assert 'data-view="members"' not in idx_resp.text, "左侧导航仍残留 members 菜单"
                assert 'data-view="pricing"' in idx_resp.text, "缺少商品定价中心菜单"
                assert 'data-view="snacks"' in idx_resp.text, "缺少零食管理菜单"
                assert "html5-qrcode.min.js" in idx_resp.text, "缺少离线扫码库脚本"
                assert "?v=3.2.0" in idx_resp.text, "缺少防缓存版本号"
                assert 'id="auth-gate"' in idx_resp.text, "缺少启动登录页"
                auth_mod.clear_rate_limits()
                r_login = client.post("/api/auth/login", json={"username": "admin", "password": auth_mod.DEFAULT_ADMIN_FALLBACK_PASSWORD})
                assert r_login.status_code == 200, r_login.text
                r_cp = client.post(
                    "/api/auth/change-password",
                    json={"old_password": auth_mod.DEFAULT_ADMIN_FALLBACK_PASSWORD, "new_password": "TestAdmin#2026"},
                )
                assert r_cp.status_code == 200, r_cp.text
                print("[PASS] 1. 导航重组、会员入口移除、离线扫码库与防缓存版本号校验通过")

                # 2. Dual-metric & reverse pricing (99% margin & 600% markup)
                r99 = client.post(
                    "/api/pricing/calculate",
                    json={"mode": "snack_gift", "rate_mode": "margin", "unit_cost": 1.0, "target_margin_pct": 99.0},
                )
                assert r99.status_code == 200 and abs(r99.json()["suggested_price"] - 100.0) < 0.01

                r600 = client.post(
                    "/api/pricing/calculate",
                    json={"mode": "snack_gift", "rate_mode": "markup", "unit_cost": 2.0, "target_markup_pct": 600.0},
                )
                assert r600.status_code == 200
                assert abs(r600.json()["suggested_price"] - 14.0) < 0.01
                assert abs(r600.json()["target_margin_pct"] - 85.71) < 0.02

                r_rev = client.post(
                    "/api/pricing/calculate",
                    json={"mode": "snack_gift", "unit_cost": 10.0, "custom_price": 8.0},
                )
                assert r_rev.status_code == 200 and r_rev.json()["is_below_cost"] is True
                assert abs(r_rev.json()["gross_profit"] - (-2.0)) < 0.01
                print("[PASS] 2. 双口径定价（99%毛利、600%加价、自定义售价反推与亏本预警）通过")

                # 3. Fruit cut BOM: packaging=0, manual default, purchase price ref, loss preset, >85% margin
                p_prices = client.get("/api/fruit-cut/purchase-prices")
                assert p_prices.status_code == 200

                lp_save = client.post(
                    "/api/fruit-cut/loss-presets",
                    json={"fruit_name": "测试凤梨", "loss_pct": 38.0, "raw_grams": 1000, "net_grams": 620},
                )
                assert lp_save.status_code == 200 and lp_save.json()["preset"]["source"] == "measured"

                rec = client.post(
                    "/api/fruit-cut/recipes",
                    json={
                        "name": "高毛利测试果切95",
                        "box_spec": "标准盒",
                        "packaging_cost": 0.0,
                        "pricing_mode": "margin",
                        "target_margin_pct": 95.0,
                        "items": [
                            {"fruit_name": "测试凤梨", "grams": 100.0, "price_per_kg": 20.0, "price_source": "manual", "process_loss_pct": 38.0}
                        ],
                    },
                )
                assert rec.status_code == 200, rec.text
                rec_data = rec.json()
                assert rec_data["packaging_cost"] == 0.0
                assert rec_data["created_at"] != ""
                assert abs(rec_data["target_margin_pct"] - 95.0) < 0.01
                client.delete(f"/api/fruit-cut/recipes/{rec_data['id']}")
                print("[PASS] 3. 果切 BOM 去包材、实测损耗记忆、添加日期与突破 85% 毛利校验通过")

                # 4. Snacks management + 45d yellow / 30d red / expired + official mini-program xlsx
                today = date.today()
                # Expired batch
                client.post("/api/snacks/stock-in", json={
                    "barcode": "6900000000001", "name": "过期测试饼干", "category": "零食",
                    "batch_qty": 5, "cost_price": 4.0, "retail_price": 10.0,
                    "prod_date": (today - timedelta(days=200)).isoformat(), "shelf_life_days": 180,
                })
                # Red batch (20 days left <= 30)
                client.post("/api/snacks/stock-in", json={
                    "barcode": "6900000000002", "name": "红标测试薯片", "category": "零食",
                    "batch_qty": 10, "cost_price": 3.0, "retail_price": 8.0,
                    "prod_date": (today - timedelta(days=160)).isoformat(), "shelf_life_days": 180,
                })
                # Yellow batch (40 days left <= 45 and > 30)
                client.post("/api/snacks/stock-in", json={
                    "barcode": "6900000000003", "name": "黄标测试果冻", "category": "零食",
                    "batch_qty": 12, "cost_price": 2.0, "retail_price": 14.0,
                    "prod_date": (today - timedelta(days=140)).isoformat(), "shelf_life_days": 180,
                })
                # Also create snack matching sales report fixture
                client.post("/api/snacks/stock-in", json={
                    "barcode": "6900000000004", "name": "测试零食A", "category": "零食",
                    "batch_qty": 20, "cost_price": 5.0, "retail_price": 15.0,
                    "prod_date": today.isoformat(), "shelf_life_days": 180,
                })

                lk = client.get("/api/snacks/lookup", params={"barcode": "6900000000003"}).json()
                assert lk["found"] is True and abs(lk["product"]["markup_pct"] - 600.0) < 0.01

                ov = client.get("/api/snacks/overview").json()
                assert ov["summary"]["expired_count"] >= 1
                assert ov["summary"]["red_count"] >= 1
                assert ov["summary"]["yellow_count"] >= 1

                # Official mini-program xlsx export
                mp_xlsx = client.get("/api/snacks/export-miniprogram.xlsx?scope=in_stock")
                assert mp_xlsx.status_code == 200
                assert len(mp_xlsx.content) < 200 * 1024
                wb = openpyxl.load_workbook(io.BytesIO(mp_xlsx.content))
                assert wb.sheetnames == ["Sheet1"]
                ws = wb["Sheet1"]
                for r_idx, expected_text in enumerate(MINIPROGRAM_TEMPLATE_INSTRUCTIONS, start=1):
                    assert ws.cell(r_idx, 1).value == expected_text
                row6 = [ws.cell(6, c).value for c in range(1, 10)]
                assert row6 == MINIPROGRAM_TEMPLATE_HEADERS, row6
                assert ws.cell(7, 2).value is not None
                print("[PASS] 4. 零食扫码档案、45天黄标/30天红标/已过期预警与小程序 9 列模板导出 (<200KB) 通过")

                # 5. Mini-program order & sales report import + permanent cost remembering
                ord_res = client.post(
                    "/api/settlements/import-orders",
                    files={"file": ("2026.12.14-2026.12.14(测试).xlsx", _make_order_xlsx(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
                )
                assert ord_res.status_code == 200
                ord_data = ord_res.json()
                assert ord_data["detected_date"] == "2026-12-14"
                assert ord_data["valid_count"] == 2 and ord_data["excluded_count"] == 1
                assert abs(ord_data["expected_income_total"] - 77.0) < 0.01

                sal_res = client.post(
                    "/api/settlements/import-sales",
                    files={"file": ("2026.12.14-2026.12.14(测试)(2).xlsx", _make_sales_xlsx(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
                )
                assert sal_res.status_code == 200
                sal_data = sal_res.json()
                assert sal_data["matched_count"] == 1 and sal_data["unmatched_count"] == 1
                assert abs(sal_data["total_goods_cost"] - 15.0) < 0.01

                # Remember unmatched item cost and verify re-import matches it!
                client.post("/api/settlements/product-costs", json={"product_name": "待补成本品", "category": "未知", "unit_cost": 7.5})
                sal_res2 = client.post(
                    "/api/settlements/import-sales",
                    files={"file": ("2026.12.14-2026.12.14(测试)(2).xlsx", _make_sales_xlsx(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
                ).json()
                assert sal_res2["matched_count"] == 2 and sal_res2["unmatched_count"] == 0
                assert abs(sal_res2["total_goods_cost"] - 30.0) < 0.01

                # Optional real .xls verification via env vars
                real_ord = os.environ.get("MP_ORDER_XLS", "").strip()
                real_sal = os.environ.get("MP_SALES_XLS", "").strip()
                if real_ord and Path(real_ord).exists():
                    ro = client.post(
                        "/api/settlements/import-orders",
                        files={"file": (Path(real_ord).name, Path(real_ord).read_bytes(), "application/vnd.ms-excel")},
                    )
                    assert ro.status_code == 200, ro.text
                    print(f"    [REAL .xls] 订单表解析成功: date={ro.json()['detected_date']}, valid={ro.json()['valid_count']}, expected_income=¥{ro.json()['expected_income_total']:.2f}")
                if real_sal and Path(real_sal).exists():
                    rs = client.post(
                        "/api/settlements/import-sales",
                        files={"file": (Path(real_sal).name, Path(real_sal).read_bytes(), "application/vnd.ms-excel")},
                    )
                    assert rs.status_code == 200, rs.text
                    print(f"    [REAL .xls] 日销表解析成功: date={rs.json()['detected_date']}, items={len(rs.json()['items'])}, sales=¥{rs.json()['total_sales_amount']:.2f}")

                print("[PASS] 5. 小程序订单/日销报表解析、取消退款剔除、成本匹配优先级与永久记忆校验通过")
        finally:
            db_mod.DB_PATH = orig_db_path
            db_mod.BACKUP_DIR = orig_backup_dir


if __name__ == "__main__":
    run_v3_tests()
