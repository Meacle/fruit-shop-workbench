import { apiRequest, escapeHtml, fmtMoney, fmtNum } from "/static/js/api.js?v=4.2.0";
import { icon } from "/static/js/icons.js?v=4.2.0";
import { canManageOa, canViewFinance, closeModal, hasPerm, openModal, refreshGlobalMeta, state, toast, todayIso } from "/static/js/state.js?v=4.2.0";

/* ==================== 1. B2B 团购与月结应收账款 (A/R) ==================== */
function openB2bBillModal(bill = null, onSaved = null) {
  const isEdit = Boolean(bill);
  const defaultDue = new Date(Date.now() + 15 * 86400 * 1000).toISOString().slice(0, 10);
  openModal(
    isEdit ? `编辑挂账单 (${bill.bill_no})` : "新增 B2B 团购挂账单",
    `
    <form id="b2b-bill-form" class="flex flex-col gap-3">
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div class="field-group sm:col-span-2">
          <label class="field-label">单位 / 科室名称 *</label>
          <input id="b2b-org" type="text" required class="field-input" value="${escapeHtml(bill?.org_name || "")}" placeholder="如：常州市第一人民医院心内科" />
        </div>
        <div class="field-group">
          <label class="field-label">联系人</label>
          <input id="b2b-contact" type="text" class="field-input" value="${escapeHtml(bill?.contact_name || "")}" placeholder="如：陈护士长" />
        </div>
        <div class="field-group">
          <label class="field-label">联系电话</label>
          <input id="b2b-phone" type="text" class="field-input num" value="${escapeHtml(bill?.contact_phone || "")}" placeholder="手机号或科室座机" />
        </div>
        <div class="field-group">
          <label class="field-label">应收总额 (元) *</label>
          <input id="b2b-total" type="number" step="0.01" min="0.01" required class="field-input num font-bold" value="${escapeHtml(bill?.total_amount ?? "")}" />
        </div>
        ${isEdit ? "" : `
          <div class="field-group">
            <label class="field-label">已收定金/首款 (元)</label>
            <input id="b2b-paid" type="number" step="0.01" min="0" class="field-input num" value="0" />
          </div>
        `}
        <div class="field-group">
          <label class="field-label">约定回款日 *</label>
          <input id="b2b-due" type="date" required class="field-input num" value="${escapeHtml(bill?.due_date || defaultDue)}" />
        </div>
        <div class="field-group">
          <label class="field-label">开票状态</label>
          <select id="b2b-inv" class="field-input">
            <option value="UNINVOICED" ${bill?.invoice_status === "INVOICED" ? "" : "selected"}>未开票</option>
            <option value="INVOICED" ${bill?.invoice_status === "INVOICED" ? "selected" : ""}>已开票</option>
          </select>
        </div>
        <div class="field-group sm:col-span-2">
          <label class="field-label">挂账事由 / 商品明细</label>
          <input id="b2b-items" type="text" class="field-input" value="${escapeHtml(bill?.item_summary || "")}" placeholder="如：果切茶歇拼盘 12 盒 + 精品礼盒 4 提" />
        </div>
        <div class="field-group sm:col-span-2">
          <label class="field-label">备注</label>
          <input id="b2b-note" type="text" class="field-input" value="${escapeHtml(bill?.note || "")}" placeholder="选填，如月结报销抬头" />
        </div>
      </div>
      <div class="flex justify-end gap-2 pt-2">
        <button type="button" class="btn btn-outline" id="b2b-cancel">取消</button>
        <button type="submit" class="btn btn-primary">${isEdit ? "保存修改" : "创建挂账单"}</button>
      </div>
    </form>
    `,
    "560px"
  );
  document.getElementById("b2b-cancel")?.addEventListener("click", closeModal);
  document.getElementById("b2b-bill-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = {
      org_name: document.getElementById("b2b-org").value.trim(),
      contact_name: document.getElementById("b2b-contact").value.trim(),
      contact_phone: document.getElementById("b2b-phone").value.trim(),
      total_amount: Number(document.getElementById("b2b-total").value || 0),
      due_date: document.getElementById("b2b-due").value,
      invoice_status: document.getElementById("b2b-inv").value,
      item_summary: document.getElementById("b2b-items").value.trim(),
      note: document.getElementById("b2b-note").value.trim(),
    };
    if (!isEdit) payload.paid_amount = Number(document.getElementById("b2b-paid")?.value || 0);
    try {
      if (isEdit) {
        await apiRequest(`/api/b2b/receivables/${bill.id}`, { method: "PUT", body: payload });
        toast("挂账单已更新", "ok");
      } else {
        await apiRequest("/api/b2b/receivables", { method: "POST", body: payload });
        toast("B2B 挂账单已创建", "ok");
      }
      closeModal();
      await refreshGlobalMeta();
      await onSaved?.();
    } catch (err) {
      toast(err.message || "保存挂账单失败", "error");
    }
  });
}

function openB2bPayModal(bill, onSaved) {
  openModal(
    `录入回款：${bill.org_name}`,
    `
    <form id="b2b-pay-form" class="flex flex-col gap-3">
      <div class="text-xs p-3 rounded-lg num" style="background: var(--bg-subtle);">
        单号 ${escapeHtml(bill.bill_no)} / 应收 <strong>${fmtMoney(bill.total_amount)}</strong> / 已收 ${fmtMoney(bill.paid_amount)} / 待收余额 <strong style="color: var(--crimson-ink);">${fmtMoney(bill.outstanding_amount)}</strong>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div class="field-group">
          <label class="field-label">本次回款金额 (元) *</label>
          <input id="bp-amt" type="number" step="0.01" min="0.01" max="${bill.outstanding_amount}" required class="field-input num font-bold" value="${bill.outstanding_amount}" />
        </div>
        <div class="field-group">
          <label class="field-label">回款日期 *</label>
          <input id="bp-date" type="date" required class="field-input num" value="${todayIso()}" />
        </div>
        <div class="field-group sm:col-span-2">
          <label class="field-label">回款方式</label>
          <select id="bp-method" class="field-input">
            <option value="对公转账">对公转账</option>
            <option value="微信转账">微信转账</option>
            <option value="支付宝">支付宝</option>
            <option value="现金">现金</option>
          </select>
        </div>
        <div class="field-group sm:col-span-2">
          <label class="field-label">备注</label>
          <input id="bp-note" type="text" class="field-input" placeholder="如：财务转账流水尾号" />
        </div>
      </div>
      <div class="flex justify-end gap-2 pt-2">
        <button type="button" class="btn btn-outline" id="bp-cancel">取消</button>
        <button type="submit" class="btn btn-emerald">确认录入回款</button>
      </div>
    </form>
    `,
    "460px"
  );
  document.getElementById("bp-cancel")?.addEventListener("click", closeModal);
  document.getElementById("b2b-pay-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await apiRequest(`/api/b2b/receivables/${bill.id}/payments`, {
        method: "POST",
        body: {
          amount: Number(document.getElementById("bp-amt").value || 0),
          pay_date: document.getElementById("bp-date").value,
          payment_method: document.getElementById("bp-method").value,
          note: document.getElementById("bp-note").value.trim(),
        },
      });
      closeModal();
      toast("回款记录已入账，待收余额已扣减", "ok");
      await refreshGlobalMeta();
      await onSaved?.();
    } catch (err) {
      toast(err.message || "回款录入失败", "error");
    }
  });
}

export async function renderB2bArSubView(slot) {
  if (!slot) return;
  const canEdit = hasPerm("ar:edit");
  slot.innerHTML = `<div class="skeleton h-28 mb-4"></div><div class="skeleton h-72"></div>`;
  let data;
  try {
    data = await apiRequest("/api/b2b/receivables");
  } catch (err) {
    slot.innerHTML = `<div class="panel p-6 text-sm" style="color: var(--crimson-ink);">读取 B2B 应收账款失败：${escapeHtml(err.message)}</div>`;
    return;
  }

  const s = data.summary || {};
  const list = data.receivables || [];

  slot.innerHTML = `
    <div class="flex flex-col gap-5">
      ${s.alert_count > 0 ? `
        <div class="panel-redline px-4 py-3 text-xs font-semibold" style="color: var(--crimson-ink);">
          回款提醒：当前共有 <strong>${s.overdue_count}</strong> 笔已逾期、<strong>${s.due_soon_count}</strong> 笔将在 3 天内到期，请及时跟进开票与对公回款。
        </div>
      ` : ""}

      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div class="kpi-card">
          <div class="kpi-label">应收挂账总额</div>
          <div class="kpi-value num">${fmtMoney(s.total_receivable || 0)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">累计已回款</div>
          <div class="kpi-value num" style="color: var(--emerald-ink);">${fmtMoney(s.total_paid || 0)}</div>
        </div>
        <div class="kpi-card ${s.total_outstanding > 0 ? "panel-amber" : ""}">
          <div class="kpi-label">当前待收余额</div>
          <div class="kpi-value num" style="color: var(--amber-ink);">${fmtMoney(s.total_outstanding || 0)}</div>
        </div>
        <div class="kpi-card ${s.alert_count > 0 ? "panel-redline" : ""}">
          <div class="kpi-label">逾期 / 3 日内到期</div>
          <div class="kpi-value num" style="color: ${s.alert_count > 0 ? "var(--crimson-ink)" : "var(--ink-primary)"};">${Number(s.alert_count || 0)} 笔</div>
        </div>
      </div>

      <section class="panel p-5 flex flex-col gap-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-base font-bold m-0">医院科室 / 企事业单位挂账台账</h3>
            <p class="text-xs m-0 mt-0.5" style="color: var(--ink-secondary);">仅管理员与财务角色可见。支持分次录入回款并自动扣减待收余额。</p>
          </div>
          ${canEdit ? `<button type="button" id="b2b-new-btn" class="btn btn-sm btn-primary">${icon("plus", 14)}<span>新增挂账单</span></button>` : ""}
        </div>

        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>单位 / 事由</th>
                <th>联系人</th>
                <th class="text-right">应收总额</th>
                <th class="text-right">已回款</th>
                <th class="text-right">待收余额</th>
                <th>约定回款日</th>
                <th>开票 / 状态</th>
                <th class="text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              ${list.length ? list.map((b) => {
                const stBadge = b.status === "PAID"
                  ? '<span class="badge badge-emerald">已结清</span>'
                  : b.status === "PARTIAL"
                    ? '<span class="badge badge-amber">部分回款</span>'
                    : '<span class="badge badge-crimson">待回款</span>';
                const dueAlert = b.is_overdue
                  ? `<span class="badge badge-crimson num">逾期 ${Math.abs(b.days_left || 0)} 天</span>`
                  : b.is_due_soon
                    ? `<span class="badge badge-amber num">剩 ${b.days_left || 0} 天</span>`
                    : "";
                return `
                  <tr style="${b.is_overdue ? "background: var(--crimson-soft);" : ""}">
                    <td>
                      <div class="font-bold">${escapeHtml(b.org_name)}</div>
                      <div class="text-[11px]" style="color: var(--ink-muted);">${escapeHtml(b.item_summary || b.bill_no)}</div>
                      ${b.payments && b.payments.length ? `<div class="text-[10px] num mt-0.5" style="color: var(--emerald-ink);">回款记录 ${b.payments.length} 笔</div>` : ""}
                    </td>
                    <td class="text-xs num">${escapeHtml(b.contact_name || "-")} ${b.contact_phone ? `/ ${escapeHtml(b.contact_phone)}` : ""}</td>
                    <td class="text-right num">${fmtMoney(b.total_amount)}</td>
                    <td class="text-right num" style="color: var(--emerald-ink);">${fmtMoney(b.paid_amount)}</td>
                    <td class="text-right num font-bold" style="color: ${b.outstanding_amount > 0 ? "var(--crimson-ink)" : "var(--ink-muted)"};">${fmtMoney(b.outstanding_amount)}</td>
                    <td class="num text-xs">${escapeHtml(b.due_date)} ${dueAlert}</td>
                    <td>
                      <div class="flex flex-col gap-1 items-start">
                        ${stBadge}
                        <span class="badge ${b.invoice_status === "INVOICED" ? "badge-brand" : "badge-neutral"}">${b.invoice_status === "INVOICED" ? "已开票" : "未开票"}</span>
                      </div>
                    </td>
                    <td class="text-right">
                      ${canEdit ? `
                        <div class="inline-flex flex-wrap gap-1 justify-end">
                          ${b.status !== "PAID" ? `<button type="button" class="btn btn-sm btn-emerald b2b-pay-btn" data-id="${b.id}">录回款</button>` : ""}
                          <button type="button" class="btn btn-sm btn-outline b2b-edit-btn" data-id="${b.id}">编辑</button>
                          <button type="button" class="btn btn-sm btn-danger b2b-del-btn" data-id="${b.id}">删除</button>
                        </div>
                      ` : '<span class="text-xs" style="color: var(--ink-muted);">只读</span>'}
                    </td>
                  </tr>
                `;
              }).join("") : '<tr><td colspan="8" class="text-center py-8 text-xs" style="color: var(--ink-muted);">暂无 B2B 挂账记录</td></tr>'}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  `;

  slot.querySelector("#b2b-new-btn")?.addEventListener("click", () => openB2bBillModal(null, () => renderB2bArSubView(slot)));
  slot.querySelectorAll(".b2b-pay-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const b = list.find((i) => String(i.id) === String(btn.dataset.id));
      if (b) openB2bPayModal(b, () => renderB2bArSubView(slot));
    });
  });
  slot.querySelectorAll(".b2b-edit-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const b = list.find((i) => String(i.id) === String(btn.dataset.id));
      if (b) openB2bBillModal(b, () => renderB2bArSubView(slot));
    });
  });
  slot.querySelectorAll(".b2b-del-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const b = list.find((i) => String(i.id) === String(btn.dataset.id));
      if (!b || !window.confirm(`确认删除「${b.org_name}」的挂账单及关联回款记录吗？`)) return;
      try {
        await apiRequest(`/api/b2b/receivables/${b.id}`, { method: "DELETE" });
        toast("挂账单已删除", "ok");
        await refreshGlobalMeta();
        await renderB2bArSubView(slot);
      } catch (err) {
        toast(err.message || "删除失败", "error");
      }
    });
  });
}

/* ==================== 2. 轻量熟客档案 (CRM) & 到货提醒 ==================== */
let crmSearchTerm = "";

function openCrmModal(cust = null, onSaved = null) {
  const isEdit = Boolean(cust);
  openModal(
    isEdit ? `编辑熟客档案：${cust.nickname}` : "新增熟客档案",
    `
    <form id="crm-form" class="flex flex-col gap-3">
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div class="field-group">
          <label class="field-label">熟客称呼 *</label>
          <input id="crm-nick" type="text" required class="field-input" value="${escapeHtml(cust?.nickname || "")}" placeholder="如：林女士 / 张医生" />
        </div>
        <div class="field-group">
          <label class="field-label">手机号</label>
          <input id="crm-phone" type="text" class="field-input num" value="${escapeHtml(cust?.phone || "")}" placeholder="员工账号查看自动中间四位脱敏" />
        </div>
        <div class="field-group sm:col-span-2">
          <label class="field-label">偏好水果标签（逗号分隔，用于进货自动匹配提醒）</label>
          <input id="crm-tags" type="text" class="field-input" value="${escapeHtml(cust?.favorite_tags || "")}" placeholder="如：猫山王, 车厘子, 低糖礼盒, 蓝莓" />
        </div>
        <div class="field-group">
          <label class="field-label">忌口备注</label>
          <input id="crm-avoid" type="text" class="field-input" value="${escapeHtml(cust?.avoid_note || "")}" placeholder="如：不吃芒果、怕酸" />
        </div>
        <div class="field-group">
          <label class="field-label">最近消费偏好</label>
          <input id="crm-pref" type="text" class="field-input" value="${escapeHtml(cust?.recent_preference || "")}" placeholder="如：常购 400g 果切双拼" />
        </div>
        <div class="field-group sm:col-span-2">
          <label class="field-label">补充备注</label>
          <input id="crm-note" type="text" class="field-input" value="${escapeHtml(cust?.note || "")}" placeholder="选填" />
        </div>
      </div>
      <div class="flex justify-end gap-2 pt-2">
        <button type="button" class="btn btn-outline" id="crm-cancel">取消</button>
        <button type="submit" class="btn btn-primary">${isEdit ? "保存熟客" : "添加熟客"}</button>
      </div>
    </form>
    `,
    "540px"
  );
  document.getElementById("crm-cancel")?.addEventListener("click", closeModal);
  document.getElementById("crm-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = {
      nickname: document.getElementById("crm-nick").value.trim(),
      phone: document.getElementById("crm-phone").value.trim(),
      favorite_tags: document.getElementById("crm-tags").value.trim(),
      avoid_note: document.getElementById("crm-avoid").value.trim(),
      recent_preference: document.getElementById("crm-pref").value.trim(),
      note: document.getElementById("crm-note").value.trim(),
    };
    try {
      if (isEdit) {
        await apiRequest(`/api/crm/customers/${cust.id}`, { method: "PUT", body: payload });
        toast("熟客档案已更新", "ok");
      } else {
        await apiRequest("/api/crm/customers", { method: "POST", body: payload });
        toast("熟客档案已创建", "ok");
      }
      closeModal();
      await onSaved?.();
    } catch (err) {
      toast(err.message || "保存熟客失败", "error");
    }
  });
}

export function openCrmMatchModal(foodName, matches = []) {
  openModal(
    `到货匹配提醒：「${foodName}」命中 ${matches.length} 位熟客`,
    `
    <div class="flex flex-col gap-2.5">
      <div class="text-xs" style="color: var(--ink-secondary);">可根据偏好标签定向微信私信推新，提升高客单回购率。</div>
      ${matches.map((m) => `
        <div class="p-3 rounded-xl border flex flex-wrap items-center justify-between gap-2" style="border-color: var(--border-subtle); background: var(--bg-subtle);">
          <div>
            <div class="flex items-center gap-2 flex-wrap">
              <strong class="text-sm">${escapeHtml(m.nickname)}</strong>
              <span class="num text-xs" style="color: var(--ink-secondary);">${escapeHtml(m.phone || "未留电话")}</span>
              ${(m.matched_tags || []).map((t) => `<span class="badge badge-brand">命中: ${escapeHtml(t)}</span>`).join("")}
            </div>
            ${m.avoid_note ? `<div class="text-[11px] mt-1" style="color: var(--crimson-ink);">忌口：${escapeHtml(m.avoid_note)}</div>` : ""}
            ${m.recent_preference ? `<div class="text-[11px] mt-0.5" style="color: var(--ink-muted);">近期偏好：${escapeHtml(m.recent_preference)}</div>` : ""}
          </div>
        </div>
      `).join("")}
      <div class="flex justify-end pt-2">
        <button type="button" class="btn btn-primary" id="crm-m-ok">知道了</button>
      </div>
    </div>
    `,
    "540px"
  );
  document.getElementById("crm-m-ok")?.addEventListener("click", closeModal);
}

export async function renderCrmSubView(slot) {
  if (!slot) return;
  const canEdit = hasPerm("crm:edit");
  const canDel = hasPerm("crm:delete");
  const q = crmSearchTerm ? `?search=${encodeURIComponent(crmSearchTerm)}` : "";
  const data = await apiRequest(`/api/crm/customers${q}`);
  const list = data.customers || [];

  slot.innerHTML = `
    <div class="panel p-5 flex flex-col gap-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 class="text-base font-bold m-0">轻量熟客档案与到货联动</h3>
          <p class="text-xs m-0 mt-0.5" style="color: var(--ink-secondary);">
            进货台账录单时自动匹配偏好标签并提醒推新。${data.phone_masked ? "普通员工视图已自动将手机号中间四位脱敏。" : "管理员视图可见完整手机号。"}
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <input id="crm-search-inp" type="search" class="field-input text-xs" style="width: 190px; padding: 6px 10px;" placeholder="搜索称呼或水果标签" value="${escapeHtml(crmSearchTerm)}" />
          ${canEdit ? `<button type="button" id="crm-new-btn" class="btn btn-sm btn-primary">${icon("plus", 14)}<span>新增熟客</span></button>` : ""}
        </div>
      </div>

      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>称呼</th>
              <th>手机号</th>
              <th>偏好水果标签</th>
              <th>忌口备注</th>
              <th>最近消费偏好</th>
              <th class="text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            ${list.length ? list.map((c) => `
              <tr>
                <td class="font-bold">${escapeHtml(c.nickname)}</td>
                <td class="num text-xs">${escapeHtml(c.phone || "-")} ${c.phone_masked ? '<span class="badge badge-neutral">已脱敏</span>' : ""}</td>
                <td>
                  <div class="flex flex-wrap gap-1">
                    ${(c.tags_list || []).length ? c.tags_list.map((t) => `<span class="badge badge-brand">${escapeHtml(t)}</span>`).join("") : '<span class="text-xs" style="color: var(--ink-muted);">-</span>'}
                  </div>
                </td>
                <td class="text-xs" style="color: ${c.avoid_note ? "var(--crimson-ink)" : "var(--ink-muted)"};">${escapeHtml(c.avoid_note || "-")}</td>
                <td class="text-xs">${escapeHtml(c.recent_preference || "-")}</td>
                <td class="text-right">
                  ${canEdit ? `
                    <div class="inline-flex gap-1.5">
                      <button type="button" class="btn btn-sm btn-outline crm-edit-btn" data-id="${c.id}">编辑</button>
                      ${canDel ? `<button type="button" class="btn btn-sm btn-danger crm-del-btn" data-id="${c.id}">删除</button>` : ""}
                    </div>
                  ` : '<span class="text-xs" style="color: var(--ink-muted);">只读</span>'}
                </td>
              </tr>
            `).join("") : '<tr><td colspan="6" class="text-center py-8 text-xs" style="color: var(--ink-muted);">暂无熟客档案</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>
  `;

  slot.querySelector("#crm-search-inp")?.addEventListener("input", (e) => {
    crmSearchTerm = e.target.value.trim();
    renderCrmSubView(slot);
  });
  slot.querySelector("#crm-new-btn")?.addEventListener("click", () => openCrmModal(null, () => renderCrmSubView(slot)));
  slot.querySelectorAll(".crm-edit-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const c = list.find((i) => String(i.id) === String(btn.dataset.id));
      if (c) openCrmModal(c, () => renderCrmSubView(slot));
    });
  });
  slot.querySelectorAll(".crm-del-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const c = list.find((i) => String(i.id) === String(btn.dataset.id));
      if (!c || !window.confirm(`确认删除熟客「${c.nickname}」吗？`)) return;
      try {
        await apiRequest(`/api/crm/customers/${c.id}`, { method: "DELETE" });
        toast("已删除熟客档案", "ok");
        await renderCrmSubView(slot);
      } catch (err) {
        toast(err.message || "删除失败", "error");
      }
    });
  });
}

/* ==================== 3. 晚市智能清仓与微信群接龙生成器 ==================== */
export async function openEveningClearanceModal() {
  openModal("晚市智能清仓与微信群接龙", `<div class="skeleton h-48"></div>`, "780px");
  let data;
  try {
    data = await apiRequest("/api/clearance/candidates");
  } catch (err) {
    const slot = document.getElementById("modal-body-slot");
    if (slot) slot.innerHTML = `<div class="text-sm" style="color: var(--crimson-ink);">加载清仓候选失败：${escapeHtml(err.message)}</div>`;
    return;
  }

  const canPrice = canViewFinance() || canManageOa();
  const masked = Boolean(data.financial_masked);
  const items = (data.candidates || []).map((c) => ({ ...c, checked: true }));
  const slot = document.getElementById("modal-body-slot");
  if (!slot) return;

  const renderInner = () => {
    slot.innerHTML = `
      <div class="flex flex-col gap-4">
        <div class="text-xs" style="color: var(--ink-secondary);">
          自动扫描【今日/超期到期】和【明日到期】的鲜果与零食批次。${masked ? "普通员工仅可见设定清仓价，进价保本底线已自动脱敏。" : "已开启三档快捷清仓定价（保本出清 / 微利 10% / 7 折急清）。"}
        </div>

        <div class="max-h-60 overflow-y-auto flex flex-col gap-2 pr-1">
          ${items.length ? items.map((it, idx) => `
            <div class="p-3 rounded-xl border flex flex-wrap items-center justify-between gap-2" style="border-color: var(--border-subtle); background: var(--bg-subtle);">
              <label class="flex items-center gap-2 min-w-0 cursor-pointer">
                <input type="checkbox" class="cl-pick-cb" data-idx="${idx}" ${it.checked ? "checked" : ""} />
                <div class="min-w-0">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <strong class="text-xs">${escapeHtml(it.name)}</strong>
                    <span class="badge ${it.days_left <= 0 ? "badge-crimson" : "badge-amber"}">${escapeHtml(it.urgency_label)}</span>
                    <span class="text-[11px] num" style="color: var(--ink-muted);">剩 ${fmtNum(it.remaining_qty, 2)} ${escapeHtml(it.unit)}</span>
                  </div>
                  ${!masked ? `<div class="text-[11px] num mt-0.5" style="color: var(--ink-muted);">进价 ${fmtMoney(it.unit_cost)} / 保本 ${fmtMoney(it.breakeven_price)} / 估价零售 ${fmtMoney(it.retail_price)}</div>` : ""}
                </div>
              </label>
              <div class="flex flex-wrap items-center gap-1.5">
                ${canPrice && !masked ? `
                  <button type="button" class="btn btn-sm btn-outline cl-tier-btn" data-idx="${idx}" data-mode="breakeven" data-price="${it.breakeven_price}">保本</button>
                  <button type="button" class="btn btn-sm btn-outline cl-tier-btn" data-idx="${idx}" data-mode="margin10" data-price="${it.margin10_price}">微利10%</button>
                  <button type="button" class="btn btn-sm btn-outline cl-tier-btn" data-idx="${idx}" data-mode="off30" data-price="${it.off30_price}">7折</button>
                ` : ""}
                <div class="flex items-center gap-1">
                  <span class="text-[11px]" style="color: var(--ink-muted);">清仓价</span>
                  <input type="number" step="0.01" min="0" class="field-input num cl-price-inp" data-idx="${idx}" ${canPrice ? "" : "readonly"} style="width: 82px; padding: 4px 6px;" value="${escapeHtml(it.clearance_price)}" />
                </div>
              </div>
            </div>
          `).join("") : '<div class="text-xs py-6 text-center" style="color: var(--ink-muted);">今明两日暂无到期鲜果或零食批次</div>'}
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div class="field-group">
            <label class="field-label">接龙开场白</label>
            <input id="cl-intro" type="text" class="field-input text-xs" value="今晚鲜果清仓福利来啦！全部当日精选，售完即止，手慢无！" />
          </div>
          <div class="field-group">
            <label class="field-label">提货时间说明</label>
            <input id="cl-pickup" type="text" class="field-input text-xs" value="今晚 21:30 前到店自提（支持群内接龙预留）" />
          </div>
        </div>

        <div class="flex flex-wrap gap-2">
          <button type="button" id="cl-gen-btn" class="btn btn-primary">${icon("share", 15)}<span>生成微信群接龙文案</span></button>
          <button type="button" id="cl-copy-btn" class="btn btn-emerald">${icon("copy", 15)}<span>一键复制文案</span></button>
        </div>

        <textarea id="cl-copy-area" rows="9" readonly class="field-input text-xs leading-relaxed" placeholder="点击上方按钮生成带排版的微信群清仓接龙文案..."></textarea>
      </div>
    `;

    slot.querySelectorAll(".cl-pick-cb").forEach((cb) => {
      cb.addEventListener("change", () => {
        items[Number(cb.dataset.idx)].checked = cb.checked;
      });
    });

    slot.querySelectorAll(".cl-tier-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const idx = Number(btn.dataset.idx);
        const price = Number(btn.dataset.price || 0);
        const mode = btn.dataset.mode;
        items[idx].clearance_price = price;
        items[idx].tier_mode = mode;
        const inp = slot.querySelector(`.cl-price-inp[data-idx="${idx}"]`);
        if (inp) inp.value = price.toFixed(2);
        try {
          await apiRequest("/api/clearance/price", {
            method: "PUT",
            body: { item_key: items[idx].item_key, clearance_price: price, tier_mode: mode },
          });
          toast("已保存清仓价", "ok");
        } catch (err) {
          toast(err.message || "保存清仓价失败", "error");
        }
      });
    });

    slot.querySelectorAll(".cl-price-inp").forEach((inp) => {
      inp.addEventListener("change", async () => {
        const idx = Number(inp.dataset.idx);
        const price = Math.max(0, Number(inp.value || 0));
        items[idx].clearance_price = price;
        if (!canPrice) return;
        try {
          await apiRequest("/api/clearance/price", {
            method: "PUT",
            body: { item_key: items[idx].item_key, clearance_price: price, tier_mode: "custom" },
          });
        } catch (_) {
          // ignore silent save error
        }
      });
    });

    const genCopy = async () => {
      const selected = items.filter((i) => i.checked);
      const intro = slot.querySelector("#cl-intro")?.value.trim() || "";
      const pickup = slot.querySelector("#cl-pickup")?.value.trim() || "";
      try {
        const res = await apiRequest("/api/clearance/copy", {
          method: "POST",
          body: { items: selected, intro, pickup_time: pickup },
        });
        const ta = slot.querySelector("#cl-copy-area");
        if (ta) ta.value = res.copy_text || "";
        return res.copy_text || "";
      } catch (err) {
        toast(err.message || "生成文案失败", "error");
        return "";
      }
    };

    slot.querySelector("#cl-gen-btn")?.addEventListener("click", genCopy);
    slot.querySelector("#cl-copy-btn")?.addEventListener("click", async () => {
      let txt = slot.querySelector("#cl-copy-area")?.value || "";
      if (!txt) txt = await genCopy();
      if (!txt) return;
      try {
        await navigator.clipboard.writeText(txt);
        toast("已复制清仓接龙文案，可直接发微信群", "ok");
      } catch (_) {
        slot.querySelector("#cl-copy-area")?.select();
        document.execCommand("copy");
        toast("已复制文案", "ok");
      }
    });

    if (items.length) genCopy();
  };

  renderInner();
}
