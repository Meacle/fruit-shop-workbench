"""Automated verification suite for v4.2.0 Pricing Center Refactor."""

from __future__ import annotations

import io
import json
import os
import sqlite3
import sys
import tempfile
from pathlib import Path

from fastapi.testclient import TestClient
from openpyxl import load_workbook

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

LEGACY_SCHEMA = """
CREATE TABLE fruit_cut_recipes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    box_spec TEXT NOT NULL DEFAULT '标准果切盒',
    packaging_cost REAL NOT NULL DEFAULT 0.0 CHECK(packaging_cost >= 0),
    target_margin_pct REAL NOT NULL DEFAULT 50.0 CHECK(target_margin_pct >= 0 AND target_margin_pct < 100),
    pricing_mode TEXT NOT NULL DEFAULT 'margin',
    custom_price REAL,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE TABLE fruit_cut_recipe_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recipe_id INTEGER NOT NULL REFERENCES fruit_cut_recipes(id) ON DELETE CASCADE,
    fruit_name TEXT NOT NULL,
    market_fruit_name TEXT NOT NULL DEFAULT '',
    grams REAL NOT NULL CHECK(grams > 0),
    price_per_kg REAL NOT NULL CHECK(price_per_kg >= 0),
    use_market_price INTEGER NOT NULL DEFAULT 0,
    price_source TEXT NOT NULL DEFAULT 'manual',
    process_loss_pct REAL NOT NULL DEFAULT 15.0 CHECK(process_loss_pct >= 0 AND process_loss_pct < 95)
);
"""


def login_client(app, username: str, password: str) -> TestClient:
    client = TestClient(app)
    resp = client.post("/api/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200, f"登录失败 {username}: {resp.status_code} {resp.text}"
    return client


def test_legacy_upgrade_and_auto_backup() -> None:
    import app.database as db_mod
    from app.ledger import list_fruit_cut_recipes

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        legacy_db = tmp_dir / "fruit_shop.db"
        conn = sqlite3.connect(str(legacy_db))
        conn.row_factory = sqlite3.Row
        conn.executescript(LEGACY_SCHEMA)
        conn.execute(
            """
            INSERT INTO fruit_cut_recipes (
                id, name, box_spec, packaging_cost, target_margin_pct, pricing_mode, custom_price, note, created_at, updated_at
            ) VALUES (1, '旧版三拼测试盒', '450ml 盒', 0.0, 52.0, 'margin', NULL, '历史数据', '2026-12-20', '2026-12-20 10:00:00')
            """
        )
        conn.executemany(
            """
            INSERT INTO fruit_cut_recipe_items (
                recipe_id, fruit_name, market_fruit_name, grams, price_per_kg, use_market_price, price_source, process_loss_pct
            ) VALUES (1, ?, '', ?, ?, 0, 'manual', ?)
            """,
            [
                ("草莓", 140.0, 48.0, 10.0),
                ("蓝莓", 80.0, 92.0, 5.0),
                ("蜜瓜", 180.0, 15.0, 30.0),
            ],
        )
        conn.commit()
        conn.close()

        # Pre-upgrade expected cost (computed directly from raw legacy formula)
        pre_cost = round(
            (140.0 / 0.9) * (48.0 / 1000.0)
            + (80.0 / 0.95) * (92.0 / 1000.0)
            + (180.0 / 0.7) * (15.0 / 1000.0),
            2,
        )
        pre_price = round(pre_cost / (1.0 - 0.52), 2)

        db_mod.init_schema(legacy_db)

        backup_files = list((tmp_dir / "backups").glob("pre_pricing_upgrade_*.db"))
        assert len(backup_files) == 1, f"未生成自动升级备份文件: {backup_files}"
        bconn = sqlite3.connect(str(backup_files[0]))
        b_cnt = bconn.execute("SELECT COUNT(*) FROM fruit_cut_recipes").fetchone()[0]
        b_it_cnt = bconn.execute("SELECT COUNT(*) FROM fruit_cut_recipe_items").fetchone()[0]
        bconn.close()
        assert b_cnt == 1 and b_it_cnt == 3, "自动备份快照数据不完整"

        with db_mod.get_db(legacy_db) as mconn:
            recipes = list_fruit_cut_recipes(mconn)
            assert len(recipes) == 1, "旧版配方数量发生丢失"
            r = recipes[0]
            assert r["category"] == "果切/拼盘", f"旧数据默认分类异常: {r['category']}"
            c = r["costing"]
            assert len(c["items"]) == 3
            assert abs(c["total_cost"] - pre_cost) < 0.01, f"升级前后成本不一致: {c['total_cost']} vs {pre_cost}"
            assert abs(c["suggested_price"] - pre_price) < 0.01, f"升级前后售价不一致: {c['suggested_price']} vs {pre_price}"
            for it in c["items"]:
                assert it["price_unit"] == "kg" and it["qty_unit"] == "g"

    print("[PASS] 1. 旧格式无单位字段增量升级 + pre_pricing_upgrade 自动备份 + 成本零偏差")


def run_api_tests() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        os.environ["DB_PATH"] = str(tmp_dir / "fruit_shop.db")
        os.environ["BACKUP_DIR"] = str(tmp_dir / "backups")
        os.environ["OA_UPLOAD_DIR"] = str(tmp_dir / "uploads")
        os.environ["DISABLE_AUTO_BACKUP_SCHEDULER"] = "1"
        os.environ["DEFAULT_ADMIN_PASSWORD"] = "Admin@1234"

        import app.database as db_mod
        import app.oa as oa_mod
        import app.main as main_mod

        db_mod.DB_PATH = tmp_dir / "fruit_shop.db"
        db_mod.BACKUP_DIR = tmp_dir / "backups"
        oa_mod.UPLOAD_DIR = tmp_dir / "uploads"
        main_mod.DB_PATH = db_mod.DB_PATH
        main_mod.BACKUP_DIR = db_mod.BACKUP_DIR
        main_mod.UPLOAD_DIR = oa_mod.UPLOAD_DIR

        db_mod.init_schema(db_mod.DB_PATH)
        app = main_mod.app

        admin = login_client(app, "admin", "Admin@1234")
        ch = admin.post("/api/auth/change-password", json={"old_password": "Admin@1234", "new_password": "StrongAdmin@2027"})
        assert ch.status_code == 200, ch.text

        # Check static version and tabs
        idx = admin.get("/")
        assert idx.status_code == 200 and "?v=4.2.0" in idx.text
        st = admin.get("/api/auth/status").json()
        assert st["app_version"] == "4.2.0"

        # Test 2: Mixed multi-unit precision
        # 2a. 元/斤 (15.0) + g (200, loss 0%) => 6.00; loss 20% => 7.50
        c1 = admin.post(
            "/api/fruit-cut/calculate",
            json={
                "items": [
                    {"fruit_name": "红颜草莓", "qty": 200, "qty_unit": "g", "unit_price": 15.0, "price_unit": "jin", "process_loss_pct": 0}
                ],
                "target_margin_pct": 50.0,
            },
        ).json()
        assert abs(c1["total_cost"] - 6.00) < 0.01, c1
        assert abs(c1["total_net_grams"] - 200.0) < 0.1, c1
        assert c1["spec_summary"] == "总净重 200g", c1

        c1_loss = admin.post(
            "/api/fruit-cut/calculate",
            json={
                "items": [
                    {"fruit_name": "红颜草莓", "qty": 200, "qty_unit": "g", "unit_price": 15.0, "price_unit": "jin", "process_loss_pct": 20}
                ],
                "target_margin_pct": 50.0,
            },
        ).json()
        assert abs(c1_loss["total_cost"] - 7.50) < 0.01, c1_loss

        # 2b. 元/kg (30.0) + 斤 (0.5, loss 0%) => 7.50, 250g
        c2 = admin.post(
            "/api/fruit-cut/calculate",
            json={
                "items": [
                    {"fruit_name": "蜜瓜", "qty": 0.5, "qty_unit": "jin", "unit_price": 30.0, "price_unit": "kg", "process_loss_pct": 0}
                ],
                "target_margin_pct": 50.0,
            },
        ).json()
        assert abs(c2["total_cost"] - 7.50) < 0.01 and abs(c2["total_net_grams"] - 250.0) < 0.1, c2

        # 2c. 元/g (0.05) + kg (0.2, loss 0%) => 10.00, 200g
        c3 = admin.post(
            "/api/fruit-cut/calculate",
            json={
                "items": [
                    {"fruit_name": "蓝莓", "qty": 0.2, "qty_unit": "kg", "unit_price": 0.05, "price_unit": "g", "process_loss_pct": 0}
                ],
                "target_margin_pct": 50.0,
            },
        ).json()
        assert abs(c3["total_cost"] - 10.00) < 0.01 and abs(c3["total_net_grams"] - 200.0) < 0.1, c3

        # 2d. 元/个 (2.98) + 个 (2, loss 0%) => 5.96, total_net_grams 0, spec_summary "2个"
        c4 = admin.post(
            "/api/fruit-cut/calculate",
            json={
                "items": [
                    {"fruit_name": "爱媛橙", "qty": 2, "qty_unit": "piece", "unit_price": 2.98, "price_unit": "piece", "process_loss_pct": 0}
                ],
                "target_margin_pct": 50.0,
            },
        ).json()
        assert abs(c4["total_cost"] - 5.96) < 0.01, c4
        assert c4["total_net_grams"] == 0.0, c4
        assert c4["spec_summary"] == "2个", c4
        assert c4["items"][0]["unit_cost_label"] == "¥2.98/个", c4

        # 2e. Multi-piece & mixed weight+piece summaries
        c5 = admin.post(
            "/api/fruit-cut/calculate",
            json={
                "items": [
                    {"fruit_name": "苹果", "qty": 1, "qty_unit": "piece", "unit_price": 3.5, "price_unit": "piece", "process_loss_pct": 0},
                    {"fruit_name": "百香果", "qty": 1, "qty_unit": "piece", "unit_price": 2.0, "price_unit": "piece", "process_loss_pct": 0},
                ],
                "target_margin_pct": 50.0,
            },
        ).json()
        assert abs(c5["total_cost"] - 5.50) < 0.01 and c5["spec_summary"] == "苹果 1个 + 百香果 1个", c5

        c6 = admin.post(
            "/api/fruit-cut/calculate",
            json={
                "items": [
                    {"fruit_name": "草莓", "qty": 200, "qty_unit": "g", "unit_price": 40.0, "price_unit": "kg", "process_loss_pct": 10},
                    {"fruit_name": "椰青", "qty": 1, "qty_unit": "piece", "unit_price": 9.9, "price_unit": "piece", "process_loss_pct": 0},
                ],
                "target_margin_pct": 50.0,
            },
        ).json()
        expected_c6 = round((200.0 / 0.9) * 0.04 + 9.9, 2)
        assert abs(c6["total_cost"] - expected_c6) < 0.01, c6
        assert c6["spec_summary"] == "净重 200g + 椰青 1个", c6
        print("[PASS] 2. kg / 斤 / g / 个 混合单位换算与规格摘要精度校验通过")

        # Test 3: Create, Save-As-New, Overwrite -> Undo, Delete -> Recycle Bin Restore
        r_a = admin.post(
            "/api/fruit-cut/recipes",
            json={
                "name": "橙子双果盒",
                "category": "整果/盒装",
                "box_spec": "双果礼盒",
                "pricing_mode": "margin",
                "target_margin_pct": 45.0,
                "items": [
                    {"fruit_name": "爱媛橙", "qty": 2, "qty_unit": "piece", "unit_price": 2.98, "price_unit": "piece", "process_loss_pct": 0}
                ],
            },
        )
        assert r_a.status_code == 200, r_a.text
        rec_a = r_a.json()
        aid = rec_a["id"]
        orig_cost = rec_a["costing"]["total_cost"]

        # Save-as-new must not overwrite A
        r_b = admin.post(
            "/api/fruit-cut/recipes",
            json={
                "name": "橙子三果盒",
                "category": "整果/盒装",
                "box_spec": "三果礼盒",
                "pricing_mode": "margin",
                "target_margin_pct": 45.0,
                "items": [
                    {"fruit_name": "爱媛橙", "qty": 3, "qty_unit": "piece", "unit_price": 2.98, "price_unit": "piece", "process_loss_pct": 0}
                ],
            },
        )
        assert r_b.status_code == 200, r_b.text
        assert admin.get("/api/fruit-cut/recipes").json()["count"] == 2

        # Overwrite A -> restore from returned history_id
        upd = admin.put(
            f"/api/fruit-cut/recipes/{aid}",
            json={
                "name": "橙子误改名",
                "category": "果切/拼盘",
                "box_spec": "改错盒",
                "pricing_mode": "margin",
                "target_margin_pct": 60.0,
                "items": [
                    {"fruit_name": "西瓜", "qty": 300, "qty_unit": "g", "unit_price": 10.0, "price_unit": "kg", "process_loss_pct": 35}
                ],
            },
        )
        assert upd.status_code == 200, upd.text
        upd_data = upd.json()
        assert upd_data.get("history_id"), f"未返回 history_id: {upd_data}"
        hid_upd = upd_data["history_id"]

        restored_u = admin.post(f"/api/fruit-cut/history/{hid_upd}/restore")
        assert restored_u.status_code == 200, restored_u.text
        rec_a_after = restored_u.json()["recipe"]
        assert rec_a_after["name"] == "橙子双果盒"
        assert rec_a_after["category"] == "整果/盒装"
        assert abs(rec_a_after["costing"]["total_cost"] - orig_cost) < 0.01

        # Delete A -> check recycle bin -> restore
        d_resp = admin.delete(f"/api/fruit-cut/recipes/{aid}")
        assert d_resp.status_code == 200, d_resp.text
        hid_del = d_resp.json()["history_id"]
        assert admin.get("/api/fruit-cut/recipes").json()["count"] == 1

        del_hist = admin.get("/api/fruit-cut/history?action=DELETE").json()
        assert any(h["id"] == hid_del and h["recipe_name"] == "橙子双果盒" for h in del_hist["items"])

        restored_d = admin.post(f"/api/fruit-cut/history/{hid_del}/restore")
        assert restored_d.status_code == 200, restored_d.text
        assert admin.get("/api/fruit-cut/recipes").json()["count"] == 2
        assert restored_d.json()["recipe"]["name"] == "橙子双果盒"
        print("[PASS] 3. 另存为新单品不覆盖 + 覆盖一键撤销回滚 + 删除回收站恢复全部通过")

        # Test 5 (run before export so JSON backup contains retail items too)
        ret_calc = admin.post(
            "/api/pricing/calculate",
            json={"mode": "snack_gift", "rate_mode": "markup", "unit_cost": 10.0, "packaging_cost": 2.0, "target_markup_pct": 600.0},
        )
        assert ret_calc.status_code == 200 and abs(ret_calc.json()["suggested_price"] - 84.0) < 0.01

        ret_create = admin.post(
            "/api/pricing/retail-items",
            json={
                "name": "轻奢车厘子礼盒",
                "category": "精品礼盒",
                "unit_cost": 88.0,
                "packaging_cost": 12.0,
                "pricing_mode": "markup",
                "target_markup_pct": 80.0,
                "note": "含手提袋丝带",
            },
        )
        assert ret_create.status_code == 201, ret_create.text
        ret_id = ret_create.json()["item"]["id"]
        assert abs(ret_create.json()["item"]["suggested_price"] - 180.0) < 0.01
        ret_upd = admin.put(
            f"/api/pricing/retail-items/{ret_id}",
            json={
                "name": "轻奢车厘子礼盒",
                "category": "精品礼盒",
                "unit_cost": 90.0,
                "packaging_cost": 10.0,
                "pricing_mode": "custom_price",
                "custom_price": 199.0,
                "note": "活动价",
            },
        )
        assert ret_upd.status_code == 200 and abs(ret_upd.json()["item"]["suggested_price"] - 199.0) < 0.01
        print("[PASS] 4. 礼盒 / 零食 Tab 独立测算与定价库 CRUD 校验通过")

        # Test 4: Excel + JSON Export/Import + RBAC Masking
        xlsx_resp = admin.get("/api/fruit-cut/export.xlsx")
        assert xlsx_resp.status_code == 200, xlsx_resp.text
        wb = load_workbook(io.BytesIO(xlsx_resp.content))
        assert wb.sheetnames == ["单品定价总表", "原料配方明细表"], wb.sheetnames
        assert wb["单品定价总表"].max_row == 3
        assert wb["原料配方明细表"].max_row == 3

        json_resp = admin.get("/api/fruit-cut/export.json")
        assert json_resp.status_code == 200, json_resp.text
        backup_obj = json.loads(json_resp.content.decode("utf-8"))
        assert backup_obj["schema_version"] == "4.2.0"
        assert len(backup_obj["recipes"]) == 2
        assert len(backup_obj["retail_items"]) == 1

        # Append mode skips existing names and inserts new ones
        import_payload = json.loads(json.dumps(backup_obj, ensure_ascii=False))
        import_payload["recipes"].append(
            {
                "name": "酸奶蓝莓碗",
                "category": "酸奶/拌果",
                "box_spec": "400ml 圆碗",
                "pricing_mode": "margin",
                "target_margin_pct": 55.0,
                "items": [{"fruit_name": "蓝莓", "qty": 100, "qty_unit": "g", "unit_price": 45.0, "price_unit": "jin", "process_loss_pct": 5}],
            }
        )
        imp_append = admin.post("/api/fruit-cut/import.json?mode=append", json={"mode": "append", "data": import_payload})
        assert imp_append.status_code == 200, imp_append.text
        assert imp_append.json()["created_recipes"] == 1
        assert imp_append.json()["skipped_recipes"] == 2
        assert imp_append.json()["skipped_retail"] == 1

        # Overwrite mode updates existing names and records history snapshots
        hist_before = admin.get("/api/fruit-cut/history?action=UPDATE").json()["count"]
        import_payload["recipes"][0]["note"] = "覆盖测试备注"
        imp_ow = admin.post("/api/fruit-cut/import.json?mode=overwrite", json={"mode": "overwrite", "data": import_payload})
        assert imp_ow.status_code == 200, imp_ow.text
        assert imp_ow.json()["updated_recipes"] == 3
        hist_after = admin.get("/api/fruit-cut/history?action=UPDATE").json()["count"]
        assert hist_after == hist_before + 3

        # RBAC: Staff without view_cost_and_margin gets masked views & stripped Excel & 403 on JSON export
        u_resp = admin.post(
            "/api/admin/users",
            json={
                "username": "staff_pricing",
                "display_name": "测试店员",
                "password": "StaffUser@2027",
                "role": "staff",
                "permissions": ["pricing:view"],
                "must_change_password": False,
            },
        )
        assert u_resp.status_code in (200, 201), u_resp.text
        staff = login_client(app, "staff_pricing", "StaffUser@2027")
        s_recipes = staff.get("/api/fruit-cut/recipes").json()["recipes"]
        for r in s_recipes:
            assert r["financial_masked"] is True
            assert r["costing"]["total_cost"] is None
            for it in r["costing"]["items"]:
                assert it["unit_price"] is None and it["unit_cost_label"] is None and it["price_per_kg"] is None
        s_xlsx = staff.get("/api/fruit-cut/export.xlsx")
        assert s_xlsx.status_code == 200
        s_wb = load_workbook(io.BytesIO(s_xlsx.content))
        assert s_wb.sheetnames == ["门店标准出品表", "标准配方明细表"], s_wb.sheetnames
        s_headers = [c.value for c in s_wb["门店标准出品表"][1]]
        assert not any("成本" in str(h) or "毛利" in str(h) for h in s_headers)
        assert staff.get("/api/fruit-cut/export.json").status_code == 403

        print("[PASS] 5. Excel (.xlsx) 双表导出 + JSON 备份导入(append/overwrite) + 员工财务脱敏通过")
        print("\n[SUCCESS] v4.2.0 商品定价中心全量验收通过！")


if __name__ == "__main__":
    test_legacy_upgrade_and_auto_backup()
    run_api_tests()
