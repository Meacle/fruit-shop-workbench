import { apiRequest, escapeHtml, fmtMoney, fmtNum } from "/static/js/api.js?v=4.2.0";
import { icon } from "/static/js/icons.js?v=4.2.0";
import { canViewFinance, closeModal, hasPerm, navigateTo, openModal, refreshGlobalMeta, state, toast } from "/static/js/state.js?v=4.2.0";

/* =========================================================================
 * UNIFIED MODULE: 商品定价中心 v4.2.0
 * Tab 1: 1. 鲜果与果切定价 (整果装盒 + 多拼果切合一, 多单位 kg/斤/g/个 解绑)
 * Tab 2: 2. 礼盒 / 零食定价 (独立成本测算与定价库, 支持 JSON 完整备份恢复)
 * Safety: 修改/删除自动快照, 15 秒即时撤销条, 历史版本回滚与回收站, 表单 Ctrl+Z
 * ========================================================================= */

const WEIGHT_TO_GRAMS = { g: 1.0, jin: 500.0, kg: 1000.0 };
const PRICE_UNIT_TO_GRAMS = { g: 1.0, jin: 500.0, kg: 1000.0 };
const QTY_UNIT_LABELS = { g: "g", jin: "斤", kg: "kg", piece: "个" };
const PRICE_UNIT_LABELS = { kg: "元/kg", jin: "元/斤", g: "元/g", piece: "元/个" };
const RECIPE_CATEGORIES = ["果切/拼盘", "整果/盒装", "酸奶/拌果"];
const RETAIL_CATEGORIES = ["精品礼盒", "高毛利零食", "伴手礼组合"];

const UNDO_STACK_LIMIT = 40;
let undoBannerTimer = null;

function fmtQtyClean(val) {
  const n = Number(val || 0);
  if (!Number.isFinite(n)) return "0";
  if (Math.abs(n - Math.round(n)) < 1e-6) return String(Math.round(n));
  return n.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}

function priceFromKg(pricePerKg, priceUnit) {
  const kg = Number(pricePerKg || 0);
  if (priceUnit === "jin") return kg / 2.0;
  if (priceUnit === "g") return kg / 1000.0;
  return kg;
}

function cloneDraftSnapshot(draft) {
  return JSON.parse(
    JSON.stringify({
      id: draft.id,
      originalName: draft.originalName || "",
      category: draft.category || "果切/拼盘",
      name: draft.name || "",
      box_spec: draft.box_spec || "",
      pricing_mode: draft.pricing_mode || "margin",
      target_margin_pct: Number(draft.target_margin_pct ?? 50),
      target_markup_pct: Number(draft.target_markup_pct ?? 100),
      custom_price: draft.custom_price ?? "",
      note: draft.note || "",
      items: (draft.items || []).map((it) => ({ ...it })),
    })
  );
}

function pushUndoSnapshot() {
  const snap = cloneDraftSnapshot(state.bomDraft);
  const stack = state.bomUndoStack;
  const serialized = JSON.stringify(snap);
  if (stack.length > 0 && JSON.stringify(stack[stack.length - 1]) === serialized) return;
  stack.push(snap);
  if (stack.length > UNDO_STACK_LIMIT) stack.shift();
}

function calcMetrics(cost, rateMode, marginPct, markupPct, customPriceRaw) {
  const c = Math.max(0, Number(cost || 0));
  const cpStr = String(customPriceRaw ?? "").trim();
  const hasCustom = cpStr !== "" && !Number.isNaN(parseFloat(cpStr)) && parseFloat(cpStr) >= 0;

  let price = 0;
  let mg = 0;
  let mk = 0;
  let mode = rateMode === "markup" ? "markup" : "margin";

  if (hasCustom) {
    price = Math.max(0, parseFloat(cpStr));
    const profit = price - c;
    mg = price > 0 ? (profit / price) * 100.0 : 0;
    mk = c > 0 ? (profit / c) * 100.0 : 0;
    mode = "custom_price";
  } else if (mode === "markup") {
    mk = Math.max(0, Number(markupPct || 0));
    price = c * (1 + mk / 100.0);
    mg = price > 0 ? ((price - c) / price) * 100.0 : 0;
  } else {
    mg = Math.min(99, Math.max(0, Number(marginPct || 0)));
    price = c > 0 ? c / (1 - mg / 100.0) : 0;
    mk = c > 0 ? ((price - c) / c) * 100.0 : 0;
  }

  const profit = price - c;
  return {
    pricingMode: mode,
    price,
    profit,
    marginPct: mg,
    markupPct: mk,
    isBelowCost: price + 1e-6 < c,
  };
}

function normalizeClientItem(row) {
  const qtyUnitRaw = String(row.qty_unit || "g");
  const priceUnitRaw = String(row.price_unit || "kg");
  let qtyUnit = QTY_UNIT_LABELS[qtyUnitRaw] ? qtyUnitRaw : "g";
  let priceUnit = PRICE_UNIT_LABELS[priceUnitRaw] ? priceUnitRaw : "kg";
  if (qtyUnit === "piece" || priceUnit === "piece") {
    qtyUnit = "piece";
    priceUnit = "piece";
  }
  const hasNewQty = row.qty !== undefined && row.qty !== null && Number(row.qty) > 0;
  const qty = hasNewQty ? Number(row.qty) : Number(row.grams || 0);
  const unitPrice =
    row.unit_price !== undefined && row.unit_price !== null
      ? Number(row.unit_price)
      : Number(row.price_per_kg || 0);
  return {
    qty: Math.max(0, qty),
    qty_unit: qtyUnit,
    unit_price: Math.max(0, unitPrice),
    price_unit: priceUnit,
  };
}

function buildSpecSummary(computedItems, totalNetGrams) {
  const pieceItems = computedItems.filter((it) => it.qty_unit === "piece");
  const weightItems = computedItems.filter((it) => it.qty_unit !== "piece");
  if (pieceItems.length > 0 && weightItems.length > 0) {
    const pieceNamed = pieceItems
      .map((it) => `${it.fruit_name || "整果"} ${fmtQtyClean(it.qty)}个`)
      .join(" + ");
    return `净重 ${Math.round(totalNetGrams)}g + ${pieceNamed}`;
  }
  if (pieceItems.length > 0) {
    if (pieceItems.length === 1) {
      return `${fmtQtyClean(pieceItems[0].qty)}个`;
    }
    return pieceItems.map((it) => `${it.fruit_name || "整果"} ${fmtQtyClean(it.qty)}个`).join(" + ");
  }
  return `总净重 ${Math.round(totalNetGrams)}g`;
}

function computeLocalBom(draft, marketMap, purchaseMap, purchaseByFood) {
  let totalNetGrams = 0;
  let totalRawGrams = 0;
  let totalFruitCost = 0;
  let hasPieceItems = false;

  const computedItems = draft.items.map((row) => {
    const norm = normalizeClientItem(row);
    const isPiece = norm.qty_unit === "piece";
    const lossPct = Math.min(94, Math.max(0, Number(row.process_loss_pct || 0)));
    const pSource = isPiece ? "manual" : row.price_source || (row.use_market_price ? "market" : "manual");
    const refKey = (row.market_fruit_name || row.fruit_name || "").trim();

    let effUnitPrice = norm.unit_price;
    let effPriceKg = norm.unit_price;
    let pricePerGram = 0;
    let netGrams = 0;
    let rawGrams = 0;
    let rawQty = norm.qty / (1 - lossPct / 100.0);
    let itemCost = 0;
    let matchedRef = false;
    let refNote = "";
    let unitCostLabel = "";

    if (isPiece) {
      hasPieceItems = true;
      itemCost = rawQty * effUnitPrice;
      unitCostLabel = `¥${effUnitPrice.toFixed(2)}/个`;
    } else {
      if (pSource === "market") {
        const mInfo = marketMap.get(refKey);
        if (mInfo) {
          effPriceKg = Number(mInfo.max_price);
          effUnitPrice = priceFromKg(effPriceKg, norm.price_unit);
          matchedRef = true;
          refNote = `凌家塘 ${mInfo.price_date}`;
        }
      } else if (pSource === "purchase") {
        const pInfo = purchaseMap.get(refKey) || purchaseByFood.get((row.fruit_name || "").trim());
        if (pInfo) {
          effPriceKg = Number(pInfo.price_per_kg);
          effUnitPrice = priceFromKg(effPriceKg, norm.price_unit);
          matchedRef = true;
          refNote = `进货台账 ${pInfo.purchase_date}`;
        }
      }
      if (!matchedRef) {
        effPriceKg = effUnitPrice * (1000.0 / PRICE_UNIT_TO_GRAMS[norm.price_unit]);
      }
      pricePerGram = effPriceKg / 1000.0;
      netGrams = norm.qty * WEIGHT_TO_GRAMS[norm.qty_unit];
      rawGrams = netGrams / (1 - lossPct / 100.0);
      itemCost = rawGrams * pricePerGram;
      unitCostLabel = `¥${pricePerGram.toFixed(4)}/g`;
      totalNetGrams += netGrams;
      totalRawGrams += rawGrams;
    }

    totalFruitCost += itemCost;

    return {
      ...row,
      qty: norm.qty,
      qty_unit: norm.qty_unit,
      qty_unit_label: QTY_UNIT_LABELS[norm.qty_unit],
      raw_qty: rawQty,
      price_unit: norm.price_unit,
      price_unit_label: PRICE_UNIT_LABELS[norm.price_unit],
      price_source: pSource,
      effective_unit_price: effUnitPrice,
      effective_price_kg: effPriceKg,
      price_per_gram: pricePerGram,
      net_grams: netGrams,
      raw_grams: rawGrams,
      item_cost: itemCost,
      matched_ref: matchedRef,
      ref_note: refNote,
      unit_cost_label: unitCostLabel,
    };
  });

  const totalCost = totalFruitCost;
  const activeRateMode = draft.pricing_mode === "markup" ? "markup" : "margin";
  const metrics = calcMetrics(
    totalCost,
    activeRateMode,
    draft.target_margin_pct,
    draft.target_markup_pct,
    draft.pricing_mode === "custom_price" ? draft.custom_price : ""
  );
  const costPer500g = totalNetGrams > 0 && !hasPieceItems ? (totalCost / totalNetGrams) * 500.0 : 0;
  const specSummary = buildSpecSummary(computedItems, totalNetGrams);

  return {
    items: computedItems,
    totalNetGrams,
    totalRawGrams,
    hasPieceItems,
    specSummary,
    totalCost,
    costPer500g,
    ...metrics,
  };
}

function loadRecipeIntoDraft(recipe) {
  const pm = recipe.pricing_mode || "margin";
  state.bomUndoStack = [];
  state.bomDraft = {
    id: recipe.id,
    originalName: recipe.name,
    category: recipe.category || "果切/拼盘",
    name: recipe.name,
    box_spec: recipe.box_spec,
    packaging_cost: 0.0,
    pricing_mode: pm,
    target_margin_pct: Number(recipe.target_margin_pct ?? 50),
    target_markup_pct: Number(recipe.markup_pct ?? 100),
    custom_price: pm === "custom_price" && recipe.custom_price != null ? String(recipe.custom_price) : "",
    note: recipe.note || "",
    items: (recipe.costing?.items || []).map((it) => {
      const qtyUnit = it.qty_unit || "g";
      const priceUnit = it.price_unit || "kg";
      const qty = it.qty != null && Number(it.qty) > 0 ? Number(it.qty) : Number(it.grams || 0);
      const unitPrice = it.unit_price != null ? Number(it.unit_price) : Number(it.price_per_kg || 0);
      return {
        fruit_name: it.fruit_name,
        market_fruit_name: it.market_fruit_name || "",
        grams: it.grams,
        price_per_kg: it.price_per_kg,
        qty,
        qty_unit: qtyUnit,
        unit_price: unitPrice,
        price_unit: priceUnit,
        use_market_price: it.price_source === "market",
        price_source: qtyUnit === "piece" ? "manual" : it.price_source || (it.use_market_price ? "market" : "manual"),
        process_loss_pct: Number(it.process_loss_pct ?? 0),
        _lossManual: false,
      };
    }),
  };
}

function setUndoNotice(historyId, message, action) {
  if (!historyId) return;
  state.bomUndoNotice = {
    historyId: Number(historyId),
    message,
    action,
    expiresAt: Date.now() + 15000,
  };
}

function clearUndoNotice() {
  state.bomUndoNotice = null;
  if (undoBannerTimer) {
    clearInterval(undoBannerTimer);
    undoBannerTimer = null;
  }
}

async function triggerFileDownload(url, fallbackName) {
  const resp = await fetch(url, { credentials: "same-origin" });
  if (!resp.ok) {
    let msg = `导出失败 (${resp.status})`;
    try {
      const err = await resp.json();
      if (err?.detail) msg = err.detail;
    } catch (_) {}
    throw new Error(msg);
  }
  const blob = await resp.blob();
  const cd = resp.headers.get("Content-Disposition") || "";
  let filename = fallbackName;
  const utfMatch = cd.match(/filename\*=UTF-8''([^;]+)/i);
  if (utfMatch) {
    filename = decodeURIComponent(utfMatch[1]);
  }
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 2000);
}

export async function renderFruitCutBomView() {
  state.pricingTab = "fruitcut";
  await renderPricingCenterView();
}

async function renderStandardRecipeView(root) {
  const res = await apiRequest("/api/fruit-cut/recipes");
  const recipes = res.recipes || [];
  const cards = recipes.length
    ? recipes
        .map((r) => {
          const c = r.costing || {};
          const specText = c.spec_summary || `总净重 ${fmtNum(c.total_net_grams, 0)}g`;
          const items = (c.items || [])
            .map((it) => {
              const qtyLabel = it.qty_unit_label || "g";
              const qtyVal = it.qty != null && Number(it.qty) > 0 ? it.qty : it.grams;
              return `
              <tr>
                <td class="font-semibold">${escapeHtml(it.fruit_name)}</td>
                <td class="text-right num font-bold">${escapeHtml(fmtQtyClean(qtyVal))} ${escapeHtml(qtyLabel)}</td>
              </tr>`;
            })
            .join("");
          return `
            <article class="panel p-5 flex flex-col gap-3">
              <div class="flex items-start justify-between gap-2">
                <div>
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="badge badge-neutral">${escapeHtml(r.category || "果切/拼盘")}</span>
                    <h3 class="text-base font-bold m-0">${escapeHtml(r.name)}</h3>
                  </div>
                  <div class="text-xs mt-1" style="color: var(--ink-muted);">${escapeHtml(r.box_spec || "标准果切盒")} · <strong class="num">${escapeHtml(specText)}</strong></div>
                </div>
                <div class="text-right shrink-0">
                  <div class="text-[11px]" style="color: var(--ink-muted);">建议零售价</div>
                  <div class="text-xl font-bold num" style="color: var(--emerald-ink);">${fmtMoney(c.suggested_price)}</div>
                </div>
              </div>
              <table class="data-table">
                <thead><tr><th>原料名称</th><th class="text-right">标准用量</th></tr></thead>
                <tbody>${items}</tbody>
              </table>
              ${r.note ? `<div class="text-xs" style="color: var(--ink-secondary);">制作备注：${escapeHtml(r.note)}</div>` : ""}
            </article>
          `;
        })
        .join("")
    : `<div class="panel p-8 text-center text-xs" style="color: var(--ink-muted);">暂无上架单品标准配方</div>`;

  root.innerHTML = `
    <section class="view-enter flex flex-col gap-5">
      <div class="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 class="text-2xl font-bold tracking-tight m-0">鲜果与果切标准制作表</h2>
          <p class="text-xs mt-1 m-0" style="color: var(--ink-secondary);">
            标准制作视图（已隐藏进价、成本与毛利率）：展示各上架单品的分类、标准用量与建议零售价。
          </p>
        </div>
        <div class="flex items-center gap-2">
          <button type="button" id="std-export-xlsx" class="btn btn-sm btn-outline">
            ${icon("download", 14)}
            <span>导出标准配方表 (.xlsx)</span>
          </button>
          <span class="badge badge-neutral">财务字段已脱敏</span>
        </div>
      </div>
      <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">${cards}</div>
    </section>
  `;

  root.querySelector("#std-export-xlsx")?.addEventListener("click", async () => {
    try {
      await triggerFileDownload("/api/fruit-cut/export.xlsx", "门店标准制作配方表.xlsx");
      toast("已导出标准制作配方表（不含成本毛利）", "ok");
    } catch (err) {
      toast(err.message, "error");
    }
  });
}

export async function renderPricingCenterView() {
  const root = document.getElementById("view-root");
  if (!root) return;
  if (typeof state.cleanupView === "function") {
    try {
      state.cleanupView();
    } catch (_) {}
    state.cleanupView = null;
  }
  if (!canViewFinance()) {
    await renderStandardRecipeView(root);
    return;
  }

  root.innerHTML = `
    <section class="view-enter flex flex-col gap-5">
      <div class="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 class="text-2xl font-bold tracking-tight m-0">商品定价中心</h2>
          <p class="text-xs mt-1 m-0" style="color: var(--ink-secondary);">
            整果装盒与多拼果切合一管理，支持 kg / 斤 / g / 个 多单位混算、防误覆盖撤销与完整备份导出。
          </p>
        </div>
        <div class="seg-bar" role="tablist">
          <button type="button" class="seg-tab ${state.pricingTab === "fruitcut" ? "active" : ""}" data-pricing-tab="fruitcut">1. 鲜果与果切定价</button>
          <button type="button" class="seg-tab ${state.pricingTab === "retail" ? "active" : ""}" data-pricing-tab="retail">2. 礼盒 / 零食定价</button>
        </div>
      </div>
      <div id="pricing-center-slot"></div>
    </section>
  `;

  root.querySelectorAll("[data-pricing-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.pricingTab = btn.dataset.pricingTab;
      renderPricingCenterView();
    });
  });

  const slot = document.getElementById("pricing-center-slot");
  if (state.pricingTab === "retail") {
    await renderRetailPricingSubView(slot);
  } else {
    await renderFruitCutSubView(slot);
  }
}

/* -------------------- 1. 鲜果与果切定价 (多单位 BOM + 防误覆 + 备份) -------------------- */
async function renderFruitCutSubView(slot) {
  const canEdit = hasPerm("pricing:edit");
  const canDelete = hasPerm("pricing:delete");
  const [recipeRes, marketRes, purchaseRes, lossRes] = await Promise.all([
    apiRequest("/api/fruit-cut/recipes"),
    apiRequest("/api/market/prices").catch(() => ({ items: [] })),
    apiRequest("/api/fruit-cut/purchase-prices").catch(() => ({ items: [] })),
    apiRequest("/api/fruit-cut/loss-presets"),
  ]);

  const recipes = recipeRes.recipes || [];
  const marketItems = marketRes.items || [];
  const purchaseItems = purchaseRes.items || [];
  const lossPresets = lossRes.presets || [];

  const marketMap = new Map(marketItems.map((m) => [m.name, m]));
  const purchaseMap = new Map(purchaseItems.map((p) => [p.key, p]));
  const purchaseByFood = new Map();
  purchaseItems.forEach((p) => {
    if (!purchaseByFood.has(p.food_name)) purchaseByFood.set(p.food_name, p);
  });
  const lossMap = new Map(lossPresets.map((lp) => [lp.fruit_name.trim(), Number(lp.loss_pct)]));

  const matchLossPreset = (name) => {
    const clean = (name || "").trim();
    if (!clean) return null;
    if (lossMap.has(clean)) return lossMap.get(clean);
    for (const [k, v] of lossMap.entries()) {
      if (clean.includes(k) || k.includes(clean)) return v;
    }
    return null;
  };

  if (!state.bomInitialized && recipes.length > 0) {
    loadRecipeIntoDraft(recipes[0]);
    state.bomInitialized = true;
  }

  const draft = state.bomDraft;
  const activeNotice =
    state.bomUndoNotice && state.bomUndoNotice.expiresAt > Date.now() ? state.bomUndoNotice : null;
  if (!activeNotice && state.bomUndoNotice) {
    clearUndoNotice();
  }

  const marketOptionHtml = (selectedName) => {
    let opts = `<option value="">-- 选择凌家塘果品 (元/kg) --</option>`;
    marketItems.forEach((m) => {
      opts += `<option value="${escapeHtml(m.name)}" ${m.name === selectedName ? "selected" : ""}>${escapeHtml(m.name)} | ¥${fmtNum(m.max_price, 2)}/kg</option>`;
    });
    return opts;
  };

  const purchaseOptionHtml = (selectedName) => {
    let opts = `<option value="">-- 选择进货台账最近单价 --</option>`;
    purchaseItems.forEach((p) => {
      opts += `<option value="${escapeHtml(p.key)}" ${p.key === selectedName ? "selected" : ""}>${escapeHtml(p.label)} | ¥${fmtNum(p.price_per_kg, 2)}/kg (${escapeHtml(p.purchase_date)})</option>`;
    });
    return opts;
  };

  const categoryFilterOptions = ["", ...RECIPE_CATEGORIES];
  const catOptionsHtml = RECIPE_CATEGORIES.map(
    (c) => `<option value="${escapeHtml(c)}" ${draft.category === c ? "selected" : ""}>${escapeHtml(c)}</option>`
  ).join("");
  const displayOrigName = draft.originalName || draft.name || `#${draft.id}`;

  slot.innerHTML = `
    <div class="flex flex-col gap-5">
      ${
        activeNotice
          ? `
        <div id="bom-undo-banner" class="undo-banner" role="status">
          <div class="flex items-center gap-2 text-sm font-semibold">
            ${icon("history", 16)}
            <span>${escapeHtml(activeNotice.message)}</span>
            <span class="text-xs font-normal num" id="bom-undo-countdown">(${Math.max(1, Math.ceil((activeNotice.expiresAt - Date.now()) / 1000))} 秒内可撤销)</span>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" id="bom-undo-action-btn" class="btn btn-sm btn-primary">
              ${icon("undo", 14)}
              <span>${activeNotice.action === "DELETE" ? "撤销删除" : "撤销本次修改"}</span>
            </button>
            <button type="button" id="bom-undo-dismiss-btn" class="btn btn-sm btn-outline">关闭</button>
          </div>
        </div>`
          : ""
      }

      <div class="flex flex-wrap items-center justify-end gap-2">
        <button type="button" id="bom-go-market" class="btn btn-sm btn-outline">
          ${icon("refresh", 14)}
          <span>凌家塘行情</span>
        </button>
        <button type="button" id="bom-go-purchase" class="btn btn-sm btn-outline">
          ${icon("clipboard", 14)}
          <span>食品进货台账</span>
        </button>
        <button type="button" id="bom-new-blank" class="btn btn-sm btn-primary">
          ${icon("plus", 14)}
          <span>新建空白单品</span>
        </button>
      </div>

      <div class="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <!-- Left 8 Cols: Unified Fresh Fruit & Cut BOM Editor -->
        <div class="xl:col-span-8 flex flex-col gap-5">
          <div class="panel p-5 flex flex-col gap-4">
            <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b" style="border-color: var(--border-subtle);">
              <div class="flex items-center gap-2 flex-wrap">
                <h3 class="text-base font-bold m-0">鲜果 / 果切单品定价表</h3>
                <span class="badge ${draft.id ? "badge-brand" : "badge-neutral"}">
                  ${draft.id ? `正在修改 #${draft.id}` : "未保存草稿"}
                </span>
              </div>
              <div class="flex items-center gap-2 flex-wrap">
                <button type="button" id="bom-form-undo" class="btn btn-sm btn-outline" ${state.bomUndoStack.length === 0 ? "disabled" : ""} title="撤销最近一次表单修改 (Ctrl+Z)">
                  ${icon("undo", 13)}
                  <span>撤销输入 (Ctrl+Z)</span>
                </button>
                <span class="text-xs num" style="color: var(--ink-muted);">不含单盒包材成本（包材统一归入月度杂费）</span>
              </div>
            </div>

            <div class="grid grid-cols-1 md:grid-cols-12 gap-3.5">
              <div class="field-group md:col-span-5">
                <label class="field-label" for="bom-name">上架单品名称</label>
                <input id="bom-name" type="text" class="field-input font-semibold" value="${escapeHtml(draft.name)}" placeholder="例如：草莓蓝莓阳光三拼盒 / 爱媛橙 2 个装" />
              </div>
              <div class="field-group md:col-span-3">
                <label class="field-label" for="bom-category">单品分类</label>
                <select id="bom-category" class="field-select">${catOptionsHtml}</select>
              </div>
              <div class="field-group md:col-span-4">
                <label class="field-label" for="bom-spec">盒型与规格说明</label>
                <input id="bom-spec" type="text" class="field-input" value="${escapeHtml(draft.box_spec)}" placeholder="450ml 高透锁鲜盒 / 双果礼盒" />
              </div>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2">
              <button type="button" id="bom-open-loss-calc" class="btn btn-sm btn-outline">
                ${icon("scale", 14)}
                <span>称重算损耗 (毛重/净重反算)</span>
              </button>
              <button type="button" id="bom-add-row" class="btn btn-sm btn-primary">
                ${icon("plus", 14)}
                <span>添加水果原料</span>
              </button>
            </div>

            <div class="data-table-wrap border rounded-xl" style="border-color: var(--border-subtle);">
              <table class="data-table mobile-card-table">
                <thead>
                  <tr>
                    <th style="min-width: 156px;">水果原料 / 关联来源</th>
                    <th style="width: 112px;">定价模式</th>
                    <th class="text-right" style="min-width: 146px;">进价及单位</th>
                    <th class="text-right" style="min-width: 136px;">用量及单位</th>
                    <th class="text-right" style="width: 84px;">去皮损耗(%)</th>
                    <th class="text-right" style="min-width: 112px;">折合单价 / 成本</th>
                    <th class="text-right" style="width: 48px;">删</th>
                  </tr>
                </thead>
                <tbody id="bom-items-tbody"></tbody>
              </table>
            </div>

            <div class="text-xs flex flex-wrap items-center justify-between gap-2" style="color: var(--ink-muted);">
              <span>支持 1 kg = 2 斤 = 1000 g 自动互算；用量切换为「个」时自动联动「元/个」并将未手动修改的损耗设为 0%。</span>
            </div>
          </div>

          <!-- Dual-Metric & Reverse Pricing Console -->
          <div class="panel p-6 flex flex-col gap-5">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 class="text-base font-bold m-0">双口径动态定价与售价反推</h3>
                <p class="text-xs m-0 mt-0.5" style="color: var(--ink-muted);">
                  毛利率上限放开至 99%；超过 100%（如 600%+）请切换至「成本加价率」；或直接填入售价反推两项指标。
                </p>
              </div>
              <div class="seg-bar" role="tablist">
                <button type="button" class="seg-tab ${draft.pricing_mode !== "markup" ? "active" : ""}" data-bom-rate-mode="margin">销售毛利率 (%)</button>
                <button type="button" class="seg-tab ${draft.pricing_mode === "markup" ? "active" : ""}" data-bom-rate-mode="markup">成本加价率 (不封顶)</button>
              </div>
            </div>

            <div class="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
              <div class="field-group md:col-span-4" id="bom-margin-ctrl">
                <label class="field-label" for="bom-margin-num">目标销售毛利率 (0% - 99%)</label>
                <div class="flex items-center gap-1.5">
                  <input id="bom-margin-num" type="number" step="0.5" min="0" max="99" class="field-input num font-bold text-right" value="${fmtNum(draft.target_margin_pct, 1)}" />
                  <span class="text-sm font-bold num">%</span>
                </div>
              </div>
              <div class="field-group md:col-span-4" id="bom-markup-ctrl">
                <label class="field-label" for="bom-markup-num">目标成本加价率 (无上限, 如 600)</label>
                <div class="flex items-center gap-1.5">
                  <input id="bom-markup-num" type="number" step="1" min="0" class="field-input num font-bold text-right" value="${fmtNum(draft.target_markup_pct, 1)}" />
                  <span class="text-sm font-bold num">%</span>
                </div>
              </div>
              <div class="field-group md:col-span-4">
                <div class="flex items-center justify-between gap-2">
                  <label class="field-label" for="bom-custom-price">自定义售价反推 (元)</label>
                  <button type="button" id="bom-clear-custom" class="pl-mini-link ${draft.pricing_mode === "custom_price" ? "" : "hidden"}">恢复按比例算</button>
                </div>
                <input id="bom-custom-price" type="number" step="0.1" min="0" class="field-input pl-amount-input num font-bold text-right" placeholder="填售价自动算毛利率与加价率" value="${escapeHtml(draft.custom_price || "")}" />
              </div>
            </div>

            <div class="flex flex-col gap-1.5">
              <input id="bom-rate-slider" type="range" min="10" max="99" step="0.5" class="margin-slider" value="${Math.min(99, Math.max(10, Number(draft.target_margin_pct || 50)))}" />
              <div class="flex justify-between text-xs num" style="color: var(--ink-muted);" id="bom-slider-ticks">
                <span>10%</span><span>35%</span><span>50%</span><span>75%</span><span>99%</span>
              </div>
            </div>

            <div id="bom-summary-cards" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5"></div>

            <div class="pt-4 border-t flex flex-wrap items-end justify-between gap-3" style="border-color: var(--border-subtle);">
              <div class="field-group flex-1" style="min-width: 220px;">
                <label class="field-label" for="bom-note">单品备注 (选填)</label>
                <input id="bom-note" type="text" class="field-input" value="${escapeHtml(draft.note || "")}" placeholder="例如：草莓切半摆面层，或整果去梗装箱" />
              </div>
              <div class="flex flex-wrap items-center gap-2 ${canEdit ? "" : "hidden"}">
                ${
                  draft.id
                    ? `<button type="button" id="bom-save-update" class="btn bom-btn-overwrite">${icon("save", 15)}<span>保存修改（覆盖《${escapeHtml(displayOrigName)}》）</span></button>
                       <button type="button" id="bom-save-as-new" class="btn btn-outline">${icon("plus", 14)}<span>另存为新单品</span></button>`
                    : `<button type="button" id="bom-save-as-new" class="btn btn-primary">${icon("save", 15)}<span>保存到门店单品定价库</span></button>`
                }
              </div>
            </div>
          </div>
        </div>

        <!-- Right 4 Cols: Library with Category Filter, History, Recycle Bin & Export/Import -->
        <div class="panel xl:col-span-4 overflow-hidden sticky top-6">
          <div class="px-5 py-4 border-b flex flex-col gap-3" style="border-color: var(--border-subtle);">
            <div class="flex items-center justify-between gap-2">
              <div>
                <h3 class="text-sm font-bold m-0">门店上架单品定价库</h3>
                <p class="text-xs m-0 mt-0.5" style="color: var(--ink-muted);">支持分类筛选、历史回滚与导出备份</p>
              </div>
              <span class="badge badge-brand num" id="bom-recipe-count">${recipes.length} 款</span>
            </div>

            <div class="flex flex-wrap gap-1.5">
              <button type="button" id="bom-open-recycle" class="btn btn-sm btn-outline">
                ${icon("history", 13)}
                <span>回收站 / 撤销记录</span>
              </button>
              <button type="button" id="bom-export-xlsx" class="btn btn-sm btn-outline">
                ${icon("download", 13)}
                <span>导出 Excel</span>
              </button>
              <button type="button" id="bom-export-json" class="btn btn-sm btn-outline">
                ${icon("download", 13)}
                <span>导出 JSON</span>
              </button>
              ${
                canEdit
                  ? `<button type="button" id="bom-import-json" class="btn btn-sm btn-outline">${icon("upload", 13)}<span>导入 JSON</span></button>`
                  : ""
              }
            </div>

            <div class="bom-cat-chips" id="bom-cat-chips">
              ${categoryFilterOptions
                .map((cat) => {
                  const lbl = cat || "全部";
                  const active = (state.bomCategoryFilter || "") === cat;
                  return `<button type="button" class="bom-cat-chip ${active ? "active" : ""}" data-cat-filter="${escapeHtml(cat)}">${escapeHtml(lbl)}</button>`;
                })
                .join("")}
            </div>

            <div class="flex items-center gap-2">
              <input id="bom-recipe-search" type="text" autocomplete="off" class="field-input text-xs flex-1" value="${escapeHtml(state.bomRecipeSearch)}" placeholder="搜单品名或包含原料..." />
              <select id="bom-recipe-sort" class="field-select text-xs" style="width: 112px;" aria-label="排序方式">
                <option value="date_desc" ${state.bomRecipeSort === "date_desc" ? "selected" : ""}>最新添加</option>
                <option value="cost_asc" ${state.bomRecipeSort === "cost_asc" ? "selected" : ""}>成本低到高</option>
                <option value="price_desc" ${state.bomRecipeSort === "price_desc" ? "selected" : ""}>售价高到低</option>
              </select>
            </div>
          </div>
          <div id="bom-recipe-list" style="max-height: 680px; overflow-y: auto;"></div>
        </div>
      </div>
    </div>
  `;

  // Wire instant 15s undo banner countdown & actions
  if (activeNotice) {
    const cdEl = slot.querySelector("#bom-undo-countdown");
    if (undoBannerTimer) clearInterval(undoBannerTimer);
    undoBannerTimer = setInterval(() => {
      if (!state.bomUndoNotice) {
        clearInterval(undoBannerTimer);
        undoBannerTimer = null;
        return;
      }
      const leftSec = Math.ceil((state.bomUndoNotice.expiresAt - Date.now()) / 1000);
      if (leftSec <= 0) {
        clearUndoNotice();
        slot.querySelector("#bom-undo-banner")?.remove();
      } else if (cdEl) {
        cdEl.textContent = `(${leftSec} 秒内可撤销)`;
      }
    }, 500);

    slot.querySelector("#bom-undo-dismiss-btn")?.addEventListener("click", () => {
      clearUndoNotice();
      slot.querySelector("#bom-undo-banner")?.remove();
    });

    slot.querySelector("#bom-undo-action-btn")?.addEventListener("click", async () => {
      const hid = activeNotice.historyId;
      try {
        const res = await apiRequest(`/api/fruit-cut/history/${hid}/restore`, { method: "POST" });
        clearUndoNotice();
        if (res.recipe) loadRecipeIntoDraft(res.recipe);
        toast(`已撤销并还原【${res.recipe?.name || "单品"}】`, "ok");
        await refreshGlobalMeta();
        await renderFruitCutSubView(slot);
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }

  const updateUndoBtnState = () => {
    const btn = slot.querySelector("#bom-form-undo");
    if (btn) btn.disabled = state.bomUndoStack.length === 0;
  };

  const performFormUndo = () => {
    if (state.bomUndoStack.length === 0) return;
    const prev = state.bomUndoStack.pop();
    state.bomDraft = prev;
    renderFruitCutSubView(slot);
    toast("已撤销上一步表单修改", "ok", 1800);
  };

  const onKeyDown = (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
    if (String(e.key || "").toLowerCase() !== "z") return;
    const tag = String(document.activeElement?.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    if (state.bomUndoStack.length === 0) return;
    e.preventDefault();
    performFormUndo();
  };
  document.addEventListener("keydown", onKeyDown);
  state.cleanupView = () => {
    document.removeEventListener("keydown", onKeyDown);
    if (undoBannerTimer) {
      clearInterval(undoBannerTimer);
      undoBannerTimer = null;
    }
  };

  slot.querySelector("#bom-form-undo")?.addEventListener("click", performFormUndo);

  const openHistoryModal = async (title, queryUrl) => {
    try {
      const res = await apiRequest(queryUrl);
      const items = res.items || [];
      const rowsHtml = items.length
        ? items
            .map(
              (h) => `
            <div class="p-3.5 rounded-xl border flex flex-wrap items-center justify-between gap-3" style="border-color: var(--border-subtle); background: var(--bg-subtle);">
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="badge ${h.action === "DELETE" ? "badge-crimson" : "badge-amber"}">${escapeHtml(h.action_label)}</span>
                  <span class="font-bold text-sm">${escapeHtml(h.recipe_name)}</span>
                  <span class="text-xs num" style="color: var(--ink-muted);">${escapeHtml(h.created_at)}</span>
                </div>
                <div class="text-xs mt-1" style="color: var(--ink-secondary);">${escapeHtml(h.summary)}</div>
                <div class="text-[11px] mt-0.5" style="color: var(--ink-muted);">操作人：${escapeHtml(h.actor_name || h.actor_username || "system")}</div>
              </div>
              ${
                canEdit
                  ? `<button type="button" class="btn btn-sm btn-primary shrink-0" data-restore-hid="${h.id}">${icon("undo", 13)}<span>一键恢复</span></button>`
                  : ""
              }
            </div>`
            )
            .join("")
        : `<div class="p-8 text-center text-xs" style="color: var(--ink-muted);">暂无可恢复的历史快照记录。</div>`;

      openModal(
        title,
        `<div class="flex flex-col gap-3" style="max-height: 62vh; overflow-y: auto;">${rowsHtml}</div>`,
        "640px"
      );

      document.querySelectorAll("[data-restore-hid]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const hid = Number(btn.dataset.restoreHid);
          try {
            const out = await apiRequest(`/api/fruit-cut/history/${hid}/restore`, { method: "POST" });
            closeModal();
            clearUndoNotice();
            if (out.recipe) loadRecipeIntoDraft(out.recipe);
            toast(`已恢复单品【${out.recipe?.name || ""}】`, "ok");
            await refreshGlobalMeta();
            await renderFruitCutSubView(slot);
          } catch (err) {
            toast(err.message, "error");
          }
        });
      });
    } catch (err) {
      toast(err.message, "error");
    }
  };

  slot.querySelector("#bom-open-recycle")?.addEventListener("click", () => {
    openHistoryModal("回收站 / 最近修改与删除记录", "/api/fruit-cut/history?limit=40");
  });

  slot.querySelector("#bom-export-xlsx")?.addEventListener("click", async () => {
    try {
      await triggerFileDownload("/api/fruit-cut/export.xlsx", "TATA果物商店_商品定价与配方表.xlsx");
      toast("已导出 Excel 定价与配方表（含 2 个工作表）", "ok");
    } catch (err) {
      toast(err.message, "error");
    }
  });

  slot.querySelector("#bom-export-json")?.addEventListener("click", async () => {
    try {
      await triggerFileDownload("/api/fruit-cut/export.json", "TATA果物商店_定价中心完整备份.json");
      toast("已导出 JSON 完整备份（含鲜果果切与礼盒零食）", "ok");
    } catch (err) {
      toast(err.message, "error");
    }
  });

  slot.querySelector("#bom-import-json")?.addEventListener("click", () => {
    openModal(
      "导入定价中心 JSON 备份",
      `
      <div class="flex flex-col gap-4">
        <p class="text-xs m-0 leading-relaxed" style="color: var(--ink-secondary);">
          请选择此前导出的 <code>.json</code> 备份文件。默认使用<strong>仅追加新单品</strong>模式，防止误覆现有门店数据。
        </p>
        <div class="field-group">
          <label class="field-label" for="imp-json-file">选择 JSON 备份文件</label>
          <input id="imp-json-file" type="file" accept=".json,application/json" class="field-input text-xs" />
        </div>
        <div class="flex flex-col gap-2 text-xs">
          <label class="flex items-center gap-2 cursor-pointer">
            <input type="radio" name="imp-json-mode" value="append" checked />
            <span><strong>仅追加新单品</strong>（默认安全模式，跳过已存在的同名记录）</span>
          </label>
          <label class="flex items-center gap-2 cursor-pointer">
            <input type="radio" name="imp-json-mode" value="overwrite" />
            <span><strong>按名称覆盖</strong>（覆盖前自动把旧版本写入历史表，可随时回滚）</span>
          </label>
        </div>
        <div class="flex justify-end gap-2">
          <button type="button" id="imp-json-cancel" class="btn btn-outline">取消</button>
          <button type="button" id="imp-json-submit" class="btn btn-primary">确认导入</button>
        </div>
      </div>
      `,
      "480px"
    );
    document.getElementById("imp-json-cancel")?.addEventListener("click", closeModal);
    document.getElementById("imp-json-submit")?.addEventListener("click", async () => {
      const fileInp = document.getElementById("imp-json-file");
      const f = fileInp?.files?.[0];
      if (!f) {
        toast("请先选择 JSON 备份文件", "warn");
        return;
      }
      const mode = document.querySelector('input[name="imp-json-mode"]:checked')?.value || "append";
      try {
        const text = await f.text();
        const data = JSON.parse(text);
        const res = await apiRequest(`/api/fruit-cut/import.json?mode=${encodeURIComponent(mode)}`, {
          method: "POST",
          body: { mode, data },
        });
        closeModal();
        toast(
          `导入完成：单品新增 ${res.created_recipes} / 覆盖 ${res.updated_recipes} / 跳过 ${res.skipped_recipes}；礼盒零食新增 ${res.created_retail} / 覆盖 ${res.updated_retail} / 跳过 ${res.skipped_retail}`,
          "ok",
          5500
        );
        await refreshGlobalMeta();
        await renderFruitCutSubView(slot);
      } catch (err) {
        toast(err.message || "JSON 文件解析或导入失败", "error");
      }
    });
  });

  slot.querySelectorAll("[data-cat-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.bomCategoryFilter = btn.dataset.catFilter || "";
      slot.querySelectorAll("[data-cat-filter]").forEach((b) => b.classList.toggle("active", b === btn));
      renderRecipeList();
    });
  });

  const renderRecipeList = () => {
    const kw = (state.bomRecipeSearch || "").trim().toLowerCase();
    const catFilter = (state.bomCategoryFilter || "").trim();
    let filtered = recipes.filter((r) => {
      if (catFilter && (r.category || "果切/拼盘") !== catFilter) return false;
      if (!kw) return true;
      const inName = String(r.name || "").toLowerCase().includes(kw);
      const inItems = (r.costing?.items || []).some((it) => String(it.fruit_name || "").toLowerCase().includes(kw));
      return inName || inItems;
    });
    if (state.bomRecipeSort === "cost_asc") {
      filtered.sort((a, b) => Number(a.costing?.total_cost || 0) - Number(b.costing?.total_cost || 0));
    } else if (state.bomRecipeSort === "price_desc") {
      filtered.sort((a, b) => Number(b.costing?.suggested_price || 0) - Number(a.costing?.suggested_price || 0));
    } else {
      filtered.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")) || b.id - a.id);
    }

    const cntEl = slot.querySelector("#bom-recipe-count");
    if (cntEl) cntEl.textContent = `${filtered.length} / ${recipes.length} 款`;
    const listBox = slot.querySelector("#bom-recipe-list");
    if (!listBox) return;

    if (!filtered.length) {
      listBox.innerHTML = `<div class="p-8 text-center text-xs" style="color: var(--ink-muted);">未找到匹配的上架单品。</div>`;
      return;
    }

    listBox.innerHTML = filtered
      .map((r) => {
        const c = r.costing;
        const isCurrent = draft.id === r.id;
        const tagItems = c.items
          .map((it) => {
            const lbl = it.qty_unit_label || "g";
            const qv = it.qty != null && Number(it.qty) > 0 ? it.qty : it.grams;
            return `${escapeHtml(it.fruit_name)} ${escapeHtml(fmtQtyClean(qv))}${escapeHtml(lbl)}`;
          })
          .join(" + ");
        const dateBadge = escapeHtml(r.created_at || (r.updated_at || "").slice(0, 10) || "-");
        const specText = c.spec_summary || `${fmtNum(c.total_net_grams, 0)}g`;
        return `
          <div class="p-4 border-b last:border-b-0 transition-colors" style="border-color: var(--border-subtle); ${
            isCurrent ? "background-color: var(--brand-orange-soft);" : ""
          }">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="badge badge-neutral">${escapeHtml(r.category || "果切/拼盘")}</span>
                  <span class="badge badge-neutral num">${dateBadge}</span>
                </div>
                <div class="font-bold text-sm mt-1 truncate">${escapeHtml(r.name)}</div>
                <div class="text-xs mt-0.5 truncate" style="color: var(--ink-muted);">${tagItems}</div>
              </div>
              <div class="inline-flex flex-col gap-1 shrink-0 items-end">
                <div class="inline-flex gap-1">
                  <button type="button" class="btn btn-sm btn-outline" data-load-recipe="${r.id}">${canEdit ? "编辑" : "查看"}</button>
                  <button type="button" class="btn btn-sm btn-outline" data-history-recipe="${r.id}" data-rname="${escapeHtml(r.name)}" title="查看最近 10 次修改历史">历史</button>
                </div>
                ${canDelete ? `<button type="button" class="btn btn-sm btn-danger" data-del-recipe="${r.id}" data-rname="${escapeHtml(r.name)}" title="删除单品（可从回收站恢复）">删除</button>` : ""}
              </div>
            </div>
            <div class="grid grid-cols-3 gap-2 mt-3 text-xs">
              <div class="p-2 rounded-lg" style="background: var(--bg-surface); border: 1px solid var(--border-subtle);">
                <div style="color: var(--ink-muted);">规格</div>
                <div class="font-bold num mt-0.5 truncate" title="${escapeHtml(specText)}">${escapeHtml(specText)}</div>
              </div>
              <div class="p-2 rounded-lg" style="background: var(--bg-surface); border: 1px solid var(--border-subtle);">
                <div style="color: var(--ink-muted);">原料成本</div>
                <div class="font-bold num mt-0.5">${fmtMoney(c.total_cost)}</div>
              </div>
              <div class="p-2 rounded-lg" style="background: var(--emerald-soft); border: 1px solid var(--emerald-border);">
                <div style="color: var(--emerald-ink);">售价 (${fmtNum(c.target_margin_pct, 0)}%)</div>
                <div class="font-bold num mt-0.5" style="color: var(--emerald-ink);">${fmtMoney(c.suggested_price)}</div>
              </div>
            </div>
          </div>`;
      })
      .join("");

    listBox.querySelectorAll("[data-load-recipe]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rid = Number(btn.dataset.loadRecipe);
        const found = recipes.find((r) => r.id === rid);
        if (found) {
          loadRecipeIntoDraft(found);
          renderFruitCutSubView(slot);
        }
      });
    });

    listBox.querySelectorAll("[data-history-recipe]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rid = Number(btn.dataset.historyRecipe);
        const rname = btn.dataset.rname || `#${rid}`;
        openHistoryModal(`《${rname}》历史版本（最近 10 次）`, `/api/fruit-cut/history?recipe_id=${rid}&limit=10`);
      });
    });

    listBox.querySelectorAll("[data-del-recipe]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const rid = Number(btn.dataset.delRecipe);
        const rname = btn.dataset.rname;
        try {
          const res = await apiRequest(`/api/fruit-cut/recipes/${rid}`, { method: "DELETE" });
          if (state.bomDraft.id === rid) {
            state.bomDraft.id = null;
            state.bomDraft.originalName = "";
          }
          setUndoNotice(res.history_id, `已删除《${rname}》`, "DELETE");
          toast(`已删除单品【${rname}】，15 秒内可点顶部按钮撤销`, "ok");
          await refreshGlobalMeta();
          await renderFruitCutSubView(slot);
        } catch (err) {
          toast(err.message, "error");
        }
      });
    });
  };

  const renderIngredientRows = () => {
    const tbody = slot.querySelector("#bom-items-tbody");
    if (!tbody) return;
    if (!draft.items.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="text-center py-6 text-xs" style="color: var(--ink-muted);">暂无水果原料，请点击上方【+ 添加水果原料】</td></tr>`;
      updateSummaryCards();
      return;
    }

    const calc = computeLocalBom(draft, marketMap, purchaseMap, purchaseByFood);
    tbody.innerHTML = draft.items
      .map((item, idx) => {
        const ci = calc.items[idx];
        const pSrc = ci.price_source;
        const isPiece = ci.qty_unit === "piece";
        let nameCell = `<input type="text" class="field-input text-xs bom-fname-inp" data-idx="${idx}" value="${escapeHtml(item.fruit_name)}" placeholder="输入水果名(自动配损耗)" />`;
        if (!isPiece && pSrc === "market") {
          nameCell = `<select class="field-select text-xs bom-market-sel" data-idx="${idx}">${marketOptionHtml(item.market_fruit_name || item.fruit_name)}</select>`;
        } else if (!isPiece && pSrc === "purchase") {
          nameCell = `<select class="field-select text-xs bom-purchase-sel" data-idx="${idx}">${purchaseOptionHtml(item.market_fruit_name)}</select>`;
        }
        const metaText = isPiece
          ? `${ci.unit_cost_label} · ${fmtQtyClean(ci.qty)}个`
          : `${ci.unit_cost_label} · 毛果 ${fmtNum(ci.raw_grams, 0)}g`;
        const priceStep = ci.price_unit === "g" ? "0.001" : "0.01";
        const qtyStep = ci.qty_unit === "g" ? "5" : ci.qty_unit === "kg" ? "0.05" : ci.qty_unit === "jin" ? "0.1" : "1";
        const qtyMin = ci.qty_unit === "g" ? "1" : "0.01";
        return `
          <tr data-row-idx="${idx}">
            <td data-label="水果原料">${nameCell}</td>
            <td data-label="定价模式">
              <select class="field-select text-xs bom-src-sel" data-idx="${idx}" aria-label="进价来源" ${isPiece ? "disabled" : ""}>
                <option value="manual" ${pSrc === "manual" ? "selected" : ""}>手动进价</option>
                <option value="purchase" ${pSrc === "purchase" ? "selected" : ""}>进货台账价</option>
                <option value="market" ${pSrc === "market" ? "selected" : ""}>凌家塘行情</option>
              </select>
            </td>
            <td data-label="进价及单位" class="text-right">
              <div class="unit-input-group">
                <input type="number" step="${priceStep}" min="0" class="field-input text-xs text-right num font-semibold unit-num-inp bom-price-inp" data-idx="${idx}" value="${ci.price_unit === "g" ? fmtNum(ci.effective_unit_price, 4) : fmtNum(ci.effective_unit_price, 2)}" ${
                  ci.matched_ref ? "readonly style='background: var(--bg-subtle);'" : ""
                } aria-label="进价" />
                <select class="unit-sel bom-price-unit-sel" data-idx="${idx}" aria-label="进价单位">
                  <option value="kg" ${ci.price_unit === "kg" ? "selected" : ""}>元/kg</option>
                  <option value="jin" ${ci.price_unit === "jin" ? "selected" : ""}>元/斤</option>
                  <option value="g" ${ci.price_unit === "g" ? "selected" : ""}>元/g</option>
                  <option value="piece" ${ci.price_unit === "piece" ? "selected" : ""}>元/个</option>
                </select>
              </div>
            </td>
            <td data-label="用量及单位" class="text-right">
              <div class="unit-input-group">
                <input type="number" step="${qtyStep}" min="${qtyMin}" class="field-input text-xs text-right num font-bold unit-num-inp bom-qty-inp" data-idx="${idx}" value="${fmtQtyClean(ci.qty)}" aria-label="用量" />
                <select class="unit-sel bom-qty-unit-sel" data-idx="${idx}" aria-label="用量单位">
                  <option value="g" ${ci.qty_unit === "g" ? "selected" : ""}>g</option>
                  <option value="jin" ${ci.qty_unit === "jin" ? "selected" : ""}>斤</option>
                  <option value="kg" ${ci.qty_unit === "kg" ? "selected" : ""}>kg</option>
                  <option value="piece" ${ci.qty_unit === "piece" ? "selected" : ""}>个</option>
                </select>
              </div>
            </td>
            <td data-label="去皮损耗(%)" class="text-right">
              <input type="number" step="0.5" min="0" max="94" class="field-input text-xs text-right num bom-loss-inp" data-idx="${idx}" value="${item.process_loss_pct}" aria-label="去皮损耗百分比" />
            </td>
            <td data-label="折合单价 / 成本" class="text-right">
              <div class="font-bold num text-sm" data-cost-cell="${idx}">${fmtMoney(ci.item_cost)}</div>
              <div class="text-xs num" style="color: var(--ink-muted);" data-meta-cell="${idx}">${metaText}</div>
            </td>
            <td data-label="操作" class="text-right">
              <button type="button" class="btn btn-sm btn-outline bom-del-row" data-idx="${idx}" aria-label="删除原料">
                ${icon("close", 13)}
              </button>
            </td>
          </tr>`;
      })
      .join("");

    tbody.querySelectorAll(".bom-src-sel").forEach((sel) => {
      sel.addEventListener("change", () => {
        pushUndoSnapshot();
        const i = Number(sel.dataset.idx);
        const row = draft.items[i];
        const nextSrc = sel.value;
        if (nextSrc !== "manual" && (row.qty_unit === "piece" || row.price_unit === "piece")) {
          row.qty_unit = "g";
          row.price_unit = "kg";
        }
        row.price_source = nextSrc;
        row.use_market_price = nextSrc === "market";
        if (nextSrc === "purchase" && purchaseItems.length > 0) {
          const hit = purchaseMap.get(row.market_fruit_name) || purchaseByFood.get((row.fruit_name || "").trim()) || purchaseItems[0];
          row.market_fruit_name = hit.key;
          row.fruit_name = hit.food_name;
          row.price_per_kg = hit.price_per_kg;
          row.unit_price = priceFromKg(hit.price_per_kg, row.price_unit || "kg");
          if (!row._lossManual) {
            const autoLoss = matchLossPreset(hit.food_name);
            if (autoLoss !== null) row.process_loss_pct = autoLoss;
          }
        } else if (nextSrc === "market" && marketItems.length > 0) {
          const hit = marketMap.get(row.market_fruit_name || row.fruit_name);
          if (hit) {
            row.market_fruit_name = hit.name;
            row.fruit_name = hit.name;
            row.price_per_kg = hit.max_price;
            row.unit_price = priceFromKg(hit.max_price, row.price_unit || "kg");
          }
        }
        updateUndoBtnState();
        renderIngredientRows();
      });
    });

    tbody.querySelectorAll(".bom-market-sel").forEach((sel) => {
      sel.addEventListener("change", () => {
        pushUndoSnapshot();
        const i = Number(sel.dataset.idx);
        const row = draft.items[i];
        const chosen = sel.value;
        row.market_fruit_name = chosen;
        if (chosen) {
          row.fruit_name = chosen;
          const m = marketMap.get(chosen);
          if (m) {
            row.price_per_kg = m.max_price;
            if (row.price_unit === "piece") row.price_unit = "kg";
            row.unit_price = priceFromKg(m.max_price, row.price_unit || "kg");
          }
          if (!row._lossManual) {
            const autoLoss = matchLossPreset(chosen);
            if (autoLoss !== null) row.process_loss_pct = autoLoss;
          }
        }
        updateUndoBtnState();
        renderIngredientRows();
      });
    });

    tbody.querySelectorAll(".bom-purchase-sel").forEach((sel) => {
      sel.addEventListener("change", () => {
        pushUndoSnapshot();
        const i = Number(sel.dataset.idx);
        const row = draft.items[i];
        const p = purchaseMap.get(sel.value);
        if (p) {
          row.market_fruit_name = p.key;
          row.fruit_name = p.food_name;
          row.price_per_kg = p.price_per_kg;
          if (row.price_unit === "piece") row.price_unit = "kg";
          row.unit_price = priceFromKg(p.price_per_kg, row.price_unit || "kg");
          if (!row._lossManual) {
            const autoLoss = matchLossPreset(p.food_name);
            if (autoLoss !== null) row.process_loss_pct = autoLoss;
          }
        }
        updateUndoBtnState();
        renderIngredientRows();
      });
    });

    tbody.querySelectorAll(".bom-price-unit-sel").forEach((sel) => {
      sel.addEventListener("change", () => {
        pushUndoSnapshot();
        const i = Number(sel.dataset.idx);
        const row = draft.items[i];
        const oldPriceUnit = row.price_unit || "kg";
        const nextPriceUnit = sel.value;
        if (nextPriceUnit === "piece") {
          row.price_unit = "piece";
          row.qty_unit = "piece";
          row.price_source = "manual";
          row.use_market_price = false;
          if (!row._lossManual) row.process_loss_pct = 0;
        } else {
          if (oldPriceUnit === "piece") {
            row.price_unit = nextPriceUnit;
            row.qty_unit = "g";
            if (!row._lossManual) {
              const autoLoss = matchLossPreset(row.fruit_name);
              row.process_loss_pct = autoLoss !== null ? autoLoss : 15;
            }
          } else {
            // Convert current numeric price cleanly to the newly chosen weight price unit
            const oldPrice = Number(row.unit_price ?? row.price_per_kg ?? 0);
            const kgPrice = oldPrice * (1000.0 / PRICE_UNIT_TO_GRAMS[oldPriceUnit]);
            row.price_unit = nextPriceUnit;
            row.unit_price = Number(priceFromKg(kgPrice, nextPriceUnit).toFixed(nextPriceUnit === "g" ? 4 : 2));
            row.price_per_kg = Number(kgPrice.toFixed(4));
          }
        }
        updateUndoBtnState();
        renderIngredientRows();
      });
    });

    tbody.querySelectorAll(".bom-qty-unit-sel").forEach((sel) => {
      sel.addEventListener("change", () => {
        pushUndoSnapshot();
        const i = Number(sel.dataset.idx);
        const row = draft.items[i];
        const oldQtyUnit = row.qty_unit || "g";
        const nextQtyUnit = sel.value;
        if (nextQtyUnit === "piece") {
          row.qty_unit = "piece";
          row.price_unit = "piece";
          row.price_source = "manual";
          row.use_market_price = false;
          if (!row._lossManual) row.process_loss_pct = 0;
          if (Number(row.qty || row.grams || 0) >= 50) {
            row.qty = 1;
          }
        } else {
          if (oldQtyUnit === "piece") {
            row.qty_unit = nextQtyUnit;
            row.price_unit = "kg";
            row.qty = nextQtyUnit === "g" ? 150 : 1;
            if (!row._lossManual) {
              const autoLoss = matchLossPreset(row.fruit_name);
              row.process_loss_pct = autoLoss !== null ? autoLoss : 15;
            }
          } else {
            const oldQty = Number(row.qty ?? row.grams ?? 0);
            const grams = oldQty * WEIGHT_TO_GRAMS[oldQtyUnit];
            row.qty_unit = nextQtyUnit;
            row.qty = Number((grams / WEIGHT_TO_GRAMS[nextQtyUnit]).toFixed(3));
            row.grams = Number(grams.toFixed(1));
          }
        }
        updateUndoBtnState();
        renderIngredientRows();
      });
    });

    tbody.querySelectorAll(".bom-fname-inp").forEach((inp) => {
      inp.addEventListener("focus", () => pushUndoSnapshot());
      inp.addEventListener("input", () => {
        const i = Number(inp.dataset.idx);
        draft.items[i].fruit_name = inp.value;
        updateUndoBtnState();
        updateSummaryCards();
      });
      inp.addEventListener("change", () => {
        const i = Number(inp.dataset.idx);
        const row = draft.items[i];
        if (row.qty_unit !== "piece" && !row._lossManual) {
          const autoLoss = matchLossPreset(inp.value);
          if (autoLoss !== null) {
            row.process_loss_pct = autoLoss;
            const lossInp = tbody.querySelector(`.bom-loss-inp[data-idx="${i}"]`);
            if (lossInp) lossInp.value = autoLoss;
            refreshRowNumbersOnly();
            toast(`已按品名自动匹配去皮损耗率：${autoLoss}%`, "ok", 2200);
          }
        }
      });
    });

    tbody.querySelectorAll(".bom-price-inp").forEach((inp) => {
      inp.addEventListener("focus", () => pushUndoSnapshot());
      inp.addEventListener("input", () => {
        const i = Number(inp.dataset.idx);
        const val = Math.max(0, Number(inp.value || 0));
        draft.items[i].unit_price = val;
        if (draft.items[i].price_unit !== "piece") {
          draft.items[i].price_per_kg = val * (1000.0 / PRICE_UNIT_TO_GRAMS[draft.items[i].price_unit || "kg"]);
        } else {
          draft.items[i].price_per_kg = val;
        }
        updateUndoBtnState();
        refreshRowNumbersOnly();
      });
    });

    tbody.querySelectorAll(".bom-qty-inp").forEach((inp) => {
      inp.addEventListener("focus", () => pushUndoSnapshot());
      inp.addEventListener("input", () => {
        const i = Number(inp.dataset.idx);
        const val = Math.max(0, Number(inp.value || 0));
        draft.items[i].qty = val;
        if (draft.items[i].qty_unit !== "piece") {
          draft.items[i].grams = val * WEIGHT_TO_GRAMS[draft.items[i].qty_unit || "g"];
        } else {
          draft.items[i].grams = val;
        }
        updateUndoBtnState();
        refreshRowNumbersOnly();
      });
    });

    tbody.querySelectorAll(".bom-loss-inp").forEach((inp) => {
      inp.addEventListener("focus", () => pushUndoSnapshot());
      inp.addEventListener("input", () => {
        const i = Number(inp.dataset.idx);
        draft.items[i].process_loss_pct = Math.min(94, Math.max(0, Number(inp.value || 0)));
        draft.items[i]._lossManual = true;
        updateUndoBtnState();
        refreshRowNumbersOnly();
      });
    });

    tbody.querySelectorAll(".bom-del-row").forEach((btn) => {
      btn.addEventListener("click", () => {
        pushUndoSnapshot();
        const i = Number(btn.dataset.idx);
        draft.items.splice(i, 1);
        updateUndoBtnState();
        renderIngredientRows();
      });
    });

    updateSummaryCards();
  };

  const refreshRowNumbersOnly = () => {
    const calc = computeLocalBom(draft, marketMap, purchaseMap, purchaseByFood);
    calc.items.forEach((ci, idx) => {
      const costCell = slot.querySelector(`[data-cost-cell="${idx}"]`);
      const metaCell = slot.querySelector(`[data-meta-cell="${idx}"]`);
      if (costCell) costCell.textContent = fmtMoney(ci.item_cost);
      if (metaCell) {
        metaCell.textContent =
          ci.qty_unit === "piece"
            ? `${ci.unit_cost_label} · ${fmtQtyClean(ci.qty)}个`
            : `${ci.unit_cost_label} · 毛果 ${fmtNum(ci.raw_grams, 0)}g`;
      }
    });
    updateSummaryCards(calc);
  };

  const updateSummaryCards = (preCalc) => {
    const c = preCalc || computeLocalBom(draft, marketMap, purchaseMap, purchaseByFood);
    const box = slot.querySelector("#bom-summary-cards");
    if (!box) return;
    const priceBoxClass = c.isBelowCost ? "panel-redline p-4" : "panel-emerald p-4";
    const priceInk = c.isBelowCost ? "var(--crimson-ink)" : "var(--emerald-ink)";
    const modeLabel =
      c.pricingMode === "custom_price"
        ? "自定义售价反推"
        : c.pricingMode === "markup"
        ? "按成本加价率"
        : "按销售毛利率";

    const specFoot =
      c.hasPieceItems && c.totalNetGrams <= 0
        ? "按个计价整果/组合"
        : c.totalRawGrams > 0
        ? `需耗毛果 ${fmtNum(c.totalRawGrams, 0)}g`
        : "规格预览";

    const costFoot =
      c.totalNetGrams > 0 && !c.hasPieceItems ? `折合每斤 ${fmtMoney(c.costPer500g)}` : "含多单位原料合计";

    box.innerHTML = `
      <div class="p-4 rounded-xl" style="background: var(--bg-subtle);">
        <div class="text-xs font-semibold" style="color: var(--ink-secondary);">单品总规格</div>
        <div class="text-lg font-bold num mt-1 break-words">${escapeHtml(c.specSummary)}</div>
        <div class="text-xs num mt-1" style="color: var(--ink-muted);">${specFoot}</div>
      </div>
      <div class="p-4 rounded-xl" style="background: var(--amber-soft); border: 1px solid var(--amber-border);">
        <div class="text-xs font-semibold" style="color: var(--amber-ink);">原料总成本</div>
        <div class="text-2xl font-bold num mt-1" style="color: var(--amber-ink);">${fmtMoney(c.totalCost)}</div>
        <div class="text-xs num mt-1" style="color: var(--amber-ink);">${costFoot}</div>
      </div>
      <div class="p-4 rounded-xl" style="background: var(--brand-orange-soft); border: 1px solid var(--brand-orange-border);">
        <div class="text-xs font-bold" style="color: var(--brand-orange-hover);">双口径利润率 (${modeLabel})</div>
        <div class="text-lg font-bold num mt-1" style="color: var(--brand-orange-hover);">毛利 ${fmtNum(c.marginPct, 1)}%</div>
        <div class="text-xs font-semibold num mt-1" style="color: var(--brand-orange-hover);">加价率 ${fmtNum(c.markupPct, 1)}%</div>
      </div>
      <div class="${priceBoxClass}">
        <div class="text-xs font-bold" style="color: ${priceInk};">${c.isBelowCost ? "低于成本预警" : "零售价 / 单份净毛利"}</div>
        <div class="text-2xl font-bold num mt-1" style="color: ${priceInk};">${fmtMoney(c.price)}</div>
        <div class="text-xs font-semibold num mt-1" style="color: ${priceInk};">单份净毛利 ${fmtMoney(c.profit)}</div>
      </div>
    `;
  };

  renderRecipeList();
  renderIngredientRows();

  // Bind controls
  const nameInp = slot.querySelector("#bom-name");
  const catSel = slot.querySelector("#bom-category");
  const specInp = slot.querySelector("#bom-spec");
  const noteInp = slot.querySelector("#bom-note");
  const mgInp = slot.querySelector("#bom-margin-num");
  const mkInp = slot.querySelector("#bom-markup-num");
  const cpInp = slot.querySelector("#bom-custom-price");
  const clearCpBtn = slot.querySelector("#bom-clear-custom");
  const slider = slot.querySelector("#bom-rate-slider");
  const ticks = slot.querySelector("#bom-slider-ticks");

  const syncSliderMode = () => {
    if (draft.pricing_mode === "markup") {
      slider.min = "0";
      slider.max = "800";
      slider.step = "5";
      slider.value = Math.min(800, Math.max(0, Number(draft.target_markup_pct || 100)));
      ticks.innerHTML = `<span>0%</span><span>100%</span><span>300%</span><span>600%</span><span>800%</span>`;
    } else {
      slider.min = "10";
      slider.max = "99";
      slider.step = "0.5";
      slider.value = Math.min(99, Math.max(10, Number(draft.target_margin_pct || 50)));
      ticks.innerHTML = `<span>10%</span><span>35%</span><span>50%</span><span>75%</span><span>99%</span>`;
    }
  };
  syncSliderMode();

  const syncDerivedInputs = () => {
    const c = computeLocalBom(draft, marketMap, purchaseMap, purchaseByFood);
    if (draft.pricing_mode !== "margin") mgInp.value = fmtNum(c.marginPct, 1);
    if (draft.pricing_mode !== "markup") mkInp.value = fmtNum(c.markupPct, 1);
    clearCpBtn.classList.toggle("hidden", draft.pricing_mode !== "custom_price");
    updateSummaryCards(c);
  };

  nameInp?.addEventListener("focus", () => pushUndoSnapshot());
  nameInp?.addEventListener("input", () => { draft.name = nameInp.value; updateUndoBtnState(); });
  catSel?.addEventListener("change", () => { pushUndoSnapshot(); draft.category = catSel.value; updateUndoBtnState(); });
  specInp?.addEventListener("focus", () => pushUndoSnapshot());
  specInp?.addEventListener("input", () => { draft.box_spec = specInp.value; updateUndoBtnState(); });
  noteInp?.addEventListener("focus", () => pushUndoSnapshot());
  noteInp?.addEventListener("input", () => { draft.note = noteInp.value; updateUndoBtnState(); });

  slot.querySelectorAll("[data-bom-rate-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      pushUndoSnapshot();
      draft.pricing_mode = btn.dataset.bomRateMode;
      draft.custom_price = "";
      cpInp.value = "";
      slot.querySelectorAll("[data-bom-rate-mode]").forEach((b) => b.classList.toggle("active", b === btn));
      syncSliderMode();
      syncDerivedInputs();
      updateUndoBtnState();
    });
  });

  mgInp?.addEventListener("input", () => {
    draft.pricing_mode = "margin";
    draft.custom_price = "";
    cpInp.value = "";
    draft.target_margin_pct = Math.min(99, Math.max(0, Number(mgInp.value || 0)));
    slot.querySelectorAll("[data-bom-rate-mode]").forEach((b) => b.classList.toggle("active", b.dataset.bomRateMode === "margin"));
    syncSliderMode();
    syncDerivedInputs();
  });

  mkInp?.addEventListener("input", () => {
    draft.pricing_mode = "markup";
    draft.custom_price = "";
    cpInp.value = "";
    draft.target_markup_pct = Math.max(0, Number(mkInp.value || 0));
    slot.querySelectorAll("[data-bom-rate-mode]").forEach((b) => b.classList.toggle("active", b.dataset.bomRateMode === "markup"));
    syncSliderMode();
    syncDerivedInputs();
  });

  cpInp?.addEventListener("input", () => {
    const raw = cpInp.value.trim();
    draft.custom_price = raw;
    draft.pricing_mode = raw === "" ? "margin" : "custom_price";
    syncDerivedInputs();
  });

  clearCpBtn?.addEventListener("click", () => {
    pushUndoSnapshot();
    draft.custom_price = "";
    cpInp.value = "";
    draft.pricing_mode = "margin";
    syncSliderMode();
    syncDerivedInputs();
    updateUndoBtnState();
  });

  slider?.addEventListener("input", () => {
    draft.custom_price = "";
    cpInp.value = "";
    if (draft.pricing_mode === "markup") {
      draft.target_markup_pct = Number(slider.value);
      mkInp.value = fmtNum(draft.target_markup_pct, 1);
    } else {
      draft.pricing_mode = "margin";
      draft.target_margin_pct = Number(slider.value);
      mgInp.value = fmtNum(draft.target_margin_pct, 1);
    }
    syncDerivedInputs();
  });

  slot.querySelector("#bom-recipe-search")?.addEventListener("input", (e) => {
    state.bomRecipeSearch = e.target.value;
    renderRecipeList();
  });
  slot.querySelector("#bom-recipe-sort")?.addEventListener("change", (e) => {
    state.bomRecipeSort = e.target.value;
    renderRecipeList();
  });

  slot.querySelector("#bom-add-row")?.addEventListener("click", () => {
    pushUndoSnapshot();
    draft.items.push({
      fruit_name: "",
      market_fruit_name: "",
      grams: 100,
      price_per_kg: 0,
      qty: 100,
      qty_unit: "g",
      unit_price: 0,
      price_unit: "kg",
      use_market_price: false,
      price_source: "manual",
      process_loss_pct: 15,
      _lossManual: false,
    });
    updateUndoBtnState();
    renderIngredientRows();
  });

  slot.querySelector("#bom-open-loss-calc")?.addEventListener("click", () => {
    openModal(
      "实测称重计算去皮损耗率",
      `
      <div class="flex flex-col gap-4">
        <p class="text-xs m-0 leading-relaxed" style="color: var(--ink-secondary);">
          填入试切前的<strong>去皮前毛果重 (g)</strong> 与切后<strong>净果肉重 (g)</strong>，系统自动计算去皮损耗率并记忆到门店损耗表。
        </p>
        <div class="field-group">
          <label class="field-label" for="lc-name">水果名称</label>
          <input id="lc-name" type="text" class="field-input" placeholder="例如：红颜草莓 / 凤梨" />
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div class="field-group">
            <label class="field-label" for="lc-raw">去皮前毛果重 (g)</label>
            <input id="lc-raw" type="number" step="1" min="1" class="field-input num font-bold" placeholder="1000" />
          </div>
          <div class="field-group">
            <label class="field-label" for="lc-net">切后净果肉重 (g)</label>
            <input id="lc-net" type="number" step="1" min="0" class="field-input num font-bold" placeholder="650" />
          </div>
        </div>
        <div class="panel-brand p-4 flex items-center justify-between">
          <span class="text-xs font-bold" style="color: var(--brand-orange-hover);">实测去皮损耗率</span>
          <span id="lc-result" class="text-2xl font-bold num" style="color: var(--brand-orange-hover);">0.0%</span>
        </div>
        <div class="flex justify-end gap-2">
          <button type="button" id="lc-cancel" class="btn btn-outline">取消</button>
          <button type="button" id="lc-save" class="btn btn-primary ${canEdit ? "" : "hidden"}">记忆损耗率并应用到同名原料</button>
        </div>
      </div>
      `,
      "460px"
    );
    const rawInp = document.getElementById("lc-raw");
    const netInp = document.getElementById("lc-net");
    const resEl = document.getElementById("lc-result");
    const calcLoss = () => {
      const rw = Number(rawInp.value || 0);
      const nt = Number(netInp.value || 0);
      if (rw <= 0 || nt < 0 || nt > rw) {
        resEl.textContent = "数值无效";
        return null;
      }
      const pct = Math.round(((rw - nt) / rw) * 1000) / 10;
      resEl.textContent = `${pct.toFixed(1)}%`;
      return pct;
    };
    rawInp.addEventListener("input", calcLoss);
    netInp.addEventListener("input", calcLoss);
    document.getElementById("lc-cancel")?.addEventListener("click", closeModal);
    document.getElementById("lc-save")?.addEventListener("click", async () => {
      const fName = document.getElementById("lc-name").value.trim();
      const pct = calcLoss();
      if (!fName || pct === null) {
        toast("请填写水果名称及有效的毛重/净重", "warn");
        return;
      }
      try {
        await apiRequest("/api/fruit-cut/loss-presets", {
          method: "POST",
          body: {
            fruit_name: fName,
            loss_pct: pct,
            raw_grams: Number(rawInp.value),
            net_grams: Number(netInp.value),
          },
        });
        pushUndoSnapshot();
        lossMap.set(fName, pct);
        draft.items.forEach((it) => {
          if ((it.fruit_name || "").trim() === fName) {
            it.process_loss_pct = pct;
            it._lossManual = true;
          }
        });
        closeModal();
        renderIngredientRows();
        toast(`已记忆【${fName}】实测损耗率 ${pct.toFixed(1)}%`, "ok");
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  slot.querySelector("#bom-go-market")?.addEventListener("click", () => navigateTo("market"));
  slot.querySelector("#bom-go-purchase")?.addEventListener("click", () => navigateTo("purchase"));
  slot.querySelector("#bom-new-blank")?.addEventListener("click", () => {
    state.bomUndoStack = [];
    state.bomDraft = {
      id: null,
      originalName: "",
      category: "果切/拼盘",
      name: "",
      box_spec: "标准果切盒",
      packaging_cost: 0.0,
      pricing_mode: "margin",
      target_margin_pct: 50.0,
      target_markup_pct: 100.0,
      custom_price: "",
      note: "",
      items: [
        {
          fruit_name: "",
          market_fruit_name: "",
          grams: 150,
          price_per_kg: 0,
          qty: 150,
          qty_unit: "g",
          unit_price: 0,
          price_unit: "kg",
          use_market_price: false,
          price_source: "manual",
          process_loss_pct: 15,
          _lossManual: false,
        },
      ],
    };
    renderFruitCutSubView(slot);
  });

  const buildRecipePayload = (overrideName = null) => {
    const cleanItems = draft.items
      .map((it) => ({ raw: it, norm: normalizeClientItem(it) }))
      .filter(({ raw, norm }) => (raw.fruit_name || "").trim() && norm.qty > 0)
      .map(({ raw, norm }) => {
        const isPiece = norm.qty_unit === "piece";
        const pSrc = isPiece ? "manual" : raw.price_source || (raw.use_market_price ? "market" : "manual");
        const dbGrams = isPiece ? norm.qty : norm.qty * WEIGHT_TO_GRAMS[norm.qty_unit];
        const dbPriceKg = isPiece
          ? norm.unit_price
          : norm.unit_price * (1000.0 / PRICE_UNIT_TO_GRAMS[norm.price_unit]);
        return {
          fruit_name: raw.fruit_name.trim(),
          market_fruit_name: pSrc !== "manual" ? (raw.market_fruit_name || raw.fruit_name).trim() : "",
          grams: Math.max(0.001, Number(dbGrams.toFixed(2))),
          price_per_kg: Math.max(0, Number(dbPriceKg.toFixed(4))),
          qty: Number(norm.qty.toFixed(3)),
          qty_unit: norm.qty_unit,
          unit_price: Number(norm.unit_price.toFixed(4)),
          price_unit: norm.price_unit,
          use_market_price: pSrc === "market",
          price_source: pSrc,
          process_loss_pct: Number(raw.process_loss_pct || 0),
        };
      });

    const targetName = (overrideName !== null ? overrideName : draft.name).trim();
    if (!targetName) {
      toast("请先填写上架单品名称", "warn");
      nameInp?.focus();
      return null;
    }
    if (!cleanItems.length) {
      toast("请至少保留一种用量大于 0 的原料", "warn");
      return null;
    }
    const cpVal = draft.pricing_mode === "custom_price" && draft.custom_price !== "" ? Number(draft.custom_price) : null;
    return {
      name: targetName,
      category: draft.category || "果切/拼盘",
      box_spec: draft.box_spec.trim() || "标准果切盒",
      packaging_cost: 0.0,
      pricing_mode: draft.pricing_mode,
      target_margin_pct: Math.min(99, Math.max(0, Number(draft.target_margin_pct || 50))),
      target_markup_pct: Math.max(0, Number(draft.target_markup_pct || 100)),
      custom_price: cpVal,
      note: draft.note.trim(),
      items: cleanItems,
    };
  };

  const executeSave = async (asNew, overrideName = null) => {
    const payload = buildRecipePayload(overrideName);
    if (!payload) return;
    try {
      let saved;
      if (!asNew && draft.id) {
        saved = await apiRequest(`/api/fruit-cut/recipes/${draft.id}`, { method: "PUT", body: payload });
        setUndoNotice(saved.history_id, `已更新《${saved.name}》`, "UPDATE");
        toast(`已覆盖保存【${saved.name}】，15 秒内可撤销`, "ok");
      } else {
        saved = await apiRequest("/api/fruit-cut/recipes", { method: "POST", body: payload });
        clearUndoNotice();
        toast(`已新建独立单品【${saved.name}】（原记录未变动）`, "ok");
      }
      loadRecipeIntoDraft(saved);
      await refreshGlobalMeta();
      await renderFruitCutSubView(slot);
    } catch (err) {
      toast(err.message, "error");
    }
  };

  slot.querySelector("#bom-save-update")?.addEventListener("click", () => executeSave(false));
  slot.querySelector("#bom-save-as-new")?.addEventListener("click", () => {
    const curName = draft.name.trim();
    if (draft.id && curName && curName === (draft.originalName || "").trim()) {
      openModal(
        "另存为新单品（原记录不受影响）",
        `
        <div class="flex flex-col gap-4">
          <p class="text-xs m-0 leading-relaxed" style="color: var(--ink-secondary);">
            当前名称与原单品《${escapeHtml(draft.originalName)}》相同。请输入新单品名称，原记录将被完整保留：
          </p>
          <div class="field-group">
            <label class="field-label" for="save-new-name-inp">新单品名称</label>
            <input id="save-new-name-inp" type="text" class="field-input font-semibold" value="${escapeHtml(curName)} (新规格)" />
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" id="save-new-cancel" class="btn btn-outline">取消</button>
            <button type="button" id="save-new-confirm" class="btn btn-primary">确认另存为新单品</button>
          </div>
        </div>
        `,
        "460px"
      );
      document.getElementById("save-new-cancel")?.addEventListener("click", closeModal);
      document.getElementById("save-new-confirm")?.addEventListener("click", async () => {
        const nn = document.getElementById("save-new-name-inp")?.value.trim() || "";
        if (!nn) {
          toast("新单品名称不能为空", "warn");
          return;
        }
        closeModal();
        await executeSave(true, nn);
      });
      return;
    }
    executeSave(true);
  });
}

/* -------------------- 2. 礼盒 / 零食定价 (独立成本测算与定价库) -------------------- */
async function renderRetailPricingSubView(slot) {
  const canEdit = hasPerm("pricing:edit");
  const canDelete = hasPerm("pricing:delete");
  const curState = state.pricingSnack;
  const listRes = await apiRequest("/api/pricing/retail-items").catch(() => ({ items: [] }));
  const savedItems = listRes.items || [];

  const catOptions = RETAIL_CATEGORIES.map(
    (c) => `<option value="${escapeHtml(c)}" ${(curState.category || "精品礼盒") === c ? "selected" : ""}>${escapeHtml(c)}</option>`
  ).join("");

  slot.innerHTML = `
    <div class="flex flex-col gap-5">
      <div class="panel p-4 flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-2">
          <span class="badge badge-brand">礼盒 / 零食独立定价</span>
          <span class="text-xs" style="color: var(--ink-muted);">整果装盒已合并至「1. 鲜果与果切定价」统一管理</span>
        </div>
        <div class="seg-bar" role="tablist">
          <button type="button" class="seg-tab ${curState.rate_mode !== "markup" ? "active" : ""}" data-rt-rate="margin">按销售毛利率</button>
          <button type="button" class="seg-tab ${curState.rate_mode === "markup" ? "active" : ""}" data-rt-rate="markup">按成本加价率 (可填600%+)</button>
        </div>
      </div>

      <div class="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div class="panel p-6 xl:col-span-5 flex flex-col gap-4">
          <div class="flex items-center justify-between pb-2 border-b" style="border-color: var(--border-subtle);">
            <h3 class="text-base font-bold m-0">礼盒 / 零食成本测算</h3>
            <span class="badge ${curState.id ? "badge-brand" : "badge-neutral"}">${curState.id ? `编辑中 #${curState.id}` : "新测算草稿"}</span>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div class="field-group sm:col-span-8">
              <label class="field-label" for="rt-snack-name">商品名称</label>
              <input id="rt-snack-name" type="text" class="field-input font-semibold" value="${escapeHtml(curState.item_name || "")}" placeholder="例如：车厘子轻奢礼盒 / 宇治抹茶草莓脆" />
            </div>
            <div class="field-group sm:col-span-4">
              <label class="field-label" for="rt-snack-cat">分类</label>
              <select id="rt-snack-cat" class="field-select">${catOptions}</select>
            </div>
          </div>

          <div class="grid grid-cols-2 gap-3">
            <div class="field-group">
              <label class="field-label" for="rt-snack-cost">进货单价 (元/份)</label>
              <input id="rt-snack-cost" type="number" step="0.01" min="0" class="field-input num font-bold" value="${curState.unit_cost}" />
            </div>
            <div class="field-group">
              <label class="field-label" for="rt-snack-pkg">附加包装成本 (元/份)</label>
              <input id="rt-snack-pkg" type="number" step="0.1" min="0" class="field-input num font-bold" value="${curState.packaging_cost}" />
            </div>
          </div>

          <div class="grid grid-cols-2 gap-3 pt-3 border-t" style="border-color: var(--border-subtle);">
            <div class="field-group">
              <label class="field-label" for="rt-margin-num">销售毛利率 (0% - 99%)</label>
              <input id="rt-margin-num" type="number" step="0.5" min="0" max="99" class="field-input num font-bold text-right" value="${fmtNum(curState.target_margin_pct, 1)}" />
            </div>
            <div class="field-group">
              <label class="field-label" for="rt-markup-num">成本加价率 (不封顶 %)</label>
              <input id="rt-markup-num" type="number" step="1" min="0" class="field-input num font-bold text-right" value="${fmtNum(curState.target_markup_pct, 1)}" />
            </div>
          </div>

          <div class="field-group">
            <div class="flex items-center justify-between">
              <label class="field-label" for="rt-custom-price">自定义售价反推 (元)</label>
              <button type="button" id="rt-clear-custom" class="pl-mini-link ${curState.custom_price ? "" : "hidden"}">恢复按比例算</button>
            </div>
            <input id="rt-custom-price" type="number" step="0.1" min="0" class="field-input pl-amount-input num font-bold text-right" placeholder="填售价自动反推毛利率与加价率" value="${escapeHtml(curState.custom_price || "")}" />
          </div>

          <input id="rt-slider" type="range" min="10" max="99" step="0.5" class="margin-slider" value="${Math.min(99, Math.max(10, Number(curState.target_margin_pct || 45)))}" />

          <div class="field-group">
            <label class="field-label" for="rt-snack-note">备注 (选填)</label>
            <input id="rt-snack-note" type="text" class="field-input text-xs" value="${escapeHtml(curState.note || "")}" placeholder="礼盒配件、丝带或促销说明" />
          </div>

          <div class="flex flex-wrap gap-2 pt-2 ${canEdit ? "" : "hidden"}">
            ${
              curState.id
                ? `<button type="button" id="rt-save-update" class="btn bom-btn-overwrite">${icon("save", 14)}<span>保存修改</span></button>
                   <button type="button" id="rt-save-new" class="btn btn-outline">${icon("plus", 14)}<span>另存为新项</span></button>
                   <button type="button" id="rt-reset-blank" class="btn btn-outline">新建空白</button>`
                : `<button type="button" id="rt-save-new" class="btn btn-primary">${icon("save", 14)}<span>保存到礼盒/零食定价库</span></button>`
            }
          </div>
        </div>

        <div class="xl:col-span-7 flex flex-col gap-4">
          <div id="rt-output-slot" class="flex flex-col gap-4"></div>

          <div class="panel overflow-hidden">
            <div class="px-5 py-3.5 border-b flex items-center justify-between" style="border-color: var(--border-subtle);">
              <div>
                <h4 class="text-sm font-bold m-0">已保存礼盒 / 零食定价库</h4>
                <p class="text-xs m-0 mt-0.5" style="color: var(--ink-muted);">与 Tab 1 单品一同纳入 JSON 完整备份</p>
              </div>
              <span class="badge badge-neutral num">${savedItems.length} 项</span>
            </div>
            <div class="divide-y" style="border-color: var(--border-subtle);">
              ${
                savedItems.length
                  ? savedItems
                      .map(
                        (it) => `
                  <div class="p-4 flex flex-wrap items-center justify-between gap-3">
                    <div class="min-w-0 flex-1">
                      <div class="flex items-center gap-1.5 flex-wrap">
                        <span class="badge badge-neutral">${escapeHtml(it.category)}</span>
                        <span class="font-bold text-sm">${escapeHtml(it.name)}</span>
                      </div>
                      <div class="text-xs num mt-1" style="color: var(--ink-muted);">
                        进价 ${fmtMoney(it.unit_cost)} + 包装 ${fmtMoney(it.packaging_cost)} = 成本 <strong>${fmtMoney(it.effective_cost)}</strong> · 建议售价 <strong style="color: var(--emerald-ink);">${fmtMoney(it.suggested_price)}</strong> (毛利 ${fmtNum(it.target_margin_pct, 1)}%)
                      </div>
                    </div>
                    <div class="flex items-center gap-1.5 shrink-0">
                      <button type="button" class="btn btn-sm btn-outline" data-rt-load="${it.id}">${canEdit ? "编辑" : "查看"}</button>
                      ${canDelete ? `<button type="button" class="btn btn-sm btn-danger" data-rt-del="${it.id}" data-rname="${escapeHtml(it.name)}">删除</button>` : ""}
                    </div>
                  </div>`
                      )
                      .join("")
                  : `<div class="p-6 text-center text-xs" style="color: var(--ink-muted);">暂无已保存的礼盒或零食定价，可从左侧测算后点击保存。</div>`
              }
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  const mgInp = slot.querySelector("#rt-margin-num");
  const mkInp = slot.querySelector("#rt-markup-num");
  const cpInp = slot.querySelector("#rt-custom-price");
  const slider = slot.querySelector("#rt-slider");
  const clearCp = slot.querySelector("#rt-clear-custom");

  const syncSlider = () => {
    if (curState.rate_mode === "markup") {
      slider.min = "0";
      slider.max = "800";
      slider.step = "5";
      slider.value = Math.min(800, Math.max(0, Number(curState.target_markup_pct || 100)));
    } else {
      slider.min = "10";
      slider.max = "99";
      slider.step = "0.5";
      slider.value = Math.min(99, Math.max(10, Number(curState.target_margin_pct || 45)));
    }
  };
  syncSlider();

  const renderOutput = () => {
    const unitCost = Math.max(0, Number(slot.querySelector("#rt-snack-cost")?.value || 0));
    const pkgCost = Math.max(0, Number(slot.querySelector("#rt-snack-pkg")?.value || 0));
    curState.unit_cost = unitCost;
    curState.packaging_cost = pkgCost;

    const effCost = unitCost + pkgCost;
    const m = calcMetrics(effCost, curState.rate_mode, curState.target_margin_pct, curState.target_markup_pct, curState.custom_price);

    if (m.pricingMode !== "margin") mgInp.value = fmtNum(m.marginPct, 1);
    if (m.pricingMode !== "markup") mkInp.value = fmtNum(m.markupPct, 1);
    clearCp.classList.toggle("hidden", !curState.custom_price);

    const ladderSteps = curState.rate_mode === "markup" ? [50, 100, 200, 400, 600] : [30, 40, 50, 60, 75];
    const ladderHtml = ladderSteps
      .map((pct) => {
        const lp = curState.rate_mode === "markup" ? effCost * (1 + pct / 100.0) : effCost / (1 - pct / 100.0);
        const lprof = lp - effCost;
        const active = Math.abs(pct - (curState.rate_mode === "markup" ? m.markupPct : m.marginPct)) < 1;
        return `
          <button type="button" data-rt-jump="${pct}" class="p-3 rounded-xl text-left cursor-pointer" style="background: ${
            active ? "var(--brand-orange-soft)" : "var(--bg-subtle)"
          }; border: 1px solid ${active ? "var(--brand-orange-border)" : "transparent"};">
            <div class="text-xs font-bold num" style="color: ${active ? "var(--brand-orange-hover)" : "var(--ink-secondary)"};">${pct}% ${curState.rate_mode === "markup" ? "加价" : "毛利"}</div>
            <div class="text-base font-bold num mt-1">${fmtMoney(lp)}</div>
            <div class="text-xs num mt-0.5" style="color: var(--ink-muted);">赚 ${fmtMoney(lprof)}</div>
          </button>`;
      })
      .join("");

    const outEl = slot.querySelector("#rt-output-slot");
    const boxCls = m.isBelowCost ? "panel-redline p-6" : "panel-emerald p-6";
    const ink = m.isBelowCost ? "var(--crimson-ink)" : "var(--emerald-ink)";
    outEl.innerHTML = `
      <div class="${boxCls} flex flex-wrap items-center justify-between gap-4">
        <div>
          <span class="badge ${m.isBelowCost ? "badge-crimson" : "badge-emerald"} num">
            毛利率 ${fmtNum(m.marginPct, 1)}% / 加价率 ${fmtNum(m.markupPct, 1)}%
          </span>
          <h3 class="text-lg font-bold m-0 mt-2" style="color: ${ink};">${m.isBelowCost ? "亏损预警：售价低于成本" : "礼盒 / 零食建议零售价"}</h3>
          <p class="text-xs m-0 mt-1 num" style="color: ${ink};">综合保本成本 ${fmtMoney(effCost)} 元/份</p>
        </div>
        <div class="text-right">
          <div class="text-4xl font-black num" style="color: ${ink};">${fmtMoney(m.price)}</div>
          <div class="text-xs font-semibold num mt-1" style="color: ${ink};">单份净毛利 ${fmtMoney(m.profit)}</div>
        </div>
      </div>

      <div class="panel p-5 flex flex-col gap-3">
        <span class="text-sm font-bold">${curState.rate_mode === "markup" ? "常用加价率阶梯 (含 600% 高毛利档)" : "常用毛利率阶梯"}</span>
        <div class="grid grid-cols-2 sm:grid-cols-5 gap-2.5">${ladderHtml}</div>
      </div>
    `;

    outEl.querySelectorAll("[data-rt-jump]").forEach((btn) => {
      btn.addEventListener("click", () => {
        curState.custom_price = "";
        cpInp.value = "";
        const val = Number(btn.dataset.rtJump);
        if (curState.rate_mode === "markup") {
          curState.target_markup_pct = val;
          mkInp.value = fmtNum(val, 1);
        } else {
          curState.target_margin_pct = val;
          mgInp.value = fmtNum(val, 1);
        }
        syncSlider();
        renderOutput();
      });
    });
  };

  slot.querySelectorAll("[data-rt-rate]").forEach((b) =>
    b.addEventListener("click", () => {
      curState.rate_mode = b.dataset.rtRate;
      curState.custom_price = "";
      cpInp.value = "";
      slot.querySelectorAll("[data-rt-rate]").forEach((x) => x.classList.toggle("active", x === b));
      syncSlider();
      renderOutput();
    })
  );

  mgInp.addEventListener("input", () => {
    curState.rate_mode = "margin";
    curState.custom_price = "";
    cpInp.value = "";
    curState.target_margin_pct = Math.min(99, Math.max(0, Number(mgInp.value || 0)));
    syncSlider();
    renderOutput();
  });
  mkInp.addEventListener("input", () => {
    curState.rate_mode = "markup";
    curState.custom_price = "";
    cpInp.value = "";
    curState.target_markup_pct = Math.max(0, Number(mkInp.value || 0));
    syncSlider();
    renderOutput();
  });
  cpInp.addEventListener("input", () => {
    curState.custom_price = cpInp.value.trim();
    renderOutput();
  });
  clearCp.addEventListener("click", () => {
    curState.custom_price = "";
    cpInp.value = "";
    renderOutput();
  });
  slider.addEventListener("input", () => {
    curState.custom_price = "";
    cpInp.value = "";
    if (curState.rate_mode === "markup") {
      curState.target_markup_pct = Number(slider.value);
      mkInp.value = fmtNum(curState.target_markup_pct, 1);
    } else {
      curState.target_margin_pct = Number(slider.value);
      mgInp.value = fmtNum(curState.target_margin_pct, 1);
    }
    renderOutput();
  });

  ["#rt-snack-cost", "#rt-snack-pkg"].forEach((s) => slot.querySelector(s)?.addEventListener("input", renderOutput));
  slot.querySelector("#rt-snack-name")?.addEventListener("input", (e) => { curState.item_name = e.target.value; });
  slot.querySelector("#rt-snack-cat")?.addEventListener("change", (e) => { curState.category = e.target.value; });
  slot.querySelector("#rt-snack-note")?.addEventListener("input", (e) => { curState.note = e.target.value; });

  const saveRetail = async (asNew) => {
    const nm = String(curState.item_name || "").trim();
    if (!nm) {
      toast("请填写礼盒或零食商品名称", "warn");
      return;
    }
    const pm = curState.custom_price ? "custom_price" : curState.rate_mode === "markup" ? "markup" : "margin";
    const payload = {
      name: nm,
      category: curState.category || "精品礼盒",
      unit_cost: Number(curState.unit_cost || 0),
      packaging_cost: Number(curState.packaging_cost || 0),
      pricing_mode: pm,
      target_margin_pct: Math.min(99, Math.max(0, Number(curState.target_margin_pct || 50))),
      target_markup_pct: Math.max(0, Number(curState.target_markup_pct || 100)),
      custom_price: pm === "custom_price" ? Number(curState.custom_price) : null,
      note: String(curState.note || "").trim(),
    };
    try {
      let res;
      if (!asNew && curState.id) {
        res = await apiRequest(`/api/pricing/retail-items/${curState.id}`, { method: "PUT", body: payload });
        toast(`已更新【${res.item.name}】`, "ok");
      } else {
        res = await apiRequest("/api/pricing/retail-items", { method: "POST", body: payload });
        toast(`已保存【${res.item.name}】至礼盒/零食定价库`, "ok");
      }
      curState.id = res.item.id;
      await renderRetailPricingSubView(slot);
    } catch (err) {
      toast(err.message, "error");
    }
  };

  slot.querySelector("#rt-save-update")?.addEventListener("click", () => saveRetail(false));
  slot.querySelector("#rt-save-new")?.addEventListener("click", () => saveRetail(true));
  slot.querySelector("#rt-reset-blank")?.addEventListener("click", () => {
    curState.id = null;
    curState.item_name = "";
    curState.unit_cost = 0;
    curState.packaging_cost = 0;
    curState.custom_price = "";
    curState.note = "";
    renderRetailPricingSubView(slot);
  });

  slot.querySelectorAll("[data-rt-load]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = Number(btn.dataset.rtLoad);
      const found = savedItems.find((it) => it.id === id);
      if (!found) return;
      curState.id = found.id;
      curState.item_name = found.name;
      curState.category = found.category;
      curState.unit_cost = found.unit_cost;
      curState.packaging_cost = found.packaging_cost;
      curState.rate_mode = found.pricing_mode === "markup" ? "markup" : "margin";
      curState.target_margin_pct = found.target_margin_pct;
      curState.target_markup_pct = found.target_markup_pct;
      curState.custom_price = found.pricing_mode === "custom_price" && found.custom_price != null ? String(found.custom_price) : "";
      curState.note = found.note || "";
      renderRetailPricingSubView(slot);
    });
  });

  slot.querySelectorAll("[data-rt-del]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = Number(btn.dataset.rtDel);
      const nm = btn.dataset.rname;
      try {
        await apiRequest(`/api/pricing/retail-items/${id}`, { method: "DELETE" });
        if (curState.id === id) curState.id = null;
        toast(`已删除【${nm}】`, "ok");
        await renderRetailPricingSubView(slot);
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  renderOutput();
}
