import { icon } from "/static/js/icons.js";
import { applyTheme, closeModal, navigateTo, state } from "/static/js/state.js";
import { renderFruitCutBomView } from "/static/js/views-bom.js";
import { renderDashboardView, renderMarketView, renderMembersView } from "/static/js/views-core.js";
import { renderOperationsView, renderSettingsView, renderSettlementView } from "/static/js/views-ops.js";
import { renderPurchaseLedgerView } from "/static/js/views-purchase.js";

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
    fruitcut: renderFruitCutBomView,
    members: renderMembersView,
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
