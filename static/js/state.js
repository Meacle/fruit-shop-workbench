import { apiRequest, escapeHtml } from "/static/js/api.js?v=4.2.0";
import { icon } from "/static/js/icons.js?v=4.2.0";

export function todayIso() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function currentMonthIso() {
  return todayIso().slice(0, 7);
}

export const VIEW_PERMS = {
  dashboard: ["dashboard:view"],
  oa: [],
  market: ["market:view"],
  purchase: ["purchase:view"],
  pricing: ["pricing:view"],
  fruitcut: ["pricing:view"],
  snacks: ["snacks:view"],
  gifts: ["gifts:view"],
  labels: ["labels:view"],
  settlement: ["settlement:view"],
  operations: ["inventory:view", "pnl:view"],
  settings: ["settings:view"],
  admin: [],
};

export const VIEW_ORDER = [
  "dashboard",
  "oa",
  "market",
  "purchase",
  "pricing",
  "snacks",
  "gifts",
  "labels",
  "settlement",
  "operations",
  "settings",
  "admin",
];

export const state = {
  user: null,
  permissions: new Set(),
  isAdmin: false,
  permissionsTree: [],
  currentView: "dashboard",
  pricingTab: "fruitcut", // fruitcut | retail
  pricingMode: "snack_gift", // dedicated gift / snack pricing tab
  purchaseTab: "ledger", // ledger | suppliers
  giftsTab: "kanban", // kanban | ar | crm
  opsTab: "inventory", // inventory | pnl | stocktake
  oaTab: "attendance", // attendance | shifts | sop | approvals | announcements | restock | knowledge
  theme: localStorage.getItem("tata_workbench_theme") || "light",
  dashboardCache: null,
  marketSelectedFruit: "车厘子",
  marketFilter: {
    price_date: "",
    search: "",
    favorites_only: false,
  },
  settlementDate: todayIso(),
  pricingBulk: {
    fruit_name: "",
    unit_cost: 23.0,
    loss_rate_pct: 8.0,
    rate_mode: "margin", // margin | markup
    target_margin_pct: 42.0,
    target_markup_pct: 72.4,
    custom_price: "",
  },
  pricingSnack: {
    id: null,
    category: "精品礼盒",
    item_name: "宇治抹茶冻干草莓脆",
    unit_cost: 11.2,
    packaging_cost: 0.0,
    rate_mode: "margin",
    target_margin_pct: 60.0,
    target_markup_pct: 150.0,
    custom_price: "",
    note: "",
  },
  bomDraft: {
    id: null,
    originalName: "",
    category: "果切/拼盘",
    name: "草莓蓝莓阳光三拼盒 (400g)",
    box_spec: "450ml 高透锁鲜果切盒",
    packaging_cost: 0.0,
    pricing_mode: "margin", // margin | markup | custom_price
    target_margin_pct: 52.0,
    target_markup_pct: 108.3,
    custom_price: "",
    note: "",
    items: [
      { fruit_name: "草莓", market_fruit_name: "", grams: 140, price_per_kg: 48, qty: 140, qty_unit: "g", unit_price: 48, price_unit: "kg", use_market_price: false, price_source: "manual", process_loss_pct: 10, _lossManual: false },
      { fruit_name: "蓝莓", market_fruit_name: "", grams: 80, price_per_kg: 92, qty: 80, qty_unit: "g", unit_price: 92, price_unit: "kg", use_market_price: false, price_source: "manual", process_loss_pct: 5, _lossManual: false },
      { fruit_name: "玉菇蜜瓜", market_fruit_name: "", grams: 180, price_per_kg: 15, qty: 180, qty_unit: "g", unit_price: 15, price_unit: "kg", use_market_price: false, price_source: "manual", process_loss_pct: 30, _lossManual: false },
    ],
  },
  bomInitialized: false,
  bomRecipeSearch: "",
  bomRecipeSort: "date_desc",
  bomCategoryFilter: "",
  bomUndoNotice: null, // { historyId, message, action, expiresAt }
  bomUndoStack: [],
  inventoryFilter: {
    status: "ACTIVE",
    category: "",
  },
  purchaseFilter: {
    range: "month", // month | all | custom
    startDate: "",
    endDate: "",
    supplier: "",
    food: "",
    variety: "",
  },
  purchaseSticky: {
    purchaseDate: todayIso(),
    supplier: "",
    spec: "斤",
  },
  snackFilter: {
    search: "",
    category: "",
  },
  pnlMonth: currentMonthIso(),
  cleanupView: null,
  renderers: {},
};

export function setAuthUser(mePayload) {
  const user = mePayload?.user || null;
  state.user = user;
  state.isAdmin = Boolean(mePayload?.is_admin || user?.role === "admin");
  const perms = mePayload?.permissions || user?.permissions || [];
  state.permissions = new Set(Array.isArray(perms) ? perms : []);
  if (Array.isArray(mePayload?.permissions_tree)) {
    state.permissionsTree = mePayload.permissions_tree;
  }
}

export function clearAuthUser() {
  state.user = null;
  state.isAdmin = false;
  state.permissions = new Set();
  state.dashboardCache = null;
}

export function hasPerm(perm) {
  if (!state.user) return false;
  if (state.isAdmin) return true;
  return state.permissions.has(perm);
}

export function hasAnyPerm(...perms) {
  if (!state.user) return false;
  if (state.isAdmin) return true;
  return perms.some((p) => state.permissions.has(p));
}

export function canViewFinance() {
  return hasPerm("view_cost_and_margin");
}

export function canManageOa() {
  return hasPerm("oa:manage");
}

export function canAccessView(view) {
  if (!state.user) return false;
  if (view === "oa") return true;
  if (view === "admin") return state.isAdmin;
  if (state.isAdmin) return true;
  const reqs = VIEW_PERMS[view];
  if (!reqs || reqs.length === 0) return false;
  return reqs.some((p) => state.permissions.has(p));
}

export function getFirstAllowedView() {
  for (const v of VIEW_ORDER) {
    if (canAccessView(v)) return v;
  }
  return null;
}

export function openMobileDrawer() {
  document.getElementById("app-sidebar")?.classList.add("drawer-open");
  document.getElementById("mobile-drawer-backdrop")?.classList.remove("hidden");
}

export function closeMobileDrawer() {
  document.getElementById("app-sidebar")?.classList.remove("drawer-open");
  document.getElementById("mobile-drawer-backdrop")?.classList.add("hidden");
}

export function syncMobileBottomNav(activeView) {
  document.querySelectorAll("#mobile-bottom-nav .mnav-item").forEach((btn) => {
    const v = btn.dataset.mobileView;
    if (!v) return;
    btn.classList.toggle("active", v === activeView);
    btn.classList.toggle("hidden", !canAccessView(v));
  });
}

export function applyNavPermissions() {
  document.querySelectorAll("#main-nav .nav-item").forEach((btn) => {
    const allowed = canAccessView(btn.dataset.view);
    btn.classList.toggle("hidden", !allowed);
  });
  syncMobileBottomNav(state.currentView);

  const adminBtn = document.getElementById("nav-item-admin");
  if (adminBtn) {
    adminBtn.classList.toggle("hidden", !state.isAdmin);
  }

  const divider = document.getElementById("nav-divider-admin");
  if (divider) {
    const showLower = canAccessView("settings") || state.isAdmin;
    divider.classList.toggle("hidden", !showLower);
  }

  const backupLink = document.getElementById("sidebar-backup-link");
  if (backupLink) {
    backupLink.classList.toggle("hidden", !hasPerm("settings:backup"));
  }

  const nameEl = document.getElementById("sidebar-user-name");
  const metaEl = document.getElementById("sidebar-user-meta");
  const badgeEl = document.getElementById("sidebar-user-role-badge");
  if (state.user) {
    if (nameEl) nameEl.textContent = state.user.display_name || state.user.username;
    if (metaEl) metaEl.textContent = `${state.user.username} / ${state.user.role_label || "普通账号"}`;
    if (badgeEl) {
      badgeEl.textContent = state.isAdmin ? "管理员" : "普通账号";
      badgeEl.className = state.isAdmin ? "badge badge-crimson shrink-0" : "badge badge-neutral shrink-0";
    }
  }
}

export function toast(message, type = "ok", durationMs = 4200) {
  const root = document.getElementById("toast-root");
  if (!root) return;
  const item = document.createElement("div");
  item.className = `toast-item ${type === "error" ? "error" : type === "warn" ? "warn" : ""}`;
  item.innerHTML = `<div class="font-medium">${escapeHtml(message)}</div>`;
  root.appendChild(item);
  setTimeout(() => {
    item.style.opacity = "0";
    item.style.transform = "translateY(6px)";
    item.style.transition = "opacity 0.2s ease, transform 0.2s ease";
    setTimeout(() => item.remove(), 220);
  }, durationMs);
}

export function openModal(title, bodyHtml, maxWidth = "540px") {
  const root = document.getElementById("modal-root");
  if (!root) return;
  root.className = "modal-backdrop";
  root.innerHTML = `
    <div class="modal-card" style="max-width: ${maxWidth};" role="dialog" aria-modal="true">
      <div class="flex items-center justify-between gap-4 pb-3 mb-4 border-b" style="border-color: var(--border-subtle);">
        <h3 class="text-base font-bold m-0">${escapeHtml(title)}</h3>
        <button type="button" id="modal-close-x" class="btn btn-sm btn-outline" aria-label="关闭弹窗">
          ${icon("close", 15)}
        </button>
      </div>
      <div id="modal-body-slot">${bodyHtml}</div>
    </div>
  `;
  root.querySelector("#modal-close-x")?.addEventListener("click", closeModal);
  root.onclick = (e) => {
    if (e.target === root) closeModal();
  };
}

export function closeModal() {
  const root = document.getElementById("modal-root");
  if (!root) return;
  root.className = "hidden";
  root.innerHTML = "";
}

export function applyTheme(theme) {
  state.theme = theme === "dark" ? "dark" : "light";
  localStorage.setItem("tata_workbench_theme", state.theme);
  document.documentElement.setAttribute("data-theme", state.theme);
  const iconEl = document.getElementById("theme-toggle-icon");
  const labelEl = document.getElementById("theme-toggle-label");
  if (iconEl && labelEl) {
    if (state.theme === "dark") {
      iconEl.innerHTML = icon("sun", 15);
      labelEl.textContent = "切换日间暖白看板";
    } else {
      iconEl.innerHTML = icon("moon", 15);
      labelEl.textContent = "切换夜间打烊模式";
    }
  }
  const authThemeLabel = document.getElementById("auth-theme-label");
  const authThemeIcon = document.getElementById("auth-theme-icon");
  if (authThemeIcon && authThemeLabel) {
    authThemeIcon.innerHTML = state.theme === "dark" ? icon("sun", 14) : icon("moon", 14);
    authThemeLabel.textContent = state.theme === "dark" ? "日间模式" : "夜间模式";
  }
  const mobileThemeIcon = document.getElementById("mobile-theme-icon");
  if (mobileThemeIcon) {
    mobileThemeIcon.innerHTML = state.theme === "dark" ? icon("sun", 18) : icon("moon", 18);
  }
}

export async function refreshGlobalMeta() {
  if (!state.user) return null;
  try {
    const boot = await apiRequest("/api/auth/bootstrap");
    const shopEl = document.getElementById("sidebar-shop-name");
    const authShopEl = document.getElementById("auth-shop-name");
    const mobileShopEl = document.getElementById("mobile-shop-name");
    if (boot.shop_name) {
      if (shopEl) shopEl.textContent = boot.shop_name;
      if (authShopEl) authShopEl.textContent = boot.shop_name;
      if (mobileShopEl) mobileShopEl.textContent = boot.shop_name;
      document.title = `${boot.shop_name} · 本地经营工作台`;
    }
    const dbMetaEl = document.getElementById("sidebar-db-meta");
    if (dbMetaEl && boot.db_file) {
      dbMetaEl.textContent = `${boot.db_file} (${boot.db_size_kb} KB)`;
    }

    const demoPill = document.getElementById("demo-pill");
    const mobileDemoPill = document.getElementById("mobile-demo-pill");
    const demoBanner = document.getElementById("demo-top-banner");
    const bannerBtn = document.getElementById("banner-clear-demo-btn");
    if (boot.is_demo_data) {
      demoPill?.classList.remove("hidden");
      mobileDemoPill?.classList.remove("hidden");
      demoBanner?.classList.remove("hidden");
      bannerBtn?.classList.toggle("hidden", !hasPerm("settings:view"));
    } else {
      demoPill?.classList.add("hidden");
      mobileDemoPill?.classList.add("hidden");
      demoBanner?.classList.add("hidden");
    }

    const badges = boot.badges || {};
    const settleBadge = document.getElementById("nav-badge-settle");
    if (settleBadge) {
      settleBadge.classList.toggle("hidden", !(hasPerm("settlement:view") && badges.settle_pending === true));
    }

    const expiryBadge = document.getElementById("nav-badge-expiry");
    const expCount = Number(badges.fruit_expiring || 0);
    if (expiryBadge) {
      if (hasPerm("inventory:view") && expCount > 0) {
        expiryBadge.textContent = `${expCount} 临期`;
        expiryBadge.classList.remove("hidden");
      } else {
        expiryBadge.classList.add("hidden");
      }
    }

    const snackBadge = document.getElementById("nav-badge-snacks");
    const snackUrgent = Number(badges.snack_urgent || 0);
    if (snackBadge) {
      if (hasPerm("snacks:view") && snackUrgent > 0) {
        snackBadge.textContent = `${snackUrgent} 红标`;
        snackBadge.classList.remove("hidden");
      } else {
        snackBadge.classList.add("hidden");
      }
    }

    const oaBadge = document.getElementById("nav-badge-oa");
    const oaTotal = Number(badges.oa_badge_total || 0);
    if (oaBadge) {
      if (oaTotal > 0) {
        oaBadge.textContent = `${oaTotal}`;
        oaBadge.classList.remove("hidden");
      } else {
        oaBadge.classList.add("hidden");
      }
    }

    const giftsBadge = document.getElementById("nav-badge-gifts");
    const giftsUrgent = Number(badges.gifts_urgent_count || 0);
    if (giftsBadge) {
      if (hasPerm("gifts:view") && giftsUrgent > 0) {
        giftsBadge.textContent = `${giftsUrgent} 急`;
        giftsBadge.classList.remove("hidden");
      } else {
        giftsBadge.classList.add("hidden");
      }
    }
    return boot;
  } catch (err) {
    if (err.status !== 401 && err.code !== "PASSWORD_CHANGE_REQUIRED") {
      toast(err.message || "读取全局状态失败", "error");
    }
    return null;
  }
}

function renderNoPermissionPanel() {
  const root = document.getElementById("view-root");
  if (!root) return;
  root.innerHTML = `
    <section class="panel p-10 text-center flex flex-col items-center gap-3 my-8">
      <div class="w-12 h-12 rounded-2xl flex items-center justify-center" style="background: var(--amber-soft); color: var(--amber-ink);">
        ${icon("lock", 22)}
      </div>
      <h2 class="text-lg font-bold m-0">当前账号暂未分配页面权限</h2>
      <p class="text-xs m-0" style="color: var(--ink-secondary);">
        请联系门店管理员在「账号与权限管理」中为你开启对应模块访问权限。
      </p>
    </section>
  `;
}

export async function navigateTo(view, options = {}) {
  if (!state.user) return;

  if (typeof state.cleanupView === "function") {
    try {
      await state.cleanupView();
    } catch (_) {
      // ignore cleanup error
    }
    state.cleanupView = null;
  }

  let targetView = view;
  if (view === "fruitcut") {
    targetView = "pricing";
    state.pricingTab = "fruitcut";
  }
  if (options.pricingTab) {
    state.pricingTab = options.pricingTab;
  }
  if (options.purchaseTab) {
    state.purchaseTab = options.purchaseTab;
  }
  if (options.giftsTab) {
    state.giftsTab = options.giftsTab;
  }
  if (options.opsTab && options.opsTab !== "pricing") {
    state.opsTab = options.opsTab;
  } else if (options.opsTab === "pricing") {
    targetView = "pricing";
    state.pricingTab = "retail";
  }
  if (options.pricingMode) {
    state.pricingMode = options.pricingMode;
  }
  if (options.oaTab) {
    state.oaTab = options.oaTab;
  }

  applyNavPermissions();

  if (!canAccessView(targetView)) {
    const fallback = getFirstAllowedView();
    if (!fallback) {
      renderNoPermissionPanel();
      return;
    }
    toast("当前账号无权访问该模块，已自动切换至可用页面", "warn");
    targetView = fallback;
  }

  state.currentView = targetView;
  closeMobileDrawer();
  document.querySelectorAll("#main-nav .nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === targetView);
  });
  syncMobileBottomNav(targetView);

  const renderer = state.renderers[targetView];
  if (!renderer) {
    toast(`模块【${targetView}】未注册，请按 Ctrl+Shift+R 强制刷新页面`, "error");
    return;
  }
  await renderer();
}
