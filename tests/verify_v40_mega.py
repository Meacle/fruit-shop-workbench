from __future__ import annotations

import os
import re
import shutil
import sqlite3
import sys
import tempfile
import time
from datetime import date, datetime, timedelta
from pathlib import Path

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
    td = Path(tempfile.mkdtemp(prefix="tata_v40_mega_"))
    test_db = td / "v40.db"
    test_backups = td / "backups"
    test_uploads = td / "uploads"
    test_backups.mkdir(parents=True, exist_ok=True)
    test_uploads.mkdir(parents=True, exist_ok=True)
    (test_uploads / "receipt.jpg").write_bytes(b"test" * 128)

    live_db = ROOT / "fruit_shop.db"
    if live_db.exists():
        s = sqlite3.connect(str(live_db))
        d = sqlite3.connect(str(test_db))
        s.backup(d)
        d.close()
        s.close()

    os.environ["DB_PATH"] = str(test_db)
    os.environ["BACKUP_DIR"] = str(test_backups)
    os.environ["OA_UPLOAD_DIR"] = str(test_uploads)
    os.environ["DISABLE_AUTO_BACKUP_SCHEDULER"] = "1"

    import app.auth as auth_mod
    import app.database as db_mod
    import app.oa as oa_mod
    from fastapi.testclient import TestClient
    from app.main import app

    db_mod.DB_PATH = test_db
    db_mod.BACKUP_DIR = test_backups
    oa_mod.UPLOAD_DIR = test_uploads
    auth_mod.clear_rate_limits()

    try:
        db_mod.init_schema(test_db)
        with db_mod.get_db(test_db) as c:
            c.execute("DELETE FROM user_sessions")
            c.execute("DELETE FROM users")
            auth_mod.ensure_default_admin(c)

            today = date.today().isoformat()
            c.execute(
                "INSERT OR REPLACE INTO market_prices (name, category, min_price, avg_price, max_price, spec, price_date, source, updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
                ("草莓", "果品", 36, 40, 44, "KG", today, "test", db_mod.now_str()),
            )
            c.execute(
                "INSERT INTO purchase_ledger (purchase_date, supplier, food_name, variety, spec, quantity, unit_price, freight, amount, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (today, "测试鲜果档口", "草莓", "红颜", "斤", 10, 26, 0, 260, db_mod.now_str(), db_mod.now_str()),
            )
            if c.execute("SELECT COUNT(*) FROM inventory_batches WHERE status='ACTIVE' AND remaining_qty>0").fetchone()[0] == 0:
                c.execute(
                    "INSERT INTO inventory_batches (item_name, category, weight_qty, remaining_qty, unit, unit_cost, total_cost, purchase_date, shelf_life_days, expiry_date, status, note, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    ("测试蜜瓜", "水果", 10, 10, "斤", 4.0, 40, today, 5, today, "ACTIVE", "", db_mod.now_str()),
                )
            if c.execute("SELECT COUNT(*) FROM snack_batches WHERE status='ACTIVE' AND remaining_qty>0").fetchone()[0] == 0:
                c.execute(
                    "INSERT OR IGNORE INTO snack_products (barcode, category, name, retail_price, cost_price, default_shelf_life_days, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
                    ("6901234567890", "零食", "测试冻干", 12.9, 5.5, 180, db_mod.now_str(), db_mod.now_str()),
                )
                pid = c.execute("SELECT id FROM snack_products WHERE barcode=?", ("6901234567890",)).fetchone()[0]
                c.execute(
                    "INSERT INTO snack_batches (product_id, batch_qty, remaining_qty, cost_price, prod_date, shelf_life_days, expiry_date, status, note, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                    (pid, 12, 12, 5.5, today, 180, today, "ACTIVE", "", db_mod.now_str()),
                )

        # 1. Static assets & PWA & deploy files
        for rel in [
            "static/manifest.json",
            "static/offline.html",
            "static/sw.js",
            "static/icons/icon.svg",
            "static/icons/icon-192.png",
            "static/icons/icon-512.png",
            "Dockerfile",
            "docker-compose.yml",
            "deploy/nginx_https.conf.example",
            "deploy/ALIYUN_DEPLOY.md",
        ]:
            p = ROOT / rel
            assert p.exists(), f"缺少文件: {rel}"
            if p.suffix in (".json", ".html", ".js", ".md"):
                txt = p.read_text(encoding="utf-8")
                assert "\u2014" not in txt and "\u2013" not in txt, f"含破折号: {rel}"
                assert EMOJI_RE.search(txt) is None, f"含 Emoji: {rel}"
                for term in FORBIDDEN_TERMS:
                    assert term not in txt, f"含敏感词 {term}: {rel}"
        print("[PASS] 1. Phase 1 & Phase 5 PWA/部署文件完整性与静态规范校验通过")

        with TestClient(app) as admin:
            # PWA public routes
            for path in ["/manifest.json", "/sw.js", "/static/offline.html", "/static/icons/icon-192.png", "/static/icons/icon-512.png"]:
                r = admin.get(path)
                assert r.status_code == 200, (path, r.status_code)
            assert admin.get("/sw.js").headers.get("service-worker-allowed") == "/"
            st0 = admin.get("/api/auth/status").json()
            assert st0["app_version"] == "4.1.0"

            # Unauthenticated protection on all new v4 endpoints
            for ep in [
                "/api/gifts/orders",
                "/api/labels/catalog",
                "/api/suppliers/overview",
                "/api/stocktake/sessions",
                "/api/oa/knowledge",
                "/api/reports/daily-brief",
                "/api/system/health-detail",
            ]:
                assert admin.get(ep).status_code == 401, f"未鉴权拦截失效: {ep}"

            # Admin login & pwd change
            assert admin.post("/api/auth/login", json={"username": "admin", "password": auth_mod.DEFAULT_ADMIN_FALLBACK_PASSWORD}).status_code == 200
            assert admin.post("/api/auth/change-password", json={"old_password": auth_mod.DEFAULT_ADMIN_FALLBACK_PASSWORD, "new_password": "V40Admin@2026"}).status_code == 200
            idx = admin.get("/").text
            assert "?v=4.1.0" in idx and "mobile-bottom-nav" in idx and "/manifest.json" in idx
            print("[PASS] 2. PWA 路由、移动端框架、v4.0.0 版本号与未登录 401 门禁通过")

            # Create staff without view_cost_and_margin or oa:manage
            staff_perms = list(
                {
                    "oa:view",
                    "dashboard:view",
                    "purchase:view",
                    "gifts:view",
                    "gifts:edit",
                    "labels:view",
                    "inventory:view",
                    "inventory:edit",
                    "snacks:view",
                    "snacks:edit",
                }
            )
            assert admin.post(
                "/api/admin/users",
                json={"username": "staff_v4", "display_name": "测试店员", "password": "Staff@1234", "role": "staff", "permissions": staff_perms},
            ).status_code == 201
            staff = TestClient(app)
            assert staff.post("/api/auth/login", json={"username": "staff_v4", "password": "Staff@1234"}).status_code == 200

            # 3. Phase 2: Gift orders Kanban + 2h urgent + masking + Label catalog
            due_soon = (datetime.now() + timedelta(minutes=75)).strftime("%Y-%m-%d %H:%M")
            rg = admin.post(
                "/api/gifts/orders",
                json={
                    "customer_name": "王女士",
                    "customer_phone": "13811112222",
                    "delivery_type": "DELIVERY",
                    "delivery_at": due_soon,
                    "budget_amount": 388,
                    "payment_status": "PAID",
                    "deposit_amount": 388,
                    "internal_cost": 168,
                    "items": [{"name": "草莓蓝莓礼盒", "qty": 1, "unit": "盒"}],
                    "greeting_card": "祝乔迁大吉，平安顺遂",
                },
            )
            assert rg.status_code == 201 and rg.json()["order"]["is_urgent"] is True
            gid = rg.json()["order"]["id"]
            assert rg.json()["order"]["estimated_profit"] == 220.0

            s_gl = staff.get("/api/gifts/orders").json()
            assert s_gl["financial_masked"] is True
            assert s_gl["orders"][0]["internal_cost"] is None
            assert s_gl["orders"][0]["estimated_profit"] is None
            assert s_gl["summary"]["pending_budget_total"] is None
            assert staff.post(f"/api/gifts/orders/{gid}/status", json={"status": "PREPARING"}).json()["order"]["status"] == "PREPARING"
            assert staff.delete(f"/api/gifts/orders/{gid}").status_code == 403
            assert staff.get("/api/auth/bootstrap").json()["badges"]["gifts_urgent_count"] == 1

            cat_txt = staff.get("/api/labels/catalog").text
            for bad_k in ("cost_price", "unit_cost", "margin", "markup", "internal_cost"):
                assert bad_k not in cat_txt, f"标签目录泄露财务字段: {bad_k}"
            print("[PASS] 3. Phase 2 礼盒四列看板、2h 急单预警、员工脱敏与无敏感标签目录通过")

            # 4. Phase 3: Suppliers Radar + Stocktake
            rs = admin.post("/api/suppliers", json={"name": "测试鲜果档口", "contact_name": "孙老板", "settlement_cycle": "周结", "quality_rating": 4})
            assert rs.status_code == 201 and rs.json()["supplier"]["quality_rating"] == 4
            sup_id = rs.json()["supplier"]["id"]
            ru = admin.put(f"/api/suppliers/{sup_id}", json={"quality_rating": 3})
            assert ru.status_code == 200 and ru.json()["supplier"]["quality_rating"] == 3
            ov = admin.get("/api/suppliers/overview").json()
            hits = [r for r in ov["radar"] if r["supplier"] == "测试鲜果档口" and r["food_name"] == "草莓"]
            assert hits and hits[0]["is_overpriced_alert"] is True and hits[0]["diff_pct"] == 30.0

            s_ov = staff.get("/api/suppliers/overview").json()
            assert s_ov["financial_masked"] is True and s_ov["summary"]["total_spend_30d"] is None
            assert all(r["avg_unit_price_kg"] is None for r in s_ov["radar"])

            rst = staff.post("/api/stocktake/sessions", json={"title": "v4全店盘点"})
            assert rst.status_code == 201
            sess = rst.json()["session"]
            sid = sess["id"]
            assert sess["financial_masked"] is True and sess["total_variance_amount"] is None
            f_item = next(it for it in sess["items"] if it["batch_type"] == "fruit")
            s_item = next(it for it in sess["items"] if it["batch_type"] == "snack")
            upd = staff.put(
                f"/api/stocktake/sessions/{sid}/items",
                json={"items": [{"id": f_item["id"], "actual_qty": max(0, f_item["system_qty"] - 1.0)}, {"id": s_item["id"], "actual_qty": max(0, s_item["system_qty"] - 1.0)}]},
            )
            assert upd.status_code == 200 and upd.json()["session"]["variance_items"] == 2
            assert staff.post(f"/api/stocktake/sessions/{sid}/confirm").status_code == 403
            conf = admin.post(f"/api/stocktake/sessions/{sid}/confirm")
            assert conf.status_code == 200 and conf.json()["session"]["status"] == "CONFIRMED"
            with db_mod.get_db(test_db) as c:
                assert abs(c.execute("SELECT remaining_qty FROM inventory_batches WHERE id=?", (f_item["batch_id"],)).fetchone()[0] - max(0, f_item["system_qty"] - 1.0)) < 0.01
                assert abs(c.execute("SELECT remaining_qty FROM snack_batches WHERE id=?", (s_item["batch_id"],)).fetchone()[0] - max(0, s_item["system_qty"] - 1.0)) < 0.01
            print("[PASS] 4. Phase 3 供应商防杀熟雷达(>15%红警)、盘点双向校准与脱敏门禁通过")

            # 5. Phase 4: SOP Knowledge Base + Daily Brief
            kb_all = staff.get("/api/oa/knowledge").json()["docs"]
            assert len(kb_all) == 4
            assert staff.post("/api/oa/knowledge", json={"title": "越权", "content_md": "x"}).status_code == 403
            kd = admin.post("/api/oa/knowledge", json={"category": "通用规范", "title": "新员工入职", "content_md": "# 入职\n- 熟悉冷柜", "tags": "培训"})
            assert kd.status_code == 201
            kid = kd.json()["doc"]["id"]
            assert admin.delete(f"/api/oa/knowledge/{kid}").status_code == 200

            b_adm = admin.get("/api/reports/daily-brief").json()
            assert b_adm["financial_masked"] is False and "每日经营日报" in b_adm["text_report"] and "🍊" in b_adm["text_report"]
            b_stf = staff.get("/api/reports/daily-brief").json()
            assert b_stf["financial_masked"] is True and "财务脱敏" in b_stf["text_report"] and b_stf["poster_data"]["revenue"] is None
            print("[PASS] 5. Phase 4 4篇预置 SOP 知识库与每日经营日报(后端Emoji+员工脱敏)通过")

            # 6. Phase 5: Health detail & auto-backup 30d pruning
            auto_dir = test_backups / "auto"
            auto_dir.mkdir(parents=True, exist_ok=True)
            old_bk = auto_dir / "fruit_shop_auto_20261001_030000.db"
            old_bk.write_bytes(b"stale")
            old_t = time.time() - 35 * 86400
            os.utime(old_bk, (old_t, old_t))
            assert staff.get("/api/system/health-detail").status_code == 403
            hd = admin.get("/api/system/health-detail").json()
            assert hd["app_version"] == "4.1.0" and hd["upload_file_count"] == 1 and hd["disk_free_gb"] > 0
            ab = admin.post("/api/system/auto-backup/run").json()
            assert ab["ok"] is True and ab["pruned_count"] == 1 and not old_bk.exists()
            print("[PASS] 6. Phase 5 系统健康监控与每日自动备份(30天滚动清理)通过")

        print("\n[SUCCESS] v4.0.0 全链路 mega 校验全部通过！")
    finally:
        auth_mod.clear_rate_limits()
        shutil.rmtree(td, ignore_errors=True)


if __name__ == "__main__":
    run()
