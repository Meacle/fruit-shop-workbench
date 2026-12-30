import { icon } from "/static/js/icons.js?v=3.0.0";
import { applyTheme, closeModal, navigateTo, state } from "/static/js/state.js?v=3.0.0";
import { renderFruitCutBomView, renderPricingCenterView } from "/static/js/views-bom.js?v=3.0.0";
import { renderDashboardView, renderMarketView } from "/static/js/views-core.js?v=3.0.0";
import { renderOperationsView, renderSettingsView, renderSettlementView } from "/static/js/views-ops.js?v=3.0.0";
import { renderPurchaseLedgerView } from "/static/js/views-purchase.js?v=3.0.0";
import { renderSnacksView } from "/static/js/views-snacks.js?v=3.0.0";

function hydrateStaticIcons() {
  document.querySelectorAll("[data-icon]").forEach((el) => {
    el.innerHTML = icon(el.dataset.icon, 16);
  });
}

async function initApp() {
  hydrateStaticIcons();
  applyTheme(state.theme);

  // Register all 8 module renderers
  state.renderers = {
    dashboard: renderDashboardView,
    market: renderMarketView,
    purchase: renderPurchaseLedgerView,
    pricing: renderPricingCenterView,
    fruitcut: renderFruitCutBomView,
    snacks: renderSnacksView,
    settlement: renderSettlementView,
    operations: renderOperationsView,
    settings: renderSettingsView,
  };

  // Left navigation clicks
  document.querySelectorAll("#main-nav .nav-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      navigateTo(btn.dataset.view);
    });
  });

  // Top-left TATA Brand Logo click -> return to Dashboard
  document.getElementById("sidebar-logo-btn")?.addEventListener("click", () => {
    navigateTo("dashboard");
  });

  // Theme switch (re-renders active view so Chart.js adapts)
  document.getElementById("theme-toggle-btn")?.addEventListener("click", () => {
    const next = state.theme === "dark" ? "light" : "dark";
    applyTheme(next);
    navigateTo(state.currentView);
  });

  // Demo banner quick jump
  document.getElementById("banner-clear-demo-btn")?.addEventListener("click", () => {
    navigateTo("settings");
  });

  // Escape key closes modal
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeModal();
    }
  });

  await navigateTo("dashboard");
}

document.addEventListener("DOMContentLoaded", initApp);
