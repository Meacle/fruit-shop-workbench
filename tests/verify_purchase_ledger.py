from __future__ import annotations

import io
import json
import os
import sqlite3
import sys
import tempfile
import zipfile
from pathlib import Path

import openpyxl
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import app.auth as auth_mod  # noqa: E402
import app.database as db_mod  # noqa: E402
from app.main import app  # noqa: E402
from app.purchase_ledger import HEADERS, import_purchase_backup_records  # noqa: E402
from app.updater import apply_zip_overlay  # noqa: E402

SYNTHETIC_BACKUP_PAYLOAD = {
    "records": [
        {
            "id": 1,
            "purchaseDate": "2026-12-28",
            "supplier": "示例批发档口A",
            "foodName": "越南猫山王",
            "variety": "",
            "spec": "件",
            "quantity": 3.0,
            "unitPrice": 350.0,
            "freight": 100.0,
            "amount": 1150.0,
            "prodDate": "",
            "shelfLife": "",
            "receiptNo": "",
            "supplierContact": "",
            "updatedAt": "2026-12-28 20:00:00",
        },
        {
            "id": 2,
            "purchaseDate": "2026-12-29",
            "supplier": "示例批发档口B",
            "foodName": "砂糖橘",
            "variety": "金秋",
            "spec": "斤",
            "quantity": 3.0,
            "unitPrice": 3.33,
            "freight": 0.0,
            "amount": 10.0,
            "prodDate": "",
            "shelfLife": "",
            "receiptNo": "",
            "supplierContact": "",
            "updatedAt": "2026-12-29 10:00:00",
        },
        {
            "id": 3,
            "purchaseDate": "2026-12-30",
            "supplier": "示例批发档口C",
            "foodName": "芭乐",
            "variety": "草莓芭乐",
            "spec": "KG",
            "quantity": 1.92,
            "unitPrice": 26.04,
            "freight": 0.0,
            "amount": 50.0,
            "prodDate": "",
            "shelfLife": "",
            "receiptNo": "",
            "supplierContact": "",
            "updatedAt": "2026-12-30 19:40:00",
        },
    ]
}


def _load_backup_fixture() -> tuple[dict, str]:
    env_path = os.environ.get("PURCHASE_BACKUP_JSON", "").strip()
    if env_path:
        p = Path(env_path).expanduser().resolve()
        if p.exists():
            return json.loads(p.read_text(encoding="utf-8")), f"外部备份文件 ({p.name})"
    return SYNTHETIC_BACKUP_PAYLOAD, "内置合成样例 (3 条)"


def run_tests() -> None:
    backup_payload, fixture_label = _load_backup_fixture()
    records = backup_payload["records"] if isinstance(backup_payload, dict) else backup_payload
    expected_count = len(records)
    expected_qty = round(sum(float(r.get("quantity") or 0) for r in records), 4)
    expected_freight = round(sum(float(r.get("freight") or 0) for r in records), 2)
    expected_amount = round(sum(float(r.get("amount") or 0) for r in records), 2)

    orig_db_path = db_mod.DB_PATH
    orig_backup_dir = db_mod.BACKUP_DIR

    with tempfile.TemporaryDirectory(prefix="tata_purchase_test_") as tmp_dir_str:
        tmp_dir = Path(tmp_dir_str)
        test_db = tmp_dir / "fruit_shop_copy.db"
        test_backups = tmp_dir / "backups"
        test_backups.mkdir(parents=True, exist_ok=True)

        # 1. 老库平滑迁移测试：先创建仅有旧版 11 张表的副本，确保新表自动建出且老数据行数完全不变
        pre_tables_before: dict[str, int] = {}
        if orig_db_path.exists():
            src = sqlite3.connect(str(orig_db_path))
            dst = sqlite3.connect(str(test_db))
            src.backup(dst)
            dst.execute("DROP TABLE IF EXISTS purchase_ledger")
            dst.commit()
            for (tname,) in dst.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
            ).fetchall():
                pre_tables_before[tname] = dst.execute(f"SELECT COUNT(*) FROM {tname}").fetchone()[0]
            dst.close()
            src.close()

        # 切换模块 DB_PATH / BACKUP_DIR 到临时副本（绝不触碰生产库）
        db_mod.DB_PATH = test_db
        db_mod.BACKUP_DIR = test_backups

        try:
            db_mod.init_schema(test_db)
            conn = sqlite3.connect(str(test_db))
            tables_after = {
                r[0]
                for r in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
                ).fetchall()
            }
            assert "purchase_ledger" in tables_after, "平滑迁移后缺少 purchase_ledger 表"
            for tname, old_cnt in pre_tables_before.items():
                new_cnt = conn.execute(f"SELECT COUNT(*) FROM {tname}").fetchone()[0]
                if tname == "shop_settings":
                    assert new_cnt >= old_cnt, f"表 {tname} 行数减少: {old_cnt} -> {new_cnt}"
                else:
                    assert new_cnt == old_cnt, f"表 {tname} 行数变化: {old_cnt} -> {new_cnt}"
            conn.close()
            print(f"[PASS] 1. 老库平滑迁移通过（保留 {len(pre_tables_before)} 张原表及全部数据，新增 purchase_ledger）")

            # 2. 幂等导入测试 + 重复执行验证
            with db_mod.get_db(test_db) as c:
                r1 = import_purchase_backup_records(c, backup_payload, mode="if_empty")
                assert r1["imported"] == expected_count and r1["totalCount"] == expected_count, r1
                assert abs(r1["totalAmount"] - expected_amount) < 0.001, r1
                assert abs(r1["totalFreight"] - expected_freight) < 0.001, r1

                r2 = import_purchase_backup_records(c, backup_payload, mode="if_empty")
                assert r2["imported"] == 0 and r2["totalCount"] == expected_count, r2

                r3 = import_purchase_backup_records(c, backup_payload, mode="dedupe")
                assert r3["imported"] == 0 and r3["skipped"] == expected_count and r3["totalCount"] == expected_count, r3
            print(
                f"[PASS] 2. {fixture_label} 幂等导入通过（总额 ¥{expected_amount:.2f} / 运费 ¥{expected_freight:.2f}，重复导入不翻倍）"
            )

            with TestClient(app) as client:
                auth_mod.clear_rate_limits()
                with db_mod.get_db(test_db) as c:
                    c.execute("DELETE FROM user_sessions")
                    c.execute("DELETE FROM users")
                    auth_mod.ensure_default_admin(c)
                r_login = client.post("/api/auth/login", json={"username": "admin", "password": auth_mod.DEFAULT_ADMIN_FALLBACK_PASSWORD})
                assert r_login.status_code == 200, r_login.text
                r_cp = client.post(
                    "/api/auth/change-password",
                    json={"old_password": auth_mod.DEFAULT_ADMIN_FALLBACK_PASSWORD, "new_password": "TestAdmin#2026"},
                )
                assert r_cp.status_code == 200, r_cp.text
                # 3. 首页启动页已移除 & 模块已注册
                idx_resp = client.get("/")
                assert idx_resp.status_code == 200
                assert "splash-root" not in idx_resp.text, "首页仍残留 splash-root"
                assert 'data-view="purchase"' in idx_resp.text, "导航缺少 purchase 入口"
                assert "no-cache" in idx_resp.headers.get("cache-control", ""), "首页缺少 no-cache 响应头"

                app_js_resp = client.get("/static/js/app.js")
                assert app_js_resp.status_code == 200
                assert "views-purchase.js" in app_js_resp.text
                assert "splash.js" not in app_js_resp.text
                print("[PASS] 3. 启动页已彻底移除、进货台账一级入口已注册、静态资源 no-cache 已生效")

                # 4. 导出的 Excel 13 列全格式断言
                xlsx_all = client.get("/api/purchase-ledger/export.xlsx?scope=all")
                assert xlsx_all.status_code == 200
                wb = openpyxl.load_workbook(io.BytesIO(xlsx_all.content))
                ws = wb.active
                merged_ranges = {str(rng) for rng in ws.merged_cells.ranges}
                assert "A1:M1" in merged_ranges, f"缺少 A1:M1 合并单元格: {merged_ranges}"
                row2_headers = [ws.cell(row=2, column=col).value for col in range(1, 14)]
                assert row2_headers == HEADERS, f"表头不匹配: {row2_headers}"
                tr = max(expected_count + 3, 3)
                assert abs(float(ws.cell(row=tr, column=6).value) - expected_qty) < 0.001, ws.cell(row=tr, column=6).value
                assert abs(float(ws.cell(row=tr, column=8).value) - expected_freight) < 0.001, ws.cell(row=tr, column=8).value
                assert abs(float(ws.cell(row=tr, column=9).value) - expected_amount) < 0.001, ws.cell(row=tr, column=9).value
                assert ws.cell(row=3, column=9).number_format == "0.00"
                assert ws.cell(row=3, column=9).border.left.style == "thin"
                assert ws.page_setup.orientation == "landscape"
                assert ws.page_setup.fitToWidth == 1

                # 空筛选导出仍包含标题、表头与合计为 0 的合计行
                xlsx_empty = client.get("/api/purchase-ledger/export.xlsx?scope=filtered&supplier=__NONEXIST__")
                assert xlsx_empty.status_code == 200
                wb_e = openpyxl.load_workbook(io.BytesIO(xlsx_empty.content))
                ws_e = wb_e.active
                assert ws_e.cell(row=3, column=1).value == "合计（共 0 笔）"
                assert float(ws_e.cell(row=3, column=9).value) == 0.0
                print("[PASS] 4. Excel 导出格式断言通过（A1:M1、13 列表头、F/H/I 汇总、thin 边框、0.00、横向 A4）")

                # 5. 校验规则与手动抹零/反推精度保护测试
                bad_qty = client.post(
                    "/api/purchase-ledger/records",
                    json={"purchaseDate": "2026-12-30", "supplier": "测试", "foodName": "苹果", "quantity": 0, "unitPrice": 5},
                )
                assert bad_qty.status_code == 400 and "数量必须大于 0" in bad_qty.json()["detail"]

                bad_zero = client.post(
                    "/api/purchase-ledger/records",
                    json={"purchaseDate": "2026-12-30", "supplier": "测试", "foodName": "苹果", "quantity": 2, "unitPrice": 0, "amount": 0},
                )
                assert bad_zero.status_code == 400

                # unitPrice=0 且 amount>0 合法
                ok_p0 = client.post(
                    "/api/purchase-ledger/records",
                    json={"purchaseDate": "2026-12-30", "supplier": "测试档口", "foodName": "草莓", "quantity": 2, "unitPrice": 0, "amount": 25},
                )
                assert ok_p0.status_code == 201 and ok_p0.json()["record"]["amount"] == 25.0

                # unitPrice 留空 且 amount>0 合法
                ok_p_empty = client.post(
                    "/api/purchase-ledger/records",
                    json={"purchaseDate": "2026-12-30", "supplier": "测试档口", "foodName": "蓝莓", "quantity": 3, "unitPrice": "", "amount": 10},
                )
                assert ok_p_empty.status_code == 201 and ok_p_empty.json()["record"]["amount"] == 10.0

                # 精度保护经典用例 1 & 2
                ok_r1 = client.post(
                    "/api/purchase-ledger/records",
                    json={"purchaseDate": "2026-12-30", "supplier": "精度测试", "foodName": "砂糖橘", "variety": "特甜", "quantity": 3, "unitPrice": 3.33, "freight": 0, "amount": 10},
                )
                assert ok_r1.status_code == 201
                rec1 = ok_r1.json()["record"]
                assert rec1["amount"] == 10.0, rec1

                ok_r2 = client.post(
                    "/api/purchase-ledger/records",
                    json={"purchaseDate": "2026-12-30", "supplier": "精度测试", "foodName": "芭乐", "quantity": 1.92, "unitPrice": 26.04, "freight": 0, "amount": 50},
                )
                assert ok_r2.status_code == 201
                rec2 = ok_r2.json()["record"]
                assert rec2["amount"] == 50.0, rec2

                # 筛选与更新、删除
                flt = client.get("/api/purchase-ledger/records", params={"supplier": "精度测试", "variety": "特甜"})
                assert flt.status_code == 200 and flt.json()["filteredCount"] == 1

                upd = client.put(
                    f"/api/purchase-ledger/records/{rec1['id']}",
                    json={"purchaseDate": "2026-12-30", "supplier": "精度测试", "foodName": "砂糖橘", "variety": "特甜", "quantity": 3, "unitPrice": 3.33, "freight": 2, "amount": 12},
                )
                assert upd.status_code == 200 and upd.json()["record"]["amount"] == 12.0

                for rid in (ok_p0.json()["record"]["id"], ok_p_empty.json()["record"]["id"], rec1["id"], rec2["id"]):
                    d_resp = client.delete(f"/api/purchase-ledger/records/{rid}")
                    assert d_resp.status_code == 200

                miss_resp = client.put(
                    "/api/purchase-ledger/records/999999",
                    json={"purchaseDate": "2026-12-30", "supplier": "x", "foodName": "y", "quantity": 1, "unitPrice": 1},
                )
                assert miss_resp.status_code == 404
                print("[PASS] 5. CRUD、筛选、校验拦截与抹零反推精度保护断言全部通过")

                # 6. 热更新状态/配置与 ZIP 覆盖防丢库保护测试
                st_resp = client.get("/api/system/update/status")
                assert st_resp.status_code == 200 and st_resp.json()["app_version"] == "4.0.0"
                cfg_resp = client.put(
                    "/api/system/update/config",
                    json={"update_repo_url": "https://github.com/Meacle/fruit-shop-workbench", "update_branch": "main", "update_proxy": ""},
                )
                assert cfg_resp.status_code == 200

                fake_root = tmp_dir / "zip_target"
                fake_root.mkdir()
                (fake_root / "fruit_shop.db").write_bytes(b"ORIGINAL_DB_DATA")
                zbuf = io.BytesIO()
                with zipfile.ZipFile(zbuf, "w") as zf:
                    zf.writestr("fruit-shop-workbench-main/fruit_shop.db", b"CORRUPTED")
                    zf.writestr("fruit-shop-workbench-main/backups/evil.db", b"CORRUPTED")
                    zf.writestr("fruit-shop-workbench-main/app/hello.txt", b"UPDATED_OK")
                updated = apply_zip_overlay(zbuf.getvalue(), fake_root)
                assert (fake_root / "fruit_shop.db").read_bytes() == b"ORIGINAL_DB_DATA"
                assert not (fake_root / "backups" / "evil.db").exists()
                assert (fake_root / "app" / "hello.txt").read_bytes() == b"UPDATED_OK"
                assert updated == ["app/hello.txt"]
                print("[PASS] 6. 热更新状态/配置与 ZIP 覆盖防覆盖数据库保护测试通过")
        finally:
            db_mod.DB_PATH = orig_db_path
            db_mod.BACKUP_DIR = orig_backup_dir


if __name__ == "__main__":
    run_tests()
