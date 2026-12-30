from __future__ import annotations

import sqlite3
import sys
import tempfile
from pathlib import Path

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import app.auth as auth_mod  # noqa: E402
import app.database as db_mod  # noqa: E402
from app.main import app  # noqa: E402
from app.seed import reset_and_clear_demo_data  # noqa: E402


def _login_and_change_admin(client: TestClient, new_pwd: str = "StrongAdmin#2026") -> dict:
    r_login = client.post("/api/auth/login", json={"username": "admin", "password": auth_mod.DEFAULT_ADMIN_FALLBACK_PASSWORD})
    assert r_login.status_code == 200, r_login.text
    set_cookie = r_login.headers.get("set-cookie", "")
    assert "httponly" in set_cookie.lower(), f"缺少 HttpOnly: {set_cookie}"
    assert "max-age=" not in set_cookie.lower(), f"严格模式不应包含 Max-Age: {set_cookie}"
    assert "expires=" not in set_cookie.lower(), f"严格模式不应包含 Expires: {set_cookie}"
    data = r_login.json()
    assert data["must_change_password"] is True

    # Before changing password, business & admin endpoints must return 403 PASSWORD_CHANGE_REQUIRED
    for blocked in ["/api/dashboard", "/api/purchase-ledger/records", "/api/admin/users", "/api/auth/bootstrap"]:
        rb = client.get(blocked)
        assert rb.status_code == 403, f"待改密状态下 {blocked} 应返回 403，实际 {rb.status_code}"
        assert rb.json().get("code") == "PASSWORD_CHANGE_REQUIRED"

    r_cp = client.post(
        "/api/auth/change-password",
        json={"old_password": auth_mod.DEFAULT_ADMIN_FALLBACK_PASSWORD, "new_password": new_pwd},
    )
    assert r_cp.status_code == 200, r_cp.text
    assert r_cp.json()["must_change_password"] is False
    return r_cp.json()


def run_auth_rbac_tests() -> None:
    orig_db_path = db_mod.DB_PATH
    orig_backup_dir = db_mod.BACKUP_DIR
    auth_mod.clear_rate_limits()

    with tempfile.TemporaryDirectory(prefix="tata_auth_test_") as td_str:
        td = Path(td_str)
        test_db = td / "auth_copy.db"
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
                # 1. Startup login gate HTML & unauthenticated 401 checks
                idx = client.get("/")
                assert idx.status_code == 200
                assert 'id="auth-gate"' in idx.text
                assert 'class="app-shell hidden"' in idx.text
                assert 'id="nav-item-admin"' in idx.text
                assert "?v=4.1.0" in idx.text

                st0 = client.get("/api/auth/status").json()
                assert st0["authenticated"] is False
                assert st0["show_default_admin_hint"] is True
                assert st0["app_version"] == "4.1.0"

                health0 = client.get("/api/health").json()
                assert health0["status"] == "ok" and "db_file" not in health0

                for path in [
                    "/api/auth/me",
                    "/api/auth/bootstrap",
                    "/api/dashboard",
                    "/api/market/prices",
                    "/api/purchase-ledger/records",
                    "/api/fruit-cut/recipes",
                    "/api/snacks/overview",
                    "/api/settlements/preview",
                    "/api/inventory/batches",
                    "/api/pnl",
                    "/api/settings",
                    "/api/system/backup-db",
                    "/api/admin/users",
                    "/api/admin/audit-logs",
                ]:
                    r = client.get(path)
                    assert r.status_code == 401, f"未登录访问 {path} 应返回 401，实际 {r.status_code}"
                print("[PASS] 1. 启动登录门禁页面、默认管理员提示与未登录全接口 401 拦截校验通过")

                # 2. Default admin login, strict session cookie, forced password change
                _login_and_change_admin(client)
                st1 = client.get("/api/auth/status").json()
                assert st1["authenticated"] is True
                assert st1["must_change_password"] is False
                assert st1["show_default_admin_hint"] is False
                health1 = client.get("/api/health").json()
                assert "db_file" in health1
                print("[PASS] 2. 默认管理员首次登录强改密、严格会话 Cookie 与改密前拦截校验通过")

                # 3. Strict mode: server restart (boot_id rotation) invalidates existing session
                with db_mod.get_db(test_db) as conn:
                    auth_mod.rotate_boot_id(conn)
                assert client.get("/api/dashboard").status_code == 401
                r_relogin = client.post("/api/auth/login", json={"username": "admin", "password": "StrongAdmin#2026"})
                assert r_relogin.status_code == 200
                print("[PASS] 3. 严格会话策略通过（服务重启即清空会话并强制重新登录）")

                # 4. OA user creation & fine-grained RBAC
                r_create = client.post(
                    "/api/admin/users",
                    json={
                        "username": "clerk1",
                        "display_name": "前台店员小周",
                        "password": "Clerk@2026",
                        "role": "staff",
                        "role_label": "前台店员",
                        "permissions": ["snacks:view", "snacks:edit", "inventory:view"],
                    },
                )
                assert r_create.status_code == 201, r_create.text
                clerk_id = r_create.json()["user"]["id"]

                # Self-delete / self-deactivate / last-admin protection
                admin_me = client.get("/api/auth/me").json()["user"]
                assert client.delete(f"/api/admin/users/{admin_me['id']}").status_code == 400
                assert client.put(f"/api/admin/users/{admin_me['id']}", json={"is_active": False}).status_code == 400
                assert client.put(f"/api/admin/users/{admin_me['id']}", json={"role": "staff"}).status_code == 400

                # Test with clerk1 client (second browser without restarting lifespan)
                clerk_client = TestClient(app)
                try:
                    rl = clerk_client.post("/api/auth/login", json={"username": "clerk1", "password": "Clerk@2026"})
                    assert rl.status_code == 200 and rl.json()["is_admin"] is False

                    boot = clerk_client.get("/api/auth/bootstrap")
                    assert boot.status_code == 200
                    assert boot.json()["badges"]["settle_pending"] is None

                    ov = clerk_client.get("/api/snacks/overview")
                    assert ov.status_code == 200 and "miniprogram_default_image_url" in ov.json()

                    si = clerk_client.post(
                        "/api/snacks/stock-in",
                        json={
                            "barcode": "6900000000999",
                            "name": "权限测试苏打饼干",
                            "batch_qty": 5,
                            "cost_price": 4.0,
                            "retail_price": 9.0,
                            "prod_date": "2026-12-01",
                            "shelf_life_days": 180,
                        },
                    )
                    assert si.status_code == 201, si.text
                    prod_id = si.json()["product"]["id"]

                    assert clerk_client.get("/api/inventory/batches").status_code == 200

                    # Forbidden actions/pages
                    for method, path in [
                        ("DELETE", f"/api/snacks/products/{prod_id}"),
                        ("GET", "/api/snacks/export-miniprogram.xlsx"),
                        ("GET", "/api/dashboard"),
                        ("GET", "/api/purchase-ledger/records"),
                        ("GET", "/api/pnl"),
                        ("POST", "/api/inventory/batches"),
                        ("GET", "/api/settings"),
                        ("GET", "/api/system/backup-db"),
                        ("GET", "/api/admin/users"),
                        ("GET", "/api/admin/audit-logs"),
                    ]:
                        resp = clerk_client.request(method, path)
                        assert resp.status_code == 403, f"clerk1 {method} {path} 应返回 403，实际 {resp.status_code}"
                    print("[PASS] 4. OA 建号、页面与操作按钮级 RBAC 拦截（含防自删与最后管理员保护）校验通过")

                    # 5. Live permission update takes effect immediately without re-login
                    r_upd = client.put(
                        f"/api/admin/users/{clerk_id}",
                        json={"permissions": ["snacks:view", "snacks:edit", "snacks:export", "dashboard:view"]},
                    )
                    assert r_upd.status_code == 200, r_upd.text
                    assert clerk_client.get("/api/dashboard").status_code == 200
                    assert clerk_client.get("/api/snacks/export-miniprogram.xlsx").status_code == 200
                    assert clerk_client.get("/api/inventory/batches").status_code == 403

                    # 6. Kick & disable take effect immediately
                    rk = client.post(f"/api/admin/users/{clerk_id}/kick")
                    assert rk.status_code == 200 and rk.json()["kicked"] == 1
                    assert clerk_client.get("/api/dashboard").status_code == 401

                    rd = client.put(f"/api/admin/users/{clerk_id}", json={"is_active": False})
                    assert rd.status_code == 200
                    r_blocked = clerk_client.post("/api/auth/login", json={"username": "clerk1", "password": "Clerk@2026"})
                    assert r_blocked.status_code == 403
                    print("[PASS] 5. 动态改权即时生效、强制下线与停用拒登校验通过")
                finally:
                    clerk_client.close()

                # 7. Clearing demo data preserves accounts & real purchase_ledger
                r_pl_before = client.get("/api/purchase-ledger/records").json()
                reset_and_clear_demo_data(keep_market_prices=True, keep_recipes=True)
                assert client.get("/api/auth/me").status_code == 200
                r_users_after = client.get("/api/admin/users").json()
                assert r_users_after["summary"]["total_users"] == 2
                r_pl_after = client.get("/api/purchase-ledger/records").json()
                assert r_pl_after["totalCount"] == r_pl_before["totalCount"]
                assert len(client.get("/api/admin/audit-logs?limit=20").json()["logs"]) >= 5
                print("[PASS] 6. 清空演示数据不删账号、保留真实进货台账且审计日志完整校验通过")
        finally:
            db_mod.DB_PATH = orig_db_path
            db_mod.BACKUP_DIR = orig_backup_dir
            auth_mod.clear_rate_limits()


if __name__ == "__main__":
    run_auth_rbac_tests()
