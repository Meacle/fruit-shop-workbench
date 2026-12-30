import { apiRequest, escapeHtml, fmtMoney, fmtNum } from "/static/js/api.js?v=4.1.0";
import { icon } from "/static/js/icons.js?v=4.1.0";
import { canViewFinance, closeModal, hasAnyPerm, hasPerm, navigateTo, openModal, refreshGlobalMeta, state, toast, todayIso } from "/static/js/state.js?v=4.1.0";
import { openDailyBriefModal } from "/static/js/views-oa.js?v=4.1.0";
import { openEveningClearanceModal } from "/static/js/views-growth.js?v=4.1.0";
import { renderStocktakeSubView } from "/static/js/views-supply.js?v=4.1.0";

/* =========================================================================
 * MODULE 4: 每日打烊对账 (收支汇总 + 当日货品成本 + 小程序订单/销量报表一键导入)
 * ========================================================================= */
export async function renderSettlementView() {
  const root = document.getElementById("view-root");
  if (!root) return;

  const [preview, historyData] = await Promise.all([
    apiRequest(`/api/settlements/preview?settle_date=${encodeURIComponent(state.settlementDate)}`),
    apiRequest("/api/settlements?limit=30"),
  ]);

  const canEdit = hasPerm("settlement:edit");
  let currentOrderReport = preview.order_report || null;
  let currentSalesReport = preview.sales_report || null;
  let currentCostSource = preview.cost_source || "manual";

  const histRows = historyData.settlements.length
    ? historyData.settlements
        .map(
          (s) => `
        <tr class="cursor-pointer" data-load-sdate="${escapeHtml(s.settle_date)}" style="${
            s.settle_date === state.settlementDate ? "background-color: var(--brand-orange-soft);" : ""
          }">
          <td class="num font-bold">${escapeHtml(s.settle_date)}</td>
          <td class="text-right num">${fmtMoney(s.alipay_in)}</td>
          <td class="text-right num">${fmtMoney(s.wechat_in)}</td>
          <td class="text-right num">${fmtMoney(s.cash_in)}</td>
          <td class="text-right num">${fmtMoney(s.miniprogram_in || 0)}</td>
          <td class="text-right num font-bold" style="color: var(--emerald-ink);">${fmtMoney(s.true_total_revenue || s.total_cash_in)}</td>
          <td class="text-right num">${fmtMoney(s.goods_cost || 0)}</td>
          <td class="text-right num font-bold" style="color: ${(s.gross_profit || 0) < 0 ? "var(--crimson-ink)" : "var(--brand-orange-hover)"};">${fmtMoney(s.gross_profit || 0)}</td>
          <td class="text-right num">${fmtNum(s.gross_margin_pct || 0, 1)}%</td>
          <td class="text-xs">${escapeHtml(s.operator)}</td>
        </tr>`
        )
        .join("")
    : `<tr><td colspan="10" class="text-center py-8 text-xs" style="color: var(--ink-muted);">暂无历史打烊对账记录</td></tr>`;

  root.innerHTML = `
    <section class="view-enter flex flex-col gap-6">
      <div class="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 class="text-2xl font-bold tracking-tight m-0">每日打烊对账与日毛利核算</h2>
          <p class="text-xs mt-1 m-0" style="color: var(--ink-secondary);">
            汇总支付宝 / 微信 / 现金 / 小程序收款，支持直接导入小程序订单概况与日销商品表（.xls / .xlsx）精确核算日成本与毛利
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <button type="button" id="st-import-orders-btn" class="btn btn-sm btn-outline ${canEdit ? "" : "hidden"}">
            ${icon("upload", 14)}
            <span>导入小程序订单表</span>
          </button>
          <input id="st-orders-file" type="file" accept=".xls,.xlsx,.csv" class="hidden" />
          <button type="button" id="st-import-sales-btn" class="btn btn-sm btn-primary ${canEdit ? "" : "hidden"}">
            ${icon("upload", 14)}
            <span>导入小程序日销表算成本</span>
          </button>
          <input id="st-sales-file" type="file" accept=".xls,.xlsx,.csv" class="hidden" />
          <button type="button" id="st-daily-brief-btn" class="btn btn-sm btn-outline">
            ${icon("share", 14)}
            <span>生成日报</span>
          </button>
          <span class="badge ${preview.exists ? "badge-emerald" : "badge-neutral"}">
            ${preview.exists ? `${escapeHtml(preview.settle_date)} 已归档` : `${escapeHtml(preview.settle_date)} 待录入`}
          </span>
        </div>
      </div>

      <div class="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <form id="settle-form" class="panel p-6 xl:col-span-5 flex flex-col gap-4" novalidate>
          <div class="flex items-center justify-between pb-3 border-b" style="border-color: var(--border-subtle);">
            <h3 class="text-base font-bold m-0">当日收款与货品成本录入</h3>
            <span class="text-xs num" style="color: var(--ink-muted);">四渠道 + 成本</span>
          </div>

          <div class="field-group">
            <label class="field-label" for="st-date">对账营业日期</label>
            <input id="st-date" type="date" required class="field-input num font-semibold" value="${escapeHtml(preview.settle_date)}" />
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div class="field-group">
              <label class="field-label" for="st-alipay">支付宝总入账 (元)</label>
              <input id="st-alipay" type="number" step="0.01" min="0" class="field-input num font-bold" value="${preview.exists ? preview.alipay_in : ""}" placeholder="0.00" />
            </div>
            <div class="field-group">
              <label class="field-label" for="st-wechat">微信收款码入账 (元)</label>
              <input id="st-wechat" type="number" step="0.01" min="0" class="field-input num font-bold" value="${preview.exists ? preview.wechat_in : ""}" placeholder="0.00" />
            </div>
            <div class="field-group">
              <label class="field-label" for="st-cash">现金实收 (元)</label>
              <input id="st-cash" type="number" step="0.01" min="0" class="field-input num font-bold" value="${preview.exists ? preview.cash_in : ""}" placeholder="0.00" />
            </div>
            <div class="field-group">
              <label class="field-label" for="st-mp">小程序预计收入 (元)</label>
              <input id="st-mp" type="number" step="0.01" min="0" class="field-input num font-bold" value="${preview.exists ? preview.miniprogram_in || 0 : ""}" placeholder="可导入订单表带入" />
            </div>
          </div>

          <div class="p-3.5 rounded-lg flex flex-col gap-2" style="background: var(--bg-subtle);">
            <div class="flex items-center justify-between gap-2">
              <label class="field-label m-0" for="st-cost">当日货品成本 (元)</label>
              <button type="button" id="st-fill-pl-cost" class="pl-mini-link">
                带入今日进货台账 (${fmtMoney(preview.day_purchase_ledger_total || 0)})
              </button>
            </div>
            <input id="st-cost" type="number" step="0.01" min="0" class="field-input num text-base font-bold" value="${preview.exists ? preview.goods_cost || 0 : preview.day_purchase_ledger_total || 0}" placeholder="0.00" />
            <div class="text-xs" style="color: var(--ink-muted);" id="st-cost-source-tip">
              今日食品进货台账共 ${preview.day_purchase_ledger_count || 0} 笔，参考总额 ${fmtMoney(preview.day_purchase_ledger_total || 0)}；如导入小程序日销表将自动按销量核算。
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div class="field-group">
              <label class="field-label" for="st-operator">打烊核对人</label>
              <input id="st-operator" type="text" class="field-input" value="${escapeHtml(preview.operator || state.user?.display_name || "店长")}" />
            </div>
            <div class="field-group">
              <label class="field-label" for="st-note">备注</label>
              <input id="st-note" type="text" class="field-input" value="${escapeHtml(preview.note || "")}" placeholder="选填" />
            </div>
          </div>

          <p id="st-submit-err" class="field-error hidden"></p>

          <button type="submit" id="st-submit-btn" class="btn btn-primary w-full justify-center h-10 text-sm ${canEdit ? "" : "hidden"}">
            ${icon("check", 16)}
            <span>确认无误，保存当日打烊对账单</span>
          </button>
        </form>

        <div class="xl:col-span-7 flex flex-col gap-5">
          <div class="panel p-6 flex flex-col gap-4">
            <h3 class="text-base font-bold m-0">当日营收、成本与毛利实时核算</h3>
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div class="p-4 rounded-lg" style="background: var(--bg-subtle);">
                <div class="text-xs" style="color: var(--ink-secondary);">当日营业总营收</div>
                <div id="calc-total-rev" class="text-2xl font-bold num mt-1" style="color: var(--emerald-ink);">¥0.00</div>
              </div>
              <div class="p-4 rounded-lg" style="background: var(--amber-soft); border: 1px solid var(--amber-border);">
                <div class="text-xs" style="color: var(--amber-ink);">当日货品成本</div>
                <div id="calc-goods-cost" class="text-2xl font-bold num mt-1" style="color: var(--amber-ink);">¥0.00</div>
              </div>
              <div id="calc-profit-box" class="panel-brand p-4">
                <div class="text-xs font-bold" style="color: var(--brand-orange-hover);">当日估算毛利 / 毛利率</div>
                <div id="calc-gross-profit" class="text-2xl font-bold num mt-1" style="color: var(--brand-orange-hover);">¥0.00</div>
                <div id="calc-gross-margin" class="text-xs font-semibold num mt-0.5" style="color: var(--brand-orange-hover);">0.0%</div>
              </div>
            </div>
            <div id="st-order-summary" class="hidden p-3.5 rounded-lg text-xs" style="background: var(--bg-subtle);"></div>
          </div>

          <div class="panel overflow-hidden" id="st-sales-panel">
            <div class="px-5 py-3 border-b flex flex-wrap items-center justify-between gap-2" style="border-color: var(--border-subtle);">
              <span class="text-xs font-bold">小程序日销商品成本明细（未匹配商品填入单价后永久记住）</span>
              <span class="text-xs num" id="st-sales-badge" style="color: var(--ink-muted);">尚未导入日销报表</span>
            </div>
            <div class="data-table-wrap" style="max-height: 300px; overflow-y: auto;">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>商品名称</th>
                    <th>分类</th>
                    <th class="text-right">销量</th>
                    <th class="text-right">销售额</th>
                    <th class="text-right">单件成本 (元)</th>
                    <th class="text-right">小计成本</th>
                    <th>匹配来源</th>
                  </tr>
                </thead>
                <tbody id="st-sales-tbody">
                  <tr><td colspan="7" class="text-center py-6 text-xs" style="color: var(--ink-muted);">点击右上角「导入小程序日销表算成本」上传 .xls / .xlsx 报表</td></tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      <div class="panel overflow-hidden">
        <div class="px-5 py-3.5 border-b flex items-center justify-between" style="border-color: var(--border-subtle);">
          <h3 class="text-sm font-bold m-0">历史每日打烊对账归档台账（点击任意行可加载复核）</h3>
          <span class="text-xs num" style="color: var(--ink-muted);">最近 ${historyData.count} 个打烊日</span>
        </div>
        <div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>营业日期</th>
                <th class="text-right">支付宝</th>
                <th class="text-right">微信</th>
                <th class="text-right">现金</th>
                <th class="text-right">小程序</th>
                <th class="text-right">当日总营收</th>
                <th class="text-right">当日货品成本</th>
                <th class="text-right">当日毛利</th>
                <th class="text-right">毛利率</th>
                <th>核对人</th>
              </tr>
            </thead>
            <tbody>${histRows}</tbody>
          </table>
        </div>
      </div>
    </section>
  `;

  const aliInp = root.querySelector("#st-alipay");
  const wxInp = root.querySelector("#st-wechat");
  const cashInp = root.querySelector("#st-cash");
  const mpInp = root.querySelector("#st-mp");
  const costInp = root.querySelector("#st-cost");
  const errEl = root.querySelector("#st-submit-err");

  const recomputeLive = () => {
    const rev =
      Math.max(0, Number(aliInp.value || 0)) +
      Math.max(0, Number(wxInp.value || 0)) +
      Math.max(0, Number(cashInp.value || 0)) +
      Math.max(0, Number(mpInp.value || 0));
    const cost = Math.max(0, Number(costInp.value || 0));
    const profit = rev - cost;
    const margin = rev > 0 ? (profit / rev) * 100 : 0;

    root.querySelector("#calc-total-rev").textContent = fmtMoney(rev);
    root.querySelector("#calc-goods-cost").textContent = fmtMoney(cost);
    const pEl = root.querySelector("#calc-gross-profit");
    const mEl = root.querySelector("#calc-gross-margin");
    const box = root.querySelector("#calc-profit-box");
    pEl.textContent = fmtMoney(profit);
    mEl.textContent = `${margin.toFixed(1)}%`;
    if (profit < 0) {
      box.className = "panel-redline p-4";
      pEl.style.color = "var(--crimson-ink)";
      mEl.style.color = "var(--crimson-ink)";
    } else {
      box.className = "panel-brand p-4";
      pEl.style.color = "var(--brand-orange-hover)";
      mEl.style.color = "var(--brand-orange-hover)";
    }
  };

  const renderOrderSummary = () => {
    const el = root.querySelector("#st-order-summary");
    if (!currentOrderReport) {
      el.classList.add("hidden");
      return;
    }
    el.classList.remove("hidden");
    el.innerHTML = `已导入订单表 <strong>${escapeHtml(currentOrderReport.filename || "")}</strong>：有效订单 <span class="num font-bold">${currentOrderReport.valid_count}</span> 笔（剔除取消/退款 <span class="num">${currentOrderReport.excluded_count}</span> 笔），实付总额 <span class="num">${fmtMoney(currentOrderReport.paid_total)}</span>，服务费 <span class="num">${fmtMoney(currentOrderReport.service_fee_total)}</span>，预计收入 <strong class="num" style="color: var(--emerald-ink);">${fmtMoney(currentOrderReport.expected_income_total)}</strong>。`;
  };

  const renderSalesTable = () => {
    const tbody = root.querySelector("#st-sales-tbody");
    const badge = root.querySelector("#st-sales-badge");
    if (!currentSalesReport || !(currentSalesReport.items || []).length) {
      badge.textContent = "尚未导入日销报表";
      return;
    }
    badge.textContent = `已匹配 ${currentSalesReport.matched_count} 项 / 未匹配 ${currentSalesReport.unmatched_count} 项 / 合计成本 ${fmtMoney(currentSalesReport.total_goods_cost)}`;
    tbody.innerHTML = currentSalesReport.items
      .map(
        (it, idx) => `
      <tr>
        <td class="font-semibold">${escapeHtml(it.product_name)}</td>
        <td class="text-xs">${escapeHtml(it.category || "-")}</td>
        <td class="text-right num">${fmtNum(it.qty, 0)}</td>
        <td class="text-right num">${fmtMoney(it.sales_amount)}</td>
        <td class="text-right">
          <div class="inline-flex items-center gap-1">
            <input type="number" step="0.01" min="0" class="pl-inline-input num text-right" style="width: 78px;" data-sc-cost="${idx}" value="${Number(it.unit_cost || 0).toFixed(2)}" ${canEdit ? "" : "disabled"} />
            ${canEdit ? `<button type="button" class="btn btn-sm btn-outline" data-sc-save="${idx}">记住</button>` : ""}
          </div>
        </td>
        <td class="text-right num font-bold">${fmtMoney(it.line_cost)}</td>
        <td class="text-xs"><span class="badge ${it.matched ? "badge-emerald" : "badge-amber"}">${escapeHtml(it.source_label)}</span></td>
      </tr>`
      )
      .join("");

    tbody.querySelectorAll("[data-sc-save]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const idx = Number(btn.dataset.scSave);
        const it = currentSalesReport.items[idx];
        const val = Math.max(0, Number(tbody.querySelector(`[data-sc-cost="${idx}"]`)?.value || 0));
        try {
          await apiRequest("/api/settlements/product-costs", {
            method: "POST",
            body: { product_name: it.product_name, category: it.category || "", unit_cost: val },
          });
          it.unit_cost = val;
          it.line_cost = Math.round(val * Number(it.qty || 0) * 100) / 100;
          it.line_profit = Math.round((Number(it.sales_amount || 0) - it.line_cost) * 100) / 100;
          it.matched = true;
          it.cost_source = "cost_map";
          it.source_label = "已记忆成本";
          currentSalesReport.matched_count = currentSalesReport.items.filter((x) => x.matched).length;
          currentSalesReport.unmatched_count = currentSalesReport.items.length - currentSalesReport.matched_count;
          currentSalesReport.total_goods_cost = Math.round(
            currentSalesReport.items.reduce((s, x) => s + Number(x.line_cost || 0), 0) * 100
          ) / 100;
          costInp.value = currentSalesReport.total_goods_cost.toFixed(2);
          currentCostSource = "sales_report";
          renderSalesTable();
          recomputeLive();
          toast(`已永久记住【${it.product_name}】单件成本 ${fmtMoney(val)}`, "ok");
        } catch (err) {
          toast(err.message, "error");
        }
      });
    });
  };

  [aliInp, wxInp, cashInp, mpInp, costInp].forEach((el) => el?.addEventListener("input", recomputeLive));
  recomputeLive();
  renderOrderSummary();
  renderSalesTable();

  root.querySelector("#st-fill-pl-cost")?.addEventListener("click", () => {
    costInp.value = Number(preview.day_purchase_ledger_total || 0).toFixed(2);
    currentCostSource = "purchase_ledger";
    recomputeLive();
    toast("已带入当日食品进货台账参考总额", "ok");
  });

  const ordersFile = root.querySelector("#st-orders-file");
  root.querySelector("#st-import-orders-btn")?.addEventListener("click", () => ordersFile.click());
  ordersFile?.addEventListener("change", async () => {
    const file = ordersFile.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    try {
      const res = await apiRequest("/api/settlements/import-orders", { method: "POST", body: fd });
      currentOrderReport = res;
      mpInp.value = Number(res.expected_income_total || 0).toFixed(2);
      if (res.detected_date) {
        root.querySelector("#st-date").value = res.detected_date;
      }
      renderOrderSummary();
      recomputeLive();
      toast(`订单表导入成功：预计收入 ${fmtMoney(res.expected_income_total)}（已剔除 ${res.excluded_count} 笔取消/退款）`, "ok", 5000);
    } catch (err) {
      toast(err.message, "error");
    } finally {
      ordersFile.value = "";
    }
  });

  const salesFile = root.querySelector("#st-sales-file");
  root.querySelector("#st-import-sales-btn")?.addEventListener("click", () => salesFile.click());
  salesFile?.addEventListener("change", async () => {
    const file = salesFile.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    try {
      const res = await apiRequest("/api/settlements/import-sales", { method: "POST", body: fd });
      currentSalesReport = res;
      costInp.value = Number(res.total_goods_cost || 0).toFixed(2);
      currentCostSource = "sales_report";
      if (res.detected_date) {
        root.querySelector("#st-date").value = res.detected_date;
      }
      renderSalesTable();
      recomputeLive();
      toast(`日销表导入成功：已匹配 ${res.matched_count} 项，待补成本 ${res.unmatched_count} 项`, res.unmatched_count > 0 ? "warn" : "ok", 5000);
    } catch (err) {
      toast(err.message, "error");
    } finally {
      salesFile.value = "";
    }
  });

  root.querySelector("#st-date")?.addEventListener("change", (e) => {
    state.settlementDate = e.target.value || todayIso();
    renderSettlementView();
  });

  root.querySelector("#st-daily-brief-btn")?.addEventListener("click", () => {
    openDailyBriefModal(preview.settle_date);
  });

  root.querySelectorAll("[data-load-sdate]").forEach((tr) => {
    tr.addEventListener("click", () => {
      state.settlementDate = tr.dataset.loadSdate;
      renderSettlementView();
    });
  });

  root.querySelector("#settle-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    errEl?.classList.add("hidden");
    try {
      const saved = await apiRequest("/api/settlements", {
        method: "POST",
        body: {
          settle_date: root.querySelector("#st-date").value,
          alipay_in: Math.max(0, Number(aliInp.value || 0)),
          wechat_in: Math.max(0, Number(wxInp.value || 0)),
          cash_in: Math.max(0, Number(cashInp.value || 0)),
          miniprogram_in: Math.max(0, Number(mpInp.value || 0)),
          goods_cost: Math.max(0, Number(costInp.value || 0)),
          cost_source: currentCostSource,
          sales_report_json: currentSalesReport ? JSON.stringify(currentSalesReport) : "",
          order_report_json: currentOrderReport ? JSON.stringify(currentOrderReport) : "",
          operator: root.querySelector("#st-operator").value,
          note: root.querySelector("#st-note").value,
        },
      });
      state.settlementDate = saved.settle_date;
      toast(`已保存 ${saved.settle_date} 打烊对账单（营收 ${fmtMoney(saved.true_total_revenue)} / 毛利 ${fmtMoney(saved.gross_profit)}）`, "ok");
      await refreshGlobalMeta();
      await renderSettlementView();
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
      toast(err.message, "error");
    }
  });
}

/* =========================================================================
 * MODULE 5: 鲜度报损与月度经营损益表 (定价已合并至「商品定价中心」)
 * ========================================================================= */
export async function renderOperationsView() {
  const root = document.getElementById("view-root");
  if (!root) return;

  const canInv = hasPerm("inventory:view");
  const canPnl = hasPerm("pnl:view");
  const canStocktake = hasAnyPerm("inventory:view", "snacks:view");
  if (!canInv && !canPnl && !canStocktake) {
    root.innerHTML = `<section class="panel p-8 text-center text-xs" style="color: var(--ink-muted);">当前账号无权查看鲜度报损、盘点或月度损益表</section>`;
    return;
  }

  if (state.opsTab === "pricing") {
    state.opsTab = canInv ? "inventory" : canPnl ? "pnl" : "stocktake";
  }
  if (state.opsTab === "inventory" && !canInv) {
    state.opsTab = canPnl ? "pnl" : "stocktake";
  } else if (state.opsTab === "pnl" && !canPnl) {
    state.opsTab = canInv ? "inventory" : "stocktake";
  } else if (state.opsTab === "stocktake" && !canStocktake) {
    state.opsTab = canInv ? "inventory" : "pnl";
  }

  root.innerHTML = `
    <section class="view-enter flex flex-col gap-5">
      <div class="flex flex-wrap items-end justify-between gap-4 no-print">
        <div>
          <h2 class="text-2xl font-bold tracking-tight m-0">鲜度报损、盘点与月度损益</h2>
          <p class="text-xs mt-1 m-0" style="color: var(--ink-secondary);">
            水果临期清仓与烂果报损追踪、月度经营损益表导出、以及鲜果与零食周期盘点校准
          </p>
        </div>
        <div class="seg-bar flex-wrap" role="tablist">
          ${canInv ? `<button type="button" class="seg-tab ${state.opsTab === "inventory" ? "active" : ""}" data-ops-tab="inventory">1. 水果批次与临期报损</button>` : ""}
          ${canPnl ? `<button type="button" class="seg-tab ${state.opsTab === "pnl" ? "active" : ""}" data-ops-tab="pnl">2. 月度经营损益表 (P&L)</button>` : ""}
          ${canStocktake ? `<button type="button" class="seg-tab ${state.opsTab === "stocktake" ? "active" : ""}" data-ops-tab="stocktake">3. 周期库存盘点</button>` : ""}
        </div>
      </div>
      <div id="ops-subview-slot"></div>
    </section>
  `;

  root.querySelectorAll("[data-ops-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.opsTab = btn.dataset.opsTab;
      renderOperationsView();
    });
  });

  const slot = document.getElementById("ops-subview-slot");
  if (state.opsTab === "pnl") {
    await renderPnlSubView(slot);
  } else if (state.opsTab === "stocktake") {
    await renderStocktakeSubView(slot);
  } else {
    await renderInventorySubView(slot);
  }
}

/* -------------------- 5.1 动态毛利定价器 (散装鲜果 vs 零食/礼盒分离 + 10%-85% 滑块) -------------------- */
async function renderPricingSubView(slot) {
  const isBulk = state.pricingMode === "bulk_fruit";
  const market = isBulk ? await apiRequest("/api/market/prices") : { items: [] };

  const marketOptions =
    `<option value="">-- 一键引用凌家塘果品最高价 (元/KG 自动折合元/斤) --</option>` +
    market.items
      .map(
        (i) =>
          `<option value="${i.max_price_jin}" data-fname="${escapeHtml(i.name)}" ${
            i.name === state.pricingBulk.fruit_name ? "selected" : ""
          }>${escapeHtml(i.name)} | 最高 ¥${fmtNum(i.max_price, 2)}/KG -> 折合 ¥${fmtNum(i.max_price_jin, 2)}/斤 (${escapeHtml(i.price_date)})</option>`
      )
      .join("");

  slot.innerHTML = `
    <div class="flex flex-col gap-5">
      <!-- Business Mode Separation Bar -->
      <div class="panel p-4 flex flex-wrap items-center justify-between gap-3">
        <div class="seg-bar" role="tablist">
          <button type="button" class="seg-tab ${isBulk ? "active" : ""}" data-pr-mode="bulk_fruit">散装鲜果定价</button>
          <button type="button" class="seg-tab ${!isBulk ? "active" : ""}" data-pr-mode="snack_gift">零食 / 礼盒定价</button>
        </div>
        <div class="text-xs flex items-center gap-2" style="color: var(--ink-muted);">
          <span>多拼果切组合请使用独立</span>
          <button type="button" id="pr-jump-bom" class="btn btn-sm btn-outline">
            ${icon("layers", 13)}
            <span>果切成本核算 (BOM)</span>
          </button>
        </div>
      </div>

      <div class="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <!-- Left Input Console -->
        <div class="panel p-6 xl:col-span-5 flex flex-col gap-4">
          ${
            isBulk
              ? `
            <div class="flex items-center justify-between pb-3 border-b" style="border-color: var(--border-subtle);">
              <h3 class="text-base font-bold m-0">散装鲜果进价与损耗</h3>
              <span class="badge ${state.pricingBulk.fruit_name ? "badge-brand" : "badge-neutral"}" id="pr-bulk-badge">
                ${escapeHtml(state.pricingBulk.fruit_name || "自由测算")}
              </span>
            </div>

            <div class="field-group">
              <label class="field-label" for="pr-market-pick">一键引用凌家塘行情最高价 (元/斤)</label>
              <select id="pr-market-pick" class="field-select">${marketOptions}</select>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div class="field-group">
                <label class="field-label" for="pr-bulk-cost">批发进价 (元/斤)</label>
                <input id="pr-bulk-cost" type="number" step="0.01" min="0" class="field-input num text-base font-bold" value="${state.pricingBulk.unit_cost}" />
              </div>
              <div class="field-group">
                <label class="field-label" for="pr-bulk-loss">预估自然损耗率 (%)</label>
                <input id="pr-bulk-loss" type="number" step="0.5" min="0" max="85" class="field-input num text-base font-bold" value="${state.pricingBulk.loss_rate_pct}" />
              </div>
            </div>
            `
              : `
            <div class="flex items-center justify-between pb-3 border-b" style="border-color: var(--border-subtle);">
              <h3 class="text-base font-bold m-0">零食 / 礼盒独立核算</h3>
              <span class="badge badge-brand">独立于水果行情</span>
            </div>

            <div class="field-group">
              <label class="field-label" for="pr-snack-name">商品名称 (选填，如冻干果脆/伴手礼盒)</label>
              <input id="pr-snack-name" type="text" class="field-input" value="${escapeHtml(state.pricingSnack.item_name)}" placeholder="例如：宇治抹茶冻干草莓脆" />
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div class="field-group">
                <label class="field-label" for="pr-snack-cost">零食/礼盒进货单价 (元/份)</label>
                <input id="pr-snack-cost" type="number" step="0.01" min="0" class="field-input num text-base font-bold" value="${state.pricingSnack.unit_cost}" />
              </div>
              <div class="field-group">
                <label class="field-label" for="pr-snack-pkg">附加包装/手提袋成本 (元/份)</label>
                <input id="pr-snack-pkg" type="number" step="0.05" min="0" class="field-input num text-base font-bold" value="${state.pricingSnack.packaging_cost}" />
              </div>
            </div>
            `
          }

          <!-- Dynamic Gross Margin Slider (10% ~ 85%) + Exact Numeric Input -->
          <div class="pt-3 border-t flex flex-col gap-3" style="border-color: var(--border-subtle);">
            <div class="flex items-center justify-between gap-2">
              <label class="field-label m-0" for="pr-margin-num">目标毛利率 (10% - 85% 自由调节)</label>
              <div class="flex items-center gap-1.5">
                <input id="pr-margin-num" type="number" step="0.5" min="10" max="85" class="field-input num font-bold text-right" style="width: 84px;" value="${
                  isBulk ? state.pricingBulk.target_margin_pct : state.pricingSnack.target_margin_pct
                }" />
                <span class="text-sm font-bold num">%</span>
              </div>
            </div>
            <input id="pr-margin-slider" type="range" min="10" max="85" step="0.5" class="margin-slider" value="${
              isBulk ? state.pricingBulk.target_margin_pct : state.pricingSnack.target_margin_pct
            }" />
            <div class="flex justify-between text-xs num" style="color: var(--ink-muted);">
              <span>10%</span>
              <span>30%</span>
              <span>45%</span>
              <span>60%</span>
              <span>85%</span>
            </div>
          </div>

          <div class="p-3.5 rounded-lg text-xs leading-relaxed" style="background: var(--bg-subtle); color: var(--ink-secondary);">
            <strong style="color: var(--ink-primary);">标准零售毛利率口径：</strong>
            <span class="num">建议零售价 = 含损/含包材综合成本 ÷ (1 - 目标毛利率)</span>，避免将成本加成率误作毛利率导致隐性利润缩水。
          </div>
        </div>

        <!-- Right Live Dynamic Pricing Output -->
        <div class="xl:col-span-7 flex flex-col gap-4" id="pr-output-slot"></div>
      </div>
    </div>
  `;

  slot.querySelectorAll("[data-pr-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.pricingMode = btn.dataset.prMode;
      renderPricingSubView(slot);
    });
  });

  slot.querySelector("#pr-jump-bom")?.addEventListener("click", () => navigateTo("fruitcut"));

  const slider = slot.querySelector("#pr-margin-slider");
  const numInp = slot.querySelector("#pr-margin-num");

  const renderOutput = () => {
    const mode = state.pricingMode;
    let unitCost = 0;
    let lossPct = 0;
    let pkgCost = 0;
    let marginPct = 45;

    if (mode === "bulk_fruit") {
      unitCost = Math.max(0, Number(slot.querySelector("#pr-bulk-cost")?.value || 0));
      lossPct = Math.min(90, Math.max(0, Number(slot.querySelector("#pr-bulk-loss")?.value || 0)));
      marginPct = Math.min(85, Math.max(10, Number(numInp.value || 42)));
      state.pricingBulk.unit_cost = unitCost;
      state.pricingBulk.loss_rate_pct = lossPct;
      state.pricingBulk.target_margin_pct = marginPct;
    } else {
      unitCost = Math.max(0, Number(slot.querySelector("#pr-snack-cost")?.value || 0));
      pkgCost = Math.max(0, Number(slot.querySelector("#pr-snack-pkg")?.value || 0));
      marginPct = Math.min(85, Math.max(10, Number(numInp.value || 60)));
      state.pricingSnack.item_name = slot.querySelector("#pr-snack-name")?.value || "";
      state.pricingSnack.unit_cost = unitCost;
      state.pricingSnack.packaging_cost = pkgCost;
      state.pricingSnack.target_margin_pct = marginPct;
    }

    const effectiveCost = mode === "bulk_fruit" ? unitCost / (1 - lossPct / 100.0) : unitCost + pkgCost;
    const suggestedPrice = effectiveCost / (1 - marginPct / 100.0);
    const grossProfit = suggestedPrice - effectiveCost;
    const unitLabel = mode === "bulk_fruit" ? "元/斤" : "元/份";

    const ladderHtml = [30, 40, 50, 60, 70]
      .map((pct) => {
        const lp = effectiveCost / (1 - pct / 100.0);
        const lprof = lp - effectiveCost;
        const active = Math.abs(pct - marginPct) < 0.6;
        return `
          <button type="button" data-jump-margin="${pct}" class="p-3 rounded-xl text-left transition-all cursor-pointer" style="background: ${
            active ? "var(--brand-orange-soft)" : "var(--bg-subtle)"
          }; border: 1px solid ${active ? "var(--brand-orange-border)" : "transparent"};">
            <div class="text-xs font-bold num" style="color: ${active ? "var(--brand-orange-hover)" : "var(--ink-secondary)"};">${pct}% 毛利</div>
            <div class="text-base font-bold num mt-1">${fmtMoney(lp)}</div>
            <div class="text-xs num mt-0.5" style="color: var(--ink-muted);">赚 ${fmtMoney(lprof)}</div>
          </button>`;
      })
      .join("");

    const outEl = slot.querySelector("#pr-output-slot");
    if (!outEl) return;
    outEl.innerHTML = `
      <!-- Hero Suggested Price Card -->
      <div class="panel-emerald p-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <span class="badge badge-emerald num">动态目标毛利率 ${fmtNum(marginPct, 1)}%</span>
          <h3 class="text-lg font-bold m-0 mt-2" style="color: var(--emerald-ink);">
            ${mode === "bulk_fruit" ? "散装鲜果建议零售价" : "零食 / 礼盒建议零售价"}
          </h3>
          <p class="text-xs m-0 mt-1" style="color: var(--emerald-ink);">
            ${
              mode === "bulk_fruit"
                ? `含 ${fmtNum(lossPct, 1)}% 自然损耗折算成本 ${fmtMoney(effectiveCost)} / 斤`
                : `进货价 ${fmtMoney(unitCost)} + 包装 ${fmtMoney(pkgCost)} = 综合成本 ${fmtMoney(effectiveCost)} / 份`
            }
          </p>
        </div>
        <div class="text-right">
          <div class="text-4xl font-black num" style="color: var(--emerald-ink);">${fmtMoney(suggestedPrice)}</div>
          <div class="text-xs font-semibold num mt-1" style="color: var(--emerald-ink);">${unitLabel}</div>
        </div>
      </div>

      <!-- 2 Key Breakdown Cards: Breakeven & Single Unit Profit -->
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div class="panel p-5 flex flex-col justify-between gap-2">
          <div class="flex items-center justify-between">
            <span class="text-xs font-semibold" style="color: var(--ink-secondary);">保本底价 (0% 毛利红线)</span>
            <span class="badge badge-amber">清仓底线</span>
          </div>
          <div class="text-3xl font-bold num">${fmtMoney(effectiveCost)} <span class="text-xs font-normal">${unitLabel}</span></div>
          <div class="text-xs" style="color: var(--ink-muted);">低于此价格售卖将直接产生毛利倒挂亏损</div>
        </div>

        <div class="panel-brand p-5 flex flex-col justify-between gap-2">
          <div class="flex items-center justify-between">
            <span class="text-xs font-bold" style="color: var(--brand-orange-hover);">预计单份毛利额</span>
            <span class="badge badge-brand num">${fmtNum(marginPct, 1)}%</span>
          </div>
          <div class="text-3xl font-bold num" style="color: var(--brand-orange-hover);">${fmtMoney(grossProfit)} <span class="text-xs font-normal">${unitLabel}</span></div>
          <div class="text-xs" style="color: var(--brand-orange-hover);">每售出 1 ${mode === "bulk_fruit" ? "斤" : "份"}贡献的毛利空间</div>
        </div>
      </div>

      <!-- Quick Clickable Margin Ladder -->
      <div class="panel p-5 flex flex-col gap-3">
        <div class="flex items-center justify-between">
          <span class="text-sm font-bold">常用毛利档位快速比价（点击一键切换滑块）</span>
          <span class="text-xs num" style="color: var(--ink-muted);">${unitLabel}</span>
        </div>
        <div class="grid grid-cols-2 sm:grid-cols-5 gap-2.5">${ladderHtml}</div>
      </div>
    `;

    outEl.querySelectorAll("[data-jump-margin]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pct = Number(btn.dataset.jumpMargin);
        slider.value = pct;
        numInp.value = pct;
        renderOutput();
      });
    });
  };

  slider?.addEventListener("input", () => {
    numInp.value = slider.value;
    renderOutput();
  });
  numInp?.addEventListener("input", () => {
    const v = Math.min(85, Math.max(10, Number(numInp.value || 45)));
    slider.value = v;
    renderOutput();
  });

  if (isBulk) {
    const pickSel = slot.querySelector("#pr-market-pick");
    const costInp = slot.querySelector("#pr-bulk-cost");
    const lossInp = slot.querySelector("#pr-bulk-loss");
    const badgeEl = slot.querySelector("#pr-bulk-badge");
    pickSel?.addEventListener("change", () => {
      const opt = pickSel.selectedOptions[0];
      if (opt && opt.value) {
        costInp.value = opt.value;
        state.pricingBulk.fruit_name = opt.dataset.fname || "";
        if (badgeEl) {
          badgeEl.textContent = state.pricingBulk.fruit_name;
          badgeEl.className = "badge badge-brand";
        }
        renderOutput();
      }
    });
    [costInp, lossInp].forEach((el) => el?.addEventListener("input", renderOutput));
  } else {
    ["#pr-snack-name", "#pr-snack-cost", "#pr-snack-pkg"].forEach((id) => {
      slot.querySelector(id)?.addEventListener("input", renderOutput);
    });
  }

  renderOutput();
}

/* -------------------- 5.2 进货批次与鲜度报损 -------------------- */
async function renderInventorySubView(slot) {
  const q = new URLSearchParams({
    status: state.inventoryFilter.status,
    category: state.inventoryFilter.category,
  });
  const canInvEdit = hasPerm("inventory:edit");
  const showInvFin = canViewFinance();
  const data = await apiRequest(`/api/inventory/batches?${q.toString()}`);
  const invMasked = !showInvFin || Boolean(data.financial_masked);

  const clearanceRows = data.expiring_clearance.length
    ? data.expiring_clearance
        .map(
          (b) => `
        <tr>
          <td class="font-bold">${escapeHtml(b.item_name)}</td>
          <td><span class="badge badge-neutral">${escapeHtml(b.category)}</span></td>
          <td>
            <span class="badge ${b.days_left <= 0 ? "badge-crimson" : "badge-amber"} num">
              ${b.days_left < 0 ? `已超期 ${Math.abs(b.days_left)} 天` : b.days_left === 0 ? "今日到期" : `明日到期 (${b.expiry_date})`}
            </span>
          </td>
          <td class="text-right num font-bold">${fmtNum(b.remaining_qty, 2)} ${escapeHtml(b.unit)}</td>
          <td class="text-right num">${invMasked ? "已脱敏" : `${fmtMoney(b.unit_cost)}/${escapeHtml(b.unit)}`}</td>
          <td class="text-right num font-semibold">${invMasked ? "已脱敏" : fmtMoney(b.estimated_value)}</td>
          <td class="text-xs font-medium" style="color: var(--amber-ink);">${escapeHtml(b.advice)}</td>
          <td class="text-right">
            ${
              canInvEdit
                ? `<div class="inline-flex gap-1.5">
                    <button type="button" class="btn btn-sm btn-emerald" data-clear-batch="${b.id}" data-bname="${escapeHtml(b.item_name)}" data-brem="${b.remaining_qty}" data-bunit="${escapeHtml(b.unit)}">
                      切果盘/售罄
                    </button>
                    <button type="button" class="btn btn-sm btn-danger" data-shrink-batch="${b.id}" data-bname="${escapeHtml(b.item_name)}" data-brem="${b.remaining_qty}" data-bcost="${b.unit_cost}" data-bunit="${escapeHtml(b.unit)}">
                      烂果报损
                    </button>
                  </div>`
                : `<span class="text-xs" style="color: var(--ink-muted);">只读</span>`
            }
          </td>
        </tr>`
        )
        .join("")
    : `<tr><td colspan="8" class="text-center py-6 text-xs" style="color: var(--ink-muted);">今日暂无临期或超期批次，全部在库鲜果均在安全售卖期内</td></tr>`;

  const batchRows = data.batches.length
    ? data.batches
        .map((b) => {
          let expBadge = `<span class="badge badge-emerald num">剩 ${b.days_left} 天</span>`;
          if (b.status === "CLEARED") {
            expBadge = `<span class="badge badge-neutral">已结清</span>`;
          } else if (b.days_left <= 0) {
            expBadge = `<span class="badge badge-crimson num">${b.days_left === 0 ? "今日到期" : `超期 ${Math.abs(b.days_left)} 天`}</span>`;
          } else if (b.days_left <= 2) {
            expBadge = `<span class="badge badge-amber num">剩 ${b.days_left} 天</span>`;
          }
          return `
            <tr>
              <td class="font-semibold">${escapeHtml(b.item_name)}</td>
              <td><span class="badge badge-neutral">${escapeHtml(b.category)}</span></td>
              <td class="text-right num">${fmtNum(b.weight_qty, 2)} ${escapeHtml(b.unit)}</td>
              <td class="text-right num font-bold">${fmtNum(b.remaining_qty, 2)} ${escapeHtml(b.unit)}</td>
              <td class="text-right num">${invMasked ? "已脱敏" : fmtMoney(b.unit_cost)}</td>
              <td class="text-right num">${invMasked ? "已脱敏" : fmtMoney(b.total_cost)}</td>
              <td class="num text-xs">${escapeHtml(b.purchase_date)}</td>
              <td class="num text-xs">${escapeHtml(b.expiry_date)} ${expBadge}</td>
              <td class="text-right">
                ${
                  b.status === "ACTIVE" && b.remaining_qty > 0.001
                    ? canInvEdit
                      ? `<div class="inline-flex gap-1.5">
                          <button type="button" class="btn btn-sm btn-outline" data-clear-batch="${b.id}" data-bname="${escapeHtml(b.item_name)}" data-brem="${b.remaining_qty}" data-bunit="${escapeHtml(b.unit)}">核销出清</button>
                          <button type="button" class="btn btn-sm btn-danger" data-shrink-batch="${b.id}" data-bname="${escapeHtml(b.item_name)}" data-brem="${b.remaining_qty}" data-bcost="${b.unit_cost}" data-bunit="${escapeHtml(b.unit)}">烂果报损</button>
                        </div>`
                      : `<span class="text-xs" style="color: var(--ink-muted);">只读</span>`
                    : `<span class="text-xs" style="color: var(--ink-muted);">已清零</span>`
                }
              </td>
            </tr>`;
        })
        .join("")
    : `<tr><td colspan="9" class="text-center py-8 text-xs" style="color: var(--ink-muted);">暂无匹配的进货批次记录</td></tr>`;

  const shrinkRows = data.shrinkage_records.length
    ? data.shrinkage_records
        .map(
          (s) => {
            const lt = s.loss_type || "SPOILAGE";
            const ltBadge = lt === "SAMPLING"
              ? '<span class="badge badge-brand">试吃营销</span>'
              : lt === "STAFF_PERK"
                ? '<span class="badge badge-emerald">员工福利</span>'
                : '<span class="badge badge-crimson">烂果损耗</span>';
            return `
        <tr>
          <td class="num text-xs">${escapeHtml(s.loss_date)}</td>
          <td class="font-semibold">${escapeHtml(s.item_name)} ${ltBadge}</td>
          <td class="text-right num">${fmtNum(s.loss_qty, 2)}</td>
          <td class="text-right num">${invMasked ? "已脱敏" : fmtMoney(s.unit_cost)}</td>
          <td class="text-right num font-bold" style="color: var(--crimson-ink);">${invMasked ? "已脱敏" : fmtMoney(s.loss_amount)}</td>
          <td class="text-xs" style="color: var(--ink-secondary);">${escapeHtml(s.reason || "-")}</td>
        </tr>`;
          }
        )
        .join("")
    : `<tr><td colspan="6" class="text-center py-6 text-xs" style="color: var(--ink-muted);">暂无损耗/试吃记录</td></tr>`;

  slot.innerHTML = `
    <div class="flex flex-col gap-5">
      <div class="panel-amber overflow-hidden">
        <div class="px-5 py-3.5 border-b flex flex-wrap items-center justify-between gap-2" style="border-color: var(--amber-border);">
          <div class="flex items-center gap-2">
            <span style="color: var(--amber-ink);">${icon("alert", 17)}</span>
            <h3 class="text-sm font-bold m-0" style="color: var(--amber-ink);">今日临期清仓清单（优先切果盘或晚市特惠出清）</h3>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" id="inv-clearance-btn" class="btn btn-sm btn-amber">${icon("message", 14)}<span>晚市清仓接龙</span></button>
            <span class="badge badge-amber num">${data.expiring_clearance.length} 批预警</span>
          </div>
        </div>
        <div class="data-table-wrap" style="background: var(--bg-surface);">
          <table class="data-table">
            <thead>
              <tr>
                <th>品名</th>
                <th>分类</th>
                <th>到期紧迫度</th>
                <th class="text-right">当前剩余</th>
                <th class="text-right">批次进价</th>
                <th class="text-right">占压成本</th>
                <th>防损建议</th>
                <th class="text-right">一键处置</th>
              </tr>
            </thead>
            <tbody>${clearanceRows}</tbody>
          </table>
        </div>
      </div>

      <div class="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <form id="new-batch-form" class="panel p-5 xl:col-span-4 flex flex-col gap-3.5 ${canInvEdit ? "" : "hidden"}">
          <h3 class="text-base font-bold m-0 pb-2 border-b" style="border-color: var(--border-subtle);">录入新进货批次</h3>

          <div class="field-group">
            <label class="field-label" for="nb-name">进货品名</label>
            <input id="nb-name" type="text" required class="field-input" placeholder="例如：丹东九九红颜草莓" />
          </div>

          <div class="grid grid-cols-2 gap-3">
            <div class="field-group">
              <label class="field-label" for="nb-cat">所属分类</label>
              <select id="nb-cat" class="field-select">
                <option value="水果">水果</option>
                <option value="果切">果切原料</option>
                <option value="零食">高毛利零食</option>
                <option value="包材">包材耗材</option>
              </select>
            </div>
            <div class="field-group">
              <label class="field-label" for="nb-unit">计量单位</label>
              <input id="nb-unit" type="text" value="斤" required class="field-input" />
            </div>
          </div>

          <div class="grid grid-cols-2 gap-3">
            <div class="field-group">
              <label class="field-label" for="nb-qty">进货数量/重量</label>
              <input id="nb-qty" type="number" step="0.01" min="0.01" required class="field-input num font-semibold" placeholder="30.0" />
            </div>
            <div class="field-group">
              <label class="field-label" for="nb-cost">进货单价 (元)</label>
              <input id="nb-cost" type="number" step="0.01" min="0" required class="field-input num font-semibold" placeholder="18.50" />
            </div>
          </div>

          <div class="grid grid-cols-2 gap-3">
            <div class="field-group">
              <label class="field-label" for="nb-date">进货日期</label>
              <input id="nb-date" type="date" required class="field-input num" value="${todayIso()}" />
            </div>
            <div class="field-group">
              <label class="field-label" for="nb-shelf">保质期天数</label>
              <input id="nb-shelf" type="number" min="1" max="1000" value="3" required class="field-input num font-semibold" />
            </div>
          </div>

          <div class="field-group">
            <label class="field-label" for="nb-note">供应商或品质备注</label>
            <input id="nb-note" type="text" class="field-input" placeholder="选填，例如：凌家塘 B 区档口" />
          </div>

          <div class="p-3 rounded-lg text-xs num flex justify-between" style="background: var(--bg-subtle);">
            <span>本批总进货成本预览：</span>
            <strong id="nb-total-preview">¥0.00</strong>
          </div>

          <button type="submit" class="btn btn-primary w-full justify-center">
            ${icon("plus", 15)}
            <span>入库并开启鲜度追踪</span>
          </button>
        </form>

        <div class="panel ${canInvEdit ? "xl:col-span-8" : "xl:col-span-12"} overflow-hidden">
          <div class="p-4 border-b flex flex-wrap items-center justify-between gap-3" style="border-color: var(--border-subtle);">
            <h3 class="text-sm font-bold m-0">进货批次与剩余库存台账</h3>
            <div class="flex items-center gap-2">
              <select id="inv-cat-filter" class="field-select" style="width: 130px; padding: 5px 8px;" aria-label="按分类筛选">
                <option value="">全部分类</option>
                <option value="水果" ${state.inventoryFilter.category === "水果" ? "selected" : ""}>水果</option>
                <option value="果切" ${state.inventoryFilter.category === "果切" ? "selected" : ""}>果切</option>
                <option value="零食" ${state.inventoryFilter.category === "零食" ? "selected" : ""}>零食</option>
                <option value="包材" ${state.inventoryFilter.category === "包材" ? "selected" : ""}>包材</option>
              </select>
              <select id="inv-status-filter" class="field-select" style="width: 130px; padding: 5px 8px;" aria-label="按状态筛选">
                <option value="ACTIVE" ${state.inventoryFilter.status === "ACTIVE" ? "selected" : ""}>仅看在库</option>
                <option value="ALL" ${state.inventoryFilter.status === "ALL" ? "selected" : ""}>全部历史批次</option>
              </select>
            </div>
          </div>
          <div class="data-table-wrap" style="max-height: 460px; overflow-y: auto;">
            <table class="data-table">
              <thead>
                <tr>
                  <th>品名</th>
                  <th>分类</th>
                  <th class="text-right">原进货量</th>
                  <th class="text-right">当前剩余</th>
                  <th class="text-right">单价</th>
                  <th class="text-right">批次总成本</th>
                  <th>进货日</th>
                  <th>到期日与鲜度</th>
                  <th class="text-right">操作</th>
                </tr>
              </thead>
              <tbody>${batchRows}</tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="panel overflow-hidden">
        <div class="px-5 py-3.5 border-b flex items-center justify-between" style="border-color: var(--border-subtle);">
          <h3 class="text-sm font-bold m-0">烂果报损明细流水（自动按原批次进价折算损失金额）</h3>
          <span class="text-xs num" style="color: var(--ink-muted);">最近 ${data.shrinkage_records.length} 笔报损记录</span>
        </div>
        <div class="data-table-wrap" style="max-height: 300px; overflow-y: auto;">
          <table class="data-table">
            <thead>
              <tr>
                <th>报损日期</th>
                <th>批次品名</th>
                <th class="text-right">报损数量</th>
                <th class="text-right">原批次进价</th>
                <th class="text-right">折算损失金额</th>
                <th>报损原因说明</th>
              </tr>
            </thead>
            <tbody>${shrinkRows}</tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  const qtyInp = slot.querySelector("#nb-qty");
  const costInp = slot.querySelector("#nb-cost");
  const updateBatchPreview = () => {
    const total = Number(qtyInp.value || 0) * Number(costInp.value || 0);
    slot.querySelector("#nb-total-preview").textContent = fmtMoney(total);
  };
  qtyInp?.addEventListener("input", updateBatchPreview);
  costInp?.addEventListener("input", updateBatchPreview);

  slot.querySelector("#inv-cat-filter")?.addEventListener("change", (e) => {
    state.inventoryFilter.category = e.target.value;
    renderOperationsView();
  });
  slot.querySelector("#inv-status-filter")?.addEventListener("change", (e) => {
    state.inventoryFilter.status = e.target.value;
    renderOperationsView();
  });

  slot.querySelector("#new-batch-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await apiRequest("/api/inventory/batches", {
        method: "POST",
        body: {
          item_name: slot.querySelector("#nb-name").value,
          category: slot.querySelector("#nb-cat").value,
          unit: slot.querySelector("#nb-unit").value,
          weight_qty: Number(qtyInp.value || 0),
          unit_cost: Number(costInp.value || 0),
          purchase_date: slot.querySelector("#nb-date").value,
          shelf_life_days: Number(slot.querySelector("#nb-shelf").value || 3),
          note: slot.querySelector("#nb-note").value,
        },
      });
      toast("新进货批次已入库并纳入鲜度监控", "ok");
      await refreshGlobalMeta();
      await renderOperationsView();
    } catch (err) {
      toast(err.message, "error");
    }
  });

  slot.querySelector("#inv-clearance-btn")?.addEventListener("click", () => openEveningClearanceModal());
  slot.querySelectorAll("[data-shrink-batch]").forEach((btn) => {
    btn.addEventListener("click", () => {
      openShrinkageModal({
        batchId: Number(btn.dataset.shrinkBatch),
        itemName: btn.dataset.bname,
        remainingQty: Number(btn.dataset.brem),
        unitCost: Number(btn.dataset.bcost),
        unit: btn.dataset.bunit,
      });
    });
  });

  slot.querySelectorAll("[data-clear-batch]").forEach((btn) => {
    btn.addEventListener("click", () => {
      openClearBatchModal({
        batchId: Number(btn.dataset.clearBatch),
        itemName: btn.dataset.bname,
        remainingQty: Number(btn.dataset.brem),
        unit: btn.dataset.bunit,
      });
    });
  });
}

function openShrinkageModal({ batchId, itemName, remainingQty, unitCost, unit }) {
  openModal(
    `录入烂果报损 - ${itemName}`,
    `
    <form id="shrink-form" class="flex flex-col gap-4">
      <div class="p-3.5 rounded-lg grid grid-cols-2 gap-2 text-xs" style="background: var(--bg-subtle);">
        <div>当前剩余库存：<strong class="num text-sm">${fmtNum(remainingQty, 2)} ${escapeHtml(unit)}</strong></div>
        <div>该批次原进价：<strong class="num text-sm">${fmtMoney(unitCost)} / ${escapeHtml(unit)}</strong></div>
      </div>

      <div class="grid grid-cols-2 gap-3">
        <div class="field-group">
          <label class="field-label" for="sh-qty">报损数量 (${escapeHtml(unit)})</label>
          <input id="sh-qty" type="number" step="0.01" min="0.01" max="${remainingQty}" required class="field-input num text-base font-bold" placeholder="0.00" />
        </div>
        <div class="field-group">
          <label class="field-label" for="sh-date">报损日期</label>
          <input id="sh-date" type="date" required class="field-input num" value="${todayIso()}" />
        </div>
      </div>

      <div class="panel-redline p-3.5 flex items-center justify-between">
        <span class="text-xs font-bold" style="color: var(--crimson-ink);">按批次进价自动折算损失金额</span>
        <span id="sh-loss-preview" class="text-xl font-bold num" style="color: var(--crimson-ink);">¥0.00</span>
      </div>

      <div class="field-group">
        <label class="field-label" for="sh-type">领用/损耗分类（仅烂果损耗计入综合损耗率）</label>
        <select id="sh-type" class="field-input">
          <option value="SPOILAGE">自然腐烂损耗 (SPOILAGE)</option>
          <option value="SAMPLING">切配试吃营销 (SAMPLING)</option>
          <option value="STAFF_PERK">员工福利 (STAFF_PERK)</option>
        </select>
      </div>

      <div class="field-group">
        <label class="field-label" for="sh-reason">报损原因</label>
        <input id="sh-reason" type="text" class="field-input" value="熟度过高/挑拣烂果报损" />
      </div>

      <p id="sh-err" class="field-error hidden"></p>

      <div class="flex justify-end gap-2 pt-2">
        <button type="button" id="sh-cancel" class="btn btn-outline">取消</button>
        <button type="submit" class="btn btn-danger">确认报损并扣减库存</button>
      </div>
    </form>
    `
  );

  const qtyInp = document.getElementById("sh-qty");
  qtyInp?.focus();
  qtyInp?.addEventListener("input", () => {
    const loss = Number(qtyInp.value || 0) * unitCost;
    document.getElementById("sh-loss-preview").textContent = fmtMoney(loss);
  });

  document.getElementById("sh-cancel")?.addEventListener("click", closeModal);
  document.getElementById("shrink-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("sh-err");
    try {
      const res = await apiRequest("/api/inventory/shrinkage", {
        method: "POST",
        body: {
          batch_id: batchId,
          loss_qty: Number(qtyInp.value || 0),
          loss_date: document.getElementById("sh-date").value,
          loss_type: document.getElementById("sh-type")?.value || "SPOILAGE",
          reason: document.getElementById("sh-reason").value,
        },
      });
      closeModal();
      toast(`已登记【${itemName}】报损 ${fmtMoney(res.record.loss_amount)}`, "ok");
      await refreshGlobalMeta();
      await renderOperationsView();
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
    }
  });
}

function openClearBatchModal({ batchId, itemName, remainingQty, unit }) {
  openModal(
    `正常售罄 / 切果盘核销库存 - ${itemName}`,
    `
    <form id="clear-batch-form" class="flex flex-col gap-4">
      <div class="text-xs leading-relaxed" style="color: var(--ink-secondary);">
        将该批次已正常售出或已切配制作果切拼盘的数量从在库余量中核减（<strong>属于正常经营消耗，不计入烂果报损</strong>）。
      </div>
      <div class="field-group">
        <label class="field-label" for="cb-qty">本次核减数量 (${escapeHtml(unit)}，当前剩余 ${fmtNum(remainingQty, 2)} ${escapeHtml(unit)})</label>
        <input id="cb-qty" type="number" step="0.01" min="0.01" max="${remainingQty}" value="${remainingQty}" required class="field-input num font-bold" />
      </div>
      <div class="flex justify-end gap-2 pt-2">
        <button type="button" id="cb-cancel" class="btn btn-outline">取消</button>
        <button type="submit" class="btn btn-emerald">确认核减出清</button>
      </div>
    </form>
    `,
    "440px"
  );
  document.getElementById("cb-cancel")?.addEventListener("click", closeModal);
  document.getElementById("clear-batch-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const used = Number(document.getElementById("cb-qty").value || remainingQty);
    try {
      await apiRequest(`/api/inventory/batches/${batchId}/clear`, {
        method: "POST",
        body: { used_qty: used, mark_cleared: used >= remainingQty - 0.001 },
      });
      closeModal();
      toast(`已更新【${itemName}】库存状态`, "ok");
      await refreshGlobalMeta();
      await renderOperationsView();
    } catch (err) {
      toast(err.message, "error");
    }
  });
}

/* -------------------- 5.3 月度经营损益表 (P&L - De-sensitized) -------------------- */
async function renderPnlSubView(slot) {
  const canPnlEdit = hasPerm("pnl:edit");
  const canPnlExport = hasPerm("pnl:export");
  const pnl = await apiRequest(`/api/pnl?month=${encodeURIComponent(state.pnlMonth)}`);
  const exp = pnl.expenses;
  const isProfit = pnl.net_profit >= 0;

  slot.innerHTML = `
    <div class="flex flex-col gap-5">
      <!-- P&L Toolbar -->
      <div class="panel p-4 flex flex-wrap items-end justify-between gap-4 no-print">
        <div class="field-group">
          <label class="field-label" for="pnl-month-inp">核算月份</label>
          <input id="pnl-month-inp" type="month" class="field-input num font-semibold" value="${escapeHtml(pnl.month)}" />
        </div>
        <div class="flex flex-wrap items-center gap-2">
          ${canPnlExport ? `<a href="/api/pnl/export-csv?month=${encodeURIComponent(pnl.month)}" class="btn btn-outline no-underline">${icon("download", 15)}<span>导出月度损益 CSV</span></a>` : ""}
          <button type="button" id="pnl-print-btn" class="btn btn-primary">
            ${icon("printer", 15)}
            <span>打印月度损益报表</span>
          </button>
        </div>
      </div>

      <!-- Asymmetric 5/7 Grid -->
      <div class="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <form id="pnl-exp-form" class="panel p-6 xl:col-span-5 flex flex-col gap-3.5 no-print ${canPnlEdit ? "" : "hidden"}">
          <div class="pb-2.5 border-b flex items-center justify-between" style="border-color: var(--border-subtle);">
            <h3 class="text-base font-bold m-0">${escapeHtml(pnl.month)} 固定开支核定</h3>
            <span class="text-xs num" style="color: var(--ink-muted);">门店月度固定费用</span>
          </div>

          <div class="grid grid-cols-2 gap-3">
            <div class="field-group">
              <label class="field-label" for="pe-rent">房租月度摊销 (元，默认 833)</label>
              <input id="pe-rent" type="number" step="0.01" min="0" required class="field-input num font-semibold" value="${exp.rent}" />
            </div>
            <div class="field-group">
              <label class="field-label" for="pe-water">水费 (元，默认 0)</label>
              <input id="pe-water" type="number" step="0.01" min="0" required class="field-input num font-semibold" value="${exp.water_cost}" />
            </div>
          </div>

          <div class="grid grid-cols-3 gap-2.5 p-3 rounded-lg" style="background: var(--bg-subtle);">
            <div class="field-group">
              <label class="field-label" for="pe-kwh">本月电表度数</label>
              <input id="pe-kwh" type="number" step="0.1" min="0" required class="field-input num font-semibold" value="${exp.elec_kwh}" />
            </div>
            <div class="field-group">
              <label class="field-label" for="pe-rate">电价 (元/度)</label>
              <input id="pe-rate" type="number" step="0.01" min="0" required class="field-input num" value="${exp.elec_rate}" />
            </div>
            <div class="field-group">
              <label class="field-label">折算电费 (元)</label>
              <div id="pe-elec-calc" class="field-input num font-bold" style="background: var(--bg-surface);">${fmtNum(exp.elec_cost, 2)}</div>
            </div>
          </div>

          <div class="grid grid-cols-2 gap-3">
            <div class="field-group">
              <label class="field-label" for="pe-ft">全职运营底薪 (元)</label>
              <input id="pe-ft" type="number" step="0.01" min="0" required class="field-input num font-semibold" value="${exp.full_time_salary}" />
            </div>
            <div class="field-group">
              <label class="field-label" for="pe-pt">兼职切果/晚班人工 (元)</label>
              <input id="pe-pt" type="number" step="0.01" min="0" required class="field-input num font-semibold" value="${exp.part_time_labor}" />
            </div>
          </div>

          <div class="field-group">
            <label class="field-label" for="pe-misc">门店杂费 (宽带/清洁/试吃耗材, 元)</label>
            <input id="pe-misc" type="number" step="0.01" min="0" required class="field-input num font-semibold" value="${exp.misc_cost}" />
          </div>

          <div class="field-group">
            <label class="field-label" for="pe-note">开支核定说明</label>
            <input id="pe-note" type="text" class="field-input" value="${escapeHtml(exp.note || "")}" placeholder="选填，例如：冬季冷柜电耗下降" />
          </div>

          <button type="submit" class="btn btn-primary w-full justify-center mt-1">保存固定开支并重算净利润</button>
        </form>

        <!-- Right: Printable Monthly Operating P&L Statement -->
        <div class="${canPnlEdit ? "xl:col-span-7" : "xl:col-span-12"} flex flex-col gap-5">
          <div class="panel p-6 flex flex-col gap-4">
            <div class="flex flex-wrap items-baseline justify-between gap-2 pb-3 border-b" style="border-color: var(--border-subtle);">
              <div>
                <h3 class="text-lg font-bold m-0">TATA果物商店 · 月度经营损益表 (${escapeHtml(pnl.month)})</h3>
                <p class="text-xs m-0 mt-0.5 num" style="color: var(--ink-muted);">核算周期：${escapeHtml(pnl.period.start)} 至 ${escapeHtml(pnl.period.end)}</p>
              </div>
              <div class="flex items-center gap-2">
                <span class="badge badge-neutral num">综合毛利率 ${fmtNum(pnl.gross_margin_pct, 2)}%</span>
                <span class="badge ${isProfit ? "badge-emerald" : "badge-crimson"} num">
                  月度净利率 ${fmtNum(pnl.net_margin_pct, 2)}%
                </span>
              </div>
            </div>

            <div class="flex flex-col divide-y text-sm" style="border-color: var(--border-subtle);">
              <div class="py-3 flex items-center justify-between">
                <div>
                  <span class="font-bold">1. 本月营业总营收</span>
                  <div class="text-xs num mt-0.5" style="color: var(--ink-muted);">
                    每日打烊对账收款汇总（已归档 ${pnl.revenue.settled_days || 0} 天）
                  </div>
                </div>
                <span class="num font-bold text-base" style="color: var(--emerald-ink);">${fmtMoney(pnl.revenue.true_revenue)}</span>
              </div>

              <div class="py-3 flex items-center justify-between">
                <div>
                  <span class="font-semibold">2. 减：本月进货总成本</span>
                  <div class="text-xs num mt-0.5" style="color: var(--ink-muted);">
                    食品进货台账 ${fmtMoney(pnl.purchase_cost.purchase_ledger_total || 0)} · 批次库 ${fmtMoney(pnl.purchase_cost.inventory_batch_total || 0)}
                  </div>
                </div>
                <span class="num font-semibold">-${fmtMoney(pnl.purchase_cost.total)}</span>
              </div>

              <div class="py-3 flex items-center justify-between">
                <div>
                  <span class="font-semibold">3. 减：本月烂果损耗成本</span>
                  <div class="text-xs mt-0.5" style="color: var(--ink-muted);">仅含自然腐烂损耗（不混入切配试吃营销）</div>
                </div>
                <span class="num font-semibold" style="color: var(--crimson-ink);">-${fmtMoney(pnl.shrinkage_loss)}</span>
              </div>

              <div class="py-3 flex items-center justify-between">
                <div>
                  <span class="font-semibold">3b. 减：试吃营销与员工福利成本</span>
                  <div class="text-xs num mt-0.5" style="color: var(--ink-muted);">试吃营销 ${fmtMoney(pnl.sampling_marketing_cost || 0)} · 员工福利 ${fmtMoney(pnl.staff_perk_cost || 0)}</div>
                </div>
                <span class="num font-semibold" style="color: var(--amber-ink);">-${fmtMoney((pnl.sampling_marketing_cost || 0) + (pnl.staff_perk_cost || 0))}</span>
              </div>

              <div class="py-3 flex items-center justify-between">
                <div>
                  <span class="font-semibold">4. 减：本月固定开支合计</span>
                  <div class="text-xs num mt-0.5" style="color: var(--ink-muted);">
                    房租 ${fmtMoney(exp.rent)} + 电费 ${fmtMoney(exp.elec_cost)} + 水费 ${fmtMoney(exp.water_cost)} + 底薪 ${fmtMoney(exp.full_time_salary)} + 兼职 ${fmtMoney(exp.part_time_labor)} + 杂费 ${fmtMoney(exp.misc_cost)}
                  </div>
                </div>
                <span class="num font-semibold">-${fmtMoney(pnl.fixed_expenses_total)}</span>
              </div>
            </div>

            <div class="${isProfit ? "panel-emerald" : "panel-redline"} p-5 flex items-center justify-between">
              <div>
                <div class="text-sm font-bold" style="color: ${isProfit ? "var(--emerald-ink)" : "var(--crimson-ink)"};">
                  5. 本月经营净利润
                </div>
                <div class="text-xs mt-0.5" style="color: ${isProfit ? "var(--emerald-ink)" : "var(--crimson-ink)"};">
                  本月真实总营收 - 进货及包材成本 - 报损金额 - 固定开支
                </div>
              </div>
              <div class="text-3xl font-bold num" style="color: ${isProfit ? "var(--emerald-ink)" : "var(--crimson-ink)"};">
                ${fmtMoney(pnl.net_profit)}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  const kwhInp = slot.querySelector("#pe-kwh");
  const rateInp = slot.querySelector("#pe-rate");
  const updateElec = () => {
    const cost = Number(kwhInp.value || 0) * Number(rateInp.value || 0);
    slot.querySelector("#pe-elec-calc").textContent = fmtNum(cost, 2);
  };
  kwhInp?.addEventListener("input", updateElec);
  rateInp?.addEventListener("input", updateElec);

  slot.querySelector("#pnl-month-inp")?.addEventListener("change", (e) => {
    if (e.target.value) {
      state.pnlMonth = e.target.value;
      renderOperationsView();
    }
  });

  slot.querySelector("#pnl-print-btn")?.addEventListener("click", () => window.print());

  slot.querySelector("#pnl-exp-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await apiRequest("/api/pnl/expenses", {
        method: "PUT",
        body: {
          month: state.pnlMonth,
          rent: Number(slot.querySelector("#pe-rent").value || 0),
          water_cost: Number(slot.querySelector("#pe-water").value || 0),
          elec_kwh: Number(kwhInp.value || 0),
          elec_rate: Number(rateInp.value || 0.7),
          full_time_salary: Number(slot.querySelector("#pe-ft").value || 0),
          part_time_labor: Number(slot.querySelector("#pe-pt").value || 0),
          misc_cost: Number(slot.querySelector("#pe-misc").value || 0),
          note: slot.querySelector("#pe-note").value,
        },
      });
      toast(`已保存 ${state.pnlMonth} 固定开支并更新月度损益表`, "ok");
      await renderOperationsView();
    } catch (err) {
      toast(err.message, "error");
    }
  });
}

/* =========================================================================
 * SETTINGS: 门店设置与备份 (Store Basic Config, Backup/Restore & Clear Demo)
 * ========================================================================= */
export async function renderSettingsView() {
  const root = document.getElementById("view-root");
  if (!root) return;

  const canCfgEdit = hasPerm("settings:edit");
  const canCfgBackup = hasPerm("settings:backup");
  const [data, updStatus, healthDetail, whConfig, whLogsData] = await Promise.all([
    apiRequest("/api/settings"),
    apiRequest("/api/system/update/status").catch(() => null),
    apiRequest("/api/system/health-detail").catch(() => null),
    apiRequest("/api/system/webhook/config").catch(() => null),
    apiRequest("/api/system/webhook/logs").catch(() => null),
  ]);
  const s = data.settings;
  const upd = updStatus || {
    app_version: "4.1.0",
    is_git_repo: false,
    branch: s.update_branch || "main",
    local_commit_short: "未知",
    local_commit_date: "",
    dirty_files: [],
    repo_url: s.update_repo_url || "https://github.com/Meacle/fruit-shop-workbench",
    update_branch: s.update_branch || "main",
    update_proxy: s.update_proxy || "",
  };
  const dirtyCount = Array.isArray(upd.dirty_files) ? upd.dirty_files.length : 0;

  const backupRows = data.recent_backups.length
    ? data.recent_backups
        .map(
          (b) => `
        <tr>
          <td class="num text-xs font-semibold">${escapeHtml(b.name)}</td>
          <td class="text-right num text-xs">${fmtNum(b.size_kb, 1)} KB</td>
          <td class="num text-xs">${escapeHtml(b.created_at)}</td>
        </tr>`
        )
        .join("")
    : `<tr><td colspan="3" class="text-center py-6 text-xs" style="color: var(--ink-muted);">backups 目录暂无本地历史快照</td></tr>`;

  root.innerHTML = `
    <section class="view-enter flex flex-col gap-6">
      <div>
        <h2 class="text-2xl font-bold tracking-tight m-0">门店设置与备份</h2>
        <p class="text-xs mt-1 m-0" style="color: var(--ink-secondary);">
          本地单一事实源路径：<span class="num font-semibold">${escapeHtml(data.db_path)}</span> (当前体积 <span class="num">${data.db_size_kb} KB</span>)
        </p>
      </div>

      <div class="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <!-- Left: Store Basic Parameters Only -->
        <form id="settings-form" class="panel p-6 xl:col-span-6 flex flex-col gap-4">
          <h3 class="text-base font-bold m-0 pb-2.5 border-b" style="border-color: var(--border-subtle);">门店基础参数</h3>

          <div class="field-group">
            <label class="field-label" for="cfg-shop-name">门店名称 (显示于工作台与导出报表抬头)</label>
            <input id="cfg-shop-name" type="text" required class="field-input font-semibold" value="${escapeHtml(s.shop_name)}" />
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div class="field-group">
              <label class="field-label" for="cfg-rent">月房租摊销默认 (元)</label>
              <input id="cfg-rent" type="number" step="0.01" min="0" required class="field-input num" value="${s.default_rent}" />
            </div>
            <div class="field-group">
              <label class="field-label" for="cfg-elec">电费单价 (元/度)</label>
              <input id="cfg-elec" type="number" step="0.01" min="0" required class="field-input num" value="${s.elec_unit_price}" />
            </div>
            <div class="field-group">
              <label class="field-label" for="cfg-warn">周损耗率预警线 (%)</label>
              <input id="cfg-warn" type="number" step="0.5" min="1" max="50" required class="field-input num" value="${fmtNum(s.shrinkage_warn_ratio * 100, 1)}" />
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t" style="border-color: var(--border-subtle);">
            <div class="field-group">
              <label class="field-label" for="cfg-snack-yellow">零食临期黄标预警 (天)</label>
              <input id="cfg-snack-yellow" type="number" min="1" max="365" required class="field-input num" value="${s.snack_warn_yellow_days ?? 45}" />
            </div>
            <div class="field-group">
              <label class="field-label" for="cfg-snack-red">零食临期红标清仓 (天)</label>
              <input id="cfg-snack-red" type="number" min="1" max="365" required class="field-input num" value="${s.snack_warn_red_days ?? 30}" />
            </div>
          </div>

          <div class="field-group">
            <label class="field-label" for="cfg-mp-img">小程序导出默认主图链接 (无主图商品自动填充)</label>
            <input id="cfg-mp-img" type="text" class="field-input num text-xs" value="${escapeHtml(s.miniprogram_default_image_url || "")}" />
          </div>

          <p id="cfg-err" class="field-error hidden"></p>

          <div class="flex justify-end pt-2 ${canCfgEdit ? "" : "hidden"}">
            <button type="submit" class="btn btn-primary">保存门店基础参数</button>
          </div>
        </form>

        <!-- Right: SSOT Backup/Restore & Clear Demo Data -->
        <div class="xl:col-span-6 flex flex-col gap-5">
          <div class="panel p-6 flex flex-col gap-4">
            <div class="flex items-center justify-between">
              <h3 class="text-base font-bold m-0">单文件数据库备份与恢复</h3>
              <span class="badge badge-emerald">${icon("database", 13)} SQLite WAL</span>
            </div>
            <p class="text-xs m-0 leading-relaxed" style="color: var(--ink-secondary);">
              全店会员余额、打烊账单、果切配方与行情历史均保存于本地 <span class="num font-semibold">fruit_shop.db</span>。建议每周打烊后下载备份妥善留存。
            </p>
            <div class="flex flex-wrap gap-2 ${canCfgBackup ? "" : "hidden"}">
              <a href="/api/system/backup-db" class="btn btn-primary no-underline">
                ${icon("download", 15)}
                <span>导出下载 fruit_shop.db</span>
              </a>
              <button type="button" id="btn-local-snap" class="btn btn-outline">
                <span>生成本地快照至 backups/</span>
              </button>
            </div>

            <div class="pt-3 border-t ${canCfgBackup ? "" : "hidden"}" style="border-color: var(--border-subtle);">
              <div class="field-group">
                <label class="field-label" for="restore-db-file">从历史 .db 备份文件恢复账本（恢复前自动备份当前库）</label>
                <div class="flex items-center gap-2">
                  <input id="restore-db-file" type="file" accept=".db,.sqlite,.sqlite3" class="field-input text-xs" />
                  <button type="button" id="btn-restore-db" class="btn btn-outline">上传恢复</button>
                </div>
              </div>
            </div>

            <div class="data-table-wrap border rounded-lg" style="border-color: var(--border-subtle); max-height: 180px; overflow-y: auto;">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>本地快照文件名</th>
                    <th class="text-right">大小</th>
                    <th>备份时间</th>
                  </tr>
                </thead>
                <tbody>${backupRows}</tbody>
              </table>
            </div>
          </div>

          <div class="panel-redline p-6 flex flex-col gap-3.5 ${canCfgBackup ? "" : "hidden"}">
            <div class="flex items-center justify-between">
              <h3 class="text-base font-bold m-0" style="color: var(--crimson-ink);">演示数据清空与正式启用</h3>
              <span class="badge ${s.is_demo_data ? "badge-amber" : "badge-emerald"}">
                ${s.is_demo_data ? "当前为演示账本" : "当前为正式账本"}
              </span>
            </div>
            <p class="text-xs m-0 leading-relaxed" style="color: var(--crimson-ink);">
              点击下方按钮将清空全部演示会员、充消流水、打烊账单、进货批次与报损记录，保留门店基础参数，并在清空前自动备份至 <span class="num">backups/</span> 目录。
            </p>
            <div class="flex flex-wrap items-center gap-2.5 pt-1">
              <button type="button" id="btn-clear-demo" class="btn btn-danger">
                ${icon("trash", 15)}
                <span>清空演示数据，正式启用</span>
              </button>
              <button type="button" id="btn-reseed-demo" class="btn btn-outline">
                <span>重新载入演示数据</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- System Health & Auto Backup Panel (v4.1.0) -->
      ${healthDetail ? `
      <div class="panel p-6 flex flex-col gap-4">
        <div class="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b" style="border-color: var(--border-subtle);">
          <div class="flex items-center gap-2">
            <h3 class="text-base font-bold m-0">系统健康监控与每日自动备份</h3>
            <span class="badge badge-emerald">${escapeHtml(healthDetail.auto_backup_schedule || "每日 03:00 自动备份")}</span>
          </div>
          ${canCfgBackup ? `<button type="button" id="btn-run-auto-backup" class="btn btn-sm btn-primary">${icon("database", 14)}<span>立即触发自动备份</span></button>` : ""}
        </div>
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div class="kpi-card">
            <div class="kpi-label">数据库体积</div>
            <div class="kpi-value num">${fmtNum(healthDetail.db_size_kb, 1)} KB</div>
            <div class="text-[11px] num mt-1" style="color: var(--ink-muted);">${escapeHtml(healthDetail.db_file)}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">OA 凭证图片占用</div>
            <div class="kpi-value num">${fmtNum(healthDetail.upload_size_mb, 2)} MB</div>
            <div class="text-[11px] num mt-1" style="color: var(--ink-muted);">共 ${Number(healthDetail.upload_file_count || 0)} 张</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">备份快照数量</div>
            <div class="kpi-value num">${Number(healthDetail.auto_backup_count || 0)} 自动</div>
            <div class="text-[11px] num mt-1" style="color: var(--ink-muted);">手动/迁移备份 ${Number(healthDetail.manual_backup_count || 0)} 份</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">磁盘剩余空间</div>
            <div class="kpi-value num" style="color: ${healthDetail.disk_used_pct > 90 ? "var(--crimson-ink)" : "var(--emerald-ink)"};">${fmtNum(healthDetail.disk_free_gb, 1)} GB</div>
            <div class="text-[11px] num mt-1" style="color: var(--ink-muted);">已用 ${fmtNum(healthDetail.disk_used_pct, 1)}% / 总 ${fmtNum(healthDetail.disk_total_gb, 1)} GB</div>
          </div>
        </div>
        <div class="text-xs num" style="color: var(--ink-secondary);">
          最近一次自动备份：${healthDetail.last_auto_backup_at ? `${escapeHtml(healthDetail.last_auto_backup_at)}（${escapeHtml(healthDetail.last_auto_backup_file)}）` : "尚未触发自动备份，可点击右上角按钮立即生成"}
        </div>
      </div>
      ` : ""}

      <!-- Weather & Webhook Push Bot Panel (v4.1.0) -->
      ${whConfig ? `
      <div class="panel p-6 flex flex-col gap-4">
        <div class="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b" style="border-color: var(--border-subtle);">
          <div class="flex items-center gap-2">
            <h3 class="text-base font-bold m-0">天气坐标与 Webhook 机器人主动推送</h3>
            <span class="badge ${whConfig.webhook_enabled ? "badge-emerald" : "badge-neutral"}">${whConfig.webhook_enabled ? "已开启推送" : "未开启"}</span>
          </div>
          ${canCfgEdit ? `<button type="button" id="btn-wh-test" class="btn btn-sm btn-outline">${icon("message", 14)}<span>发送测试消息</span></button>` : ""}
        </div>
        <form id="wh-config-form" class="flex flex-col gap-3">
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div class="field-group">
              <label class="field-label">天气城市</label>
              <input id="wh-city" type="text" class="field-input" value="${escapeHtml(whConfig.weather_city || "常州")}" />
            </div>
            <div class="field-group">
              <label class="field-label">纬度 (lat)</label>
              <input id="wh-lat" type="number" step="0.0001" class="field-input num" value="${escapeHtml(whConfig.weather_lat ?? 31.8112)}" />
            </div>
            <div class="field-group">
              <label class="field-label">经度 (lon)</label>
              <input id="wh-lon" type="number" step="0.0001" class="field-input num" value="${escapeHtml(whConfig.weather_lon ?? 119.9741)}" />
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t" style="border-color: var(--border-subtle);">
            <div class="field-group">
              <label class="field-label">推送平台</label>
              <select id="wh-platform" class="field-input">
                <option value="wecom" ${whConfig.webhook_platform === "wecom" ? "selected" : ""}>企业微信 (Markdown)</option>
                <option value="feishu" ${whConfig.webhook_platform === "feishu" ? "selected" : ""}>飞书 (Text)</option>
                <option value="dingtalk" ${whConfig.webhook_platform === "dingtalk" ? "selected" : ""}>钉钉 (Markdown)</option>
              </select>
            </div>
            <div class="field-group sm:col-span-2">
              <label class="field-label">Webhook URL（异步发送，超时 5 秒，不阻塞主业务）</label>
              <input id="wh-url" type="url" class="field-input num text-xs" placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..." value="${escapeHtml(whConfig.webhook_url || "")}" />
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-4 text-xs">
            <label class="inline-flex items-center gap-2 cursor-pointer">
              <input id="wh-enabled" type="checkbox" ${whConfig.webhook_enabled ? "checked" : ""} />
              <span class="font-bold">启用 Webhook 推送</span>
            </label>
            <label class="inline-flex items-center gap-2 cursor-pointer">
              <input id="wh-on-apr" type="checkbox" ${whConfig.webhook_on_approval ? "checked" : ""} />
              <span>OA 报销/报损申请实时推送</span>
            </label>
            <label class="inline-flex items-center gap-2 cursor-pointer">
              <input id="wh-m-on" type="checkbox" ${whConfig.webhook_morning_enabled ? "checked" : ""} />
              <span>早报</span>
              <input id="wh-m-time" type="time" class="field-input num text-xs" style="width: 100px; padding: 3px 6px;" value="${escapeHtml(whConfig.webhook_morning_time || "08:00")}" />
            </label>
            <label class="inline-flex items-center gap-2 cursor-pointer">
              <input id="wh-e-on" type="checkbox" ${whConfig.webhook_evening_enabled ? "checked" : ""} />
              <span>晚报</span>
              <input id="wh-e-time" type="time" class="field-input num text-xs" style="width: 100px; padding: 3px 6px;" value="${escapeHtml(whConfig.webhook_evening_time || "22:00")}" />
            </label>
          </div>

          ${canCfgEdit ? `<div class="flex justify-end"><button type="submit" class="btn btn-primary">保存天气与推送配置</button></div>` : ""}
        </form>
        ${(whLogsData?.logs || []).length ? `
          <div class="table-scroll" style="max-height: 160px; overflow-y: auto;">
            <table class="data-table">
              <thead><tr><th>时间</th><th>场景</th><th>平台</th><th>状态</th><th>详情</th></tr></thead>
              <tbody>
                ${whLogsData.logs.slice(0, 10).map((lg) => `
                  <tr>
                    <td class="num text-xs">${escapeHtml(lg.created_at)}</td>
                    <td class="text-xs">${escapeHtml(lg.event_type)}</td>
                    <td class="text-xs">${escapeHtml(lg.platform)}</td>
                    <td><span class="badge ${lg.status === "ok" ? "badge-emerald" : "badge-crimson"}">${escapeHtml(lg.status)}</span></td>
                    <td class="text-xs">${escapeHtml(lg.detail || "-")}</td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
        ` : ""}
      </div>
      ` : ""}

      <!-- Hot Update Panel -->
      <div class="panel p-6 flex flex-col gap-4">
        <div class="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b" style="border-color: var(--border-subtle);">
          <div class="flex items-center gap-2">
            <h3 class="text-base font-bold m-0">版本管理与在线热更新</h3>
            <span class="badge badge-brand num">v${escapeHtml(upd.app_version)}</span>
            <span class="badge badge-neutral">${upd.is_git_repo ? "Git 快进模式" : "ZIP 覆盖模式"}</span>
          </div>
          <span class="text-xs num" style="color: var(--ink-muted);">
            当前提交：${escapeHtml(upd.local_commit_short)} (${escapeHtml(upd.branch)})${upd.local_commit_date ? ` · ${escapeHtml(upd.local_commit_date)}` : ""}
          </span>
        </div>

        <p class="text-xs m-0 leading-relaxed" style="color: var(--ink-secondary);">
          更新前系统会自动将 <span class="num font-semibold">fruit_shop.db</span> 备份至 <span class="num">backups/</span>，绝不覆盖账本数据或虚拟环境。更新完成后服务自动重启并刷新页面。
        </p>

        ${
          dirtyCount > 0
            ? `<div class="panel-amber px-4 py-2.5 text-xs leading-relaxed" style="color: var(--amber-ink);">
                检测到本地有 <strong>${dirtyCount}</strong> 项未提交改动（${escapeHtml(upd.dirty_files.slice(0, 4).join("、"))}${dirtyCount > 4 ? " 等" : ""}）。直接更新将被安全拦截，如需先保存改动再更新请勾选下方自动暂存选项。
              </div>`
            : ""
        }

        <form id="update-config-form" class="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div class="field-group md:col-span-5">
            <label class="field-label" for="upd-repo-url">GitHub 仓库地址</label>
            <input id="upd-repo-url" type="text" autocomplete="off" class="field-input num" value="${escapeHtml(upd.repo_url)}" placeholder="https://github.com/owner/repo" />
          </div>
          <div class="field-group md:col-span-2">
            <label class="field-label" for="upd-branch">跟踪分支</label>
            <input id="upd-branch" type="text" autocomplete="off" class="field-input num" value="${escapeHtml(upd.update_branch)}" placeholder="main" />
          </div>
          <div class="field-group md:col-span-3">
            <label class="field-label" for="upd-proxy">可选代理 (直连超时时填写)</label>
            <input id="upd-proxy" type="text" autocomplete="off" class="field-input num" value="${escapeHtml(upd.update_proxy)}" placeholder="如 http://127.0.0.1:7897" />
          </div>
          <div class="md:col-span-2 ${canCfgEdit ? "" : "hidden"}">
            <button type="submit" class="btn btn-outline w-full justify-center">保存更新配置</button>
          </div>
        </form>

        <div class="flex flex-wrap items-center justify-between gap-3 pt-1">
          <label class="flex items-center gap-2 text-xs font-medium cursor-pointer" style="color: var(--ink-secondary);">
            <input id="upd-allow-stash" type="checkbox" />
            <span>若存在本地未提交改动，更新前自动暂存至 git stash</span>
          </label>
          <div class="flex flex-wrap items-center gap-2">
            <button type="button" id="btn-upd-check" class="btn btn-outline">
              ${icon("refresh", 15)}
              <span>检查新版本</span>
            </button>
            <button type="button" id="btn-upd-apply" class="btn btn-primary ${canCfgBackup ? "" : "hidden"}">
              ${icon("download", 15)}
              <span>一键热更新并重启</span>
            </button>
          </div>
        </div>

        <div id="upd-result-box" class="hidden p-3.5 rounded-lg text-xs leading-relaxed" style="background: var(--bg-subtle); color: var(--ink-primary);"></div>
      </div>
    </section>
  `;

  root.querySelector("#settings-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = root.querySelector("#cfg-err");
    errEl?.classList.add("hidden");
    try {
      await apiRequest("/api/settings", {
        method: "PUT",
        body: {
          shop_name: root.querySelector("#cfg-shop-name").value,
          default_rent: Number(root.querySelector("#cfg-rent").value || 833),
          elec_unit_price: Number(root.querySelector("#cfg-elec").value || 0.7),
          shrinkage_warn_ratio: Number(root.querySelector("#cfg-warn").value || 10) / 100.0,
          snack_warn_yellow_days: Number(root.querySelector("#cfg-snack-yellow").value || 45),
          snack_warn_red_days: Number(root.querySelector("#cfg-snack-red").value || 30),
          miniprogram_default_image_url: root.querySelector("#cfg-mp-img").value.trim(),
        },
      });
      toast("门店基础参数已保存生效", "ok");
      await refreshGlobalMeta();
      await renderSettingsView();
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
    }
  });

  root.querySelector("#btn-local-snap")?.addEventListener("click", async () => {
    try {
      const res = await apiRequest("/api/system/create-local-backup", { method: "POST" });
      toast(`已生成本地数据库快照：${res.filename}`, "ok");
      await renderSettingsView();
    } catch (err) {
      toast(err.message, "error");
    }
  });

  root.querySelector("#btn-restore-db")?.addEventListener("click", async () => {
    const fileInp = root.querySelector("#restore-db-file");
    const file = fileInp?.files?.[0];
    if (!file) {
      toast("请先选择要恢复的 .db 备份文件", "warn");
      return;
    }
    const fd = new FormData();
    fd.append("file", file);
    try {
      const res = await apiRequest("/api/system/restore-db", { method: "POST", body: fd });
      toast(res.message, "ok");
      await refreshGlobalMeta();
      await renderSettingsView();
    } catch (err) {
      toast(err.message, "error");
    }
  });

  root.querySelector("#btn-clear-demo")?.addEventListener("click", () => {
    openModal(
      "确认清空演示数据并正式启用账本",
      `
      <div class="flex flex-col gap-4">
        <div class="text-sm leading-relaxed">
          此操作将清空全部会员余额、充消记录、每日打烊账单、进货批次与报损流水，切换为<strong>零余额正式经营账本</strong>。系统将在清空前自动备份当前数据库至 <span class="num">backups/</span> 目录。
        </div>
        <label class="flex items-center gap-2 text-xs font-semibold cursor-pointer">
          <input id="keep-market-chk" type="checkbox" checked />
          <span>保留已抓取的凌家塘批发市场果品行情缓存（推荐保留）</span>
        </label>
        <label class="flex items-center gap-2 text-xs font-semibold cursor-pointer">
          <input id="keep-recipes-chk" type="checkbox" checked />
          <span>保留果切成本核算多拼配方库（推荐保留）</span>
        </label>
        <div class="flex justify-end gap-2 pt-2">
          <button type="button" id="clr-cancel" class="btn btn-outline">取消</button>
          <button type="button" id="clr-confirm" class="btn btn-danger">确认清空，正式启用</button>
        </div>
      </div>
      `,
      "480px"
    );
    document.getElementById("clr-cancel")?.addEventListener("click", closeModal);
    document.getElementById("clr-confirm")?.addEventListener("click", async () => {
      const keepMarket = Boolean(document.getElementById("keep-market-chk")?.checked);
      const keepRecipes = Boolean(document.getElementById("keep-recipes-chk")?.checked);
      try {
        const res = await apiRequest("/api/system/clear-demo", {
          method: "POST",
          body: { keep_market_prices: keepMarket, keep_recipes: keepRecipes },
        });
        closeModal();
        toast(res.message, "ok", 5500);
        await refreshGlobalMeta();
        await navigateTo("dashboard");
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  root.querySelector("#btn-reseed-demo")?.addEventListener("click", async () => {
    try {
      const res = await apiRequest("/api/system/reseed-demo", { method: "POST" });
      toast(res.message, "ok");
      state.bomInitialized = false;
      await refreshGlobalMeta();
      await navigateTo("dashboard");
    } catch (err) {
      toast(err.message, "error");
    }
  });

  const updResultBox = root.querySelector("#upd-result-box");
  const showUpdResult = (msg, tone = "neutral") => {
    if (!updResultBox) return;
    updResultBox.classList.remove("hidden");
    const badgeCls = tone === "ok" ? "badge-emerald" : tone === "warn" ? "badge-amber" : tone === "error" ? "badge-crimson" : "badge-neutral";
    const label = tone === "ok" ? "已就绪" : tone === "warn" ? "有更新" : tone === "error" ? "异常" : "提示";
    updResultBox.innerHTML = `<div class="flex flex-wrap items-center gap-2"><span class="badge ${badgeCls}">${label}</span><span>${escapeHtml(msg)}</span></div>`;
  };

  root.querySelector("#update-config-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await apiRequest("/api/system/update/config", {
        method: "PUT",
        body: {
          update_repo_url: root.querySelector("#upd-repo-url").value.trim(),
          update_branch: root.querySelector("#upd-branch").value.trim(),
          update_proxy: root.querySelector("#upd-proxy").value.trim(),
        },
      });
      toast("热更新配置已保存", "ok");
      showUpdResult("已保存仓库地址、分支与代理配置。", "ok");
    } catch (err) {
      toast(err.message, "error");
      showUpdResult(err.message, "error");
    }
  });

  root.querySelector("#btn-upd-check")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await apiRequest("/api/system/update/check");
      if (!res.ok) {
        showUpdResult(res.message || "检查失败", "error");
      } else if (res.has_update) {
        showUpdResult(res.message, "warn");
      } else {
        showUpdResult(res.message, "ok");
      }
    } catch (err) {
      showUpdResult(err.message || "检查新版本失败", "error");
    } finally {
      btn.disabled = false;
    }
  });

  root.querySelector("#btn-upd-apply")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const allowStash = Boolean(root.querySelector("#upd-allow-stash")?.checked);
    btn.disabled = true;
    const oldHtml = btn.innerHTML;
    btn.textContent = "正在备份并拉取更新...";
    try {
      const res = await apiRequest("/api/system/update/apply", {
        method: "POST",
        body: { allow_stash: allowStash },
      });
      toast(res.message, "ok", 6000);
      showUpdResult(res.message, "ok");
      if (res.restarting) {
        let attempts = 0;
        const pollRestart = async () => {
          attempts += 1;
          try {
            const h = await fetch("/api/health", { cache: "no-store" });
            if (h.ok && attempts >= 2) {
              window.location.reload();
              return;
            }
          } catch (_) {
            // waiting for server restart
          }
          if (attempts < 25) {
            setTimeout(pollRestart, 1000);
          } else {
            showUpdResult("更新已完成，但自动重连超时。请手动刷新页面或查看终端窗口状态。", "warn");
            btn.innerHTML = oldHtml;
            btn.disabled = false;
          }
        };
        setTimeout(pollRestart, 1200);
      } else {
        btn.innerHTML = oldHtml;
        btn.disabled = false;
      }
    } catch (err) {
      toast(err.message, "error", 5500);
      showUpdResult(err.message || "热更新失败", "error");
      btn.innerHTML = oldHtml;
      btn.disabled = false;
    }
  });

  root.querySelector("#btn-run-auto-backup")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await apiRequest("/api/system/auto-backup/run", { method: "POST" });
      toast(`自动备份完成：${res.file_name}（${res.size_kb} KB，清理过期 ${res.pruned_count} 份）`, "ok", 5000);
      await renderSettingsView();
    } catch (err) {
      toast(err.message || "触发自动备份失败", "error");
      btn.disabled = false;
    }
  });

  root.querySelector("#wh-config-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await apiRequest("/api/system/webhook/config", {
        method: "PUT",
        body: {
          weather_city: root.querySelector("#wh-city").value.trim() || "常州",
          weather_lat: Number(root.querySelector("#wh-lat").value || 31.8112),
          weather_lon: Number(root.querySelector("#wh-lon").value || 119.9741),
          webhook_platform: root.querySelector("#wh-platform").value,
          webhook_url: root.querySelector("#wh-url").value.trim(),
          webhook_enabled: Boolean(root.querySelector("#wh-enabled").checked),
          webhook_on_approval: Boolean(root.querySelector("#wh-on-apr").checked),
          webhook_morning_enabled: Boolean(root.querySelector("#wh-m-on").checked),
          webhook_morning_time: root.querySelector("#wh-m-time").value || "08:00",
          webhook_evening_enabled: Boolean(root.querySelector("#wh-e-on").checked),
          webhook_evening_time: root.querySelector("#wh-e-time").value || "22:00",
        },
      });
      toast("已保存天气坐标与 Webhook 推送配置", "ok");
      await renderSettingsView();
    } catch (err) {
      toast(err.message || "保存失败", "error");
    }
  });

  root.querySelector("#btn-wh-test")?.addEventListener("click", async () => {
    try {
      const res = await apiRequest("/api/system/webhook/test", {
        method: "POST",
        body: {
          webhook_platform: root.querySelector("#wh-platform")?.value || "wecom",
          webhook_url: root.querySelector("#wh-url")?.value.trim() || "",
        },
      });
      toast(res.ok ? "测试消息发送成功！" : `发送未成功：${res.detail}`, res.ok ? "ok" : "warn", 5000);
      await renderSettingsView();
    } catch (err) {
      toast(err.message || "测试发送失败", "error");
    }
  });
}
