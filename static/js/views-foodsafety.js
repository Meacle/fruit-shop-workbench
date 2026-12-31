import { apiRequest, escapeHtml, fmtNum } from "/static/js/api.js?v=4.2.0";
import { icon } from "/static/js/icons.js?v=4.2.0";
import { canManageOa, currentMonthIso, refreshGlobalMeta, toast, todayIso } from "/static/js/state.js?v=4.2.0";

let ccMonth = currentMonthIso();

export async function renderColdChainTab(slot) {
  if (!slot) return;
  const isMgr = canManageOa();
  slot.innerHTML = `<div class="skeleton h-28 mb-4"></div><div class="skeleton h-72"></div>`;

  let ccData;
  let certData;
  try {
    [ccData, certData] = await Promise.all([
      apiRequest(`/api/oa/cold-chain?month=${encodeURIComponent(ccMonth)}`),
      apiRequest("/api/oa/health-certs?within_days=30"),
    ]);
  } catch (err) {
    slot.innerHTML = `<div class="panel p-6 text-sm" style="color: var(--crimson-ink);">加载食安台账失败：${escapeHtml(err.message)}</div>`;
    return;
  }

  const logs = ccData.logs || [];
  const alerts = certData.alerts || [];
  const certs = certData.certs || [];

  slot.innerHTML = `
    <div class="flex flex-col gap-5">
      ${alerts.length ? `
        <div class="panel-redline p-4 flex flex-col gap-1.5">
          <div class="text-xs font-bold" style="color: var(--crimson-ink);">健康证到期预警（提前 30 天提醒续办）</div>
          <div class="flex flex-wrap gap-2">
            ${alerts.map((a) => `
              <span class="badge badge-crimson num">
                ${escapeHtml(a.display_name)}：${a.days_left < 0 ? `已过期 ${Math.abs(a.days_left)} 天` : `剩 ${a.days_left} 天`} (${escapeHtml(a.health_cert_expiry)})
              </span>
            `).join("")}
          </div>
        </div>
      ` : ""}

      <div class="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <form id="cc-form" class="panel p-5 xl:col-span-4 flex flex-col gap-3">
          <div class="flex items-center justify-between">
            <h3 class="text-base font-bold m-0">冷链温度与消毒登记</h3>
            <span class="badge badge-neutral">风幕<=8℃ / 冷库<=4℃</span>
          </div>
          <div class="grid grid-cols-2 gap-3">
            <div class="field-group">
              <label class="field-label">日期</label>
              <input id="cc-date" type="date" required class="field-input num" value="${todayIso()}" />
            </div>
            <div class="field-group">
              <label class="field-label">班次</label>
              <select id="cc-shift" class="field-input">
                <option value="morning">早班</option>
                <option value="evening">晚班</option>
              </select>
            </div>
            <div class="field-group">
              <label class="field-label">风幕柜温度 (℃)</label>
              <input id="cc-cab" type="number" step="0.1" required class="field-input num font-bold" value="4.0" />
            </div>
            <div class="field-group">
              <label class="field-label">冷库温度 (℃)</label>
              <input id="cc-frz" type="number" step="0.1" required class="field-input num font-bold" value="2.0" />
            </div>
          </div>
          <label class="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
            <input id="cc-dis" type="checkbox" checked />
            <span>已完成砧板、刀具与操作台清洁消毒</span>
          </label>
          <div class="field-group">
            <label class="field-label">备注 / 异常处置说明</label>
            <input id="cc-note" type="text" class="field-input" placeholder="如：制冷机化霜期间复测正常" />
          </div>
          <button type="submit" class="btn btn-primary justify-center">${icon("save", 15)}<span>保存冷链自查记录</span></button>
        </form>

        <section class="panel p-5 xl:col-span-8 flex flex-col gap-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 class="text-base font-bold m-0">月度冷链与食安自查台账</h3>
              <p class="text-xs m-0 mt-0.5 num" style="color: var(--ink-muted);">
                共 ${ccData.summary?.total || 0} 条记录 / 超温预警 ${ccData.summary?.alert_count || 0} 条
              </p>
            </div>
            <div class="flex flex-wrap items-center gap-2 no-print">
              <input id="cc-month" type="month" class="field-input num text-xs" style="width: 150px; padding: 6px 9px;" value="${escapeHtml(ccMonth)}" />
              <a href="/api/oa/cold-chain/export.xlsx?month=${encodeURIComponent(ccMonth)}" class="btn btn-sm btn-emerald no-underline">${icon("download", 14)}<span>导出食安备查表 (.xlsx)</span></a>
              <button type="button" id="cc-print-btn" class="btn btn-sm btn-outline">${icon("printer", 14)}<span>打印</span></button>
            </div>
          </div>

          <div class="table-scroll">
            <table class="data-table">
              <thead>
                <tr>
                  <th>日期 / 班次</th>
                  <th class="text-right">风幕柜</th>
                  <th class="text-right">冷库</th>
                  <th>消毒状态</th>
                  <th>状态评估</th>
                  <th>登记人</th>
                  <th>备注</th>
                  <th class="text-right no-print">操作</th>
                </tr>
              </thead>
              <tbody>
                ${logs.length ? logs.map((l) => `
                  <tr style="${l.is_alert ? "background: var(--crimson-soft);" : ""}">
                    <td class="num text-xs font-semibold">${escapeHtml(l.log_date)} / ${l.shift === "morning" ? "早班" : "晚班"}</td>
                    <td class="text-right num font-bold" style="color: ${l.cabinet_temp > 8 ? "var(--crimson-ink)" : "var(--ink-primary)"};">${fmtNum(l.cabinet_temp, 1)}℃</td>
                    <td class="text-right num font-bold" style="color: ${l.freezer_temp > 4 ? "var(--crimson-ink)" : "var(--ink-primary)"};">${fmtNum(l.freezer_temp, 1)}℃</td>
                    <td><span class="badge ${l.disinfected ? "badge-emerald" : "badge-amber"}">${l.disinfected ? "已消毒" : "未完成"}</span></td>
                    <td>${l.is_alert ? `<span class="badge badge-crimson">${escapeHtml(l.alert_reason || "超温预警")}</span>` : '<span class="badge badge-emerald">正常</span>'}</td>
                    <td class="text-xs">${escapeHtml(l.operator_name || "-")}</td>
                    <td class="text-xs">${escapeHtml(l.note || "-")}</td>
                    <td class="text-right no-print">
                      ${isMgr ? `<button type="button" class="btn btn-sm btn-danger cc-del-btn" data-id="${l.id}">删除</button>` : '<span class="text-xs" style="color: var(--ink-muted);">-</span>'}
                    </td>
                  </tr>
                `).join("") : '<tr><td colspan="8" class="text-center py-8 text-xs" style="color: var(--ink-muted);">本月暂无冷链温度登记记录</td></tr>'}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <section class="panel p-5 flex flex-col gap-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-sm font-bold m-0">在岗人员健康证台账（在「账号与权限管理」中维护编号与到期日）</h3>
          <span class="badge ${alerts.length ? "badge-crimson" : "badge-emerald"} num">${alerts.length ? `${alerts.length} 人需续办` : "全部正常或未登记"}</span>
        </div>
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>员工姓名</th>
                <th>岗位标签</th>
                <th>健康证编号</th>
                <th>到期日期</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              ${certs.map((c) => `
                <tr>
                  <td class="font-bold">${escapeHtml(c.display_name)}</td>
                  <td class="text-xs">${escapeHtml(c.role_label || "-")}</td>
                  <td class="num text-xs">${escapeHtml(c.health_cert_no || "未登记")}</td>
                  <td class="num text-xs">${escapeHtml(c.health_cert_expiry || "未登记")}</td>
                  <td>
                    ${c.status === "expired"
                      ? `<span class="badge badge-crimson num">已过期 ${Math.abs(c.days_left)} 天</span>`
                      : c.status === "expiring"
                        ? `<span class="badge badge-amber num">剩 ${c.days_left} 天续办</span>`
                        : c.status === "valid"
                          ? `<span class="badge badge-emerald num">有效 (${c.days_left} 天)</span>`
                          : '<span class="badge badge-neutral">待录入</span>'}
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  `;

  slot.querySelector("#cc-month")?.addEventListener("change", (e) => {
    ccMonth = e.target.value || currentMonthIso();
    renderColdChainTab(slot);
  });
  slot.querySelector("#cc-print-btn")?.addEventListener("click", () => window.print());

  slot.querySelector("#cc-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await apiRequest("/api/oa/cold-chain", {
        method: "POST",
        body: {
          log_date: slot.querySelector("#cc-date").value,
          shift: slot.querySelector("#cc-shift").value,
          cabinet_temp: Number(slot.querySelector("#cc-cab").value),
          freezer_temp: Number(slot.querySelector("#cc-frz").value),
          disinfected: Boolean(slot.querySelector("#cc-dis").checked),
          note: slot.querySelector("#cc-note").value.trim(),
        },
      });
      if (res.log?.is_alert) {
        toast(`已登记，但检测到超温预警：${res.log.alert_reason}，请立即检修！`, "error", 6000);
      } else {
        toast("冷链温度与消毒记录已保存", "ok");
      }
      await refreshGlobalMeta();
      await renderColdChainTab(slot);
    } catch (err) {
      toast(err.message || "保存失败", "error");
    }
  });

  slot.querySelectorAll(".cc-del-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!window.confirm("确认删除该条冷链登记记录吗？")) return;
      try {
        await apiRequest(`/api/oa/cold-chain/${btn.dataset.id}`, { method: "DELETE" });
        toast("已删除冷链记录", "ok");
        await renderColdChainTab(slot);
      } catch (err) {
        toast(err.message || "删除失败", "error");
      }
    });
  });
}

/* ==================== Phase 4: Sales Commission Leaderboard ==================== */
let commMonth = currentMonthIso();

export async function renderCommissionTab(slot) {
  if (!slot) return;
  const isMgr = canManageOa();
  slot.innerHTML = `<div class="skeleton h-28 mb-4"></div><div class="skeleton h-72"></div>`;
  let data;
  try {
    data = await apiRequest(`/api/oa/commissions?month=${encodeURIComponent(commMonth)}`);
  } catch (err) {
    slot.innerHTML = `<div class="panel p-6 text-sm" style="color: var(--crimson-ink);">加载提成榜单失败：${escapeHtml(err.message)}</div>`;
    return;
  }

  const rules = data.rules || {};
  const ranking = data.ranking || [];
  const entries = data.entries || [];
  const staffOpts = data.staff_options || [];
  const mySum = data.my_summary || {};

  slot.innerHTML = `
    <div class="flex flex-col gap-5">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 class="text-base font-bold m-0">兼职与店员销售提成激励小榜</h3>
          <p class="text-xs m-0 mt-0.5" style="color: var(--ink-secondary);">
            自动汇总已完成定制礼盒与清仓/高毛利成交，提成已并入「打卡与工时薪资」应发总额。${isMgr ? "管理态可见全员明细。" : "普通员工仅可见个人明细与匿名排名。"}
          </p>
        </div>
        <input id="cm-month" type="month" class="field-input num text-xs" style="width: 150px; padding: 6px 9px;" value="${escapeHtml(commMonth)}" />
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-3 gap-3">
        <div class="kpi-card">
          <div class="kpi-label">我的本月提成订单</div>
          <div class="kpi-value num">${Number(mySum.order_count || 0)} 单</div>
        </div>
        <div class="kpi-card panel-emerald">
          <div class="kpi-label">我的本月预计提成</div>
          <div class="kpi-value num" style="color: var(--emerald-ink);">¥${fmtNum(mySum.commission_amount || 0, 2)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">${isMgr ? "全店本月提成总额" : "当前礼盒提成规则"}</div>
          <div class="kpi-value num">${isMgr ? `¥${fmtNum(data.total_commission || 0, 2)}` : (rules.gift_mode === "fixed" ? `满${rules.gift_threshold}奖¥${rules.gift_fixed_bonus}` : `${rules.gift_rate_pct}%`)}</div>
        </div>
      </div>

      <div class="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div class="xl:col-span-5 flex flex-col gap-4">
          ${isMgr ? `
            <form id="cm-rules-form" class="panel p-5 flex flex-col gap-3">
              <h4 class="text-sm font-bold m-0">提成规则设置（管理员）</h4>
              <div class="grid grid-cols-2 gap-2.5 text-xs">
                <div class="field-group col-span-2">
                  <label class="field-label">定制礼盒提成模式</label>
                  <select id="cr-mode" class="field-input">
                    <option value="percent" ${rules.gift_mode === "fixed" ? "" : "selected"}>按礼盒实收百分比提成</option>
                    <option value="fixed" ${rules.gift_mode === "fixed" ? "selected" : ""}>满额每单固定奖励</option>
                  </select>
                </div>
                <div class="field-group">
                  <label class="field-label">礼盒百分比 (%)</label>
                  <input id="cr-rate" type="number" step="0.1" min="0" max="50" class="field-input num" value="${escapeHtml(rules.gift_rate_pct ?? 3)}" />
                </div>
                <div class="field-group">
                  <label class="field-label">清仓/高毛利零食 (%)</label>
                  <input id="cr-cl-rate" type="number" step="0.1" min="0" max="50" class="field-input num" value="${escapeHtml(rules.clearance_rate_pct ?? 2)}" />
                </div>
                <div class="field-group">
                  <label class="field-label">满额门槛 (元)</label>
                  <input id="cr-thr" type="number" step="1" min="0" class="field-input num" value="${escapeHtml(rules.gift_threshold ?? 200)}" />
                </div>
                <div class="field-group">
                  <label class="field-label">固定奖励 (元/单)</label>
                  <input id="cr-bonus" type="number" step="0.5" min="0" class="field-input num" value="${escapeHtml(rules.gift_fixed_bonus ?? 10)}" />
                </div>
              </div>
              <button type="submit" class="btn btn-sm btn-primary justify-center">保存提成规则</button>
            </form>
          ` : ""}

          <form id="cm-sale-form" class="panel p-5 flex flex-col gap-3">
            <h4 class="text-sm font-bold m-0">登记晚市清仓 / 高毛利零食成交</h4>
            <div class="grid grid-cols-2 gap-2.5">
              <div class="field-group">
                <label class="field-label">成交日期</label>
                <input id="cs-date" type="date" required class="field-input num" value="${todayIso()}" />
              </div>
              <div class="field-group">
                <label class="field-label">成交类型</label>
                <select id="cs-type" class="field-input">
                  <option value="clearance">晚市清仓成交</option>
                  <option value="high_margin">高毛利零食成交</option>
                </select>
              </div>
              <div class="field-group col-span-2">
                <label class="field-label">商品说明 *</label>
                <input id="cs-item" type="text" required class="field-input" placeholder="如：晚市草莓清仓 3 盒 / 冻干礼袋 2 份" />
              </div>
              <div class="field-group">
                <label class="field-label">成交金额 (元) *</label>
                <input id="cs-amt" type="number" step="0.01" min="0.01" required class="field-input num font-bold" />
              </div>
              <div class="field-group">
                <label class="field-label">经手销售员</label>
                <select id="cs-staff" class="field-input">
                  ${staffOpts.map((u) => `<option value="${u.id}">${escapeHtml(u.display_name || u.username)}</option>`).join("")}
                </select>
              </div>
            </div>
            <button type="submit" class="btn btn-sm btn-emerald justify-center">登记成交并计提</button>
          </form>
        </div>

        <div class="xl:col-span-7 flex flex-col gap-4">
          <section class="panel p-5 flex flex-col gap-3">
            <h4 class="text-sm font-bold m-0">本月激励排行榜</h4>
            <div class="table-scroll">
              <table class="data-table">
                <thead><tr><th>排名</th><th>销售员</th><th class="text-right">成交单数</th><th class="text-right">成交总额</th><th class="text-right">预计提成</th></tr></thead>
                <tbody>
                  ${ranking.length ? ranking.map((r, i) => `
                    <tr style="${r.is_me ? "background: var(--brand-orange-soft);" : ""}">
                      <td class="num font-bold">#${r.rank || i + 1}</td>
                      <td class="font-semibold">${escapeHtml(r.display_name)}</td>
                      <td class="text-right num">${Number(r.order_count || 0)}</td>
                      <td class="text-right num">${r.sales_amount != null ? `¥${fmtNum(r.sales_amount, 2)}` : "已隐藏"}</td>
                      <td class="text-right num font-bold" style="color: var(--emerald-ink);">${r.commission_amount != null ? `¥${fmtNum(r.commission_amount, 2)}` : "已隐藏"}</td>
                    </tr>
                  `).join("") : '<tr><td colspan="5" class="text-center py-6 text-xs" style="color: var(--ink-muted);">本月暂无提成成交记录</td></tr>'}
                </tbody>
              </table>
            </div>
          </section>

          <section class="panel p-5 flex flex-col gap-3">
            <h4 class="text-sm font-bold m-0">${isMgr ? "全员提成明细" : "我的提成明细"}</h4>
            <div class="table-scroll">
              <table class="data-table">
                <thead><tr><th>日期</th><th>来源/商品</th><th>销售员</th><th class="text-right">金额</th><th class="text-right">提成</th><th class="text-right">操作</th></tr></thead>
                <tbody>
                  ${entries.length ? entries.map((en) => `
                    <tr>
                      <td class="num text-xs">${escapeHtml(en.date)}</td>
                      <td class="text-xs font-semibold">${escapeHtml(en.title)}</td>
                      <td class="text-xs">${escapeHtml(en.sales_staff_name)}</td>
                      <td class="text-right num">¥${fmtNum(en.sale_amount, 2)}</td>
                      <td class="text-right num font-bold" style="color: var(--emerald-ink);">¥${fmtNum(en.commission_amount, 2)}</td>
                      <td class="text-right">
                        ${isMgr && en.source === "commission_sale" ? `<button type="button" class="btn btn-sm btn-danger cm-del-sale" data-id="${en.id}">删</button>` : '<span class="text-xs" style="color: var(--ink-muted);">-</span>'}
                      </td>
                    </tr>
                  `).join("") : '<tr><td colspan="6" class="text-center py-6 text-xs" style="color: var(--ink-muted);">暂无明细</td></tr>'}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    </div>
  `;

  slot.querySelector("#cm-month")?.addEventListener("change", (e) => {
    commMonth = e.target.value || currentMonthIso();
    renderCommissionTab(slot);
  });

  slot.querySelector("#cm-rules-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await apiRequest("/api/oa/commissions/rules", {
        method: "PUT",
        body: {
          gift_mode: slot.querySelector("#cr-mode").value,
          gift_rate_pct: Number(slot.querySelector("#cr-rate").value || 0),
          clearance_rate_pct: Number(slot.querySelector("#cr-cl-rate").value || 0),
          gift_threshold: Number(slot.querySelector("#cr-thr").value || 0),
          gift_fixed_bonus: Number(slot.querySelector("#cr-bonus").value || 0),
        },
      });
      toast("提成规则已更新，榜单已实时重算", "ok");
      await renderCommissionTab(slot);
    } catch (err) {
      toast(err.message || "保存规则失败", "error");
    }
  });

  slot.querySelector("#cm-sale-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await apiRequest("/api/oa/commissions/sales", {
        method: "POST",
        body: {
          sale_date: slot.querySelector("#cs-date").value,
          sale_type: slot.querySelector("#cs-type").value,
          item_name: slot.querySelector("#cs-item").value.trim(),
          sale_amount: Number(slot.querySelector("#cs-amt").value || 0),
          sales_staff_id: Number(slot.querySelector("#cs-staff").value || 0),
        },
      });
      toast("已登记提成成交并计入本月激励榜", "ok");
      await renderCommissionTab(slot);
    } catch (err) {
      toast(err.message || "登记失败", "error");
    }
  });

  slot.querySelectorAll(".cm-del-sale").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!window.confirm("确认删除该条提成成交记录吗？")) return;
      try {
        await apiRequest(`/api/oa/commissions/sales/${btn.dataset.id}`, { method: "DELETE" });
        toast("已删除提成记录", "ok");
        await renderCommissionTab(slot);
      } catch (err) {
        toast(err.message || "删除失败", "error");
      }
    });
  });
}
