import { apiRequest, escapeHtml, fmtMoney, fmtNum } from "/static/js/api.js";
import { icon } from "/static/js/icons.js";
import { navigateTo, refreshGlobalMeta, state, toast } from "/static/js/state.js";

/* =========================================================================
 * NEW INDEPENDENT MODULE: 果切成本核算 (Multi-Fruit BOM Costing in Grams)
 * ========================================================================= */

function computeLocalBom(draft, marketMap) {
  let totalNetGrams = 0;
  let totalRawGrams = 0;
  let totalFruitCost = 0;

  const computedItems = draft.items.map((row) => {
    const grams = Math.max(0, Number(row.grams || 0));
    const lossPct = Math.min(90, Math.max(0, Number(row.process_loss_pct || 0)));
    const useMarket = Boolean(row.use_market_price);
    const marketKey = (row.market_fruit_name || row.fruit_name || "").trim();
    const mInfo = useMarket ? marketMap.get(marketKey) : null;
    const priceKg = mInfo ? mInfo.max_price : Math.max(0, Number(row.price_per_kg || 0));
    const pricePerGram = priceKg / 1000.0;
    const rawGrams = grams / (1 - lossPct / 100.0);
    const itemCost = rawGrams * pricePerGram;

    totalNetGrams += grams;
    totalRawGrams += rawGrams;
    totalFruitCost += itemCost;

    return {
      ...row,
      effective_price_kg: priceKg,
      price_per_gram: pricePerGram,
      raw_grams: rawGrams,
      item_cost: itemCost,
      market_date: mInfo ? mInfo.price_date : null,
      matched_market: Boolean(mInfo),
    };
  });

  const pkg = Math.max(0, Number(draft.packaging_cost || 0));
  const totalCost = totalFruitCost + pkg;
  const marginPct = Math.min(85, Math.max(10, Number(draft.target_margin_pct || 50)));
  const suggestedPrice = totalCost > 0 ? totalCost / (1 - marginPct / 100.0) : 0;
  const grossProfit = suggestedPrice - totalCost;
  const costPer500g = totalNetGrams > 0 ? (totalCost / totalNetGrams) * 500.0 : 0;

  return {
    items: computedItems,
    totalNetGrams,
    totalRawGrams,
    totalFruitCost,
    packagingCost: pkg,
    totalCost,
    marginPct,
    suggestedPrice,
    grossProfit,
    costPer500g,
  };
}

export async function renderFruitCutBomView() {
  const root = document.getElementById("view-root");
  if (!root) return;

  const [recipeRes, marketRes] = await Promise.all([
    apiRequest("/api/fruit-cut/recipes"),
    apiRequest("/api/market/prices"),
  ]);

  const recipes = recipeRes.recipes || [];
  const marketItems = marketRes.items || [];
  const marketMap = new Map(marketItems.map((m) => [m.name, m]));

  // First visit loads the first saved recipe into the interactive editor
  if (!state.bomInitialized && recipes.length > 0) {
    loadRecipeIntoDraft(recipes[0]);
    state.bomInitialized = true;
  }

  const draft = state.bomDraft;
  const marketOptionHtml = (selectedName) => {
    let opts = `<option value="">-- 选择凌家塘果品 (按最高价 ÷ 1000 折算每克) --</option>`;
    marketItems.forEach((m) => {
      opts += `<option value="${escapeHtml(m.name)}" ${m.name === selectedName ? "selected" : ""}>${escapeHtml(m.name)} | ¥${fmtNum(m.max_price, 2)}/KG (¥${(m.max_price / 1000).toFixed(4)}/g)</option>`;
    });
    return opts;
  };

  const renderSavedRecipesList = () => {
    if (!recipes.length) {
      return `<div class="p-8 text-center text-xs" style="color: var(--ink-muted);">配方库尚无已保存方案，在左侧配置完成后点击【保存为新配方】即可沉淀常用爆款果切。</div>`;
    }
    return recipes
      .map((r) => {
        const c = r.costing;
        const isCurrent = draft.id === r.id;
        const tagFruits = c.items.map((it) => `${escapeHtml(it.fruit_name)} ${fmtNum(it.grams, 0)}g`).join(" + ");
        return `
          <div class="p-4 border-b last:border-b-0 transition-colors cursor-pointer" data-load-recipe="${r.id}" style="border-color: var(--border-subtle); ${
          isCurrent ? "background-color: var(--brand-orange-soft);" : ""
        }">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="font-bold text-sm truncate">${escapeHtml(r.name)}</div>
                <div class="text-xs mt-0.5 truncate" style="color: var(--ink-muted);">${tagFruits}</div>
              </div>
              <button type="button" class="btn btn-sm btn-outline" data-del-recipe="${r.id}" data-rname="${escapeHtml(r.name)}" title="删除配方">
                ${icon("trash", 13)}
              </button>
            </div>
            <div class="grid grid-cols-3 gap-2 mt-3 text-xs">
              <div class="p-2 rounded-lg" style="background: var(--bg-surface); border: 1px solid var(--border-subtle);">
                <div style="color: var(--ink-muted);">总净重</div>
                <div class="font-bold num mt-0.5">${fmtNum(c.total_net_grams, 0)}g</div>
              </div>
              <div class="p-2 rounded-lg" style="background: var(--bg-surface); border: 1px solid var(--border-subtle);">
                <div style="color: var(--ink-muted);">综合成本</div>
                <div class="font-bold num mt-0.5">${fmtMoney(c.total_cost)}</div>
              </div>
              <div class="p-2 rounded-lg" style="background: var(--emerald-soft); border: 1px solid var(--emerald-border);">
                <div style="color: var(--emerald-ink);">建议售价 (${fmtNum(r.target_margin_pct, 0)}%)</div>
                <div class="font-bold num mt-0.5" style="color: var(--emerald-ink);">${fmtMoney(c.suggested_price)}</div>
              </div>
            </div>
          </div>`;
      })
      .join("");
  };

  root.innerHTML = `
    <section class="view-enter flex flex-col gap-5">
      <!-- Page Header -->
      <div class="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 class="text-2xl font-bold tracking-tight m-0">果切成本核算 (多果品 BOM)</h2>
          <p class="text-xs mt-1 m-0" style="color: var(--ink-secondary);">
            按克重 (g) 自由拼配多种水果，自动关联凌家塘当日最高价 (<span class="num">元/KG ÷ 1000</span>) 与单品去皮损耗，精准锁定果切毛利
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <button type="button" id="bom-go-market" class="btn btn-outline">
            ${icon("refresh", 14)}
            <span>查看/刷新凌家塘行情</span>
          </button>
          <button type="button" id="bom-new-blank" class="btn btn-outline">
            ${icon("plus", 14)}
            <span>新建空白配方</span>
          </button>
        </div>
      </div>

      <!-- Asymmetric 8/4 Grid: Interactive BOM Workbench + Persistent Recipe Library -->
      <div class="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <!-- Left 8 Cols: BOM Editor & Live Costing -->
        <div class="xl:col-span-8 flex flex-col gap-5">
          <!-- Recipe Info & Packaging -->
          <div class="panel p-5 flex flex-col gap-4">
            <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b" style="border-color: var(--border-subtle);">
              <div class="flex items-center gap-2">
                <h3 class="text-base font-bold m-0">多果品果切配方表</h3>
                <span class="badge ${draft.id ? "badge-brand" : "badge-neutral"}">
                  ${draft.id ? `编辑配方 #${draft.id}` : "未保存草稿"}
                </span>
              </div>
              <span class="text-xs num" style="color: var(--ink-muted);">行情基准日 ${escapeHtml(marketRes.active_date || "-")}</span>
            </div>

            <div class="grid grid-cols-1 md:grid-cols-12 gap-3.5">
              <div class="field-group md:col-span-5">
                <label class="field-label" for="bom-name">果切单品名称</label>
                <input id="bom-name" type="text" class="field-input font-semibold" value="${escapeHtml(draft.name)}" placeholder="例如：草莓蓝莓阳光三拼盒 (400g)" />
              </div>
              <div class="field-group md:col-span-4">
                <label class="field-label" for="bom-spec">盒型与规格说明</label>
                <input id="bom-spec" type="text" class="field-input" value="${escapeHtml(draft.box_spec)}" placeholder="450ml 高透果切盒 + 冰袋" />
              </div>
              <div class="field-group md:col-span-3">
                <label class="field-label" for="bom-pkg">单盒包材成本 (元)</label>
                <input id="bom-pkg" type="number" step="0.05" min="0" class="field-input num font-bold" value="${draft.packaging_cost}" />
              </div>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex flex-wrap gap-1.5">
                <button type="button" class="btn btn-sm btn-outline" data-bom-pkg="1.65">标准果切盒+叉 ¥1.65</button>
                <button type="button" class="btn btn-sm btn-outline" data-bom-pkg="1.95">锁鲜盒+冰袋+贴纸 ¥1.95</button>
                <button type="button" class="btn btn-sm btn-outline" data-bom-pkg="2.40">750ml 彩虹果桶 ¥2.40</button>
              </div>
              <button type="button" id="bom-add-row" class="btn btn-sm btn-primary">
                ${icon("plus", 14)}
                <span>添加水果原料</span>
              </button>
            </div>

            <!-- Ingredient Rows Table -->
            <div class="data-table-wrap border rounded-xl" style="border-color: var(--border-subtle);">
              <table class="data-table">
                <thead>
                  <tr>
                    <th style="min-width: 190px;">水果原料 / 凌家塘行情关联</th>
                    <th style="width: 105px;">定价模式</th>
                    <th class="text-right" style="width: 112px;">批发价(元/KG)</th>
                    <th class="text-right" style="width: 96px;">盒内净重(g)</th>
                    <th class="text-right" style="width: 102px;">去皮损耗(%)</th>
                    <th class="text-right">每克单价 / 原料成本</th>
                    <th class="text-right" style="width: 60px;">移除</th>
                  </tr>
                </thead>
                <tbody id="bom-items-tbody"></tbody>
              </table>
            </div>

            <div class="text-xs flex flex-wrap items-center justify-between gap-2" style="color: var(--ink-muted);">
              <span>常见去皮/挑拣损耗参考：西瓜 35% · 蜜瓜 30% · 火龙果 25% · 橙类 22% · 草莓 10% · 晴王 8% · 蓝莓 5%</span>
            </div>
          </div>

          <!-- Dynamic Gross Margin Slider & Live BOM Result Panel -->
          <div class="panel p-6 flex flex-col gap-5">
            <div class="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 class="text-base font-bold m-0">动态毛利率定价测算</h3>
                <p class="text-xs m-0 mt-0.5" style="color: var(--ink-muted);">
                  自由拖动滑块 (10% - 85%)，实时重算多拼果切建议售价与单盒毛利额
                </p>
              </div>
              <div class="flex items-center gap-2">
                <label class="text-xs font-semibold" for="bom-margin-num" style="color: var(--ink-secondary);">目标毛利率</label>
                <input id="bom-margin-num" type="number" step="0.5" min="10" max="85" class="field-input num font-bold text-right" style="width: 86px;" value="${draft.target_margin_pct}" />
                <span class="text-sm font-bold num">%</span>
              </div>
            </div>

            <div class="flex flex-col gap-2">
              <input id="bom-margin-slider" type="range" min="10" max="85" step="0.5" class="margin-slider" value="${draft.target_margin_pct}" />
              <div class="flex justify-between text-xs num" style="color: var(--ink-muted);">
                <span>10%</span>
                <span>30%</span>
                <span>50% (果切基准)</span>
                <span>65%</span>
                <span>85%</span>
              </div>
            </div>

            <!-- 4 Live Computed KPI Cards -->
            <div id="bom-summary-cards" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5"></div>

            <!-- Save Recipe Bar -->
            <div class="pt-4 border-t flex flex-wrap items-center justify-between gap-3" style="border-color: var(--border-subtle);">
              <div class="field-group flex-1" style="min-width: 220px;">
                <label class="field-label" for="bom-note">配方备注 (选填)</label>
                <input id="bom-note" type="text" class="field-input" value="${escapeHtml(draft.note || "")}" placeholder="例如：草莓切半摆面层，蓝莓点缀" />
              </div>
              <div class="flex items-end gap-2 pt-5">
                ${
                  draft.id
                    ? `<button type="button" id="bom-save-update" class="btn btn-primary">${icon("save", 15)}<span>更新当前配方</span></button>
                       <button type="button" id="bom-save-as-new" class="btn btn-outline">另存为新配方</button>`
                    : `<button type="button" id="bom-save-as-new" class="btn btn-primary">${icon("save", 15)}<span>保存到配方库</span></button>`
                }
              </div>
            </div>
          </div>
        </div>

        <!-- Right 4 Cols: Persistent Recipe Library -->
        <div class="panel xl:col-span-4 overflow-hidden sticky top-6">
          <div class="px-5 py-4 border-b flex items-center justify-between gap-2" style="border-color: var(--border-subtle);">
            <div>
              <h3 class="text-sm font-bold m-0">门店爆款果切配方库</h3>
              <p class="text-xs m-0 mt-0.5" style="color: var(--ink-muted);">凌家塘行情更新时自动联动最新成本</p>
            </div>
            <span class="badge badge-brand num">${recipes.length} 款</span>
          </div>
          <div style="max-height: 680px; overflow-y: auto;">
            ${renderSavedRecipesList()}
          </div>
        </div>
      </div>
    </section>
  `;

  function renderIngredientRows() {
    const tbody = document.getElementById("bom-items-tbody");
    if (!tbody) return;
    if (!draft.items.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="text-center py-6 text-xs" style="color: var(--ink-muted);">暂无水果原料，请点击上方【+ 添加水果原料】</td></tr>`;
      updateSummaryCards();
      return;
    }

    const calc = computeLocalBom(draft, marketMap);
    tbody.innerHTML = draft.items
      .map((item, idx) => {
        const ci = calc.items[idx];
        return `
          <tr data-row-idx="${idx}">
            <td>
              ${
                item.use_market_price
                  ? `<select class="field-select text-xs bom-market-sel" data-idx="${idx}" aria-label="选择凌家塘果品">${marketOptionHtml(item.market_fruit_name || item.fruit_name)}</select>`
                  : `<input type="text" class="field-input text-xs bom-fname-inp" data-idx="${idx}" value="${escapeHtml(item.fruit_name)}" placeholder="输入水果品名" aria-label="水果品名" />`
              }
            </td>
            <td>
              <select class="field-select text-xs bom-src-sel" data-idx="${idx}" aria-label="进价来源">
                <option value="market" ${item.use_market_price ? "selected" : ""}>行情联动</option>
                <option value="manual" ${!item.use_market_price ? "selected" : ""}>手动进价</option>
              </select>
            </td>
            <td class="text-right">
              <input type="number" step="0.1" min="0" class="field-input text-xs text-right num font-semibold bom-price-inp" data-idx="${idx}" value="${fmtNum(ci.effective_price_kg, 2)}" ${
                item.use_market_price && ci.matched_market ? "readonly style='background: var(--bg-subtle);'" : ""
              } aria-label="批发价元每公斤" />
            </td>
            <td class="text-right">
              <input type="number" step="5" min="1" class="field-input text-xs text-right num font-bold bom-grams-inp" data-idx="${idx}" value="${item.grams}" aria-label="净重克" />
            </td>
            <td class="text-right">
              <input type="number" step="1" min="0" max="90" class="field-input text-xs text-right num bom-loss-inp" data-idx="${idx}" value="${item.process_loss_pct}" aria-label="去皮损耗百分比" />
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

    // Bind row events
    tbody.querySelectorAll(".bom-market-sel").forEach((sel) => {
      sel.addEventListener("change", () => {
        const i = Number(sel.dataset.idx);
        const chosen = sel.value;
        draft.items[i].market_fruit_name = chosen;
        if (chosen) {
          draft.items[i].fruit_name = chosen;
          const m = marketMap.get(chosen);
          if (m) draft.items[i].price_per_kg = m.max_price;
        }
        renderIngredientRows();
      });
    });

    tbody.querySelectorAll(".bom-src-sel").forEach((sel) => {
      sel.addEventListener("change", () => {
        const i = Number(sel.dataset.idx);
        draft.items[i].use_market_price = sel.value === "market";
        renderIngredientRows();
      });
    });

    tbody.querySelectorAll(".bom-fname-inp").forEach((inp) => {
      inp.addEventListener("input", () => {
        const i = Number(inp.dataset.idx);
        draft.items[i].fruit_name = inp.value;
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
        draft.items[i].process_loss_pct = Math.min(90, Math.max(0, Number(inp.value || 0)));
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
  }

  function refreshRowNumbersOnly() {
    const calc = computeLocalBom(draft, marketMap);
    calc.items.forEach((ci, idx) => {
      const costCell = document.querySelector(`[data-cost-cell="${idx}"]`);
      const metaCell = document.querySelector(`[data-meta-cell="${idx}"]`);
      if (costCell) costCell.textContent = fmtMoney(ci.item_cost);
      if (metaCell) metaCell.textContent = `¥${ci.price_per_gram.toFixed(4)}/g · 毛果 ${fmtNum(ci.raw_grams, 0)}g`;
    });
    updateSummaryCards(calc);
  }

  function updateSummaryCards(preCalc) {
    const c = preCalc || computeLocalBom(draft, marketMap);
    const box = document.getElementById("bom-summary-cards");
    if (!box) return;
    box.innerHTML = `
      <div class="p-4 rounded-xl" style="background: var(--bg-subtle);">
        <div class="text-xs font-semibold" style="color: var(--ink-secondary);">盒内果肉总净重</div>
        <div class="text-2xl font-bold num mt-1">${fmtNum(c.totalNetGrams, 0)} <span class="text-xs font-normal">g</span></div>
        <div class="text-xs num mt-1" style="color: var(--ink-muted);">需耗毛果 ${fmtNum(c.totalRawGrams, 0)}g</div>
      </div>
      <div class="p-4 rounded-xl" style="background: var(--bg-subtle);">
        <div class="text-xs font-semibold" style="color: var(--ink-secondary);">总水果原料成本</div>
        <div class="text-2xl font-bold num mt-1">${fmtMoney(c.totalFruitCost)}</div>
        <div class="text-xs num mt-1" style="color: var(--ink-muted);">另加包材 ${fmtMoney(c.packagingCost)}</div>
      </div>
      <div class="p-4 rounded-xl" style="background: var(--amber-soft); border: 1px solid var(--amber-border);">
        <div class="text-xs font-semibold" style="color: var(--amber-ink);">综合成本 / 保本价</div>
        <div class="text-2xl font-bold num mt-1" style="color: var(--amber-ink);">${fmtMoney(c.totalCost)}</div>
        <div class="text-xs num mt-1" style="color: var(--amber-ink);">折合每斤 ${fmtMoney(c.costPer500g)}</div>
      </div>
      <div class="panel-emerald p-4">
        <div class="text-xs font-bold" style="color: var(--emerald-ink);">建议售价 (${fmtNum(c.marginPct, 1)}% 毛利)</div>
        <div class="text-2xl font-bold num mt-1" style="color: var(--emerald-ink);">${fmtMoney(c.suggestedPrice)}</div>
        <div class="text-xs font-semibold num mt-1" style="color: var(--emerald-ink);">单盒净毛利 ${fmtMoney(c.grossProfit)}</div>
      </div>
    `;
  }

  renderIngredientRows();

  // Bind top-level metadata & slider
  const nameInp = root.querySelector("#bom-name");
  const specInp = root.querySelector("#bom-spec");
  const pkgInp = root.querySelector("#bom-pkg");
  const noteInp = root.querySelector("#bom-note");
  const slider = root.querySelector("#bom-margin-slider");
  const marginNum = root.querySelector("#bom-margin-num");

  nameInp?.addEventListener("input", () => { draft.name = nameInp.value; });
  specInp?.addEventListener("input", () => { draft.box_spec = specInp.value; });
  noteInp?.addEventListener("input", () => { draft.note = noteInp.value; });
  pkgInp?.addEventListener("input", () => {
    draft.packaging_cost = Math.max(0, Number(pkgInp.value || 0));
    updateSummaryCards();
  });

  root.querySelectorAll("[data-bom-pkg]").forEach((btn) => {
    btn.addEventListener("click", () => {
      draft.packaging_cost = Number(btn.dataset.bomPkg);
      if (pkgInp) pkgInp.value = draft.packaging_cost;
      updateSummaryCards();
    });
  });

  slider?.addEventListener("input", () => {
    draft.target_margin_pct = Number(slider.value);
    if (marginNum) marginNum.value = draft.target_margin_pct;
    updateSummaryCards();
  });
  marginNum?.addEventListener("input", () => {
    const v = Math.min(85, Math.max(10, Number(marginNum.value || 50)));
    draft.target_margin_pct = v;
    if (slider) slider.value = v;
    updateSummaryCards();
  });

  root.querySelector("#bom-add-row")?.addEventListener("click", () => {
    const defaultFruit = marketItems[0];
    draft.items.push({
      fruit_name: defaultFruit ? defaultFruit.name : "应季鲜果",
      market_fruit_name: defaultFruit ? defaultFruit.name : "",
      grams: 100,
      price_per_kg: defaultFruit ? defaultFruit.max_price : 20,
      use_market_price: Boolean(defaultFruit),
      process_loss_pct: 15,
    });
    renderIngredientRows();
  });

  root.querySelector("#bom-go-market")?.addEventListener("click", () => navigateTo("market"));

  root.querySelector("#bom-new-blank")?.addEventListener("click", () => {
    const first = marketItems[0];
    state.bomDraft = {
      id: null,
      name: "",
      box_spec: "450ml 高透锁鲜果切盒 + 冰袋",
      packaging_cost: 1.85,
      target_margin_pct: 50.0,
      note: "",
      items: [
        {
          fruit_name: first ? first.name : "草莓",
          market_fruit_name: first ? first.name : "",
          grams: 120,
          price_per_kg: first ? first.max_price : 36,
          use_market_price: Boolean(first),
          process_loss_pct: 10,
        },
      ],
    };
    renderFruitCutBomView();
  });

  const saveRecipe = async (asNew) => {
    const cleanItems = draft.items
      .filter((it) => (it.fruit_name || "").trim() && Number(it.grams) > 0)
      .map((it) => ({
        fruit_name: it.fruit_name.trim(),
        market_fruit_name: it.use_market_price ? (it.market_fruit_name || it.fruit_name).trim() : "",
        grams: Number(it.grams),
        price_per_kg: Number(it.price_per_kg || 0),
        use_market_price: Boolean(it.use_market_price),
        process_loss_pct: Number(it.process_loss_pct || 0),
      }));

    if (!draft.name.trim()) {
      toast("请先填写果切配方名称", "warn");
      nameInp?.focus();
      return;
    }
    if (!cleanItems.length) {
      toast("请至少保留一种净重大于 0g 的水果原料", "warn");
      return;
    }

    const payload = {
      name: draft.name.trim(),
      box_spec: draft.box_spec.trim() || "标准果切盒",
      packaging_cost: Number(draft.packaging_cost || 0),
      target_margin_pct: Number(draft.target_margin_pct || 50),
      note: draft.note.trim(),
      items: cleanItems,
    };

    try {
      let saved;
      if (!asNew && draft.id) {
        saved = await apiRequest(`/api/fruit-cut/recipes/${draft.id}`, { method: "PUT", body: payload });
        toast(`已更新配方【${saved.name}】`, "ok");
      } else {
        saved = await apiRequest("/api/fruit-cut/recipes", { method: "POST", body: payload });
        toast(`已保存新配方【${saved.name}】到配方库`, "ok");
      }
      loadRecipeIntoDraft(saved);
      await refreshGlobalMeta();
      await renderFruitCutBomView();
    } catch (err) {
      toast(err.message, "error");
    }
  };

  root.querySelector("#bom-save-update")?.addEventListener("click", () => saveRecipe(false));
  root.querySelector("#bom-save-as-new")?.addEventListener("click", () => saveRecipe(true));

  root.querySelectorAll("[data-load-recipe]").forEach((el) => {
    el.addEventListener("click", () => {
      const rid = Number(el.dataset.loadRecipe);
      const found = recipes.find((r) => r.id === rid);
      if (found) {
        loadRecipeIntoDraft(found);
        renderFruitCutBomView();
      }
    });
  });

  root.querySelectorAll("[data-del-recipe]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const rid = Number(btn.dataset.delRecipe);
      const rname = btn.dataset.rname;
      try {
        await apiRequest(`/api/fruit-cut/recipes/${rid}`, { method: "DELETE" });
        if (state.bomDraft.id === rid) {
          state.bomDraft.id = null;
        }
        toast(`已从配方库删除【${rname}】`, "ok");
        await refreshGlobalMeta();
        await renderFruitCutBomView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
}

function loadRecipeIntoDraft(recipe) {
  state.bomDraft = {
    id: recipe.id,
    name: recipe.name,
    box_spec: recipe.box_spec,
    packaging_cost: recipe.packaging_cost,
    target_margin_pct: recipe.target_margin_pct,
    note: recipe.note || "",
    items: (recipe.costing?.items || []).map((it) => ({
      fruit_name: it.fruit_name,
      market_fruit_name: it.market_fruit_name || "",
      grams: it.grams,
      price_per_kg: it.price_per_kg,
      use_market_price: Boolean(it.use_market_price),
      process_loss_pct: it.process_loss_pct,
    })),
  };
}
