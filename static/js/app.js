import { apiRequest, escapeHtml, setAuthHooks } from "/static/js/api.js?v=4.0.0";
import { icon } from "/static/js/icons.js?v=4.0.0";
import {
  applyNavPermissions,
  applyTheme,
  clearAuthUser,
  closeMobileDrawer,
  closeModal,
  getFirstAllowedView,
  navigateTo,
  openMobileDrawer,
  openModal,
  refreshGlobalMeta,
  setAuthUser,
  state,
  toast,
} from "/static/js/state.js?v=4.0.0";
import { renderAdminView } from "/static/js/views-admin.js?v=4.0.0";
import { renderFruitCutBomView, renderPricingCenterView } from "/static/js/views-bom.js?v=4.0.0";
import { renderDashboardView, renderMarketView } from "/static/js/views-core.js?v=4.0.0";
import { renderGiftsView } from "/static/js/views-gifts.js?v=4.0.0";
import { renderLabelsView } from "/static/js/views-labels.js?v=4.0.0";
import { renderOaView } from "/static/js/views-oa.js?v=4.0.0";
import { renderOperationsView, renderSettingsView, renderSettlementView } from "/static/js/views-ops.js?v=4.0.0";
import { renderPurchaseLedgerView } from "/static/js/views-purchase.js?v=4.0.0";
import { renderSnacksView } from "/static/js/views-snacks.js?v=4.0.0";

function hydrateStaticIcons() {
  document.querySelectorAll("[data-icon]").forEach((el) => {
    el.innerHTML = icon(el.dataset.icon, 16);
  });
}

function enhanceMobileTables(container) {
  if (!container) return;
  container.querySelectorAll("table.data-table, table.shift-grid-table").forEach((table) => {
    if (table.classList.contains("pl-table") || table.classList.contains("no-mobile-card")) return;
    const headers = Array.from(table.querySelectorAll("thead tr th")).map((th) =>
      (th.textContent || "").replace(/\s+/g, " ").trim()
    );
    if (!headers.length) return;
    table.classList.add("mobile-card-table");
    table.querySelectorAll("tbody tr").forEach((tr) => {
      const cells = Array.from(tr.children).filter((el) => el.tagName === "TD");
      if (cells.length === 1 && cells[0].hasAttribute("colspan")) return;
      cells.forEach((td, idx) => {
        if (!td.dataset.label && headers[idx]) {
          td.dataset.label = headers[idx];
        }
      });
    });
  });
}

function startMobileTableObserver() {
  const root = document.getElementById("view-root");
  if (!root || root.dataset.mobileObs === "1") return;
  root.dataset.mobileObs = "1";
  let timer = null;
  const run = () => {
    timer = null;
    enhanceMobileTables(root);
  };
  const obs = new MutationObserver(() => {
    if (timer) return;
    timer = setTimeout(run, 40);
  });
  obs.observe(root, { childList: true, subtree: true });
  enhanceMobileTables(root);
}

function showBoxError(id, msg) {
  const el = document.getElementById(id);
  if (!el) return;
  if (!msg) {
    el.textContent = "";
    el.classList.add("hidden");
    return;
  }
  el.textContent = msg;
  el.classList.remove("hidden");
}

function showLoginGate({ errorMsg = "", showDefaultHint = false, shopName = "", version = "" } = {}) {
  closeModal();
  if (typeof state.cleanupView === "function") {
    try {
      state.cleanupView();
    } catch (_) {
      // ignore
    }
    state.cleanupView = null;
  }
  clearAuthUser();

  document.getElementById("app-shell")?.classList.add("hidden");
  document.getElementById("auth-gate")?.classList.remove("hidden");
  document.getElementById("login-card")?.classList.remove("hidden");
  document.getElementById("force-pwd-card")?.classList.add("hidden");

  if (shopName) {
    const el = document.getElementById("auth-shop-name");
    if (el) el.textContent = shopName;
    document.title = `${shopName} · 登录门禁`;
  }
  if (version) {
    const vEl = document.getElementById("auth-version-tag");
    if (vEl) vEl.textContent = `v${version}`;
  }

  const hintEl = document.getElementById("auth-default-hint");
  if (hintEl) {
    hintEl.classList.toggle("hidden", !showDefaultHint);
  }

  showBoxError("login-error-box", errorMsg);
  showBoxError("force-pwd-error-box", "");

  const pwdInput = document.getElementById("login-password");
  if (pwdInput) pwdInput.value = "";
  const userInput = document.getElementById("login-username");
  setTimeout(() => userInput?.focus(), 60);
}

function showForcePasswordChangeGate(errorMsg = "") {
  closeModal();
  document.getElementById("app-shell")?.classList.add("hidden");
  document.getElementById("auth-gate")?.classList.remove("hidden");
  document.getElementById("login-card")?.classList.add("hidden");
  document.getElementById("force-pwd-card")?.classList.remove("hidden");
  showBoxError("force-pwd-error-box", errorMsg);
  const oldEl = document.getElementById("fp-old");
  const newEl = document.getElementById("fp-new");
  const cfEl = document.getElementById("fp-confirm");
  if (oldEl) oldEl.value = "";
  if (newEl) newEl.value = "";
  if (cfEl) cfEl.value = "";
  setTimeout(() => oldEl?.focus(), 60);
}

async function enterWorkbench(mePayload) {
  setAuthUser(mePayload);
  applyNavPermissions();

  document.getElementById("auth-gate")?.classList.add("hidden");
  document.getElementById("app-shell")?.classList.remove("hidden");

  await refreshGlobalMeta();
  const firstView = getFirstAllowedView();
  if (!firstView) {
    await navigateTo("dashboard");
    return;
  }
  await navigateTo(firstView);
}

function openSelfChangePasswordModal() {
  openModal(
    "修改当前账号密码",
    `
    <form id="self-pwd-form" class="flex flex-col gap-3.5">
      <div class="text-xs" style="color: var(--ink-secondary);">
        当前账号：<strong class="num">${escapeHtml(state.user?.username || "")}</strong>（${escapeHtml(state.user?.display_name || "")}）。修改密码后其他已登录设备将自动下线。
      </div>
      <div class="field-group">
        <label class="field-label" for="sp-old">当前密码</label>
        <input id="sp-old" type="password" required class="field-input" autocomplete="current-password" />
      </div>
      <div class="field-group">
        <label class="field-label" for="sp-new">新密码（6 到 64 位）</label>
        <input id="sp-new" type="password" required minlength="6" maxlength="64" class="field-input" autocomplete="new-password" />
      </div>
      <div class="field-group">
        <label class="field-label" for="sp-confirm">确认新密码</label>
        <input id="sp-confirm" type="password" required minlength="6" maxlength="64" class="field-input" autocomplete="new-password" />
      </div>
      <div class="flex justify-end gap-2 pt-2">
        <button type="button" class="btn btn-outline" id="sp-cancel-btn">取消</button>
        <button type="submit" class="btn btn-primary">保存新密码</button>
      </div>
    </form>
    `,
    "440px"
  );

  document.getElementById("sp-cancel-btn")?.addEventListener("click", closeModal);
  document.getElementById("self-pwd-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const old_password = document.getElementById("sp-old").value;
    const new_password = document.getElementById("sp-new").value;
    const confirm_password = document.getElementById("sp-confirm").value;
    if (new_password !== confirm_password) {
      toast("两次输入的新密码不一致", "error");
      return;
    }
    try {
      await apiRequest("/api/auth/change-password", {
        method: "POST",
        body: { old_password, new_password },
      });
      closeModal();
      toast("密码已更新，其他设备会话已自动下线", "ok");
    } catch (err) {
      toast(err.message || "修改密码失败", "error");
    }
  });
}

async function performLogout() {
  try {
    await apiRequest("/api/auth/logout", { method: "POST", skipAuthRedirect: true });
  } catch (_) {
    // ignore
  }
  const st = await apiRequest("/api/auth/status", { skipAuthRedirect: true }).catch(() => ({}));
  showLoginGate({
    showDefaultHint: Boolean(st?.show_default_admin_hint),
    shopName: st?.shop_name || "",
    version: st?.app_version || "4.0.0",
  });
  toast("已安全退出登录", "ok");
}

function bindAuthEvents() {
  setAuthHooks({
    onUnauthorized: async () => {
      const st = await apiRequest("/api/auth/status", { skipAuthRedirect: true }).catch(() => ({}));
      showLoginGate({
        errorMsg: "登录状态已失效或服务已重启，请重新登录",
        showDefaultHint: Boolean(st?.show_default_admin_hint),
        shopName: st?.shop_name || "",
        version: st?.app_version || "4.0.0",
      });
    },
    onPasswordChangeRequired: () => {
      showForcePasswordChangeGate("检测到待修改初始密码，请先完成修改");
    },
  });

  document.getElementById("login-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("login-submit-btn");
    const username = (document.getElementById("login-username")?.value || "").trim();
    const password = document.getElementById("login-password")?.value || "";
    showBoxError("login-error-box", "");
    if (!username || !password) {
      showBoxError("login-error-box", "请输入账号和密码");
      return;
    }
    if (btn) btn.disabled = true;
    try {
      const trusted_device = Boolean(document.getElementById("login-trusted-device")?.checked);
      const res = await apiRequest("/api/auth/login", {
        method: "POST",
        body: { username, password, trusted_device },
        skipAuthRedirect: true,
      });
      if (res.must_change_password) {
        showForcePasswordChangeGate("");
        const fpOld = document.getElementById("fp-old");
        if (fpOld) fpOld.value = password;
        return;
      }
      const me = await apiRequest("/api/auth/me");
      await enterWorkbench(me);
      toast(`欢迎回来，${me.user.display_name || me.user.username}`, "ok");
    } catch (err) {
      showBoxError("login-error-box", err.message || "登录失败，请检查账号和密码");
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  document.getElementById("force-pwd-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("fp-submit-btn");
    const old_password = document.getElementById("fp-old")?.value || "";
    const new_password = document.getElementById("fp-new")?.value || "";
    const confirm_password = document.getElementById("fp-confirm")?.value || "";
    showBoxError("force-pwd-error-box", "");
    if (new_password !== confirm_password) {
      showBoxError("force-pwd-error-box", "两次输入的新密码不一致");
      return;
    }
    if (btn) btn.disabled = true;
    try {
      await apiRequest("/api/auth/change-password", {
        method: "POST",
        body: { old_password, new_password },
        skipAuthRedirect: true,
      });
      const me = await apiRequest("/api/auth/me");
      await enterWorkbench(me);
      toast("密码已修改成功，已进入工作台", "ok");
    } catch (err) {
      showBoxError("force-pwd-error-box", err.message || "修改密码失败");
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  document.getElementById("logout-btn")?.addEventListener("click", performLogout);
  document.getElementById("force-logout-btn")?.addEventListener("click", performLogout);
  document.getElementById("self-change-pwd-btn")?.addEventListener("click", openSelfChangePasswordModal);

  document.getElementById("auth-theme-toggle-btn")?.addEventListener("click", () => {
    applyTheme(state.theme === "dark" ? "light" : "dark");
  });
}

async function initApp() {
  hydrateStaticIcons();
  startMobileTableObserver();
  applyTheme(state.theme);
  bindAuthEvents();

  // Register all module renderers (including admin OA page)
  state.renderers = {
    dashboard: renderDashboardView,
    oa: renderOaView,
    market: renderMarketView,
    purchase: renderPurchaseLedgerView,
    pricing: renderPricingCenterView,
    fruitcut: renderFruitCutBomView,
    snacks: renderSnacksView,
    gifts: renderGiftsView,
    labels: renderLabelsView,
    settlement: renderSettlementView,
    operations: renderOperationsView,
    settings: renderSettingsView,
    admin: renderAdminView,
  };

  // Left navigation clicks
  document.querySelectorAll("#main-nav .nav-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      navigateTo(btn.dataset.view);
    });
  });

  // Top-left Brand Logo click -> return to first allowed view
  document.getElementById("sidebar-logo-btn")?.addEventListener("click", () => {
    const first = getFirstAllowedView();
    if (first) navigateTo(first);
  });

  // Theme switch (re-renders active view so Chart.js adapts)
  document.getElementById("theme-toggle-btn")?.addEventListener("click", () => {
    const next = state.theme === "dark" ? "light" : "dark";
    applyTheme(next);
    if (state.user) navigateTo(state.currentView);
  });

  // Demo banner quick jump
  document.getElementById("banner-clear-demo-btn")?.addEventListener("click", () => {
    navigateTo("settings");
  });

  // Mobile drawer & bottom fixed navigation
  document.getElementById("mobile-menu-btn")?.addEventListener("click", openMobileDrawer);
  document.getElementById("mobile-more-btn")?.addEventListener("click", openMobileDrawer);
  document.getElementById("mobile-drawer-close-btn")?.addEventListener("click", closeMobileDrawer);
  document.getElementById("mobile-drawer-backdrop")?.addEventListener("click", closeMobileDrawer);
  document.getElementById("mobile-theme-btn")?.addEventListener("click", () => {
    const next = state.theme === "dark" ? "light" : "dark";
    applyTheme(next);
    if (state.user) navigateTo(state.currentView);
  });
  document.querySelectorAll("#mobile-bottom-nav .mnav-item[data-mobile-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      navigateTo(btn.dataset.mobileView);
    });
  });

  // Escape key closes modal and mobile drawer
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeModal();
      closeMobileDrawer();
    }
  });

  // Register Service Worker for PWA offline shell
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  // Strict boot auth check before showing workbench
  const st = await apiRequest("/api/auth/status", { skipAuthRedirect: true }).catch(() => null);
  if (!st || !st.authenticated) {
    showLoginGate({
      showDefaultHint: Boolean(st?.show_default_admin_hint),
      shopName: st?.shop_name || "TATA果物商店",
      version: st?.app_version || "4.0.0",
    });
    return;
  }
  if (st.must_change_password) {
    showForcePasswordChangeGate("");
    return;
  }
  try {
    const me = await apiRequest("/api/auth/me", { skipAuthRedirect: true });
    if (me.must_change_password) {
      showForcePasswordChangeGate("");
      return;
    }
    await enterWorkbench(me);
  } catch (_) {
    showLoginGate({
      showDefaultHint: Boolean(st?.show_default_admin_hint),
      shopName: st?.shop_name || "TATA果物商店",
      version: st?.app_version || "4.0.0",
    });
  }
}

document.addEventListener("DOMContentLoaded", initApp);
