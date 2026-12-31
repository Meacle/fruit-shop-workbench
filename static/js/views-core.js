import { apiRequest, escapeHtml, fmtMoney, fmtNum } from "/static/js/api.js?v=4.2.0";
import { renderMarketHistoryChart, renderRevenueCashChart, renderShrinkageBarChart } from "/static/js/charts.js?v=4.2.0";
import { icon } from "/static/js/icons.js?v=4.2.0";
import { canManageOa, canViewFinance, closeModal, hasPerm, navigateTo, openModal, refreshGlobalMeta, state, toast, todayIso } from "/static/js/state.js?v=4.2.0";
import { openDailyBriefModal, openRestockModal } from "/static/js/views-oa.js?v=4.2.0";
import { openEveningClearanceModal } from "/static/js/views-growth.js?v=4.2.0";

/* =========================================================================
 * MODULE 1: 综合看板 / 我的门店工作台（普通员工自动财务脱敏）
 * ========================================================================= */
async function renderStaffWorkspaceView(root) {
  const ws = await apiRequest("/api/oa/my-workspace");
  const boot = await refreshGlobalMeta();
  const working = ws.active_shift;
  const shopName = boot?.shop_name || "TATA果物商店";

  const unreadAnnsHtml = (ws.unread_announcements || []).length
    ? ws.unread_announcements
        .map(
          (a) => `
          <div class="panel-amber p-4 flex flex-wrap items-start justify-between gap-3">
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2"><span class="badge badge-crimson">未读必确认</span><strong class="text-sm">${escapeHtml(a.title)}</strong></div>
              <div class="text-xs mt-1 whitespace-pre-wrap" style="color: var(--ink-primary);">${escapeHtml(a.content)}</div>
            </div>
            <button type="button" class="btn btn-sm btn-primary shrink-0" data-ws-ack="${a.id}">我已阅读并知晓</button>
          </div>`
        )
        .join("")
    : "";

  const shiftsHtml = (ws.my_shifts || []).length
    ? ws.my_shifts
        .map(
          (s) =>
            `<div class="flex items-center justify-between text-xs p-2.5 rounded-lg" style="background: var(--bg-subtle);">
              <span class="num font-semibold">${escapeHtml(s.shift_date)}</span>
              <span class="badge badge-brand">${escapeHtml(s.shift_label)}</span>
            </div>`
        )
        .join("")
    : `<div class="text-xs py-2" style="color: var(--ink-muted);">今日与明日暂无本人排班安排</div>`;

  const sopItems = (ws.sop?.items || []).slice(0, 10);
  const sopHtml = sopItems.length
    ? sopItems
        .map(
          (it) => `
          <label class="sop-row ${it.completed ? "done" : ""} cursor-pointer">
            <span class="flex items-center gap-2 min-w-0">
              <input type="checkbox" class="ws-sop-cb" data-tid="${it.id}" ${it.completed ? "checked" : ""} />
              <span class="text-xs font-semibold truncate ${it.completed ? "line-through" : ""}">${escapeHtml(it.title)}</span>
            </span>
            <span class="badge ${it.shift_type === "open" ? "badge-brand" : "badge-neutral"} shrink-0">${escapeHtml(it.shift_label)}</span>
          </label>`
        )
        .join("")
    : `<div class="text-xs" style="color: var(--ink-muted);">暂无今日 SOP 检查项</div>`;

  const hoHtml = (ws.open_handovers || []).length
    ? ws.open_handovers
        .map(
          (h) => `
          <div class="${h.priority === "urgent" ? "panel-redline" : "panel-amber"} p-3 flex items-start justify-between gap-2">
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5 flex-wrap"><span class="badge ${h.priority === "urgent" ? "badge-crimson" : "badge-amber"}">${h.priority === "urgent" ? "紧急" : "交接"}</span><strong class="text-xs">${escapeHtml(h.title)}</strong></div>
              ${h.content ? `<div class="text-xs mt-0.5" style="color: var(--ink-secondary);">${escapeHtml(h.content)}</div>` : ""}
              <div class="text-[11px] num mt-0.5" style="color: var(--ink-muted);">${escapeHtml(h.created_by_name)} · ${escapeHtml(h.created_at)}</div>
            </div>
            <button type="button" class="btn btn-sm btn-outline shrink-0" data-ws-ho="${h.id}">已接手</button>
          </div>`
        )
        .join("")
    : `<div class="text-xs py-2" style="color: var(--ink-muted);">暂无未处理交接班留言</div>`;

  root.innerHTML = `
    <section class="view-enter flex flex-col gap-5">
      <div class="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 class="text-2xl font-bold tracking-tight m-0">我的门店工作台</h2>
          <p class="text-xs mt-1 m-0" style="color: var(--ink-secondary);">
            ${escapeHtml(shopName)} / 欢迎您，${escapeHtml(state.user?.display_name || "")} / 基准日 <span class="num font-semibold">${escapeHtml(ws.as_of_date)}</span>
          </p>
        </div>
        <div class="flex flex-wrap gap-2">
          <button type="button" id="ws-restock-btn" class="btn btn-outline">${icon("plus", 15)}<span>提报缺货 / 耗材</span></button>
          ${hasPerm("pricing:view") ? `<button type="button" id="ws-go-bom" class="btn btn-outline">${icon("tag", 15)}<span>果切标准制作表</span></button>` : ""}
          ${hasPerm("snacks:view") ? `<button type="button" id="ws-go-snacks" class="btn btn-outline">${icon("barcode", 15)}<span>零食扫码入库</span></button>` : ""}
          <button type="button" id="ws-go-oa" class="btn btn-primary">${icon("briefcase", 15)}<span>进入门店协同 OA</span></button>
        </div>
      </div>

      ${unreadAnnsHtml}

      <div class="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div class="panel p-5 xl:col-span-5 flex flex-col gap-4">
          <div class="flex items-center justify-between gap-2">
            <div>
              <h3 class="text-base font-bold m-0">今日上班打卡</h3>
              <p class="text-xs m-0 mt-0.5 num" style="color: var(--ink-muted);">本月已累计工时 ${fmtNum(ws.my_total_hours, 2)} 小时</p>
            </div>
            <span class="badge ${working ? "badge-emerald" : "badge-neutral"}">${working ? "已上班在岗" : "未打卡"}</span>
          </div>
          ${working ? `<div class="text-xs num" style="color: var(--emerald-ink);">上班时间：${escapeHtml(working.clock_in_at)}</div>` : ""}
          ${
            working
              ? `<button type="button" id="ws-clock-out" class="btn btn-danger clock-hero-btn justify-center">${icon("clock", 18)}<span>下班打卡</span></button>`
              : `<button type="button" id="ws-clock-in" class="btn btn-emerald clock-hero-btn justify-center">${icon("clock", 18)}<span>上班打卡</span></button>`
          }
          <div class="pt-3 border-t flex flex-col gap-2" style="border-color: var(--border-subtle);">
            <div class="text-xs font-bold" style="color: var(--ink-secondary);">今日 / 明日我的排班</div>
            ${shiftsHtml}
          </div>
        </div>

        <div class="panel p-5 xl:col-span-7 flex flex-col gap-3">
          <div class="flex items-center justify-between">
            <h3 class="text-base font-bold m-0">今日开闭店 SOP 清单</h3>
            <span class="badge badge-neutral num">开店 ${ws.sop.summary.open_done}/${ws.sop.summary.open_total} · 闭店 ${ws.sop.summary.close_done}/${ws.sop.summary.close_total}</span>
          </div>
          <div class="flex flex-col gap-2">${sopHtml}</div>
        </div>
      </div>

      <div class="panel p-5 flex flex-col gap-3">
        <div class="flex items-center justify-between">
          <h3 class="text-base font-bold m-0">未处理交接班留言</h3>
          <button type="button" id="ws-go-ho" class="btn btn-sm btn-outline">发布留言</button>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">${hoHtml}</div>
      </div>
    </section>
  `;

  root.querySelector("#ws-restock-btn")?.addEventListener("click", () => openRestockModal(() => renderStaffWorkspaceView(root)));
  root.querySelector("#ws-go-bom")?.addEventListener("click", () => navigateTo("pricing", { pricingTab: "fruitcut" }));
  root.querySelector("#ws-go-snacks")?.addEventListener("click", () => navigateTo("snacks"));
  root.querySelector("#ws-go-oa")?.addEventListener("click", () => navigateTo("oa", { oaTab: "attendance" }));
  root.querySelector("#ws-go-ho")?.addEventListener("click", () => navigateTo("oa", { oaTab: "sop" }));
  root.querySelector("#ws-clock-in")?.addEventListener("click", async () => {
    try {
      await apiRequest("/api/oa/attendance/clock-in", { method: "POST", body: {} });
      toast("上班打卡成功", "ok");
      await renderStaffWorkspaceView(root);
    } catch (err) {
      toast(err.message, "error");
    }
  });
  root.querySelector("#ws-clock-out")?.addEventListener("click", async () => {
    try {
      const res = await apiRequest("/api/oa/attendance/clock-out", { method: "POST", body: {} });
      toast(`下班打卡成功，本次工时 ${fmtNum(res.record?.hours || 0, 2)} 小时`, "ok");
      await renderStaffWorkspaceView(root);
    } catch (err) {
      toast(err.message, "error");
    }
  });
  root.querySelectorAll("[data-ws-ack]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await apiRequest(`/api/oa/announcements/${btn.dataset.wsAck}/ack`, { method: "POST" });
      toast("已确认阅读公告", "ok");
      await renderStaffWorkspaceView(root);
    });
  });
  root.querySelectorAll(".ws-sop-cb").forEach((cb) => {
    cb.addEventListener("change", async () => {
      await apiRequest("/api/oa/sop/toggle", {
        method: "POST",
        body: { template_id: Number(cb.dataset.tid), sop_date: ws.as_of_date, completed: cb.checked },
      });
      await renderStaffWorkspaceView(root);
    });
  });
  root.querySelectorAll("[data-ws-ho]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await apiRequest(`/api/oa/handovers/${btn.dataset.wsHo}/handle`, { method: "POST" });
      toast("已接手处理", "ok");
      await renderStaffWorkspaceView(root);
    });
  });
}

export async function renderDashboardView() {
  const root = document.getElementById("view-root");
  if (!root) return;
  if (!canViewFinance()) {
    await renderStaffWorkspaceView(root);
    return;
  }
  const dash = await apiRequest("/api/dashboard");
  const boot = await refreshGlobalMeta();
  if (!dash || !root) return;
  const pendingApprovals = Number(boot?.badges?.pending_approvals || 0);
  const pendingRestock = Number(boot?.badges?.pending_restock || 0);
  const oaAlertBar =
    canManageOa() && (pendingApprovals > 0 || pendingRestock > 0)
      ? `<div class="panel-amber px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div class="text-xs font-semibold" style="color: var(--amber-ink);">
            协同 OA 待办提醒：${pendingApprovals > 0 ? `待审批报销/报损 <strong>${pendingApprovals}</strong> 单` : ""}${pendingApprovals > 0 && pendingRestock > 0 ? " · " : ""}${pendingRestock > 0 ? `次日待采购缺货提报 <strong>${pendingRestock}</strong> 项` : ""}
          </div>
          <div class="flex gap-2">
            ${pendingApprovals > 0 ? `<button type="button" id="dash-go-apr" class="btn btn-sm btn-amber">去审批</button>` : ""}
            ${pendingRestock > 0 ? `<button type="button" id="dash-go-rs" class="btn btn-sm btn-outline">查看采购待办</button>` : ""}
          </div>
        </div>`
      : "";

  const b2bAlertCount = Number(boot?.badges?.b2b_alert_count || 0);
  const b2bOverdueCount = Number(boot?.badges?.b2b_overdue_count || 0);
  const b2bAlertBar =
    hasPerm("ar:view") && b2bAlertCount > 0
      ? `<div class="panel-redline px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div class="text-xs font-semibold" style="color: var(--crimson-ink);">
            B2B 应收回款预警：当前共有 <strong>${b2bAlertCount}</strong> 笔团购挂账即将到期或逾期${b2bOverdueCount > 0 ? `（含逾期 <strong>${b2bOverdueCount}</strong> 笔）` : ""}
          </div>
          <button type="button" id="dash-go-ar" class="btn btn-sm btn-danger">查看应收台账</button>
        </div>`
      : "";

  const certExpiring = Number(boot?.badges?.health_cert_expiring_count || 0);
  const certAlertBar =
    certExpiring > 0
      ? `<div class="panel-amber px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div class="text-xs font-semibold" style="color: var(--amber-ink);">
            食安合规提醒：共有 <strong>${certExpiring}</strong> 位员工健康证将于 30 天内到期或已过期，请及时安排续办。
          </div>
          <button type="button" id="dash-go-cc" class="btn btn-sm btn-amber">查看冷链与健康证</button>
        </div>`
      : "";

  const k = dash.kpis;
  const shrinkCardClass = k.is_shrinkage_alert ? "panel-redline" : "panel";
  const shrinkTextColor = k.is_shrinkage_alert ? "var(--crimson-ink)" : "var(--ink-primary)";
  const snackTotalAlerts =
    (k.snack_expiring_expired || 0) + (k.snack_expiring_red || 0) + (k.snack_expiring_yellow || 0);

  const expiringRowsHtml = dash.expiring_today.length
    ? dash.expiring_today
        .map(
          (b) => `
        <tr>
          <td class="font-semibold">${escapeHtml(b.item_name)}</td>
          <td><span class="badge ${b.days_left <= 0 ? "badge-crimson" : "badge-amber"} num">${
            b.days_left < 0 ? `超期 ${Math.abs(b.days_left)} 天` : b.days_left === 0 ? "今日到期" : `剩 ${b.days_left} 天`
          }</span></td>
          <td class="text-right num font-medium">${fmtNum(b.remaining_qty, 2)} ${escapeHtml(b.unit)}</td>
          <td class="text-right num">${fmtMoney(b.estimated_value)}</td>
          <td class="text-xs" style="color: var(--ink-secondary);">${escapeHtml(b.advice)}</td>
        </tr>`
        )
        .join("")
    : `<tr><td colspan="5" class="text-center py-8 text-xs" style="color: var(--ink-muted);">今日无临期或超期鲜果批次，库存鲜度健康</td></tr>`;

  const snackRowsHtml = (dash.snack_expiring || []).length
    ? dash.snack_expiring
        .map(
          (b) => `
        <div class="flex items-center justify-between gap-2 text-xs py-1.5 border-b last:border-b-0" style="border-color: var(--border-subtle);">
          <span class="truncate font-semibold">${escapeHtml(b.name)}</span>
          <span class="badge ${b.severity === "yellow" ? "badge-amber" : "badge-crimson"} num shrink-0">${escapeHtml(b.status_label)}</span>
        </div>`
        )
        .join("")
    : `<div class="text-xs py-2" style="color: var(--ink-muted);">暂无临期零食批次</div>`;

  const ts = dash.today_settlement;

  root.innerHTML = `
    <section class="view-enter flex flex-col gap-6">
      ${oaAlertBar}
      ${b2bAlertBar}
      ${certAlertBar}
      <div id="dash-advisor-slot"></div>
      <div class="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 class="text-2xl font-bold tracking-tight m-0">综合看板</h2>
          <p class="text-xs mt-1 m-0" style="color: var(--ink-secondary);">
            ${escapeHtml(dash.shop_name)} / 经营全景与临期预警 / 统计基准日 <span class="num font-semibold">${escapeHtml(dash.as_of_date)}</span>
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2.5">
          ${hasPerm("purchase:view") ? `<button type="button" id="dash-go-purchase" class="btn btn-outline">${icon("clipboard", 15)}<span>食品进货台账</span></button>` : ""}
          ${hasPerm("pricing:view") ? `<button type="button" id="dash-go-bom" class="btn btn-outline">${icon("tag", 15)}<span>商品定价中心</span></button>` : ""}
          ${hasPerm("snacks:view") ? `<button type="button" id="dash-go-snacks" class="btn btn-outline">${icon("barcode", 15)}<span>零食扫码入库</span></button>` : ""}
          <button type="button" id="dash-clearance-btn" class="btn btn-outline">${icon("message", 15)}<span>晚市清仓接龙</span></button>
          <button type="button" id="dash-daily-brief-btn" class="btn btn-outline">${icon("share", 15)}<span>生成今日经营日报</span></button>
          ${hasPerm("settlement:view") ? `<button type="button" id="dash-go-settle" class="btn btn-primary">${icon("settle", 15)}<span>${ts.exists ? "复核今日打烊对账" : "执行今日打烊对账"}</span></button>` : ""}
        </div>
      </div>

      <!-- 4 Core Store KPI Cards (No Member Liability / Reserve Redline) -->
      <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        <div class="panel p-5 flex flex-col justify-between gap-3">
          <div class="flex items-center justify-between">
            <span class="text-xs font-semibold" style="color: var(--ink-secondary);">本月营业总营收</span>
            <span class="badge badge-emerald num">${escapeHtml(dash.current_month)}</span>
          </div>
          <div class="text-3xl font-bold tracking-tight num" style="color: var(--emerald-ink);">
            ${fmtMoney(k.month_true_revenue)}
          </div>
          <div class="text-xs num" style="color: var(--ink-muted);">
            已打烊归档 ${k.month_settled_days || 0} 天 · 估算毛利 ${fmtMoney(k.month_gross_profit || 0)} (${fmtNum(k.month_gross_margin_pct || 0, 1)}%)
          </div>
        </div>

        <div class="panel-brand p-5 flex flex-col justify-between gap-3">
          <div class="flex items-center justify-between">
            <span class="text-xs font-bold" style="color: var(--brand-orange-hover);">本月进货台账总额</span>
            <span class="badge badge-brand num">${k.month_purchase_ledger_count || 0} 笔</span>
          </div>
          <div class="text-3xl font-bold tracking-tight num" style="color: var(--brand-orange-hover);">
            ${fmtMoney(k.month_purchase_ledger_total || 0)}
          </div>
          <div class="text-xs" style="color: var(--brand-orange-hover);">
            直连「食品进货台账」真实进货支出统计
          </div>
        </div>

        <div class="${snackTotalAlerts > 0 ? "panel-amber" : "panel"} p-5 flex flex-col justify-between gap-3">
          <div class="flex items-center justify-between">
            <span class="text-xs font-bold" style="color: ${snackTotalAlerts > 0 ? "var(--amber-ink)" : "var(--ink-secondary)"};">临期预警总览</span>
            <span class="badge ${k.snack_expiring_red + k.snack_expiring_expired > 0 ? "badge-crimson" : "badge-neutral"} num">零食 ${k.snack_total_skus || 0} SKU</span>
          </div>
          <div class="text-3xl font-bold tracking-tight num" style="color: ${snackTotalAlerts > 0 ? "var(--amber-ink)" : "var(--ink-primary)"};">
            ${(k.fruit_expiring_count || 0) + snackTotalAlerts} <span class="text-xs font-normal">批</span>
          </div>
          <div class="text-xs num" style="color: var(--ink-secondary);">
            水果 ${k.fruit_expiring_count || 0} 批 · 零食红标 ${(k.snack_expiring_red || 0) + (k.snack_expiring_expired || 0)} / 黄标 ${k.snack_expiring_yellow || 0}
          </div>
        </div>

        <div class="${shrinkCardClass} p-5 flex flex-col justify-between gap-3">
          <div class="flex items-center justify-between">
            <span class="text-xs font-semibold" style="color: ${shrinkTextColor};">近7日综合损耗率</span>
            <span class="badge ${k.is_shrinkage_alert ? "badge-crimson" : "badge-emerald"} num">
              ${k.is_shrinkage_alert ? "超预警线" : "损耗可控"}
            </span>
          </div>
          <div class="text-3xl font-bold tracking-tight num" style="color: ${shrinkTextColor};">
            ${fmtNum(k.week_shrinkage_rate_pct, 2)}%
          </div>
          <div class="text-xs num" style="color: ${k.is_shrinkage_alert ? "var(--crimson-ink)" : "var(--ink-muted)"};">
            报损 ${fmtMoney(k.week_shrinkage_cost)} / 批次进货 ${fmtMoney(k.week_purchase_cost)}
          </div>
        </div>
      </div>

      <!-- Charts Grid -->
      <div class="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <div class="panel p-5 xl:col-span-7 flex flex-col gap-3">
          <div>
            <h3 class="text-sm font-bold m-0">近 14 天每日营收 vs 货品成本 / 进货额</h3>
            <p class="text-xs m-0 mt-0.5" style="color: var(--ink-muted);">
              翡翠绿实线为打烊营收，暖橘色虚线为当日货品成本（未打烊日参考进货台账）
            </p>
          </div>
          <div style="height: 285px; position: relative;">
            <canvas id="chart-rev-cash"></canvas>
          </div>
        </div>

        <div class="panel p-5 xl:col-span-5 flex flex-col gap-3">
          <div class="flex items-center justify-between gap-2">
            <div>
              <h3 class="text-sm font-bold m-0">近 14 天每日报损金额</h3>
              <p class="text-xs m-0 mt-0.5" style="color: var(--ink-muted);">
                按进货批次成本单价自动折算（单日超 ¥80 标红）
              </p>
            </div>
            ${hasPerm("inventory:edit") ? `<button type="button" id="dash-go-shrink" class="btn btn-sm btn-outline">录入报损</button>` : ""}
          </div>
          <div style="height: 285px; position: relative;">
            <canvas id="chart-shrinkage"></canvas>
          </div>
        </div>
      </div>

      <!-- Operational Alerts & Daily Store Pulse -->
      <div class="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <div class="panel xl:col-span-8 overflow-hidden flex flex-col">
          <div class="px-5 py-4 border-b flex items-center justify-between gap-3" style="border-color: var(--border-subtle);">
            <div class="flex items-center gap-2">
              <h3 class="text-sm font-bold m-0">今日水果临期清仓清单</h3>
              <span class="badge ${dash.expiring_today.length ? "badge-amber" : "badge-emerald"} num">
                ${dash.expiring_today.length} 批待处理
              </span>
            </div>
            ${hasPerm("inventory:view") ? `<button type="button" id="dash-go-inventory" class="btn btn-sm btn-outline"><span>鲜度报损管理</span>${icon("arrowRight", 13)}</button>` : ""}
          </div>
          <div class="data-table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>进货品名</th>
                  <th>鲜度状态</th>
                  <th class="text-right">剩余库存</th>
                  <th class="text-right">货值成本</th>
                  <th>处置建议</th>
                </tr>
              </thead>
              <tbody>${expiringRowsHtml}</tbody>
            </table>
          </div>
        </div>

        <div class="xl:col-span-4 flex flex-col gap-5">
          <div class="panel p-5 flex flex-col gap-3">
            <div class="flex items-center justify-between">
              <h3 class="text-sm font-bold m-0">零食临期预警 (45天/30天)</h3>
              ${hasPerm("snacks:view") ? `<button type="button" id="dash-card-snacks" class="btn btn-sm btn-outline">去处理</button>` : ""}
            </div>
            <div>${snackRowsHtml}</div>
          </div>

          <div class="panel p-5 flex flex-col gap-3">
            <div class="flex items-center justify-between">
              <h3 class="text-sm font-bold m-0">今日营业账务速览</h3>
              <span class="badge ${ts.exists ? "badge-emerald" : "badge-amber"}">
                ${ts.exists ? "今日已打烊" : "待打烊"}
              </span>
            </div>
            <div class="grid grid-cols-2 gap-3 text-xs">
              <div class="p-3 rounded-lg" style="background: var(--bg-subtle);">
                <div style="color: var(--ink-muted);">今日进货台账</div>
                <div class="text-base font-bold num mt-1">${fmtMoney(ts.day_purchase_ledger_total || 0)}</div>
              </div>
              <div class="p-3 rounded-lg" style="background: var(--bg-subtle);">
                <div style="color: var(--ink-muted);">果切配方库</div>
                <div class="text-base font-bold num mt-1" style="color: var(--brand-orange-hover);">${dash.recipe_count || 0} 款</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  `;

  renderRevenueCashChart("chart-rev-cash", dash.trends_14d);
  renderShrinkageBarChart("chart-shrinkage", dash.trends_14d);

  root.querySelector("#dash-go-purchase")?.addEventListener("click", () => navigateTo("purchase"));
  root.querySelector("#dash-go-bom")?.addEventListener("click", () => navigateTo("pricing", { pricingTab: "fruitcut" }));
  root.querySelector("#dash-go-snacks")?.addEventListener("click", () => navigateTo("snacks"));
  root.querySelector("#dash-card-snacks")?.addEventListener("click", () => navigateTo("snacks"));
  root.querySelector("#dash-go-settle")?.addEventListener("click", () => navigateTo("settlement"));
  root.querySelector("#dash-daily-brief-btn")?.addEventListener("click", () => openDailyBriefModal(dash.as_of_date));
  root.querySelector("#dash-clearance-btn")?.addEventListener("click", () => openEveningClearanceModal());
  root.querySelector("#dash-go-ar")?.addEventListener("click", () => navigateTo("gifts", { giftsTab: "ar" }));
  root.querySelector("#dash-go-cc")?.addEventListener("click", () => navigateTo("oa", { oaTab: "coldchain" }));

  // Load weather stock advisor & hospital marketing calendar non-blockingly
  const advSlot = root.querySelector("#dash-advisor-slot");
  const loadAdvisor = async (forceRefresh = false) => {
    if (!advSlot) return;
    try {
      const adv = await apiRequest(`/api/advisor/overview${forceRefresh ? "?refresh=true" : ""}`);
      const w = adv.weather || {};
      const wDays = Array.isArray(w.days) ? w.days : [];
      const events = (adv.events || []).slice(0, 4);
      const upcoming = adv.upcoming_events || [];
      const canEditEv = canManageOa() || hasPerm("settings:edit");
      advSlot.innerHTML = `
        <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div class="panel p-4 lg:col-span-7 flex flex-col gap-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <span class="badge badge-brand">${escapeHtml(w.city || "常州")}天气参谋</span>
                ${w.degraded ? '<span class="badge badge-amber">离线/缓存降级</span>' : (w.from_cache ? '<span class="badge badge-neutral">3小时缓存</span>' : '<span class="badge badge-emerald">实时</span>')}
              </div>
              <button type="button" id="adv-refresh-weather" class="btn btn-sm btn-outline">${icon("refresh", 13)}<span>刷新天气</span></button>
            </div>
            <div class="flex flex-wrap gap-3 text-xs num">
              ${wDays.length ? wDays.map((d) => `
                <div class="px-3 py-1.5 rounded-lg" style="background: var(--bg-subtle);">
                  <strong>${escapeHtml(d.label)}</strong> ${escapeHtml(d.weather)} / ${fmtNum(d.temp_min, 0)}到${fmtNum(d.temp_max, 0)}℃ / 降雨概率 ${Number(d.rain_prob || 0)}%
                </div>
              `).join("") : '<span style="color: var(--ink-muted);">暂无实时预报数据</span>'}
            </div>
            <div class="text-xs font-medium px-3 py-2 rounded-lg" style="background: var(--amber-soft); color: var(--amber-ink);">
              备货建议：${escapeHtml(w.advice || "按常规水平备货")}
            </div>
          </div>

          <div class="panel p-4 lg:col-span-5 flex flex-col gap-2">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <span class="text-xs font-bold">医院与礼盒营销日历</span>
                ${upcoming.length ? `<span class="badge badge-crimson num">${upcoming.length} 个10日内节点</span>` : ""}
              </div>
              ${canEditEv ? `<button type="button" id="adv-add-event" class="btn btn-sm btn-outline">${icon("plus", 13)}<span>新增节点</span></button>` : ""}
            </div>
            <div class="flex flex-col gap-1.5">
              ${events.map((ev) => `
                <div class="flex items-start justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs" style="background: ${ev.is_upcoming ? "var(--crimson-soft)" : "var(--bg-subtle)"};">
                  <div class="min-w-0">
                    <span class="font-bold">${escapeHtml(ev.title)}</span>
                    <span class="badge ${ev.is_upcoming ? "badge-crimson" : "badge-neutral"} num ml-1">${ev.days_until === 0 ? "就是今天" : `${ev.days_until} 天后`}</span>
                    <div class="text-[11px] mt-0.5 truncate" style="color: var(--ink-secondary);">${escapeHtml(ev.prep_tip || ev.next_date)}</div>
                  </div>
                  ${canEditEv ? `<button type="button" class="btn btn-sm btn-danger adv-del-ev shrink-0" data-evid="${ev.id}" style="min-height: 28px; padding: 2px 6px;">删</button>` : ""}
                </div>
              `).join("")}
            </div>
          </div>
        </div>
      `;
      advSlot.querySelector("#adv-refresh-weather")?.addEventListener("click", () => loadAdvisor(true));
      advSlot.querySelectorAll(".adv-del-ev").forEach((btn) => {
        btn.addEventListener("click", async () => {
          if (!window.confirm("确认删除该营销节点吗？")) return;
          try {
            await apiRequest(`/api/advisor/events/${btn.dataset.evid}`, { method: "DELETE" });
            toast("已删除营销节点", "ok");
            await loadAdvisor(false);
          } catch (err) {
            toast(err.message, "error");
          }
        });
      });
      advSlot.querySelector("#adv-add-event")?.addEventListener("click", () => {
        openModal(
          "新增医院 / 礼盒营销节点",
          `
          <form id="ev-form" class="flex flex-col gap-3">
            <div class="field-group">
              <label class="field-label">节点名称 *</label>
              <input id="ev-title" type="text" required class="field-input" placeholder="如：科室周年庆茶歇日" />
            </div>
            <div class="grid grid-cols-3 gap-2">
              <div class="field-group"><label class="field-label">月份</label><input id="ev-m" type="number" min="1" max="12" required class="field-input num" value="5" /></div>
              <div class="field-group"><label class="field-label">日期</label><input id="ev-d" type="number" min="1" max="31" required class="field-input num" value="12" /></div>
              <div class="field-group"><label class="field-label">分类</label><input id="ev-cat" type="text" class="field-input" value="医院节点" /></div>
            </div>
            <div class="field-group">
              <label class="field-label">备货提示</label>
              <input id="ev-tip" type="text" class="field-input" placeholder="如：提前备足果切盒与贺卡" />
            </div>
            <div class="flex justify-end gap-2 pt-2">
              <button type="button" class="btn btn-outline" id="ev-cancel">取消</button>
              <button type="submit" class="btn btn-primary">保存节点</button>
            </div>
          </form>
          `,
          "460px"
        );
        document.getElementById("ev-cancel")?.addEventListener("click", closeModal);
        document.getElementById("ev-form")?.addEventListener("submit", async (e) => {
          e.preventDefault();
          try {
            await apiRequest("/api/advisor/events", {
              method: "POST",
              body: {
                title: document.getElementById("ev-title").value.trim(),
                event_month: Number(document.getElementById("ev-m").value),
                event_day: Number(document.getElementById("ev-d").value),
                category: document.getElementById("ev-cat").value.trim(),
                prep_tip: document.getElementById("ev-tip").value.trim(),
              },
            });
            closeModal();
            toast("已新增营销日历节点", "ok");
            await loadAdvisor(false);
          } catch (err) {
            toast(err.message, "error");
          }
        });
      });
    } catch (_) {
      advSlot.innerHTML = "";
    }
  };
  loadAdvisor(false);
  root.querySelector("#dash-go-inventory")?.addEventListener("click", () => navigateTo("operations", { opsTab: "inventory" }));
  root.querySelector("#dash-go-shrink")?.addEventListener("click", () => navigateTo("operations", { opsTab: "inventory" }));
  root.querySelector("#dash-go-apr")?.addEventListener("click", () => navigateTo("oa", { oaTab: "approvals" }));
  root.querySelector("#dash-go-rs")?.addEventListener("click", () => navigateTo("oa", { oaTab: "restock" }));
}

/* =========================================================================
 * MODULE 2: 凌家塘批发市场每日行情抓取 (Lingjiatang Market Tracker)
 * ========================================================================= */
export async function renderMarketView() {
  const root = document.getElementById("view-root");
  if (!root) return;

  const q = new URLSearchParams({
    price_date: state.marketFilter.price_date,
    search: state.marketFilter.search,
    favorites_only: String(state.marketFilter.favorites_only),
  });
  const data = await apiRequest(`/api/market/prices?${q.toString()}`);
  state.marketFilter.price_date = data.active_date;

  if (!data.items.some((i) => i.name === state.marketSelectedFruit) && data.items.length > 0) {
    state.marketSelectedFruit = data.items[0].name;
  }

  const dateOptions = data.available_dates.length
    ? data.available_dates
        .map((d) => `<option value="${escapeHtml(d)}" ${d === data.active_date ? "selected" : ""}>${escapeHtml(d)}</option>`)
        .join("")
    : `<option value="${todayIso()}">${todayIso()}</option>`;

  const sourceLabel = (src) => {
    if (src === "live") return `<span class="badge badge-emerald">凌家塘实盘</span>`;
    if (src === "manual") return `<span class="badge badge-neutral">手动导入</span>`;
    return `<span class="badge badge-amber">模拟缓存</span>`;
  };

  const rowsHtml = data.items.length
    ? data.items
        .map((item) => {
          const isSel = item.name === state.marketSelectedFruit;
          let deltaHtml = `<span class="num text-xs" style="color: var(--ink-muted);">-</span>`;
          if (item.delta_max_kg !== null && item.delta_max_kg !== undefined) {
            if (item.delta_max_kg > 0.01) {
              deltaHtml = `<span class="num text-xs font-semibold" style="color: var(--crimson-ink);">+${fmtNum(item.delta_max_kg, 2)}</span>`;
            } else if (item.delta_max_kg < -0.01) {
              deltaHtml = `<span class="num text-xs font-semibold" style="color: var(--emerald-ink);">${fmtNum(item.delta_max_kg, 2)}</span>`;
            } else {
              deltaHtml = `<span class="num text-xs" style="color: var(--ink-muted);">持平</span>`;
            }
          }
          return `
            <tr class="cursor-pointer" data-select-fruit="${escapeHtml(item.name)}" style="${
            isSel ? "background-color: var(--brand-orange-soft);" : ""
          }">
              <td>
                <button type="button" class="btn btn-sm btn-outline ${hasPerm("market:edit") ? "" : "hidden"}" data-fav-btn="${escapeHtml(item.name)}" title="置顶收藏">
                  <span style="color: ${item.is_favorite ? "var(--brand-orange)" : "var(--ink-muted)"};">
                    ${icon(item.is_favorite ? "starFill" : "star", 14)}
                  </span>
                </button>
              </td>
              <td class="font-semibold">
                ${escapeHtml(item.name)}
                ${item.is_favorite ? `<span class="badge badge-brand ml-1">常采</span>` : ""}
              </td>
              <td class="text-right num">${fmtNum(item.min_price, 2)}</td>
              <td class="text-right num">${fmtNum(item.avg_price, 2)}</td>
              <td class="text-right num font-semibold">${fmtNum(item.max_price, 2)}</td>
              <td class="text-right num font-bold" style="color: var(--brand-orange-hover); background: var(--brand-orange-soft);">
                ¥${fmtNum(item.max_price_jin, 2)}/斤
              </td>
              <td class="text-right">${deltaHtml}</td>
              <td class="num text-xs">${escapeHtml(item.spec)}</td>
              <td class="num text-xs">${escapeHtml(item.price_date)}</td>
              <td>${sourceLabel(item.source)}</td>
              <td class="text-right">
                ${hasPerm("pricing:view") ? `<button type="button" class="btn btn-sm btn-outline" data-to-pricing="${escapeHtml(item.name)}" data-jin="${item.max_price_jin}"><span>去定价</span></button>` : `<span class="text-xs" style="color: var(--ink-muted);">-</span>`}
              </td>
            </tr>`;
        })
        .join("")
    : `<tr><td colspan="11" class="text-center py-10 text-xs" style="color: var(--ink-muted);">
        当前筛选条件下无行情数据，可点击右上角【刷新今日行情】或【加载昨日模拟行情】
      </td></tr>`;

  root.innerHTML = `
    <section class="view-enter flex flex-col gap-5">
      <div class="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 class="text-2xl font-bold tracking-tight m-0">江苏凌家塘批发市场果品行情</h2>
          <p class="text-xs mt-1 m-0" style="color: var(--ink-secondary);">
            数据源 <span class="num">http://marketprice.ljtsc.cn</span> (果品区) / 本地已沉淀 <span class="num font-semibold">${data.total_cached_records}</span> 条历史记录
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2 ${hasPerm("market:edit") ? "" : "hidden"}">
          <button type="button" id="btn-market-refresh-1d" class="btn btn-primary">
            ${icon("refresh", 15)}
            <span>刷新今日行情</span>
          </button>
          <button type="button" id="btn-market-refresh-7d" class="btn btn-outline">
            ${icon("clock", 15)}
            <span>同步近7日实盘走势</span>
          </button>
          <button type="button" id="btn-market-mock" class="btn btn-outline">
            <span>加载昨日模拟行情</span>
          </button>
          <button type="button" id="btn-market-csv" class="btn btn-outline">
            ${icon("upload", 15)}
            <span>手动粘贴 / CSV导入</span>
          </button>
        </div>
      </div>

      <div class="panel p-4 grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
        <div class="field-group md:col-span-5">
          <label class="field-label" for="market-search-inp">搜索果品名称</label>
          <input id="market-search-inp" type="text" class="field-input" value="${escapeHtml(state.marketFilter.search)}" placeholder="输入品名筛选，例如：车厘子、晴王、爱媛、草莓" />
        </div>
        <div class="field-group md:col-span-3">
          <label class="field-label" for="market-date-sel">行情发布日期</label>
          <select id="market-date-sel" class="field-select num">${dateOptions}</select>
        </div>
        <div class="md:col-span-4 flex items-center gap-2">
          <button type="button" id="market-search-btn" class="btn btn-terracotta">查询筛选</button>
          <button type="button" id="market-fav-filter-btn" class="btn ${state.marketFilter.favorites_only ? "btn-amber" : "btn-outline"}">
            ${icon("starFill", 14)}
            <span>${state.marketFilter.favorites_only ? "已仅看收藏果品" : "仅看本店收藏"}</span>
          </button>
        </div>
      </div>

      <div class="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div class="panel xl:col-span-8 overflow-hidden">
          <div class="px-5 py-3.5 border-b flex items-center justify-between" style="border-color: var(--border-subtle);">
            <span class="text-sm font-bold">果品批发报价单 (单位：元/KG，自动折算最高价元/斤)</span>
            <span class="text-xs num" style="color: var(--ink-muted);">共 ${data.count} 个品种 / 点击任意行查看走势</span>
          </div>
          <div class="data-table-wrap" style="max-height: 620px; overflow-y: auto;">
            <table class="data-table">
              <thead>
                <tr>
                  <th>收藏</th>
                  <th>品名</th>
                  <th class="text-right">最低价</th>
                  <th class="text-right">平均价</th>
                  <th class="text-right">最高价</th>
                  <th class="text-right">最高价折合(元/斤)</th>
                  <th class="text-right">较前日</th>
                  <th>规格</th>
                  <th>日期</th>
                  <th>来源</th>
                  <th class="text-right">定价联动</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
        </div>

        <div class="panel p-5 xl:col-span-4 flex flex-col gap-4 sticky top-6" id="market-history-box">
          <div class="skeleton h-64"></div>
        </div>
      </div>
    </section>
  `;

  await loadFruitHistoryPanel(state.marketSelectedFruit);

  const triggerSearch = () => {
    state.marketFilter.search = root.querySelector("#market-search-inp")?.value || "";
    state.marketFilter.price_date = root.querySelector("#market-date-sel")?.value || "";
    renderMarketView();
  };

  root.querySelector("#market-search-btn")?.addEventListener("click", triggerSearch);
  root.querySelector("#market-date-sel")?.addEventListener("change", triggerSearch);
  root.querySelector("#market-search-inp")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") triggerSearch();
  });
  root.querySelector("#market-fav-filter-btn")?.addEventListener("click", () => {
    state.marketFilter.favorites_only = !state.marketFilter.favorites_only;
    renderMarketView();
  });

  const runLiveRefresh = async (days, btnEl) => {
    const oldHtml = btnEl.innerHTML;
    btnEl.disabled = true;
    btnEl.textContent = "正在连接凌家塘抓取...";
    try {
      const res = await apiRequest("/api/market/refresh", { method: "POST", body: { days } });
      if (res.ok) {
        state.marketFilter.price_date = res.latest_date || "";
        toast(res.message, "ok");
      } else {
        toast(res.message, "warn", 6000);
      }
      await renderMarketView();
    } catch (err) {
      toast(err.message, "error");
      btnEl.disabled = false;
      btnEl.innerHTML = oldHtml;
    }
  };

  root.querySelector("#btn-market-refresh-1d")?.addEventListener("click", (e) => runLiveRefresh(1, e.currentTarget));
  root.querySelector("#btn-market-refresh-7d")?.addEventListener("click", (e) => runLiveRefresh(7, e.currentTarget));

  root.querySelector("#btn-market-mock")?.addEventListener("click", async () => {
    try {
      const res = await apiRequest("/api/market/load-mock", { method: "POST" });
      state.marketFilter.price_date = res.latest_date || "";
      toast(res.message, "ok");
      await renderMarketView();
    } catch (err) {
      toast(err.message, "error");
    }
  });

  root.querySelector("#btn-market-csv")?.addEventListener("click", openMarketCsvModal);

  root.querySelectorAll("[data-fav-btn]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const name = btn.dataset.favBtn;
      await apiRequest("/api/market/favorite", { method: "POST", body: { name } });
      await renderMarketView();
    });
  });

  root.querySelectorAll("[data-to-pricing]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      state.pricingBulk.fruit_name = btn.dataset.toPricing || "";
      state.pricingBulk.unit_cost = Number(btn.dataset.jin || 10);
      toast(`已带入【${state.pricingBulk.fruit_name}】最高折合进价 ¥${fmtNum(state.pricingBulk.unit_cost, 2)}/斤`, "ok");
      navigateTo("operations", { opsTab: "pricing", pricingMode: "bulk_fruit" });
    });
  });

  root.querySelectorAll("[data-select-fruit]").forEach((tr) => {
    tr.addEventListener("click", async () => {
      state.marketSelectedFruit = tr.dataset.selectFruit;
      root.querySelectorAll("[data-select-fruit]").forEach((row) => {
        row.style.backgroundColor = row.dataset.selectFruit === state.marketSelectedFruit ? "var(--brand-orange-soft)" : "";
      });
      await loadFruitHistoryPanel(state.marketSelectedFruit);
    });
  });
}

async function loadFruitHistoryPanel(fruitName) {
  const box = document.getElementById("market-history-box");
  if (!box) return;
  if (!fruitName) {
    box.innerHTML = `<div class="text-xs py-12 text-center" style="color: var(--ink-muted);">点击左侧任意果品查看本地历史价格曲线</div>`;
    return;
  }
  const hist = await apiRequest(`/api/market/history?name=${encodeURIComponent(fruitName)}`);
  const pts = hist.points || [];
  const latest = pts[pts.length - 1];

  box.innerHTML = `
    <div class="flex items-start justify-between gap-2">
      <div>
        <span class="text-xs font-semibold" style="color: var(--brand-orange-hover);">单品历史价格曲线</span>
        <h3 class="text-lg font-bold m-0 mt-0.5">${escapeHtml(fruitName)}</h3>
      </div>
      ${
        latest
          ? `<span class="badge badge-brand num">最新折合 ¥${fmtNum(latest.max_price_jin, 2)}/斤</span>`
          : ""
      }
    </div>
    ${
      latest
        ? `
      <div class="grid grid-cols-3 gap-2 text-center">
        <div class="p-2.5 rounded-lg" style="background: var(--bg-subtle);">
          <div class="text-xs" style="color: var(--ink-muted);">最低 (KG)</div>
          <div class="text-sm font-bold num mt-0.5">¥${fmtNum(latest.min_price, 2)}</div>
        </div>
        <div class="p-2.5 rounded-lg" style="background: var(--bg-subtle);">
          <div class="text-xs" style="color: var(--ink-muted);">平均 (KG)</div>
          <div class="text-sm font-bold num mt-0.5">¥${fmtNum(latest.avg_price, 2)}</div>
        </div>
        <div class="p-2.5 rounded-lg" style="background: var(--bg-subtle);">
          <div class="text-xs" style="color: var(--ink-muted);">最高 (KG)</div>
          <div class="text-sm font-bold num mt-0.5" style="color: var(--terracotta);">¥${fmtNum(latest.max_price, 2)}</div>
        </div>
      </div>
      <div style="height: 230px; position: relative;">
        <canvas id="chart-market-history"></canvas>
      </div>
      <div class="text-xs num" style="color: var(--ink-muted);">
        本地共收录 ${pts.length} 个交易日样本 (${escapeHtml(pts[0].price_date)} 至 ${escapeHtml(latest.price_date)})
      </div>
      <button type="button" id="hist-to-pricing-btn" class="btn btn-primary w-full justify-center">
        <span>引用最高价 (¥${fmtNum(latest.max_price_jin, 2)}/斤) 测算散装售价</span>
        ${icon("arrowRight", 14)}
      </button>
      `
        : `<div class="text-xs py-10 text-center" style="color: var(--ink-muted);">本地暂无【${escapeHtml(fruitName)}】的历史行情点</div>`
    }
  `;

  if (pts.length > 0) {
    renderMarketHistoryChart("chart-market-history", pts);
    box.querySelector("#hist-to-pricing-btn")?.addEventListener("click", () => {
      state.pricingBulk.fruit_name = fruitName;
      state.pricingBulk.unit_cost = latest.max_price_jin;
      navigateTo("operations", { opsTab: "pricing", pricingMode: "bulk_fruit" });
    });
  }
}

function openMarketCsvModal() {
  const sample = `品名,最低价,平均价,最高价,规格,日期\n车厘子,72.0,90.0,118.0,KG,${todayIso()}\n丹东红颜草莓,28.0,38.0,52.0,KG,${todayIso()}`;
  openModal(
    "手动粘贴或导入 CSV 果品行情",
    `
    <form id="csv-import-form" class="flex flex-col gap-4">
      <div class="field-group">
        <label class="field-label" for="csv-file-picker">方式一：选择本地 CSV / TXT 文件（自动读取内容）</label>
        <input id="csv-file-picker" type="file" accept=".csv,.txt" class="field-input" />
      </div>
      <div class="field-group">
        <label class="field-label" for="csv-default-date">缺省行情日期（当粘贴行未带日期列时使用）</label>
        <input id="csv-default-date" type="date" class="field-input num" value="${todayIso()}" />
      </div>
      <div class="field-group">
        <label class="field-label" for="csv-raw-text">方式二：直接粘贴行情数据（列序：品名,最低价,平均价,最高价,规格,日期）</label>
        <textarea id="csv-raw-text" rows="6" class="field-textarea num" placeholder="支持逗号或 Excel 制表符粘贴">${escapeHtml(sample)}</textarea>
        <p class="field-hint">单位默认为元/KG，导入后系统将自动计算【最高价折合(元/斤)】并按 (品名, 日期) 去重更新。</p>
        <p id="csv-err-msg" class="field-error hidden"></p>
      </div>
      <div class="flex justify-end gap-2 pt-2">
        <button type="button" id="csv-cancel-btn" class="btn btn-outline">取消</button>
        <button type="submit" class="btn btn-primary">执行导入并入库</button>
      </div>
    </form>
    `,
    "600px"
  );

  const fileInp = document.getElementById("csv-file-picker");
  const textInp = document.getElementById("csv-raw-text");
  fileInp?.addEventListener("change", async () => {
    const file = fileInp.files?.[0];
    if (!file) return;
    const content = await file.text();
    if (textInp) textInp.value = content;
  });

  document.getElementById("csv-cancel-btn")?.addEventListener("click", closeModal);
  document.getElementById("csv-import-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("csv-err-msg");
    try {
      const res = await apiRequest("/api/market/import-csv", {
        method: "POST",
        body: {
          csv_text: textInp?.value || "",
          default_date: document.getElementById("csv-default-date")?.value || todayIso(),
        },
      });
      closeModal();
      state.marketFilter.price_date = res.latest_date || "";
      toast(res.message, "ok");
      await renderMarketView();
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
    }
  });
}

/* =========================================================================
 * MODULE 3: 会员充卡与“核销制”账本 (De-sensitized Prepaid Card Ledger)
 * ========================================================================= */
export async function renderMembersView() {
  const root = document.getElementById("view-root");
  if (!root) return;

  const mq = new URLSearchParams({ search: state.memberFilter.search });
  const tq = new URLSearchParams({
    tx_type: state.memberFilter.tx_type,
    start_date: state.memberFilter.start_date,
    end_date: state.memberFilter.end_date,
  });
  if (state.memberFilter.tx_member_id) {
    tq.set("member_id", state.memberFilter.tx_member_id);
  }

  const [memData, txData] = await Promise.all([
    apiRequest(`/api/members?${mq.toString()}`),
    apiRequest(`/api/members/transactions?${tq.toString()}`),
  ]);

  const s = memData.summary;

  const memberRows = memData.members.length
    ? memData.members
        .map(
          (m) => `
        <tr>
          <td class="font-bold">${escapeHtml(m.name)}</td>
          <td class="num">${escapeHtml(m.phone)}</td>
          <td class="text-xs" style="color: var(--ink-secondary);">${escapeHtml(m.note || "-")}</td>
          <td class="text-right num font-bold text-base">${fmtMoney(m.balance)}</td>
          <td class="text-right num">${fmtMoney(m.total_recharged)}</td>
          <td class="text-right num" style="color: var(--emerald-ink);">${fmtMoney(m.total_consumed)}</td>
          <td class="text-right">
            <div class="inline-flex items-center gap-1.5">
              <button type="button" class="btn btn-sm btn-outline" data-tx-action="RECHARGE" data-mid="${m.id}" data-mname="${escapeHtml(m.name)}" data-mbal="${m.balance}">
                充值
              </button>
              <button type="button" class="btn btn-sm btn-emerald" data-tx-action="CONSUME" data-mid="${m.id}" data-mname="${escapeHtml(m.name)}" data-mbal="${m.balance}">
                核销
              </button>
              <button type="button" class="btn btn-sm btn-outline" data-filter-mid="${m.id}">
                查流水
              </button>
            </div>
          </td>
        </tr>`
        )
        .join("")
    : `<tr><td colspan="7" class="text-center py-10 text-xs" style="color: var(--ink-muted);">暂无匹配的储值会员档案，点击右上角【新增储值会员】建档开卡</td></tr>`;

  const txRows = txData.transactions.length
    ? txData.transactions
        .map((t) => {
          const isRec = t.tx_type === "RECHARGE";
          return `
            <tr>
              <td class="num text-xs">${escapeHtml(t.tx_date)}</td>
              <td class="font-semibold">${escapeHtml(t.member_name)} <span class="num text-xs font-normal" style="color: var(--ink-muted);">(${escapeHtml(t.member_phone)})</span></td>
              <td>
                <span class="badge ${isRec ? "badge-amber" : "badge-emerald"}">
                  ${isRec ? "充值入负债 (不计营收)" : "消费核销 (确认真实营收)"}
                </span>
              </td>
              <td class="text-right num font-bold" style="color: ${isRec ? "var(--amber-ink)" : "var(--emerald-ink)"};">
                ${isRec ? "+" : "-"}${fmtMoney(t.amount)}
              </td>
              <td class="text-right num">${fmtMoney(t.balance_after)}</td>
              <td class="text-xs">${escapeHtml(t.payment_method || "-")}</td>
              <td class="text-xs" style="color: var(--ink-secondary);">${escapeHtml(t.note || "-")}</td>
            </tr>`;
        })
        .join("")
    : `<tr><td colspan="7" class="text-center py-8 text-xs" style="color: var(--ink-muted);">暂无符合筛选条件的充值或核销流水</td></tr>`;

  const memberSelectOptions =
    `<option value="">全部会员</option>` +
    memData.members
      .map(
        (m) =>
          `<option value="${m.id}" ${String(m.id) === String(state.memberFilter.tx_member_id) ? "selected" : ""}>${escapeHtml(m.name)} (${escapeHtml(m.phone)})</option>`
      )
      .join("");

  root.innerHTML = `
    <section class="view-enter flex flex-col gap-5">
      <div class="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 class="text-2xl font-bold tracking-tight m-0">会员充卡与核销账本</h2>
          <p class="text-xs mt-1 m-0" style="color: var(--ink-secondary);">
            充卡计入门店预付负债并锁定 65% 进货备付金；仅在会员刷卡核销扣款时确认为当日真实营收
          </p>
        </div>
        <button type="button" id="btn-new-member" class="btn btn-primary">
          ${icon("plus", 15)}
          <span>新增储值会员</span>
        </button>
      </div>

      <!-- 4 Core Prepaid Liability Metrics -->
      <div class="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div class="panel p-4">
          <div class="text-xs font-semibold" style="color: var(--ink-secondary);">未消费总余额 (总负债)</div>
          <div class="text-2xl font-bold num mt-1">${fmtMoney(s.total_liability)}</div>
        </div>
        <div class="panel-redline p-4">
          <div class="text-xs font-bold" style="color: var(--crimson-ink);">65% 进货备付金锁定红线</div>
          <div class="text-2xl font-bold num mt-1" style="color: var(--crimson-ink);">${fmtMoney(s.reserve_redline)}</div>
        </div>
        <div class="panel p-4">
          <div class="text-xs font-semibold" style="color: var(--ink-secondary);">历史累计充值总额</div>
          <div class="text-2xl font-bold num mt-1">${fmtMoney(s.total_recharged)}</div>
        </div>
        <div class="panel p-4">
          <div class="text-xs font-semibold" style="color: var(--ink-secondary);">历史累计核销营收</div>
          <div class="text-2xl font-bold num mt-1" style="color: var(--emerald-ink);">${fmtMoney(s.total_consumed)}</div>
        </div>
      </div>

      <!-- Streamlined Member Directory Panel -->
      <div class="panel overflow-hidden">
        <div class="p-4 border-b flex flex-wrap items-end justify-between gap-3" style="border-color: var(--border-subtle);">
          <div class="flex flex-wrap items-end gap-3">
            <div class="field-group" style="min-width: 280px;">
              <label class="field-label" for="mem-search-inp">检索会员档案</label>
              <input id="mem-search-inp" type="text" class="field-input" value="${escapeHtml(state.memberFilter.search)}" placeholder="输入姓名 / 手机号 / 口味偏好备注" />
            </div>
            <button type="button" id="mem-filter-btn" class="btn btn-outline">查询会员</button>
          </div>
          <span class="text-xs num" style="color: var(--ink-muted);">共 ${memData.members.length} 位会员档案</span>
        </div>

        <div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>会员姓名</th>
                <th>手机号</th>
                <th>备注 (口味偏好)</th>
                <th class="text-right">当前余额</th>
                <th class="text-right">累计充值</th>
                <th class="text-right">累计已核销</th>
                <th class="text-right">操作</th>
              </tr>
            </thead>
            <tbody>${memberRows}</tbody>
          </table>
        </div>
      </div>

      <!-- Audit Trail Ledger -->
      <div class="panel overflow-hidden">
        <div class="p-4 border-b flex flex-wrap items-end justify-between gap-3" style="border-color: var(--border-subtle);">
          <div class="flex flex-wrap items-end gap-3">
            <div class="field-group" style="min-width: 180px;">
              <label class="field-label" for="tx-member-sel">按会员筛选流水</label>
              <select id="tx-member-sel" class="field-select">${memberSelectOptions}</select>
            </div>
            <div class="field-group" style="min-width: 140px;">
              <label class="field-label" for="tx-type-sel">流水类型</label>
              <select id="tx-type-sel" class="field-select">
                <option value="">全部流水</option>
                <option value="RECHARGE" ${state.memberFilter.tx_type === "RECHARGE" ? "selected" : ""}>仅充值 (RECHARGE)</option>
                <option value="CONSUME" ${state.memberFilter.tx_type === "CONSUME" ? "selected" : ""}>仅核销 (CONSUME)</option>
              </select>
            </div>
            <div class="field-group">
              <label class="field-label" for="tx-start-inp">起始日期</label>
              <input id="tx-start-inp" type="date" class="field-input num" value="${escapeHtml(state.memberFilter.start_date)}" />
            </div>
            <div class="field-group">
              <label class="field-label" for="tx-end-inp">截止日期</label>
              <input id="tx-end-inp" type="date" class="field-input num" value="${escapeHtml(state.memberFilter.end_date)}" />
            </div>
            <button type="button" id="tx-filter-btn" class="btn btn-outline">查询流水</button>
            <button type="button" id="tx-reset-btn" class="btn btn-outline">重置</button>
          </div>
          <div class="text-xs num" style="color: var(--ink-secondary);">
            当前筛选：充值合计 <strong>${fmtMoney(txData.filtered_recharge_sum)}</strong> / 核销合计 <strong style="color: var(--emerald-ink);">${fmtMoney(txData.filtered_consume_sum)}</strong>
          </div>
        </div>
        <div class="data-table-wrap" style="max-height: 420px; overflow-y: auto;">
          <table class="data-table">
            <thead>
              <tr>
                <th>营业日期</th>
                <th>会员信息</th>
                <th>账务性质</th>
                <th class="text-right">发生金额</th>
                <th class="text-right">变动后卡余额</th>
                <th>支付/核销方式</th>
                <th>操作备注</th>
              </tr>
            </thead>
            <tbody>${txRows}</tbody>
          </table>
        </div>
      </div>
    </section>
  `;

  root.querySelector("#btn-new-member")?.addEventListener("click", openNewMemberModal);

  const applyMemFilter = () => {
    state.memberFilter.search = root.querySelector("#mem-search-inp")?.value || "";
    renderMembersView();
  };
  root.querySelector("#mem-filter-btn")?.addEventListener("click", applyMemFilter);
  root.querySelector("#mem-search-inp")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") applyMemFilter();
  });

  const applyTxFilter = () => {
    state.memberFilter.tx_member_id = root.querySelector("#tx-member-sel")?.value || "";
    state.memberFilter.tx_type = root.querySelector("#tx-type-sel")?.value || "";
    state.memberFilter.start_date = root.querySelector("#tx-start-inp")?.value || "";
    state.memberFilter.end_date = root.querySelector("#tx-end-inp")?.value || "";
    renderMembersView();
  };
  root.querySelector("#tx-filter-btn")?.addEventListener("click", applyTxFilter);
  root.querySelector("#tx-reset-btn")?.addEventListener("click", () => {
    state.memberFilter.tx_member_id = "";
    state.memberFilter.tx_type = "";
    state.memberFilter.start_date = "";
    state.memberFilter.end_date = "";
    renderMembersView();
  });

  root.querySelectorAll("[data-filter-mid]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.memberFilter.tx_member_id = btn.dataset.filterMid;
      renderMembersView();
    });
  });

  root.querySelectorAll("[data-tx-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      openMemberTxModal({
        memberId: Number(btn.dataset.mid),
        memberName: btn.dataset.mname,
        currentBalance: Number(btn.dataset.mbal),
        txType: btn.dataset.txAction,
      });
    });
  });
}

function openNewMemberModal() {
  openModal(
    "新增储值会员档案",
    `
    <form id="new-member-form" class="flex flex-col gap-4">
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div class="field-group">
          <label class="field-label" for="nm-name">会员姓名</label>
          <input id="nm-name" type="text" required class="field-input" placeholder="例如：周女士 / 张先生" />
        </div>
        <div class="field-group">
          <label class="field-label" for="nm-phone">手机号码 (唯一标识)</label>
          <input id="nm-phone" type="tel" required class="field-input num" placeholder="11 位手机号" />
        </div>
      </div>
      <div class="field-group">
        <label class="field-label" for="nm-note">备注（如口味偏好、忌口或常买品类）</label>
        <input id="nm-note" type="text" class="field-input" placeholder="例如：偏好无籽晴王、果切不要芒果" />
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t" style="border-color: var(--border-subtle);">
        <div class="field-group">
          <label class="field-label" for="nm-init-amt">开卡首充金额 (元，填 0 为仅建档)</label>
          <input id="nm-init-amt" type="number" step="0.01" min="0" value="1000" class="field-input num" />
        </div>
        <div class="field-group">
          <label class="field-label" for="nm-pay">首充收款方式</label>
          <select id="nm-pay" class="field-select">
            <option value="微信收款码">微信收款码</option>
            <option value="支付宝碰一碰">支付宝碰一碰</option>
            <option value="现金">现金</option>
          </select>
        </div>
      </div>
      <p id="nm-error" class="field-error hidden"></p>
      <div class="flex justify-end gap-2 pt-2">
        <button type="button" id="nm-cancel" class="btn btn-outline">取消</button>
        <button type="submit" class="btn btn-primary">建档并保存</button>
      </div>
    </form>
    `
  );

  document.getElementById("nm-cancel")?.addEventListener("click", closeModal);
  document.getElementById("new-member-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("nm-error");
    try {
      const res = await apiRequest("/api/members", {
        method: "POST",
        body: {
          name: document.getElementById("nm-name").value,
          phone: document.getElementById("nm-phone").value,
          note: document.getElementById("nm-note").value,
          initial_recharge: Number(document.getElementById("nm-init-amt").value || 0),
          payment_method: document.getElementById("nm-pay").value,
        },
      });
      closeModal();
      await refreshGlobalMeta();
      await renderMembersView();
      if (res.initial_recharge > 0) {
        showReserveLockReceiptModal(res.member.name, res.initial_recharge, res.locked_reserve_added, res.settlement_warning);
      } else {
        toast(`已创建会员【${res.member.name}】档案`, "ok");
      }
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
    }
  });
}

function openMemberTxModal({ memberId, memberName, currentBalance, txType }) {
  const isRecharge = txType === "RECHARGE";
  openModal(
    isRecharge ? `会员储值充值 - ${memberName}` : `会员消费核销扣款 - ${memberName}`,
    `
    <form id="member-tx-form" class="flex flex-col gap-4">
      <div class="p-3.5 rounded-lg flex items-center justify-between" style="background: var(--bg-subtle);">
        <span class="text-xs font-semibold" style="color: var(--ink-secondary);">当前卡内可用余额</span>
        <span class="text-xl font-bold num">${fmtMoney(currentBalance)}</span>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div class="field-group">
          <label class="field-label" for="mtx-amount">${isRecharge ? "本次充值金额 (元)" : "本次消费核销金额 (元)"}</label>
          <input id="mtx-amount" type="number" step="0.01" min="0.01" required class="field-input num text-base font-bold" placeholder="0.00" />
        </div>
        <div class="field-group">
          <label class="field-label" for="mtx-date">归属营业日期</label>
          <input id="mtx-date" type="date" required class="field-input num" value="${todayIso()}" />
        </div>
      </div>

      ${
        isRecharge
          ? `
        <div class="field-group">
          <label class="field-label" for="mtx-pay">收款码入账通道（须与打烊三端收款一致）</label>
          <select id="mtx-pay" class="field-select">
            <option value="微信收款码">微信收款码</option>
            <option value="支付宝碰一碰">支付宝碰一碰</option>
            <option value="现金">现金</option>
          </select>
        </div>
        <div class="panel-redline p-3.5 text-xs leading-relaxed" style="color: var(--crimson-ink);">
          <div class="font-bold">财务风控提示：本次充值计入预付负债，不计入当日真实营收</div>
          <div class="mt-1">新增锁定 65% 进货备付金预览：<strong id="mtx-reserve-preview" class="num text-sm">¥0.00</strong>（专款留存保障进货兑付）</div>
        </div>`
          : `
        <div class="panel-emerald p-3.5 text-xs leading-relaxed" style="color: var(--emerald-ink);">
          <div class="font-bold">权责确认提示：核销扣减卡余额，全额计入当日真实营收</div>
          <div class="mt-1">扣款后预计剩余卡余额：<strong id="mtx-after-preview" class="num text-sm">${fmtMoney(currentBalance)}</strong></div>
        </div>`
      }

      <div class="field-group">
        <label class="field-label" for="mtx-note">商品明细或备注</label>
        <input id="mtx-note" type="text" class="field-input" placeholder="${
          isRecharge ? "例如：充 2000 赠鲜切果盘体验券 2 张" : "例如：草莓蓝莓阳光三拼盒 + 蓝莓"
        }" />
      </div>

      <p id="mtx-error" class="field-error hidden"></p>

      <div class="flex justify-end gap-2 pt-2">
        <button type="button" id="mtx-cancel" class="btn btn-outline">取消</button>
        <button type="submit" id="mtx-submit" class="btn ${isRecharge ? "btn-primary" : "btn-emerald"}">
          ${isRecharge ? "确认充值入账" : "确认核销扣款"}
        </button>
      </div>
    </form>
    `
  );

  const amtInp = document.getElementById("mtx-amount");
  const errEl = document.getElementById("mtx-error");
  const submitBtn = document.getElementById("mtx-submit");

  amtInp?.focus();
  amtInp?.addEventListener("input", () => {
    const val = Number(amtInp.value || 0);
    if (isRecharge) {
      const prev = document.getElementById("mtx-reserve-preview");
      if (prev) prev.textContent = fmtMoney(val * 0.65);
    } else {
      const afterEl = document.getElementById("mtx-after-preview");
      const after = currentBalance - val;
      if (afterEl) afterEl.textContent = fmtMoney(after);
      if (val > currentBalance + 1e-6) {
        if (errEl) {
          errEl.textContent = `余额不足拦截：当前余额 ${fmtMoney(currentBalance)}，最多可核销 ${fmtMoney(currentBalance)}`;
          errEl.classList.remove("hidden");
        }
        if (submitBtn) submitBtn.disabled = true;
      } else {
        errEl?.classList.add("hidden");
        if (submitBtn) submitBtn.disabled = false;
      }
    }
  });

  document.getElementById("mtx-cancel")?.addEventListener("click", closeModal);
  document.getElementById("member-tx-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await apiRequest("/api/members/transaction", {
        method: "POST",
        body: {
          member_id: memberId,
          tx_type: txType,
          amount: Number(amtInp.value || 0),
          tx_date: document.getElementById("mtx-date").value,
          payment_method: isRecharge ? document.getElementById("mtx-pay").value : "会员余额核销",
          note: document.getElementById("mtx-note").value,
        },
      });
      closeModal();
      await refreshGlobalMeta();
      await renderMembersView();
      if (isRecharge) {
        showReserveLockReceiptModal(res.member_name, res.amount, res.locked_reserve_added, res.settlement_warning, res.total_reserve_redline);
      } else {
        toast(`核销成功：已扣减【${res.member_name}】${fmtMoney(res.amount)} 并计入 ${res.tx_date} 真实营收`, "ok");
        if (res.settlement_warning) toast(res.settlement_warning, "warn", 6000);
      }
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
    }
  });
}

function showReserveLockReceiptModal(memberName, rechargeAmount, lockedAdded, warningText, totalRedline) {
  openModal(
    "充值入账回执与进货备付金锁定提醒",
    `
    <div class="flex flex-col gap-4">
      <div class="text-sm leading-relaxed">
        会员 <strong>${escapeHtml(memberName)}</strong> 本次充值 <strong class="num">${fmtMoney(rechargeAmount)}</strong> 已计入预付卡负债账本（<strong>不计入当日真实营收</strong>）。
      </div>
      <div class="panel-redline p-4 flex flex-col gap-2">
        <div class="text-xs font-bold" style="color: var(--crimson-ink);">本次新增锁定进货备付金 (65%)</div>
        <div class="text-2xl font-bold num" style="color: var(--crimson-ink);">${fmtMoney(lockedAdded)}</div>
        ${
          totalRedline !== undefined
            ? `<div class="text-xs num" style="color: var(--crimson-ink);">全店累计不可动用备付金红线已达：<strong>${fmtMoney(totalRedline)}</strong></div>`
            : ""
        }
        <div class="text-xs" style="color: var(--crimson-ink);">
          风控约束：此笔备付金专用于后续鲜果采购兑付，严禁挪作非进货开支。
        </div>
      </div>
      ${
        warningText
          ? `<div class="panel-amber p-3 text-xs font-medium" style="color: var(--amber-ink);">${escapeHtml(warningText)}</div>`
          : ""
      }
      <div class="flex justify-end">
        <button type="button" id="receipt-ok-btn" class="btn btn-primary">我已知晓</button>
      </div>
    </div>
    `,
    "480px"
  );
  document.getElementById("receipt-ok-btn")?.addEventListener("click", closeModal);
}
