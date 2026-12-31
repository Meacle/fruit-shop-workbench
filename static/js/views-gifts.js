import { apiRequest, escapeHtml, fmtMoney } from "/static/js/api.js?v=4.2.0";
import { icon } from "/static/js/icons.js?v=4.2.0";
import { canViewFinance, closeModal, hasPerm, openModal, refreshGlobalMeta, state, toast } from "/static/js/state.js?v=4.2.0";
import { renderB2bArSubView, renderCrmSubView } from "/static/js/views-growth.js?v=4.2.0";

const COLUMNS = [
  { key: "PENDING", label: "待配货", badge: "badge-amber" },
  { key: "PREPARING", label: "配货中", badge: "badge-brand" },
  { key: "READY", label: "待自提/配送", badge: "badge-emerald" },
  { key: "COMPLETED", label: "已完成", badge: "badge-neutral" },
];

const PAYMENT_LABELS = {
  UNPAID: { text: "未付款", cls: "badge-crimson" },
  DEPOSIT: { text: "已付定金", cls: "badge-amber" },
  PAID: { text: "已全款", cls: "badge-emerald" },
};

const DELIVERY_LABELS = {
  PICKUP: "到店自提",
  DELIVERY: "同城闪送",
};

let mobileFilterStatus = "ALL";
let cachedOrders = [];
let cachedRefs = [];
let cachedStaffOptions = [];

function nextStatusOf(status) {
  const idx = COLUMNS.findIndex((c) => c.key === status);
  if (idx >= 0 && idx < COLUMNS.length - 1) return COLUMNS[idx + 1].key;
  return null;
}

function prevStatusOf(status) {
  const idx = COLUMNS.findIndex((c) => c.key === status);
  if (idx > 0) return COLUMNS[idx - 1].key;
  return null;
}

function defaultDeliveryInput() {
  const d = new Date(Date.now() + 3 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatTimeAlert(order) {
  if (order.status === "COMPLETED") return "";
  if (order.is_overdue) {
    return `<span class="badge badge-crimson num">已超时 ${Math.abs(order.minutes_left || 0)} 分钟</span>`;
  }
  if (order.is_urgent) {
    return `<span class="badge badge-crimson num">距交付 ${order.minutes_left || 0} 分钟</span>`;
  }
  return "";
}

function renderOrderCard(order, canEdit, canDel, showFin) {
  const pay = PAYMENT_LABELS[order.payment_status] || PAYMENT_LABELS.DEPOSIT;
  const delLabel = DELIVERY_LABELS[order.delivery_type] || "到店自提";
  const nextSt = nextStatusOf(order.status);
  const prevSt = prevStatusOf(order.status);
  const nextLabel = nextSt ? COLUMNS.find((c) => c.key === nextSt)?.label : "";
  const prevLabel = prevSt ? COLUMNS.find((c) => c.key === prevSt)?.label : "";
  const items = Array.isArray(order.items) ? order.items : [];

  return `
    <article class="gift-card ${order.is_urgent ? "gift-card-urgent" : ""}" data-order-id="${order.id}">
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="text-sm font-extrabold" style="color: var(--ink-primary);">${escapeHtml(order.customer_name)}</span>
            <span class="badge badge-neutral">${escapeHtml(delLabel)}</span>
            ${formatTimeAlert(order)}
          </div>
          <div class="text-[11px] num mt-0.5" style="color: var(--ink-muted);">
            ${escapeHtml(order.order_no)}${order.customer_phone ? " / " + escapeHtml(order.customer_phone) : ""}
          </div>
        </div>
        <span class="badge ${pay.cls} shrink-0">${escapeHtml(pay.text)}</span>
      </div>

      <div class="text-xs mt-2 flex items-center gap-1.5 num" style="color: ${order.is_urgent ? "var(--crimson-ink)" : "var(--ink-secondary)"}; font-weight: ${order.is_urgent ? "700" : "500"};">
        ${icon("clock", 13)}
        <span>交付：${escapeHtml(order.delivery_at)}</span>
      </div>

      <div class="mt-2 p-2 rounded-lg text-xs" style="background: var(--bg-subtle);">
        <div class="font-bold mb-1" style="color: var(--ink-secondary);">果品搭配清单</div>
        ${items.length ? items.map((it) => `
          <div class="flex items-center justify-between gap-2 py-0.5">
            <span>${escapeHtml(it.name)}</span>
            <span class="num font-semibold">${escapeHtml(it.qty)} ${escapeHtml(it.unit || "份")}</span>
          </div>
        `).join("") : '<div style="color: var(--ink-muted);">暂未填写具体搭配</div>'}
      </div>

      ${order.greeting_card ? `
        <div class="mt-2 px-2.5 py-2 rounded-lg text-xs border" style="background: var(--amber-soft); border-color: var(--amber-border); color: var(--amber-ink);">
          <div class="font-bold mb-0.5">贺卡祝福语</div>
          <div>${escapeHtml(order.greeting_card)}</div>
        </div>
      ` : ""}

      <div class="mt-2 flex items-center justify-between gap-2 text-xs num">
        <span>预算金额：<strong>${fmtMoney(order.budget_amount)}</strong></span>
        ${showFin ? `
          <span style="color: var(--emerald-ink);">
            预估毛利 <strong>${order.estimated_profit != null ? fmtMoney(order.estimated_profit) : "已隐藏"}</strong>
            ${order.estimated_margin_pct != null ? `(${order.estimated_margin_pct}%)` : ""}
          </span>
        ` : `<span class="badge badge-neutral">成本毛利已脱敏</span>`}
      </div>

      ${showFin && order.internal_cost != null ? `
        <div class="text-[11px] num mt-1" style="color: var(--ink-muted);">内部成本估算：${fmtMoney(order.internal_cost)}</div>
      ` : ""}

      ${order.internal_note ? `
        <div class="text-[11px] mt-1.5" style="color: var(--ink-secondary);">备注：${escapeHtml(order.internal_note)}</div>
      ` : ""}
      ${order.sales_staff_name ? `
        <div class="text-[11px] mt-1"><span class="badge badge-neutral">经手销售：${escapeHtml(order.sales_staff_name)}</span></div>
      ` : ""}

      <div class="mt-3 pt-2 border-t flex flex-wrap gap-1.5" style="border-color: var(--border-subtle);">
        ${canEdit && prevSt ? `<button type="button" class="btn btn-sm btn-outline gift-move-btn" data-id="${order.id}" data-status="${prevSt}">退回${escapeHtml(prevLabel)}</button>` : ""}
        ${canEdit && nextSt ? `<button type="button" class="btn btn-sm btn-primary gift-move-btn" data-id="${order.id}" data-status="${nextSt}">移至${escapeHtml(nextLabel)}</button>` : ""}
        <button type="button" class="btn btn-sm btn-outline gift-card-preview-btn" data-id="${order.id}">贺卡预览</button>
        ${canEdit ? `<button type="button" class="btn btn-sm btn-outline gift-edit-btn" data-id="${order.id}">编辑</button>` : ""}
        ${canDel ? `<button type="button" class="btn btn-sm btn-danger gift-del-btn" data-id="${order.id}">删除</button>` : ""}
      </div>
    </article>
  `;
}

function openGreetingPreview(order) {
  openModal(
    "定制贺卡内容预览",
    `
    <div class="p-6 rounded-2xl border text-center" style="background: #fff9ef; border-color: #f0d7a8; color: #3a2614;">
      <div class="text-xs font-bold tracking-widest mb-3" style="color: #b85d19;">TATA果物商店 · 鲜果礼遇</div>
      <div class="text-base font-bold leading-relaxed whitespace-pre-wrap">${escapeHtml(order.greeting_card || "（此订单暂未填写贺卡祝福语）")}</div>
      <div class="text-xs mt-5" style="color: #8a6d52;">收礼人 / 客户：${escapeHtml(order.customer_name)} / 交付时间：${escapeHtml(order.delivery_at)}</div>
    </div>
    <div class="flex justify-end gap-2 mt-4">
      <button type="button" class="btn btn-outline" id="gc-close-btn">关闭</button>
      <button type="button" class="btn btn-primary" id="gc-print-btn">${icon("printer", 15)}<span>打印页面</span></button>
    </div>
    `,
    "460px"
  );
  document.getElementById("gc-close-btn")?.addEventListener("click", closeModal);
  document.getElementById("gc-print-btn")?.addEventListener("click", () => window.print());
}

function openGiftOrderModal(order = null) {
  const showFin = canViewFinance();
  const isEdit = Boolean(order);
  const items = isEdit && Array.isArray(order.items) && order.items.length
    ? order.items
    : [{ name: "", qty: 1, unit: "份" }];
  const dtVal = isEdit ? String(order.delivery_at || "").replace(" ", "T").slice(0, 16) : defaultDeliveryInput();

  const refOptions = cachedRefs.map((r) => `<option value="${escapeHtml(r.name)}"></option>`).join("");

  const renderItemRows = (list) => list.map((it, idx) => `
    <div class="grid grid-cols-12 gap-1.5 gift-item-row" data-idx="${idx}">
      <input type="text" list="gift-recipe-refs" class="field-input col-span-6 gift-item-name" placeholder="果品或果切名称" value="${escapeHtml(it.name || "")}" />
      <input type="number" step="0.1" min="0.1" class="field-input col-span-3 num gift-item-qty" value="${escapeHtml(it.qty ?? 1)}" />
      <input type="text" class="field-input col-span-2 gift-item-unit" placeholder="份" value="${escapeHtml(it.unit || "份")}" />
      <button type="button" class="btn btn-sm btn-danger col-span-1 justify-center gift-item-rm" aria-label="移除">${icon("close", 13)}</button>
    </div>
  `).join("");

  openModal(
    isEdit ? `编辑礼盒预订 (${order.order_no})` : "新建定制礼盒 / 果篮预订",
    `
    <datalist id="gift-recipe-refs">${refOptions}</datalist>
    <form id="gift-order-form" class="flex flex-col gap-3">
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div class="field-group">
          <label class="field-label">客户姓名 *</label>
          <input id="gf-name" type="text" required class="field-input" value="${escapeHtml(order?.customer_name || "")}" placeholder="如 林女士" />
        </div>
        <div class="field-group">
          <label class="field-label">联系电话</label>
          <input id="gf-phone" type="text" class="field-input num" value="${escapeHtml(order?.customer_phone || "")}" placeholder="选填，便于自提通知" />
        </div>
        <div class="field-group">
          <label class="field-label">交付方式</label>
          <select id="gf-delivery-type" class="field-input">
            <option value="PICKUP" ${order?.delivery_type === "DELIVERY" ? "" : "selected"}>到店自提</option>
            <option value="DELIVERY" ${order?.delivery_type === "DELIVERY" ? "selected" : ""}>同城闪送</option>
          </select>
        </div>
        <div class="field-group">
          <label class="field-label">约定交付时间 *</label>
          <input id="gf-delivery-at" type="datetime-local" required class="field-input num" value="${escapeHtml(dtVal)}" />
        </div>
        <div class="field-group">
          <label class="field-label">礼盒预算金额（元）</label>
          <input id="gf-budget" type="number" step="0.01" min="0" class="field-input num" value="${escapeHtml(order?.budget_amount ?? 268)}" />
        </div>
        <div class="field-group">
          <label class="field-label">收款状态</label>
          <select id="gf-payment" class="field-input">
            <option value="DEPOSIT" ${(!order || order.payment_status === "DEPOSIT") ? "selected" : ""}>已付定金</option>
            <option value="PAID" ${order?.payment_status === "PAID" ? "selected" : ""}>已全款</option>
            <option value="UNPAID" ${order?.payment_status === "UNPAID" ? "selected" : ""}>未付款</option>
          </select>
        </div>
        <div class="field-group">
          <label class="field-label">定金金额（元）</label>
          <input id="gf-deposit" type="number" step="0.01" min="0" class="field-input num" value="${escapeHtml(order?.deposit_amount ?? 100)}" />
        </div>
        ${showFin ? `
          <div class="field-group">
            <label class="field-label">内部成本估算（元，仅财务可见）</label>
            <input id="gf-cost" type="number" step="0.01" min="0" class="field-input num" value="${escapeHtml(order?.internal_cost ?? 0)}" />
          </div>
        ` : ""}
      </div>

      <div class="field-group">
        <div class="flex items-center justify-between gap-2 mb-1">
          <label class="field-label m-0">果品搭配清单（支持引用果切配方名）</label>
          <button type="button" id="gf-add-item-btn" class="btn btn-sm btn-outline">${icon("plus", 13)}<span>增加一行</span></button>
        </div>
        <div id="gf-items-wrap" class="flex flex-col gap-1.5">${renderItemRows(items)}</div>
      </div>

      <div class="field-group">
        <label class="field-label">贺卡祝福语</label>
        <textarea id="gf-card" rows="2" class="field-input" placeholder="如：生日快乐，平安喜乐，万事胜意"></textarea>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div class="field-group">
          <label class="field-label">内部备注</label>
          <input id="gf-note" type="text" class="field-input" value="${escapeHtml(order?.internal_note || "")}" placeholder="如：需多放冰袋，丝带选暖橙色" />
        </div>
        <div class="field-group">
          <label class="field-label">经手销售员（用于提成激励核算）</label>
          <select id="gf-sales-staff" class="field-input">
            <option value="">暂不指定</option>
            ${cachedStaffOptions.map((u) => `<option value="${u.id}" ${Number(order?.sales_staff_id || 0) === Number(u.id) ? "selected" : ""}>${escapeHtml(u.display_name || u.username)}</option>`).join("")}
          </select>
        </div>
      </div>

      <div class="flex justify-end gap-2 pt-2">
        <button type="button" class="btn btn-outline" id="gf-cancel-btn">取消</button>
        <button type="submit" class="btn btn-primary">${isEdit ? "保存修改" : "创建预订订单"}</button>
      </div>
    </form>
    `,
    "640px"
  );

  const cardEl = document.getElementById("gf-card");
  if (cardEl) cardEl.value = order?.greeting_card || "";

  const bindRm = () => {
    document.querySelectorAll(".gift-item-rm").forEach((btn) => {
      btn.onclick = () => {
        const rows = document.querySelectorAll("#gf-items-wrap .gift-item-row");
        if (rows.length <= 1) {
          rows[0].querySelector(".gift-item-name").value = "";
          return;
        }
        btn.closest(".gift-item-row")?.remove();
      };
    });
  };
  bindRm();

  document.getElementById("gf-add-item-btn")?.addEventListener("click", () => {
    const wrap = document.getElementById("gf-items-wrap");
    if (!wrap) return;
    const div = document.createElement("div");
    div.className = "grid grid-cols-12 gap-1.5 gift-item-row";
    div.innerHTML = `
      <input type="text" list="gift-recipe-refs" class="field-input col-span-6 gift-item-name" placeholder="果品或果切名称" />
      <input type="number" step="0.1" min="0.1" class="field-input col-span-3 num gift-item-qty" value="1" />
      <input type="text" class="field-input col-span-2 gift-item-unit" placeholder="份" value="份" />
      <button type="button" class="btn btn-sm btn-danger col-span-1 justify-center gift-item-rm" aria-label="移除">${icon("close", 13)}</button>
    `;
    wrap.appendChild(div);
    bindRm();
  });

  document.getElementById("gf-cancel-btn")?.addEventListener("click", closeModal);
  document.getElementById("gift-order-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const collectedItems = [];
    document.querySelectorAll("#gf-items-wrap .gift-item-row").forEach((row) => {
      const name = row.querySelector(".gift-item-name")?.value.trim() || "";
      const qty = Number(row.querySelector(".gift-item-qty")?.value || 1);
      const unit = row.querySelector(".gift-item-unit")?.value.trim() || "份";
      if (name) collectedItems.push({ name, qty, unit });
    });

    const payload = {
      customer_name: document.getElementById("gf-name").value.trim(),
      customer_phone: document.getElementById("gf-phone").value.trim(),
      delivery_type: document.getElementById("gf-delivery-type").value,
      delivery_at: document.getElementById("gf-delivery-at").value.replace("T", " "),
      budget_amount: Number(document.getElementById("gf-budget").value || 0),
      payment_status: document.getElementById("gf-payment").value,
      deposit_amount: Number(document.getElementById("gf-deposit").value || 0),
      items: collectedItems,
      greeting_card: document.getElementById("gf-card").value.trim(),
      internal_note: document.getElementById("gf-note").value.trim(),
      sales_staff_id: Number(document.getElementById("gf-sales-staff")?.value || 0) || null,
    };
    if (showFin) {
      payload.internal_cost = Number(document.getElementById("gf-cost")?.value || 0);
    }

    try {
      if (isEdit) {
        await apiRequest(`/api/gifts/orders/${order.id}`, { method: "PUT", body: payload });
        toast("礼盒订单已更新", "ok");
      } else {
        await apiRequest("/api/gifts/orders", { method: "POST", body: payload });
        toast("礼盒预订已创建", "ok");
      }
      closeModal();
      await refreshGlobalMeta();
      await renderGiftsView();
    } catch (err) {
      toast(err.message || "保存礼盒订单失败", "error");
    }
  });
}

export async function renderGiftsView() {
  const root = document.getElementById("view-root");
  if (!root) return;
  const canEdit = hasPerm("gifts:edit");
  const canDel = hasPerm("gifts:delete");
  const canAr = hasPerm("ar:view");
  const canCrm = hasPerm("crm:view");
  const showFin = canViewFinance();

  const tabBarHtml = `
    <div class="seg-bar flex-wrap mb-4" role="tablist">
      <button type="button" class="seg-tab ${state.giftsTab === "kanban" || !["ar", "crm"].includes(state.giftsTab) ? "active" : ""}" data-gf-tab="kanban">1. 定制礼盒看板</button>
      ${canAr ? `<button type="button" class="seg-tab ${state.giftsTab === "ar" ? "active" : ""}" data-gf-tab="ar">2. B2B 团购挂账</button>` : ""}
      ${canCrm ? `<button type="button" class="seg-tab ${state.giftsTab === "crm" ? "active" : ""}" data-gf-tab="crm">3. 熟客档案与到货提醒</button>` : ""}
    </div>
  `;

  if (state.giftsTab === "ar" && canAr) {
    root.innerHTML = `<section class="view-enter">${tabBarHtml}<div id="gf-subview-slot"></div></section>`;
    root.querySelectorAll("[data-gf-tab]").forEach((btn) => {
      btn.addEventListener("click", () => { state.giftsTab = btn.dataset.gfTab; renderGiftsView(); });
    });
    await renderB2bArSubView(document.getElementById("gf-subview-slot"));
    return;
  }

  if (state.giftsTab === "crm" && canCrm) {
    root.innerHTML = `<section class="view-enter">${tabBarHtml}<div id="gf-subview-slot"></div></section>`;
    root.querySelectorAll("[data-gf-tab]").forEach((btn) => {
      btn.addEventListener("click", () => { state.giftsTab = btn.dataset.gfTab; renderGiftsView(); });
    });
    await renderCrmSubView(document.getElementById("gf-subview-slot"));
    return;
  }
  state.giftsTab = "kanban";

  root.innerHTML = `${tabBarHtml}<div class="skeleton h-28 mb-4"></div><div class="skeleton h-96"></div>`;
  let data;
  try {
    data = await apiRequest("/api/gifts/orders");
  } catch (err) {
    root.innerHTML = `<div class="panel p-6 text-sm" style="color: var(--crimson-ink);">加载礼盒看板失败：${escapeHtml(err.message)}</div>`;
    return;
  }

  cachedOrders = data.orders || [];
  cachedRefs = data.quick_refs || [];
  cachedStaffOptions = data.staff_options || [];
  const summary = data.summary || {};
  const counts = summary.counts || {};

  root.innerHTML = `
    ${tabBarHtml}
    <section class="flex flex-wrap items-end justify-between gap-3 mb-5">
      <div>
        <h1 class="text-2xl font-extrabold m-0">定制礼盒与预订</h1>
        <p class="text-xs mt-1 m-0" style="color: var(--ink-secondary);">
          高毛利果篮 / 节庆礼盒四列看板流转，临近交付 2 小时自动标红预警。${showFin ? "当前已开启内部成本与毛利估算。" : "普通员工视图已自动隐藏内部成本与毛利估算。"}
        </p>
      </div>
      <div class="flex items-center gap-2">
        <button type="button" id="gift-refresh-btn" class="btn btn-outline">${icon("refresh", 15)}<span>刷新</span></button>
        ${canEdit ? `<button type="button" id="gift-new-btn" class="btn btn-primary">${icon("plus", 15)}<span>新建预订</span></button>` : ""}
      </div>
    </section>

    <section class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
      <div class="kpi-card">
        <div class="kpi-label">待配货 / 配货中</div>
        <div class="kpi-value num">${Number(counts.PENDING || 0) + Number(counts.PREPARING || 0)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">待自提 / 配送</div>
        <div class="kpi-value num" style="color: var(--emerald-ink);">${Number(counts.READY || 0)}</div>
      </div>
      <div class="kpi-card ${summary.urgent_count > 0 ? "panel-redline" : ""}">
        <div class="kpi-label">2 小时急单 / 超时</div>
        <div class="kpi-value num" style="color: ${summary.urgent_count > 0 ? "var(--crimson-ink)" : "var(--ink-primary)"};">${Number(summary.urgent_count || 0)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">未完成预订总额</div>
        <div class="kpi-value num">${showFin && summary.pending_budget_total != null ? fmtMoney(summary.pending_budget_total) : "已脱敏"}</div>
      </div>
    </section>

    <div class="m-card-only mb-3">
      <div class="flex flex-wrap gap-1.5" id="gift-mobile-tabs">
        <button type="button" class="btn btn-sm ${mobileFilterStatus === "ALL" ? "btn-primary" : "btn-outline"}" data-st="ALL">全部 (${cachedOrders.length})</button>
        ${COLUMNS.map((c) => `
          <button type="button" class="btn btn-sm ${mobileFilterStatus === c.key ? "btn-primary" : "btn-outline"}" data-st="${c.key}">${escapeHtml(c.label)} (${Number(counts[c.key] || 0)})</button>
        `).join("")}
      </div>
    </div>

    <section class="gift-kanban-grid">
      ${COLUMNS.map((col) => {
        const colOrders = cachedOrders.filter((o) => o.status === col.key);
        const hiddenOnMobile = mobileFilterStatus !== "ALL" && mobileFilterStatus !== col.key ? "gift-col-mobile-hidden" : "";
        return `
          <div class="gift-kanban-col ${hiddenOnMobile}">
            <div class="gift-col-head">
              <span class="font-bold text-sm">${escapeHtml(col.label)}</span>
              <span class="badge ${col.badge} num">${colOrders.length}</span>
            </div>
            <div class="flex flex-col gap-2.5">
              ${colOrders.length ? colOrders.map((o) => renderOrderCard(o, canEdit, canDel, showFin)).join("") : `
                <div class="text-xs text-center py-6 rounded-xl border border-dashed" style="border-color: var(--border-subtle); color: var(--ink-muted);">暂无订单</div>
              `}
            </div>
          </div>
        `;
      }).join("")}
    </section>
  `;

  document.getElementById("gift-refresh-btn")?.addEventListener("click", renderGiftsView);
  root.querySelectorAll("[data-gf-tab]").forEach((btn) => {
    btn.addEventListener("click", () => { state.giftsTab = btn.dataset.gfTab; renderGiftsView(); });
  });
  document.getElementById("gift-new-btn")?.addEventListener("click", () => openGiftOrderModal(null));

  document.querySelectorAll("#gift-mobile-tabs [data-st]").forEach((btn) => {
    btn.addEventListener("click", () => {
      mobileFilterStatus = btn.dataset.st;
      renderGiftsView();
    });
  });

  document.querySelectorAll(".gift-move-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await apiRequest(`/api/gifts/orders/${btn.dataset.id}/status`, {
          method: "POST",
          body: { status: btn.dataset.status },
        });
        toast("订单状态已流转", "ok");
        await refreshGlobalMeta();
        await renderGiftsView();
      } catch (err) {
        toast(err.message || "状态流转失败", "error");
      }
    });
  });

  document.querySelectorAll(".gift-card-preview-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const ord = cachedOrders.find((o) => String(o.id) === String(btn.dataset.id));
      if (ord) openGreetingPreview(ord);
    });
  });

  document.querySelectorAll(".gift-edit-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const ord = cachedOrders.find((o) => String(o.id) === String(btn.dataset.id));
      if (ord) openGiftOrderModal(ord);
    });
  });

  document.querySelectorAll(".gift-del-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const ord = cachedOrders.find((o) => String(o.id) === String(btn.dataset.id));
      if (!ord || !window.confirm(`确认删除客户「${ord.customer_name}」的礼盒订单吗？`)) return;
      try {
        await apiRequest(`/api/gifts/orders/${ord.id}`, { method: "DELETE" });
        toast("礼盒订单已删除", "ok");
        await refreshGlobalMeta();
        await renderGiftsView();
      } catch (err) {
        toast(err.message || "删除失败", "error");
      }
    });
  });
}
