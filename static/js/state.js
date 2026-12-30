import { apiRequest, escapeHtml } from "/static/js/api.js";
import { icon } from "/static/js/icons.js";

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

export const state = {
  currentView: "dashboard",
  pricingTab: "fruitcut", // fruitcut | retail
  pricingMode: "bulk_fruit", // bulk_fruit | snack_gift
  opsTab: "inventory", // inventory | pnl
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
    item_name: "宇治抹茶冻干草莓脆",
    unit_cost: 11.2,
    packaging_cost: 0.0,
    rate_mode: "margin",
    target_margin_pct: 60.0,
    target_markup_pct: 150.0,
    custom_price: "",
  },
  bomDraft: {
    id: null,
    name: "草莓蓝莓阳光三拼盒 (400g)",
    box_spec: "450ml 高透锁鲜果切盒",
    packaging_cost: 0.0,
    pricing_mode: "margin", // margin | markup | custom_price
    target_margin_pct: 52.0,
    target_markup_pct: 108.3,
    custom_price: "",
    note: "",
    items: [
      { fruit_name: "草莓", market_fruit_name: "", grams: 140, price_per_kg: 48, use_market_price: false, price_source: "manual", process_loss_pct: 10 },
      { fruit_name: "蓝莓", market_fruit_name: "", grams: 80, price_per_kg: 92, use_market_price: false, price_source: "manual", process_loss_pct: 5 },
      { fruit_name: "玉菇蜜瓜", market_fruit_name: "", grams: 180, price_per_kg: 15, use_market_price: false, price_source: "manual", process_loss_pct: 30 },
    ],
  },
  bomInitialized: false,
  bomRecipeSearch: "",
  bomRecipeSort: "date_desc",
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
}

export async function refreshGlobalMeta() {
  try {
    const [dash, health] = await Promise.all([
      apiRequest("/api/dashboard"),
      apiRequest("/api/health"),
    ]);
    state.dashboardCache = dash;

    const shopEl = document.getElementById("sidebar-shop-name");
    if (shopEl && dash.shop_name) {
      shopEl.textContent = dash.shop_name;
      document.title = `${dash.shop_name} · 本地经营工作台`;
    }
    const dbMetaEl = document.getElementById("sidebar-db-meta");
    if (dbMetaEl && health) {
      dbMetaEl.textContent = `${health.db_file} (${health.db_size_kb} KB)`;
    }

    const demoPill = document.getElementById("demo-pill");
    const demoBanner = document.getElementById("demo-top-banner");
    if (dash.is_demo_data) {
      demoPill?.classList.remove("hidden");
      demoBanner?.classList.remove("hidden");
    } else {
      demoPill?.classList.add("hidden");
      demoBanner?.classList.add("hidden");
    }

    const settleBadge = document.getElementById("nav-badge-settle");
    if (settleBadge) {
      if (!dash.today_settlement?.exists) {
        settleBadge.classList.remove("hidden");
      } else {
        settleBadge.classList.add("hidden");
      }
    }

    const expiryBadge = document.getElementById("nav-badge-expiry");
    const expCount = dash.expiring_today?.length || 0;
    if (expiryBadge) {
      if (expCount > 0) {
        expiryBadge.textContent = `${expCount} 临期`;
        expiryBadge.classList.remove("hidden");
      } else {
        expiryBadge.classList.add("hidden");
      }
    }

    const snackBadge = document.getElementById("nav-badge-snacks");
    const snackUrgent =
      (dash.kpis?.snack_expiring_expired || 0) + (dash.kpis?.snack_expiring_red || 0);
    if (snackBadge) {
      if (snackUrgent > 0) {
        snackBadge.textContent = `${snackUrgent} 红标`;
        snackBadge.classList.remove("hidden");
      } else {
        snackBadge.classList.add("hidden");
      }
    }
    return dash;
  } catch (err) {
    toast(err.message || "读取全局状态失败", "error");
    return null;
  }
}

export async function navigateTo(view, options = {}) {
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
  if (options.opsTab && options.opsTab !== "pricing") {
    state.opsTab = options.opsTab;
  } else if (options.opsTab === "pricing") {
    targetView = "pricing";
    state.pricingTab = "retail";
  }
  if (options.pricingMode) {
    state.pricingMode = options.pricingMode;
  }

  state.currentView = targetView;
  document.querySelectorAll("#main-nav .nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === targetView);
  });

  const renderer = state.renderers[targetView];
  if (!renderer) {
    toast(`模块【${targetView}】未注册，请按 Ctrl+Shift+R 强制刷新页面`, "error");
    return;
  }
  await renderer();
}
