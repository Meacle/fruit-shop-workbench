import { apiRequest, escapeHtml, fmtMoney, fmtNum } from "/static/js/api.js";
import { icon } from "/static/js/icons.js";
import { closeModal, navigateTo, openModal, refreshGlobalMeta, state, toast, todayIso } from "/static/js/state.js";

/* =========================================================================
 * MODULE 4: 每日打烊一键对账 (QR-Code Daily Settlement - Neutral Initial State)
 * ========================================================================= */
export async function renderSettlementView() {
  const root = document.getElementById("view-root");
  if (!root) return;

  const [preview, historyData] = await Promise.all([
    apiRequest(`/api/settlements/preview?settle_date=${encodeURIComponent(state.settlementDate)}`),
    apiRequest("/api/settlements?limit=30"),
  ]);

  const dayTxRows = preview.day_transactions.length
    ? preview.day_transactions
        .map((t) => {
          const isRec = t.tx_type === "RECHARGE";
          return `
            <tr>
              <td class="font-semibold">${escapeHtml(t.member_name)}</td>
              <td><span class="badge ${isRec ? "badge-amber" : "badge-emerald"}">${isRec ? "充卡入负债" : "刷卡核销"}</span></td>
              <td class="text-right num font-bold">${fmtMoney(t.amount)}</td>
              <td class="text-xs">${escapeHtml(t.payment_method || "-")}</td>
              <td class="text-xs" style="color: var(--ink-muted);">${escapeHtml(t.note || "-")}</td>
            </tr>`;
        })
        .join("")
    : `<tr><td colspan="5" class="text-center py-6 text-xs" style="color: var(--ink-muted);">该营业日无会员充卡或核销流水</td></tr>`;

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
          <td class="text-right num font-semibold">${fmtMoney(s.total_cash_in)}</td>
          <td class="text-right num" style="color: var(--amber-ink);">-${fmtMoney(s.member_recharge_total)}</td>
          <td class="text-right num">${fmtMoney(s.walkin_revenue)}</td>
          <td class="text-right num" style="color: var(--emerald-ink);">+${fmtMoney(s.member_consume_total)}</td>
          <td class="text-right num font-bold" style="color: var(--emerald-ink);">${fmtMoney(s.true_total_revenue)}</td>
          <td class="text-xs">${escapeHtml(s.operator)}</td>
        </tr>`
        )
        .join("")
    : `<tr><td colspan="10" class="text-center py-8 text-xs" style="color: var(--ink-muted);">暂无历史打烊对账记录</td></tr>`;

  root.innerHTML = `
    <section class="view-enter flex flex-col gap-6">
      <div class="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 class="text-2xl font-bold tracking-tight m-0">每日打烊一键对账</h2>
          <p class="text-xs mt-1 m-0" style="color: var(--ink-secondary);">
            适配“安卓平板 + 支付宝碰一碰 / 微信收款码”纯二维码收银：只需填入 3 个收款总额，自动剥离充卡负债并核算真实营收
          </p>
        </div>
        <div class="flex items-center gap-2">
          <span class="badge ${preview.exists ? "badge-emerald" : "badge-neutral"}">
            ${preview.exists ? `${escapeHtml(preview.settle_date)} 已完成打烊归档` : `${escapeHtml(preview.settle_date)} 待录入今日收款`}
          </span>
        </div>
      </div>

      ${
        preview.needs_resync
          ? `<div class="panel-amber p-3.5 text-xs font-semibold" style="color: var(--amber-ink);">
              提示：该日期在打烊后发生过会员流水变动，请核对下方三端收款总额并点击【保存当日打烊对账单】完成重新同步。
            </div>`
          : ""
      }

      <!-- Asymmetric 5/7 Split -->
      <div class="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <form id="settle-form" class="panel p-6 xl:col-span-5 flex flex-col gap-4" novalidate>
          <div class="flex items-center justify-between pb-3 border-b" style="border-color: var(--border-subtle);">
            <h3 class="text-base font-bold m-0">三端外部收款总额录入</h3>
            <span class="text-xs num" style="color: var(--ink-muted);">不含会员余额扣款</span>
          </div>

          <div class="field-group">
            <label class="field-label" for="st-date">对账营业日期</label>
            <input id="st-date" type="date" required class="field-input num font-semibold" value="${escapeHtml(preview.settle_date)}" />
          </div>

          <div class="field-group">
            <label class="field-label" for="st-alipay">1. 支付宝碰一碰 / 收款码总入账 (元)</label>
            <input id="st-alipay" type="number" step="0.01" min="0" class="field-input num text-base font-bold" value="${preview.exists ? preview.alipay_in : ""}" placeholder="对照支付宝商家账单日汇总填入" />
          </div>

          <div class="field-group">
            <label class="field-label" for="st-wechat">2. 微信收款二维码总入账 (元)</label>
            <input id="st-wechat" type="number" step="0.01" min="0" class="field-input num text-base font-bold" value="${preview.exists ? preview.wechat_in : ""}" placeholder="对照微信收款商业版日汇总填入" />
          </div>

          <div class="field-group">
            <label class="field-label" for="st-cash">3. 现金抽屉实收净增额 (元)</label>
            <input id="st-cash" type="number" step="0.01" min="0" class="field-input num text-base font-bold" value="${preview.exists ? preview.cash_in : ""}" placeholder="无现金收款可留空或填 0" />
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div class="field-group">
              <label class="field-label" for="st-operator">打烊核对人</label>
              <input id="st-operator" type="text" class="field-input" value="${escapeHtml(preview.operator || "店长")}" />
            </div>
            <div class="field-group">
              <label class="field-label" for="st-note">异常天气或促销备注</label>
              <input id="st-note" type="text" class="field-input" value="${escapeHtml(preview.note || "")}" placeholder="选填" />
            </div>
          </div>

          <p id="st-submit-err" class="field-error hidden"></p>

          <button type="submit" id="st-submit-btn" class="btn btn-primary w-full justify-center h-10 text-sm">
            ${icon("check", 16)}
            <span>确认无误，保存当日打烊对账单</span>
          </button>
        </form>

        <!-- Right: Neutral Pending State vs Live Stripping vs Redline Interception -->
        <div class="xl:col-span-7 flex flex-col gap-5">
          <!-- Neutral Pending Prompt (Shown only when unopened & no input typed yet) -->
          <div id="st-pending-banner" class="panel p-4 flex items-start gap-3 hidden" style="background: var(--bg-subtle);">
            <span style="color: var(--brand-orange);" class="mt-0.5">${icon("clock", 18)}</span>
            <div class="text-xs leading-relaxed" style="color: var(--ink-secondary);">
              <div class="text-sm font-bold" style="color: var(--ink-primary);">待录入今日三端收款总额</div>
              <div class="mt-1">系统已自动拉取当日会员充卡 <strong class="num">${fmtMoney(preview.member_recharge_total)}</strong> 与刷卡核销 <strong class="num">${fmtMoney(preview.member_consume_total)}</strong>。请在左侧填入支付宝、微信收款码及现金总额，实时完成剥离核算。</div>
            </div>
          </div>

          <!-- Redline Interception Alert Box (Only triggered when user actually entered numbers or submitted AND total < recharge) -->
          <div id="st-redline-alert" class="panel-redline p-4 hidden">
            <div class="flex items-start gap-3">
              <span style="color: var(--crimson-ink);" class="mt-0.5">${icon("alert", 18)}</span>
              <div class="text-xs leading-relaxed" style="color: var(--crimson-ink);">
                <div class="text-sm font-bold">防呆红线拦截：外部总收款小于当日会员充卡总额</div>
                <div id="st-redline-detail" class="mt-1 font-semibold num"></div>
                <div class="mt-1">请核查：(1) 是否漏填了微信或支付宝某一边收款总额；(2) 会员充卡资金是否误扫入了个人私人账户。修正后方可保存。</div>
              </div>
            </div>
          </div>

          <!-- Calculation Waterfall -->
          <div class="panel p-6 flex flex-col gap-4">
            <div class="flex items-center justify-between">
              <h3 class="text-base font-bold m-0">自动剥离与真实营收核算过程</h3>
              <span class="text-xs" style="color: var(--ink-muted);">实时联动会员账本</span>
            </div>

            <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div class="p-3.5 rounded-lg" style="background: var(--bg-subtle);">
                <div class="text-xs" style="color: var(--ink-secondary);">当日三端总收款 (支付宝+微信+现金)</div>
                <div id="calc-total-cash" class="text-2xl font-bold num mt-1">待录入</div>
              </div>
              <div class="p-3.5 rounded-lg" style="background: var(--bg-subtle);">
                <div class="text-xs" style="color: var(--amber-ink);">减：当日会员充卡总额 (${preview.recharge_count} 笔负债剥离)</div>
                <div id="calc-recharge" class="text-2xl font-bold num mt-1" style="color: var(--amber-ink);">
                  -${fmtMoney(preview.member_recharge_total)}
                </div>
              </div>
            </div>

            <div class="p-4 rounded-lg border flex items-center justify-between" style="border-color: var(--border-strong); background: var(--bg-surface);">
              <div>
                <div class="text-xs font-semibold" style="color: var(--ink-secondary);">等于：当日真实散客营收</div>
                <div class="text-xs mt-0.5" style="color: var(--ink-muted);">当日总收款 - 当日会员充卡总额</div>
              </div>
              <div id="calc-walkin" class="text-2xl font-bold num">待录入</div>
            </div>

            <div class="p-3.5 rounded-lg flex items-center justify-between" style="background: var(--bg-subtle);">
              <div>
                <div class="text-xs font-semibold" style="color: var(--emerald-ink);">加：当日会员刷卡核销总额 (${preview.consume_count} 笔权责确认)</div>
                <div class="text-xs mt-0.5" style="color: var(--ink-muted);">从会员储值余额扣款消费</div>
              </div>
              <div id="calc-consume" class="text-xl font-bold num" style="color: var(--emerald-ink);">
                +${fmtMoney(preview.member_consume_total)}
              </div>
            </div>

            <div id="calc-true-box" class="panel-emerald p-4 flex items-center justify-between">
              <div>
                <div class="text-sm font-bold" style="color: var(--emerald-ink);">当日真实总营收 (计入月度经营损益表)</div>
                <div class="text-xs mt-0.5" style="color: var(--emerald-ink);">当日真实散客营收 + 当日会员核销总额</div>
              </div>
              <div id="calc-true-total" class="text-3xl font-bold num" style="color: var(--emerald-ink);">待录入</div>
            </div>
          </div>

          <!-- Same-day Member Transactions Cross-Check -->
          <div class="panel overflow-hidden">
            <div class="px-5 py-3 border-b flex items-center justify-between" style="border-color: var(--border-subtle);">
              <span class="text-xs font-bold">当日已录入会员充卡与核销明细核对 (${escapeHtml(preview.settle_date)})</span>
              <button type="button" id="st-jump-members" class="btn btn-sm btn-outline">补录会员充消</button>
            </div>
            <div class="data-table-wrap" style="max-height: 220px; overflow-y: auto;">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>会员</th>
                    <th>类型</th>
                    <th class="text-right">金额</th>
                    <th>收款/扣款方式</th>
                    <th>备注</th>
                  </tr>
                </thead>
                <tbody>${dayTxRows}</tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      <!-- Historical Settlements Table -->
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
                <th class="text-right">支付宝入账</th>
                <th class="text-right">微信码入账</th>
                <th class="text-right">现金入账</th>
                <th class="text-right">三端总收款</th>
                <th class="text-right">剥离会员充卡</th>
                <th class="text-right">散客真实营收</th>
                <th class="text-right">加会员核销</th>
                <th class="text-right">当日真实总营收</th>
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
  const submitBtn = root.querySelector("#st-submit-btn");
  const pendingBanner = root.querySelector("#st-pending-banner");
  const alertBox = root.querySelector("#st-redline-alert");
  const alertDetail = root.querySelector("#st-redline-detail");
  const errEl = root.querySelector("#st-submit-err");

  const rechargeTotal = Number(preview.member_recharge_total || 0);
  const consumeTotal = Number(preview.member_consume_total || 0);
  let submitAttempted = false;

  const recomputeLive = () => {
    const rawA = aliInp.value.trim();
    const rawW = wxInp.value.trim();
    const rawC = cashInp.value.trim();
    const hasAnyInput = rawA !== "" || rawW !== "" || rawC !== "" || preview.exists;

    const a = Math.max(0, Number(rawA || 0));
    const w = Math.max(0, Number(rawW || 0));
    const c = Math.max(0, Number(rawC || 0));
    const totalCash = Math.round((a + w + c) * 100) / 100;

    const totalCashEl = root.querySelector("#calc-total-cash");
    const walkinEl = root.querySelector("#calc-walkin");
    const trueTotalEl = root.querySelector("#calc-true-total");

    // 初始空状态（未打烊且尚未输入任何金额，也未点击提交）：展示中性“待录入今日收款”状态，不弹红色拦截！
    if (!hasAnyInput && !submitAttempted) {
      pendingBanner?.classList.remove("hidden");
      alertBox?.classList.add("hidden");
      totalCashEl.textContent = "待录入";
      totalCashEl.style.color = "var(--ink-muted)";
      walkinEl.textContent = "待录入";
      walkinEl.style.color = "var(--ink-muted)";
      trueTotalEl.textContent = "待录入";
      if (submitBtn) submitBtn.disabled = false;
      return;
    }

    pendingBanner?.classList.add("hidden");
    totalCashEl.textContent = fmtMoney(totalCash);
    totalCashEl.style.color = "var(--ink-primary)";

    // 仅当用户实际输入了金额或点击了提交，且 总收款 < 当日充卡额 时，触发红色防呆拦截
    if (totalCash + 1e-6 < rechargeTotal) {
      const diff = rechargeTotal - totalCash;
      alertBox?.classList.remove("hidden");
      if (alertDetail) {
        alertDetail.textContent = `当前三端总收款 ${fmtMoney(totalCash)} < 当日会员充卡总额 ${fmtMoney(rechargeTotal)}，差额缺口 ${fmtMoney(diff)}。`;
      }
      walkinEl.textContent = "拦截异常";
      walkinEl.style.color = "var(--crimson-ink)";
      trueTotalEl.textContent = "待修正收款";
      if (submitBtn) submitBtn.disabled = true;
    } else {
      alertBox?.classList.add("hidden");
      errEl?.classList.add("hidden");
      const walkin = totalCash - rechargeTotal;
      const trueRev = walkin + consumeTotal;
      walkinEl.textContent = fmtMoney(walkin);
      walkinEl.style.color = "var(--ink-primary)";
      trueTotalEl.textContent = fmtMoney(trueRev);
      if (submitBtn) submitBtn.disabled = false;
    }
  };

  [aliInp, wxInp, cashInp].forEach((el) =>
    el?.addEventListener("input", () => {
      submitAttempted = false;
      recomputeLive();
    })
  );
  recomputeLive();

  root.querySelector("#st-date")?.addEventListener("change", (e) => {
    state.settlementDate = e.target.value || todayIso();
    renderSettlementView();
  });

  root.querySelector("#st-jump-members")?.addEventListener("click", () => navigateTo("members"));

  root.querySelectorAll("[data-load-sdate]").forEach((tr) => {
    tr.addEventListener("click", () => {
      state.settlementDate = tr.dataset.loadSdate;
      renderSettlementView();
    });
  });

  root.querySelector("#settle-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    submitAttempted = true;
    errEl?.classList.add("hidden");

    const a = Math.max(0, Number(aliInp.value || 0));
    const w = Math.max(0, Number(wxInp.value || 0));
    const c = Math.max(0, Number(cashInp.value || 0));
    const totalCash = Math.round((a + w + c) * 100) / 100;

    if (totalCash + 1e-6 < rechargeTotal) {
      recomputeLive();
      toast("防呆红线拦截：三端收款总额小于当日会员充卡总额，请核查后修正", "error");
      return;
    }

    try {
      const saved = await apiRequest("/api/settlements", {
        method: "POST",
        body: {
          settle_date: root.querySelector("#st-date").value,
          alipay_in: a,
          wechat_in: w,
          cash_in: c,
          operator: root.querySelector("#st-operator").value,
          note: root.querySelector("#st-note").value,
        },
      });
      toast(`已完成 ${saved.settle_date} 打烊对账归档，当日真实总营收 ${fmtMoney(saved.true_total_revenue)}`, "ok");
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
 * MODULE 5: 动态毛利定价器、鲜度报损与月度经营损益表 (P&L)
 * ========================================================================= */
export async function renderOperationsView() {
  const root = document.getElementById("view-root");
  if (!root) return;

  root.innerHTML = `
    <section class="view-enter flex flex-col gap-5">
      <div class="flex flex-wrap items-end justify-between gap-4 no-print">
        <div>
          <h2 class="text-2xl font-bold tracking-tight m-0">动态毛利定价、鲜度报损与月度损益</h2>
          <p class="text-xs mt-1 m-0" style="color: var(--ink-secondary);">
            散装鲜果与零食礼盒分离算价、临期鲜果防损清仓、月度经营损益表一键导出与打印
          </p>
        </div>
        <div class="seg-bar" role="tablist">
          <button type="button" class="seg-tab ${state.opsTab === "pricing" ? "active" : ""}" data-ops-tab="pricing">1. 动态毛利定价器</button>
          <button type="button" class="seg-tab ${state.opsTab === "inventory" ? "active" : ""}" data-ops-tab="inventory">2. 进货批次与临期报损</button>
          <button type="button" class="seg-tab ${state.opsTab === "pnl" ? "active" : ""}" data-ops-tab="pnl">3. 月度经营损益表 (P&L)</button>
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
  if (state.opsTab === "pricing") {
    await renderPricingSubView(slot);
  } else if (state.opsTab === "inventory") {
    await renderInventorySubView(slot);
  } else {
    await renderPnlSubView(slot);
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
  const data = await apiRequest(`/api/inventory/batches?${q.toString()}`);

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
          <td class="text-right num">${fmtMoney(b.unit_cost)}/${escapeHtml(b.unit)}</td>
          <td class="text-right num font-semibold">${fmtMoney(b.estimated_value)}</td>
          <td class="text-xs font-medium" style="color: var(--amber-ink);">${escapeHtml(b.advice)}</td>
          <td class="text-right">
            <div class="inline-flex gap-1.5">
              <button type="button" class="btn btn-sm btn-emerald" data-clear-batch="${b.id}" data-bname="${escapeHtml(b.item_name)}" data-brem="${b.remaining_qty}" data-bunit="${escapeHtml(b.unit)}">
                切果盘/售罄
              </button>
              <button type="button" class="btn btn-sm btn-danger" data-shrink-batch="${b.id}" data-bname="${escapeHtml(b.item_name)}" data-brem="${b.remaining_qty}" data-bcost="${b.unit_cost}" data-bunit="${escapeHtml(b.unit)}">
                烂果报损
              </button>
            </div>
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
              <td class="text-right num">${fmtMoney(b.unit_cost)}</td>
              <td class="text-right num">${fmtMoney(b.total_cost)}</td>
              <td class="num text-xs">${escapeHtml(b.purchase_date)}</td>
              <td class="num text-xs">${escapeHtml(b.expiry_date)} ${expBadge}</td>
              <td class="text-right">
                ${
                  b.status === "ACTIVE" && b.remaining_qty > 0.001
                    ? `<div class="inline-flex gap-1.5">
                        <button type="button" class="btn btn-sm btn-outline" data-clear-batch="${b.id}" data-bname="${escapeHtml(b.item_name)}" data-brem="${b.remaining_qty}" data-bunit="${escapeHtml(b.unit)}">核销出清</button>
                        <button type="button" class="btn btn-sm btn-danger" data-shrink-batch="${b.id}" data-bname="${escapeHtml(b.item_name)}" data-brem="${b.remaining_qty}" data-bcost="${b.unit_cost}" data-bunit="${escapeHtml(b.unit)}">烂果报损</button>
                      </div>`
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
          (s) => `
        <tr>
          <td class="num text-xs">${escapeHtml(s.loss_date)}</td>
          <td class="font-semibold">${escapeHtml(s.item_name)}</td>
          <td class="text-right num">${fmtNum(s.loss_qty, 2)}</td>
          <td class="text-right num">${fmtMoney(s.unit_cost)}</td>
          <td class="text-right num font-bold" style="color: var(--crimson-ink);">${fmtMoney(s.loss_amount)}</td>
          <td class="text-xs" style="color: var(--ink-secondary);">${escapeHtml(s.reason || "-")}</td>
        </tr>`
        )
        .join("")
    : `<tr><td colspan="6" class="text-center py-6 text-xs" style="color: var(--ink-muted);">暂无烂果报损记录</td></tr>`;

  slot.innerHTML = `
    <div class="flex flex-col gap-5">
      <div class="panel-amber overflow-hidden">
        <div class="px-5 py-3.5 border-b flex flex-wrap items-center justify-between gap-2" style="border-color: var(--amber-border);">
          <div class="flex items-center gap-2">
            <span style="color: var(--amber-ink);">${icon("alert", 17)}</span>
            <h3 class="text-sm font-bold m-0" style="color: var(--amber-ink);">今日临期清仓清单（优先切果盘或晚市特惠出清）</h3>
          </div>
          <span class="badge badge-amber num">${data.expiring_clearance.length} 批预警</span>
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
        <form id="new-batch-form" class="panel p-5 xl:col-span-4 flex flex-col gap-3.5">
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

        <div class="panel xl:col-span-8 overflow-hidden">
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
          <a href="/api/pnl/export-csv?month=${encodeURIComponent(pnl.month)}" class="btn btn-outline no-underline">
            ${icon("download", 15)}
            <span>导出月度损益 CSV</span>
          </a>
          <button type="button" id="pnl-print-btn" class="btn btn-primary">
            ${icon("printer", 15)}
            <span>打印月度损益报表</span>
          </button>
        </div>
      </div>

      <!-- Asymmetric 5/7 Grid -->
      <div class="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <form id="pnl-exp-form" class="panel p-6 xl:col-span-5 flex flex-col gap-3.5 no-print">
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
        <div class="xl:col-span-7 flex flex-col gap-5">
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
                  <span class="font-bold">1. 本月真实总营收 (权责发生制/核销制)</span>
                  <div class="text-xs num mt-0.5" style="color: var(--ink-muted);">
                    散客真实营收 ${fmtMoney(pnl.revenue.walkin_revenue)} + 会员刷卡核销 ${fmtMoney(pnl.revenue.member_consume)}
                    (附：同期总收款现金流 ${fmtMoney(pnl.revenue.total_cash_in)})
                  </div>
                </div>
                <span class="num font-bold text-base" style="color: var(--emerald-ink);">${fmtMoney(pnl.revenue.true_revenue)}</span>
              </div>

              <div class="py-3 flex items-center justify-between">
                <div>
                  <span class="font-semibold">2. 减：本月进货及包材总成本</span>
                  <div class="text-xs num mt-0.5" style="color: var(--ink-muted);">
                    水果 ${fmtMoney(pnl.purchase_cost.by_category["水果"])} / 果切 ${fmtMoney(pnl.purchase_cost.by_category["果切"])} / 零食 ${fmtMoney(pnl.purchase_cost.by_category["零食"])} / 包材 ${fmtMoney(pnl.purchase_cost.by_category["包材"])}
                  </div>
                </div>
                <span class="num font-semibold">-${fmtMoney(pnl.purchase_cost.total)}</span>
              </div>

              <div class="py-3 flex items-center justify-between">
                <div>
                  <span class="font-semibold">3. 减：本月烂果报损金额</span>
                  <div class="text-xs mt-0.5" style="color: var(--ink-muted);">按各批次实际进货单价自动折算</div>
                </div>
                <span class="num font-semibold" style="color: var(--crimson-ink);">-${fmtMoney(pnl.shrinkage_loss)}</span>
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

            <div class="panel-redline p-3.5 text-xs leading-relaxed" style="color: var(--crimson-ink);">
              <strong>备付金安全留存提示：</strong>当前全店未消费会员卡总负债 <span class="num font-bold">${fmtMoney(pnl.prepaid_liability)}</span>，
              账户须始终留足 <strong>65% 进货备付金红线 (<span class="num">${fmtMoney(pnl.reserve_redline)}</span>)</strong>，专款保障日常鲜果采购与会员消费兑付。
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

  const [data, updStatus] = await Promise.all([
    apiRequest("/api/settings"),
    apiRequest("/api/system/update/status").catch(() => null),
  ]);
  const s = data.settings;
  const upd = updStatus || {
    app_version: "2.1.0",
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

          <div class="p-3.5 rounded-lg text-xs leading-relaxed" style="background: var(--bg-subtle); color: var(--ink-secondary);">
            说明：会员预付卡 <strong>65% 进货备付金红线</strong> 为系统核心防呆风控规则，始终自动执行以保障鲜果采购资金安全。
          </div>

          <p id="cfg-err" class="field-error hidden"></p>

          <div class="flex justify-end pt-2">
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
            <div class="flex flex-wrap gap-2">
              <a href="/api/system/backup-db" class="btn btn-primary no-underline">
                ${icon("download", 15)}
                <span>导出下载 fruit_shop.db</span>
              </a>
              <button type="button" id="btn-local-snap" class="btn btn-outline">
                <span>生成本地快照至 backups/</span>
              </button>
            </div>

            <div class="pt-3 border-t" style="border-color: var(--border-subtle);">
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

          <div class="panel-redline p-6 flex flex-col gap-3.5">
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
          <div class="md:col-span-2">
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
            <button type="button" id="btn-upd-apply" class="btn btn-primary">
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
}
