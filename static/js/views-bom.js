import { apiRequest, escapeHtml, fmtMoney, fmtNum } from "/static/js/api.js?v=3.2.0";
import { icon } from "/static/js/icons.js?v=3.2.0";
import { canViewFinance, closeModal, hasPerm, navigateTo, openModal, refreshGlobalMeta, state, toast } from "/static/js/state.js?v=3.2.0";

/* =========================================================================
 * UNIFIED MODULE: 商品定价中心 (果切多拼 BOM + 整果 / 礼盒双口径定价)
 * - 双口径并行: 销售毛利率 (0% ~ 99%) & 成本加价率 (不封顶, 支持 600%+)
 * - 支持自定义零售价反向推算实际毛利率、成本加价率与单份净毛利
 * - 果切: 去掉单盒包材成本; 默认手动进价; 支持引用进货台账最近单价;
 *   去皮损耗支持按品名自动匹配与毛重/净重实测反算; 配方库支持添加日期/搜索/修改
 * ========================================================================= */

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

function computeLocalBom(draft, marketMap, purchaseMap, purchaseByFood) {
  let totalNetGrams = 0;
  let totalRawGrams = 0;
  let totalFruitCost = 0;

  const computedItems = draft.items.map((row) => {
    const grams = Math.max(0, Number(row.grams || 0));
    const lossPct = Math.min(94, Math.max(0, Number(row.process_loss_pct || 0)));
    const pSource = row.price_source || (row.use_market_price ? "market" : "manual");
    const refKey = (row.market_fruit_name || row.fruit_name || "").trim();

    let priceKg = Math.max(0, Number(row.price_per_kg || 0));
    let matchedRef = false;
    let refNote = "";

    if (pSource === "market") {
      const mInfo = marketMap.get(refKey);
      if (mInfo) {
        priceKg = mInfo.max_price;
        matchedRef = true;
        refNote = `凌家塘 ${mInfo.price_date}`;
      }
    } else if (pSource === "purchase") {
      const pInfo = purchaseMap.get(refKey) || purchaseByFood.get((row.fruit_name || "").trim());
      if (pInfo) {
        priceKg = pInfo.price_per_kg;
        matchedRef = true;
        refNote = `进货台账 ${pInfo.purchase_date}`;
      }
    }

    const pricePerGram = priceKg / 1000.0;
    const rawGrams = grams / (1 - lossPct / 100.0);
    const itemCost = rawGrams * pricePerGram;

    totalNetGrams += grams;
    totalRawGrams += rawGrams;
    totalFruitCost += itemCost;

    return {
      ...row,
      price_source: pSource,
      effective_price_kg: priceKg,
      price_per_gram: pricePerGram,
      raw_grams: rawGrams,
      item_cost: itemCost,
      matched_ref: matchedRef,
      ref_note: refNote,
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
  const costPer500g = totalNetGrams > 0 ? (totalCost / totalNetGrams) * 500.0 : 0;

  return {
    items: computedItems,
    totalNetGrams,
    totalRawGrams,
    totalCost,
    costPer500g,
    ...metrics,
  };
}

function loadRecipeIntoDraft(recipe) {
  const pm = recipe.pricing_mode || "margin";
  state.bomDraft = {
    id: recipe.id,
    name: recipe.name,
    box_spec: recipe.box_spec,
    packaging_cost: 0.0,
    pricing_mode: pm,
    target_margin_pct: Number(recipe.target_margin_pct ?? 50),
    target_markup_pct: Number(recipe.markup_pct ?? 100),
    custom_price: pm === "custom_price" && recipe.custom_price != null ? String(recipe.custom_price) : "",
    note: recipe.note || "",
    items: (recipe.costing?.items || []).map((it) => ({
      fruit_name: it.fruit_name,
      market_fruit_name: it.market_fruit_name || "",
      grams: it.grams,
      price_per_kg: it.price_per_kg,
      use_market_price: it.price_source === "market",
      price_source: it.price_source || (it.use_market_price ? "market" : "manual"),
      process_loss_pct: it.process_loss_pct,
    })),
  };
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
          const items = (c.items || [])
            .map(
              (it) => `
              <tr>
                <td class="font-semibold">${escapeHtml(it.fruit_name)}</td>
                <td class="text-right num font-bold">${fmtNum(it.grams, 0)} g</td>
              </tr>`
            )
            .join("");
          return `
            <article class="panel p-5 flex flex-col gap-3">
              <div class="flex items-start justify-between gap-2">
                <div>
                  <h3 class="text-base font-bold m-0">${escapeHtml(r.name)}</h3>
                  <div class="text-xs mt-0.5" style="color: var(--ink-muted);">${escapeHtml(r.box_spec || "标准果切盒")} · 总净重 <strong class="num">${fmtNum(c.total_net_grams, 0)} g</strong></div>
                </div>
                <div class="text-right shrink-0">
                  <div class="text-[11px]" style="color: var(--ink-muted);">建议零售价</div>
                  <div class="text-xl font-bold num" style="color: var(--emerald-ink);">${fmtMoney(c.suggested_price)}</div>
                </div>
              </div>
              <table class="data-table">
                <thead><tr><th>水果名称</th><th class="text-right">标准克重 (g)</th></tr></thead>
                <tbody>${items}</tbody>
              </table>
              ${r.note ? `<div class="text-xs" style="color: var(--ink-secondary);">制作备注：${escapeHtml(r.note)}</div>` : ""}
            </article>
          `;
        })
        .join("")
    : `<div class="panel p-8 text-center text-xs" style="color: var(--ink-muted);">暂无果切标准配方</div>`;

  root.innerHTML = `
    <section class="view-enter flex flex-col gap-5">
      <div class="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 class="text-2xl font-bold tracking-tight m-0">果切标准制作表</h2>
          <p class="text-xs mt-1 m-0" style="color: var(--ink-secondary);">
            标准制作视图（已隐藏进价、成本与毛利率）：展示每款果切各水果净重 (g) 与建议零售价。
          </p>
        </div>
        <span class="badge badge-neutral">财务字段已脱敏</span>
      </div>
      <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">${cards}</div>
    </section>
  `;
}

export async function renderPricingCenterView() {
  const root = document.getElementById("view-root");
  if (!root) return;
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
            支持销售毛利率 (0% - 99%) 与成本加价率 (不封顶，支持 600%+) 双口径互算，以及自定义售价反向推算。
          </p>
        </div>
        <div class="seg-bar" role="tablist">
          <button type="button" class="seg-tab ${state.pricingTab === "fruitcut" ? "active" : ""}" data-pricing-tab="fruitcut">1. 果切定价 (多拼 BOM)</button>
          <button type="button" class="seg-tab ${state.pricingTab === "retail" ? "active" : ""}" data-pricing-tab="retail">2. 整果 / 礼盒定价</button>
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

/* -------------------- 1. 果切定价 (多拼 BOM) -------------------- */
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

  const marketOptionHtml = (selectedName) => {
    let opts = `<option value="">-- 选择凌家塘果品 (元/KG) --</option>`;
    marketItems.forEach((m) => {
      opts += `<option value="${escapeHtml(m.name)}" ${m.name === selectedName ? "selected" : ""}>${escapeHtml(m.name)} | ¥${fmtNum(m.max_price, 2)}/KG</option>`;
    });
    return opts;
  };

  const purchaseOptionHtml = (selectedName) => {
    let opts = `<option value="">-- 选择进货台账最近单价 --</option>`;
    purchaseItems.forEach((p) => {
      opts += `<option value="${escapeHtml(p.key)}" ${p.key === selectedName ? "selected" : ""}>${escapeHtml(p.label)} | ¥${fmtNum(p.price_per_kg, 2)}/KG (${escapeHtml(p.purchase_date)})</option>`;
    });
    return opts;
  };

  slot.innerHTML = `
    <div class="flex flex-col gap-5">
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
          <span>新建空白配方</span>
        </button>
      </div>

      <div class="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <!-- Left 8 Cols: BOM Editor -->
        <div class="xl:col-span-8 flex flex-col gap-5">
          <div class="panel p-5 flex flex-col gap-4">
            <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b" style="border-color: var(--border-subtle);">
              <div class="flex items-center gap-2">
                <h3 class="text-base font-bold m-0">多果品果切配方表</h3>
                <span class="badge ${draft.id ? "badge-brand" : "badge-neutral"}">
                  ${draft.id ? `正在修改配方 #${draft.id}` : "未保存草稿"}
                </span>
              </div>
              <span class="text-xs num" style="color: var(--ink-muted);">不含单盒包材成本（包材统一归入月度杂费）</span>
            </div>

            <div class="grid grid-cols-1 md:grid-cols-12 gap-3.5">
              <div class="field-group md:col-span-7">
                <label class="field-label" for="bom-name">果切单品名称</label>
                <input id="bom-name" type="text" class="field-input font-semibold" value="${escapeHtml(draft.name)}" placeholder="例如：草莓蓝莓阳光三拼盒 (400g)" />
              </div>
              <div class="field-group md:col-span-5">
                <label class="field-label" for="bom-spec">盒型与规格说明</label>
                <input id="bom-spec" type="text" class="field-input" value="${escapeHtml(draft.box_spec)}" placeholder="450ml 高透锁鲜果切盒" />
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
              <table class="data-table">
                <thead>
                  <tr>
                    <th style="min-width: 180px;">水果原料 / 关联来源</th>
                    <th style="width: 122px;">定价模式</th>
                    <th class="text-right" style="width: 108px;">批发价(元/KG)</th>
                    <th class="text-right" style="width: 92px;">盒内净重(g)</th>
                    <th class="text-right" style="width: 102px;">去皮损耗(%)</th>
                    <th class="text-right">每克单价 / 成本</th>
                    <th class="text-right" style="width: 52px;">删</th>
                  </tr>
                </thead>
                <tbody id="bom-items-tbody"></tbody>
              </table>
            </div>

            <div class="text-xs flex flex-wrap items-center justify-between gap-2" style="color: var(--ink-muted);">
              <span>输入常见水果名自动匹配默认去皮损耗率（西瓜 35% / 蜜瓜 30% / 火龙果 25% / 橙类 22% / 草莓 10% / 晴王 8% / 蓝莓 5%），也可点上方称重工具实测记忆。</span>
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

            <div class="pt-4 border-t flex flex-wrap items-center justify-between gap-3" style="border-color: var(--border-subtle);">
              <div class="field-group flex-1" style="min-width: 220px;">
                <label class="field-label" for="bom-note">配方备注 (选填)</label>
                <input id="bom-note" type="text" class="field-input" value="${escapeHtml(draft.note || "")}" placeholder="例如：草莓切半摆面层，蓝莓点缀" />
              </div>
              <div class="flex items-end gap-2 pt-5 ${canEdit ? "" : "hidden"}">
                ${
                  draft.id
                    ? `<button type="button" id="bom-save-update" class="btn btn-primary">${icon("save", 15)}<span>保存修改</span></button>
                       <button type="button" id="bom-save-as-new" class="btn btn-outline">另存为新配方</button>`
                    : `<button type="button" id="bom-save-as-new" class="btn btn-primary">${icon("save", 15)}<span>保存到配方库</span></button>`
                }
              </div>
            </div>
          </div>
        </div>

        <!-- Right 4 Cols: Searchable Recipe Library with Created Date & Edit Button -->
        <div class="panel xl:col-span-4 overflow-hidden sticky top-6">
          <div class="px-5 py-4 border-b flex flex-col gap-3" style="border-color: var(--border-subtle);">
            <div class="flex items-center justify-between gap-2">
              <div>
                <h3 class="text-sm font-bold m-0">门店爆款果切配方库</h3>
                <p class="text-xs m-0 mt-0.5" style="color: var(--ink-muted);">按添加日期记录，支持搜索与修改</p>
              </div>
              <span class="badge badge-brand num" id="bom-recipe-count">${recipes.length} 款</span>
            </div>
            <div class="flex items-center gap-2">
              <input id="bom-recipe-search" type="text" autocomplete="off" class="field-input text-xs flex-1" value="${escapeHtml(state.bomRecipeSearch)}" placeholder="搜配方名或包含水果..." />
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

  const renderRecipeList = () => {
    const kw = (state.bomRecipeSearch || "").trim().toLowerCase();
    let filtered = recipes.filter((r) => {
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
      listBox.innerHTML = `<div class="p-8 text-center text-xs" style="color: var(--ink-muted);">未找到匹配的果切配方。</div>`;
      return;
    }

    listBox.innerHTML = filtered
      .map((r) => {
        const c = r.costing;
        const isCurrent = draft.id === r.id;
        const tagFruits = c.items.map((it) => `${escapeHtml(it.fruit_name)} ${fmtNum(it.grams, 0)}g`).join(" + ");
        const dateBadge = escapeHtml(r.created_at || (r.updated_at || "").slice(0, 10) || "-");
        return `
          <div class="p-4 border-b last:border-b-0 transition-colors" style="border-color: var(--border-subtle); ${
            isCurrent ? "background-color: var(--brand-orange-soft);" : ""
          }">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="badge badge-neutral num">${dateBadge}</span>
                  <span class="font-bold text-sm truncate">${escapeHtml(r.name)}</span>
                </div>
                <div class="text-xs mt-1 truncate" style="color: var(--ink-muted);">${tagFruits}</div>
              </div>
              <div class="inline-flex gap-1 shrink-0">
                <button type="button" class="btn btn-sm btn-outline" data-load-recipe="${r.id}">${canEdit ? "修改" : "查看"}</button>
                ${canDelete ? `<button type="button" class="btn btn-sm btn-danger" data-del-recipe="${r.id}" data-rname="${escapeHtml(r.name)}" title="删除配方">删除</button>` : ""}
              </div>
            </div>
            <div class="grid grid-cols-3 gap-2 mt-3 text-xs">
              <div class="p-2 rounded-lg" style="background: var(--bg-surface); border: 1px solid var(--border-subtle);">
                <div style="color: var(--ink-muted);">总净重</div>
                <div class="font-bold num mt-0.5">${fmtNum(c.total_net_grams, 0)}g</div>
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

    listBox.querySelectorAll("[data-del-recipe]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const rid = Number(btn.dataset.delRecipe);
        const rname = btn.dataset.rname;
        try {
          await apiRequest(`/api/fruit-cut/recipes/${rid}`, { method: "DELETE" });
          if (state.bomDraft.id === rid) state.bomDraft.id = null;
          toast(`已删除配方【${rname}】`, "ok");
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
        let nameCell = `<input type="text" class="field-input text-xs bom-fname-inp" data-idx="${idx}" value="${escapeHtml(item.fruit_name)}" placeholder="输入水果名(自动配损耗)" />`;
        if (pSrc === "market") {
          nameCell = `<select class="field-select text-xs bom-market-sel" data-idx="${idx}">${marketOptionHtml(item.market_fruit_name || item.fruit_name)}</select>`;
        } else if (pSrc === "purchase") {
          nameCell = `<select class="field-select text-xs bom-purchase-sel" data-idx="${idx}">${purchaseOptionHtml(item.market_fruit_name)}</select>`;
        }
        return `
          <tr data-row-idx="${idx}">
            <td>${nameCell}</td>
            <td>
              <select class="field-select text-xs bom-src-sel" data-idx="${idx}" aria-label="进价来源">
                <option value="manual" ${pSrc === "manual" ? "selected" : ""}>手动进价</option>
                <option value="purchase" ${pSrc === "purchase" ? "selected" : ""}>进货台账价</option>
                <option value="market" ${pSrc === "market" ? "selected" : ""}>凌家塘行情</option>
              </select>
            </td>
            <td class="text-right">
              <input type="number" step="0.1" min="0" class="field-input text-xs text-right num font-semibold bom-price-inp" data-idx="${idx}" value="${fmtNum(ci.effective_price_kg, 2)}" ${
                ci.matched_ref ? "readonly style='background: var(--bg-subtle);'" : ""
              } aria-label="批发价元每公斤" />
            </td>
            <td class="text-right">
              <input type="number" step="5" min="1" class="field-input text-xs text-right num font-bold bom-grams-inp" data-idx="${idx}" value="${item.grams}" aria-label="净重克" />
            </td>
            <td class="text-right">
              <input type="number" step="0.5" min="0" max="94" class="field-input text-xs text-right num bom-loss-inp" data-idx="${idx}" value="${item.process_loss_pct}" aria-label="去皮损耗百分比" />
            </td>
            <td class="text-right">
              <div class="font-bold num text-sm" data-cost-cell="${idx}">${fmtMoney(ci.item_cost)}</div>
              <div class="text-xs num" style="color: var(--ink-muted);" data-meta-cell="${idx}">¥${ci.price_per_gram.toFixed(4)}/g · 毛果 ${fmtNum(ci.raw_grams, 0)}g</div>
            </td>
            <td class="text-right">
              <button type="button" class="btn btn-sm btn-outline bom-del-row" data-idx="${idx}" aria-label="删除原料">
                ${icon("close", 13)}
              </button>
            </td>
          </tr>`;
      })
      .join("");

    tbody.querySelectorAll(".bom-src-sel").forEach((sel) => {
      sel.addEventListener("change", () => {
        const i = Number(sel.dataset.idx);
        const nextSrc = sel.value;
        draft.items[i].price_source = nextSrc;
        draft.items[i].use_market_price = nextSrc === "market";
        if (nextSrc === "purchase" && purchaseItems.length > 0 && !purchaseMap.has(draft.items[i].market_fruit_name)) {
          const hit = purchaseByFood.get((draft.items[i].fruit_name || "").trim()) || purchaseItems[0];
          draft.items[i].market_fruit_name = hit.key;
          draft.items[i].fruit_name = hit.food_name;
          draft.items[i].price_per_kg = hit.price_per_kg;
          const autoLoss = matchLossPreset(hit.food_name);
          if (autoLoss !== null) draft.items[i].process_loss_pct = autoLoss;
        }
        renderIngredientRows();
      });
    });

    tbody.querySelectorAll(".bom-market-sel").forEach((sel) => {
      sel.addEventListener("change", () => {
        const i = Number(sel.dataset.idx);
        const chosen = sel.value;
        draft.items[i].market_fruit_name = chosen;
        if (chosen) {
          draft.items[i].fruit_name = chosen;
          const m = marketMap.get(chosen);
          if (m) draft.items[i].price_per_kg = m.max_price;
          const autoLoss = matchLossPreset(chosen);
          if (autoLoss !== null) draft.items[i].process_loss_pct = autoLoss;
        }
        renderIngredientRows();
      });
    });

    tbody.querySelectorAll(".bom-purchase-sel").forEach((sel) => {
      sel.addEventListener("change", () => {
        const i = Number(sel.dataset.idx);
        const p = purchaseMap.get(sel.value);
        if (p) {
          draft.items[i].market_fruit_name = p.key;
          draft.items[i].fruit_name = p.food_name;
          draft.items[i].price_per_kg = p.price_per_kg;
          const autoLoss = matchLossPreset(p.food_name);
          if (autoLoss !== null) draft.items[i].process_loss_pct = autoLoss;
        }
        renderIngredientRows();
      });
    });

    tbody.querySelectorAll(".bom-fname-inp").forEach((inp) => {
      inp.addEventListener("input", () => {
        const i = Number(inp.dataset.idx);
        draft.items[i].fruit_name = inp.value;
      });
      inp.addEventListener("change", () => {
        const i = Number(inp.dataset.idx);
        const autoLoss = matchLossPreset(inp.value);
        if (autoLoss !== null) {
          draft.items[i].process_loss_pct = autoLoss;
          const lossInp = tbody.querySelector(`.bom-loss-inp[data-idx="${i}"]`);
          if (lossInp) lossInp.value = autoLoss;
          refreshRowNumbersOnly();
          toast(`已按品名自动匹配去皮损耗率：${autoLoss}%`, "ok", 2200);
        }
      });
    });

    tbody.querySelectorAll(".bom-price-inp").forEach((inp) => {
      inp.addEventListener("input", () => {
        const i = Number(inp.dataset.idx);
        draft.items[i].price_per_kg = Math.max(0, Number(inp.value || 0));
        refreshRowNumbersOnly();
      });
    });

    tbody.querySelectorAll(".bom-grams-inp").forEach((inp) => {
      inp.addEventListener("input", () => {
        const i = Number(inp.dataset.idx);
        draft.items[i].grams = Math.max(0, Number(inp.value || 0));
        refreshRowNumbersOnly();
      });
    });

    tbody.querySelectorAll(".bom-loss-inp").forEach((inp) => {
      inp.addEventListener("input", () => {
        const i = Number(inp.dataset.idx);
        draft.items[i].process_loss_pct = Math.min(94, Math.max(0, Number(inp.value || 0)));
        refreshRowNumbersOnly();
      });
    });

    tbody.querySelectorAll(".bom-del-row").forEach((btn) => {
      btn.addEventListener("click", () => {
        const i = Number(btn.dataset.idx);
        draft.items.splice(i, 1);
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
      if (metaCell) metaCell.textContent = `¥${ci.price_per_gram.toFixed(4)}/g · 毛果 ${fmtNum(ci.raw_grams, 0)}g`;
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

    box.innerHTML = `
      <div class="p-4 rounded-xl" style="background: var(--bg-subtle);">
        <div class="text-xs font-semibold" style="color: var(--ink-secondary);">盒内果肉总净重</div>
        <div class="text-2xl font-bold num mt-1">${fmtNum(c.totalNetGrams, 0)} <span class="text-xs font-normal">g</span></div>
        <div class="text-xs num mt-1" style="color: var(--ink-muted);">需耗毛果 ${fmtNum(c.totalRawGrams, 0)}g</div>
      </div>
      <div class="p-4 rounded-xl" style="background: var(--amber-soft); border: 1px solid var(--amber-border);">
        <div class="text-xs font-semibold" style="color: var(--amber-ink);">水果原料总成本</div>
        <div class="text-2xl font-bold num mt-1" style="color: var(--amber-ink);">${fmtMoney(c.totalCost)}</div>
        <div class="text-xs num mt-1" style="color: var(--amber-ink);">折合每斤 ${fmtMoney(c.costPer500g)}</div>
      </div>
      <div class="p-4 rounded-xl" style="background: var(--brand-orange-soft); border: 1px solid var(--brand-orange-border);">
        <div class="text-xs font-bold" style="color: var(--brand-orange-hover);">双口径利润率 (${modeLabel})</div>
        <div class="text-lg font-bold num mt-1" style="color: var(--brand-orange-hover);">毛利 ${fmtNum(c.marginPct, 1)}%</div>
        <div class="text-xs font-semibold num mt-1" style="color: var(--brand-orange-hover);">加价率 ${fmtNum(c.markupPct, 1)}%</div>
      </div>
      <div class="${priceBoxClass}">
        <div class="text-xs font-bold" style="color: ${priceInk};">${c.isBelowCost ? "低于成本预警" : "零售价 / 单盒净毛利"}</div>
        <div class="text-2xl font-bold num mt-1" style="color: ${priceInk};">${fmtMoney(c.price)}</div>
        <div class="text-xs font-semibold num mt-1" style="color: ${priceInk};">单盒净毛利 ${fmtMoney(c.profit)}</div>
      </div>
    `;
  };

  renderRecipeList();
  renderIngredientRows();

  // Bind controls
  const nameInp = slot.querySelector("#bom-name");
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

  nameInp?.addEventListener("input", () => { draft.name = nameInp.value; });
  specInp?.addEventListener("input", () => { draft.box_spec = specInp.value; });
  noteInp?.addEventListener("input", () => { draft.note = noteInp.value; });

  slot.querySelectorAll("[data-bom-rate-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      draft.pricing_mode = btn.dataset.bomRateMode;
      draft.custom_price = "";
      cpInp.value = "";
      slot.querySelectorAll("[data-bom-rate-mode]").forEach((b) => b.classList.toggle("active", b === btn));
      syncSliderMode();
      syncDerivedInputs();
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
    if (raw === "") {
      draft.pricing_mode = "margin";
    } else {
      draft.pricing_mode = "custom_price";
    }
    syncDerivedInputs();
  });

  clearCpBtn?.addEventListener("click", () => {
    draft.custom_price = "";
    cpInp.value = "";
    draft.pricing_mode = "margin";
    syncSliderMode();
    syncDerivedInputs();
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
    draft.items.push({
      fruit_name: "",
      market_fruit_name: "",
      grams: 100,
      price_per_kg: 0,
      use_market_price: false,
      price_source: "manual",
      process_loss_pct: 15,
    });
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
        lossMap.set(fName, pct);
        draft.items.forEach((it) => {
          if ((it.fruit_name || "").trim() === fName) {
            it.process_loss_pct = pct;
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
    state.bomDraft = {
      id: null,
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
          use_market_price: false,
          price_source: "manual",
          process_loss_pct: 15,
        },
      ],
    };
    renderFruitCutSubView(slot);
  });

  const saveRecipe = async (asNew) => {
    const cleanItems = draft.items
      .filter((it) => (it.fruit_name || "").trim() && Number(it.grams) > 0)
      .map((it) => {
        const pSrc = it.price_source || (it.use_market_price ? "market" : "manual");
        return {
          fruit_name: it.fruit_name.trim(),
          market_fruit_name: pSrc !== "manual" ? (it.market_fruit_name || it.fruit_name).trim() : "",
          grams: Number(it.grams),
          price_per_kg: Number(it.price_per_kg || 0),
          use_market_price: pSrc === "market",
          price_source: pSrc,
          process_loss_pct: Number(it.process_loss_pct || 0),
        };
      });

    if (!draft.name.trim()) {
      toast("请先填写果切配方名称", "warn");
      nameInp?.focus();
      return;
    }
    if (!cleanItems.length) {
      toast("请至少保留一种净重大于 0g 的水果原料", "warn");
      return;
    }

    const cpVal = draft.pricing_mode === "custom_price" && draft.custom_price !== "" ? Number(draft.custom_price) : null;
    const payload = {
      name: draft.name.trim(),
      box_spec: draft.box_spec.trim() || "标准果切盒",
      packaging_cost: 0.0,
      pricing_mode: draft.pricing_mode,
      target_margin_pct: Math.min(99, Math.max(0, Number(draft.target_margin_pct || 50))),
      target_markup_pct: Math.max(0, Number(draft.target_markup_pct || 100)),
      custom_price: cpVal,
      note: draft.note.trim(),
      items: cleanItems,
    };

    try {
      let saved;
      if (!asNew && draft.id) {
        saved = await apiRequest(`/api/fruit-cut/recipes/${draft.id}`, { method: "PUT", body: payload });
        toast(`已保存配方【${saved.name}】修改`, "ok");
      } else {
        saved = await apiRequest("/api/fruit-cut/recipes", { method: "POST", body: payload });
        toast(`已添加新配方【${saved.name}】`, "ok");
      }
      loadRecipeIntoDraft(saved);
      await refreshGlobalMeta();
      await renderFruitCutSubView(slot);
    } catch (err) {
      toast(err.message, "error");
    }
  };

  slot.querySelector("#bom-save-update")?.addEventListener("click", () => saveRecipe(false));
  slot.querySelector("#bom-save-as-new")?.addEventListener("click", () => saveRecipe(true));
}

/* -------------------- 2. 整果 / 礼盒定价 (双口径 + 售价反推) -------------------- */
async function renderRetailPricingSubView(slot) {
  const isBulk = state.pricingMode === "bulk_fruit";
  const [market, purchaseRes] = isBulk
    ? await Promise.all([
        apiRequest("/api/market/prices").catch(() => ({ items: [] })),
        apiRequest("/api/fruit-cut/purchase-prices").catch(() => ({ items: [] })),
      ])
    : [{ items: [] }, { items: [] }];

  const curState = isBulk ? state.pricingBulk : state.pricingSnack;

  const marketOptions =
    `<option value="">-- 引用凌家塘最高价 (元/斤) --</option>` +
    market.items
      .map(
        (i) =>
          `<option value="${i.max_price_jin}" data-fname="${escapeHtml(i.name)}">${escapeHtml(i.name)} | ¥${fmtNum(i.max_price_jin, 2)}/斤 (${escapeHtml(i.price_date)})</option>`
      )
      .join("");

  const purchaseOptions =
    `<option value="">-- 引用食品进货台账最近单价 --</option>` +
    purchaseRes.items
      .map(
        (p) =>
          `<option value="${(p.price_per_kg / 2).toFixed(2)}" data-fname="${escapeHtml(p.label)}">${escapeHtml(p.label)} | 折合 ¥${(p.price_per_kg / 2).toFixed(2)}/斤 (${escapeHtml(p.purchase_date)})</option>`
      )
      .join("");

  slot.innerHTML = `
    <div class="flex flex-col gap-5">
      <div class="panel p-4 flex flex-wrap items-center justify-between gap-3">
        <div class="seg-bar" role="tablist">
          <button type="button" class="seg-tab ${isBulk ? "active" : ""}" data-pr-mode="bulk_fruit">散装鲜果定价</button>
          <button type="button" class="seg-tab ${!isBulk ? "active" : ""}" data-pr-mode="snack_gift">整果礼盒 / 零食定价</button>
        </div>
        <div class="seg-bar" role="tablist">
          <button type="button" class="seg-tab ${curState.rate_mode !== "markup" ? "active" : ""}" data-rt-rate="margin">按销售毛利率</button>
          <button type="button" class="seg-tab ${curState.rate_mode === "markup" ? "active" : ""}" data-rt-rate="markup">按成本加价率 (可填600%+)</button>
        </div>
      </div>

      <div class="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div class="panel p-6 xl:col-span-5 flex flex-col gap-4">
          ${
            isBulk
              ? `
            <h3 class="text-base font-bold m-0 pb-2 border-b" style="border-color: var(--border-subtle);">散装鲜果进价与损耗</h3>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div class="field-group">
                <label class="field-label" for="rt-market-pick">引用凌家塘行情</label>
                <select id="rt-market-pick" class="field-select text-xs">${marketOptions}</select>
              </div>
              <div class="field-group">
                <label class="field-label" for="rt-purchase-pick">引用进货台账价</label>
                <select id="rt-purchase-pick" class="field-select text-xs">${purchaseOptions}</select>
              </div>
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div class="field-group">
                <label class="field-label" for="rt-bulk-cost">批发进价 (元/斤)</label>
                <input id="rt-bulk-cost" type="number" step="0.01" min="0" class="field-input num font-bold" value="${curState.unit_cost}" />
              </div>
              <div class="field-group">
                <label class="field-label" for="rt-bulk-loss">预估损耗率 (%)</label>
                <input id="rt-bulk-loss" type="number" step="0.5" min="0" max="94" class="field-input num font-bold" value="${curState.loss_rate_pct}" />
              </div>
            </div>
            `
              : `
            <h3 class="text-base font-bold m-0 pb-2 border-b" style="border-color: var(--border-subtle);">整果礼盒 / 零食单品定价</h3>
            <div class="field-group">
              <label class="field-label" for="rt-snack-name">商品名称 (选填)</label>
              <input id="rt-snack-name" type="text" class="field-input" value="${escapeHtml(curState.item_name || "")}" />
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
            `
          }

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
        </div>

        <div class="xl:col-span-7 flex flex-col gap-4" id="rt-output-slot"></div>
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
    const unitCost = isBulk
      ? Math.max(0, Number(slot.querySelector("#rt-bulk-cost")?.value || 0))
      : Math.max(0, Number(slot.querySelector("#rt-snack-cost")?.value || 0));
    const lossPct = isBulk ? Math.min(94, Math.max(0, Number(slot.querySelector("#rt-bulk-loss")?.value || 0))) : 0;
    const pkgCost = isBulk ? 0 : Math.max(0, Number(slot.querySelector("#rt-snack-pkg")?.value || 0));
    curState.unit_cost = unitCost;
    if (isBulk) curState.loss_rate_pct = lossPct;
    else curState.packaging_cost = pkgCost;

    const effCost = isBulk ? unitCost / (1 - lossPct / 100.0) : unitCost + pkgCost;
    const m = calcMetrics(effCost, curState.rate_mode, curState.target_margin_pct, curState.target_markup_pct, curState.custom_price);
    const unitLabel = isBulk ? "元/斤" : "元/份";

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
          <h3 class="text-lg font-bold m-0 mt-2" style="color: ${ink};">${m.isBelowCost ? "亏损预警：售价低于成本" : isBulk ? "散装鲜果建议零售价" : "礼盒 / 零食建议零售价"}</h3>
          <p class="text-xs m-0 mt-1 num" style="color: ${ink};">综合保本成本 ${fmtMoney(effCost)} ${unitLabel}</p>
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

  slot.querySelectorAll("[data-pr-mode]").forEach((b) =>
    b.addEventListener("click", () => {
      state.pricingMode = b.dataset.prMode;
      renderRetailPricingSubView(slot);
    })
  );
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

  if (isBulk) {
    slot.querySelector("#rt-market-pick")?.addEventListener("change", (e) => {
      if (e.target.value) {
        slot.querySelector("#rt-bulk-cost").value = e.target.value;
        renderOutput();
      }
    });
    slot.querySelector("#rt-purchase-pick")?.addEventListener("change", (e) => {
      if (e.target.value) {
        slot.querySelector("#rt-bulk-cost").value = e.target.value;
        renderOutput();
      }
    });
    ["#rt-bulk-cost", "#rt-bulk-loss"].forEach((s) => slot.querySelector(s)?.addEventListener("input", renderOutput));
  } else {
    ["#rt-snack-cost", "#rt-snack-pkg"].forEach((s) => slot.querySelector(s)?.addEventListener("input", renderOutput));
    slot.querySelector("#rt-snack-name")?.addEventListener("input", (e) => { curState.item_name = e.target.value; });
  }

  renderOutput();
}
