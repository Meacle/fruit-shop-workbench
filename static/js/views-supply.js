import { apiRequest, escapeHtml, fmtMoney, fmtNum } from "/static/js/api.js?v=4.2.0";
import { icon } from "/static/js/icons.js?v=4.2.0";
import { canManageOa, canViewFinance, closeModal, hasPerm, openModal, state, toast } from "/static/js/state.js?v=4.2.0";

function openSupplierModal(supplier = null, onSaved = null) {
  const isEdit = Boolean(supplier && supplier.id);
  openModal(
    isEdit ? `编辑供应商档案：${supplier.name}` : "新增供应商档案",
    `
    <form id="sup-form" class="flex flex-col gap-3">
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div class="field-group sm:col-span-2">
          <label class="field-label">供应商名称 *</label>
          <input id="sup-name" type="text" required class="field-input" value="${escapeHtml(supplier?.name || "")}" placeholder="如：凌家塘鲜果一号档口" />
        </div>
        <div class="field-group">
          <label class="field-label">联系人</label>
          <input id="sup-contact" type="text" class="field-input" value="${escapeHtml(supplier?.contact_name || "")}" placeholder="如：王老板" />
        </div>
        <div class="field-group">
          <label class="field-label">联系电话</label>
          <input id="sup-phone" type="text" class="field-input num" value="${escapeHtml(supplier?.phone || "")}" placeholder="手机号或微信号" />
        </div>
        <div class="field-group">
          <label class="field-label">主营品类</label>
          <input id="sup-cats" type="text" class="field-input" value="${escapeHtml(supplier?.main_categories || "")}" placeholder="如：浆果、车厘子、包装耗材" />
        </div>
        <div class="field-group">
          <label class="field-label">结算方式</label>
          <select id="sup-cycle" class="field-input">
            ${["现结", "周结", "半月结", "月结"].map((opt) => `<option value="${opt}" ${supplier?.settlement_cycle === opt ? "selected" : ""}>${opt}</option>`).join("")}
          </select>
        </div>
        <div class="field-group">
          <label class="field-label">质量评分 (1-5 星)</label>
          <select id="sup-rating" class="field-input num">
            ${[5, 4, 3, 2, 1].map((r) => `<option value="${r}" ${Number(supplier?.quality_rating ?? 5) === r ? "selected" : ""}>${r} 星</option>`).join("")}
          </select>
        </div>
        <div class="field-group">
          <label class="field-label">地址 / 档口位置</label>
          <input id="sup-addr" type="text" class="field-input" value="${escapeHtml(supplier?.address || "")}" placeholder="选填，便于对账与溯源" />
        </div>
        <div class="field-group sm:col-span-2">
          <label class="field-label">备注</label>
          <input id="sup-note" type="text" class="field-input" value="${escapeHtml(supplier?.note || "")}" placeholder="如：配送起订门槛、坏果包赔政策" />
        </div>
      </div>
      <div class="flex justify-end gap-2 pt-2">
        <button type="button" class="btn btn-outline" id="sup-cancel-btn">取消</button>
        <button type="submit" class="btn btn-primary">${isEdit ? "保存档案" : "创建档案"}</button>
      </div>
    </form>
    `,
    "560px"
  );
  document.getElementById("sup-cancel-btn")?.addEventListener("click", closeModal);
  document.getElementById("sup-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = {
      name: document.getElementById("sup-name").value.trim(),
      contact_name: document.getElementById("sup-contact").value.trim(),
      phone: document.getElementById("sup-phone").value.trim(),
      main_categories: document.getElementById("sup-cats").value.trim(),
      settlement_cycle: document.getElementById("sup-cycle").value,
      quality_rating: Number(document.getElementById("sup-rating")?.value || 5),
      address: document.getElementById("sup-addr").value.trim(),
      note: document.getElementById("sup-note").value.trim(),
    };
    try {
      if (isEdit) {
        await apiRequest(`/api/suppliers/${supplier.id}`, { method: "PUT", body: payload });
        toast("供应商档案已更新", "ok");
      } else {
        await apiRequest("/api/suppliers", { method: "POST", body: payload });
        toast("供应商档案已创建", "ok");
      }
      closeModal();
      if (typeof onSaved === "function") await onSaved();
    } catch (err) {
      toast(err.message || "保存供应商失败", "error");
    }
  });
}

export async function renderSuppliersRadarSubView(slot) {
  if (!slot) return;
  const canEdit = hasPerm("purchase:edit");
  const canDel = hasPerm("purchase:delete");
  const showFin = canViewFinance();

  slot.innerHTML = `<div class="skeleton h-28 mb-4"></div><div class="skeleton h-72"></div>`;
  let data;
  try {
    data = await apiRequest("/api/suppliers/overview");
  } catch (err) {
    slot.innerHTML = `<div class="panel p-6 text-sm" style="color: var(--crimson-ink);">读取供应商与比价雷达失败：${escapeHtml(err.message)}</div>`;
    return;
  }

  const masked = !showFin || Boolean(data.financial_masked);
  const summary = data.summary || {};
  const suppliers = data.suppliers || [];
  const radar = data.radar || [];

  slot.innerHTML = `
    <div class="flex flex-col gap-5">
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div class="kpi-card">
          <div class="kpi-label">供应商总数（含台账识别）</div>
          <div class="kpi-value num">${Number(summary.supplier_count || 0)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">已建档供应商</div>
          <div class="kpi-value num">${Number(summary.registered_count || 0)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">近 30 日进货总额</div>
          <div class="kpi-value num">${masked ? "已脱敏" : fmtMoney(summary.total_spend_30d || 0)}</div>
        </div>
        <div class="kpi-card ${!masked && summary.overpriced_count > 0 ? "panel-redline" : ""}">
          <div class="kpi-label">防杀熟预警（超行情 15%）</div>
          <div class="kpi-value num" style="color: ${!masked && summary.overpriced_count > 0 ? "var(--crimson-ink)" : "var(--ink-primary)"};">
            ${masked ? "已脱敏" : Number(summary.overpriced_count || 0)}
          </div>
        </div>
      </div>

      <section class="panel p-5 flex flex-col gap-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-base font-bold m-0">防杀熟比价雷达（近 30 日台账 vs 凌家塘最新均价）</h3>
            <p class="text-xs m-0 mt-0.5" style="color: var(--ink-secondary);">
              行情基准日期：${escapeHtml(summary.market_date || "暂无")}。按「斤 x 2 = 元/KG」自动换算对比，溢价超过 15% 标红提醒。
            </p>
          </div>
          <button type="button" id="sup-radar-refresh" class="btn btn-sm btn-outline">${icon("refresh", 14)}<span>刷新比价</span></button>
        </div>

        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>供货单位</th>
                <th>品名 / 规格</th>
                <th class="text-right">样本笔数</th>
                <th class="text-right">台账均价 (元/KG)</th>
                <th>匹配行情品名</th>
                <th class="text-right">凌家塘均价 (元/KG)</th>
                <th class="text-right">偏差率</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              ${radar.length ? radar.map((r) => `
                <tr style="${!masked && r.is_overpriced_alert ? "background: var(--crimson-soft);" : ""}">
                  <td class="font-semibold">${escapeHtml(r.supplier)}</td>
                  <td>${escapeHtml(r.food_name)} <span class="badge badge-neutral">${escapeHtml(r.spec)}</span></td>
                  <td class="text-right num">${Number(r.sample_count || 0)}</td>
                  <td class="text-right num font-bold">${masked ? "已脱敏" : (r.avg_unit_price_kg != null ? fmtMoney(r.avg_unit_price_kg) : `非重量(${fmtMoney(r.avg_unit_price_raw)})`)}</td>
                  <td class="text-xs">${escapeHtml(r.market_name || "未匹配")}</td>
                  <td class="text-right num">${masked ? "已脱敏" : (r.market_avg_kg != null ? fmtMoney(r.market_avg_kg) : "-")}</td>
                  <td class="text-right num font-bold" style="color: ${!masked && r.is_overpriced_alert ? "var(--crimson-ink)" : (!masked && r.diff_pct != null && r.diff_pct < 0 ? "var(--emerald-ink)" : "var(--ink-secondary)")};">
                    ${masked ? "已脱敏" : (r.diff_pct != null ? `${r.diff_pct > 0 ? "+" : ""}${r.diff_pct}%` : "-")}
                  </td>
                  <td>
                    ${masked
                      ? '<span class="badge badge-neutral">已脱敏</span>'
                      : r.is_overpriced_alert
                        ? '<span class="badge badge-crimson">溢价预警</span>'
                        : r.diff_pct != null
                          ? '<span class="badge badge-emerald">合理区间</span>'
                          : '<span class="badge badge-neutral">待匹配</span>'}
                  </td>
                </tr>
              `).join("") : '<tr><td colspan="8" class="text-center py-6 text-xs" style="color: var(--ink-muted);">近 30 日暂无可比对的进货台账记录</td></tr>'}
            </tbody>
          </table>
        </div>
      </section>

      <section class="panel p-5 flex flex-col gap-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-base font-bold m-0">供应商档案管理</h3>
            <p class="text-xs m-0 mt-0.5" style="color: var(--ink-secondary);">记录联系人、结算周期与档口地址；未建档的台账供货商支持一键补建档案。</p>
          </div>
          ${canEdit ? `<button type="button" id="sup-new-btn" class="btn btn-sm btn-primary">${icon("plus", 14)}<span>新增供应商</span></button>` : ""}
        </div>

        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>供应商名称</th>
                <th>联系人 / 电话</th>
                <th>主营品类</th>
                <th>结算 / 评分</th>
                <th class="text-right">近 30 日笔数</th>
                <th class="text-right">近 30 日金额</th>
                <th>最近进货</th>
                <th class="text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              ${suppliers.length ? suppliers.map((s) => `
                <tr>
                  <td>
                    <div class="font-bold">${escapeHtml(s.name)}</div>
                    ${s.registered ? '<span class="badge badge-emerald">已建档</span>' : '<span class="badge badge-amber">台账自动识别</span>'}
                  </td>
                  <td class="text-xs num">${escapeHtml(s.contact_name || "-")} ${s.phone ? `/ ${escapeHtml(s.phone)}` : ""}</td>
                  <td class="text-xs">${escapeHtml(s.main_categories || "-")}</td>
                  <td>
                    <span class="badge badge-neutral">${escapeHtml(s.settlement_cycle || "现结")}</span>
                    <span class="inline-flex items-center gap-0.5 text-xs font-bold num ml-1" style="color: var(--amber-ink);">${icon("starFill", 12)}<span>${Math.max(1, Math.min(5, Number(s.quality_rating ?? 5)))} 星</span></span>
                  </td>
                  <td class="text-right num">${Number(s.order_count_30d || 0)}</td>
                  <td class="text-right num font-bold">${masked ? "已脱敏" : fmtMoney(s.total_spend_30d || 0)}</td>
                  <td class="num text-xs">${escapeHtml(s.last_purchase_date || "-")}</td>
                  <td class="text-right">
                    ${canEdit
                      ? s.registered
                        ? `<div class="inline-flex gap-1.5">
                            <button type="button" class="btn btn-sm btn-outline sup-edit-btn" data-sup-id="${s.id}">编辑</button>
                            ${canDel ? `<button type="button" class="btn btn-sm btn-danger sup-del-btn" data-sup-id="${s.id}" data-sup-name="${escapeHtml(s.name)}">删除</button>` : ""}
                          </div>`
                        : `<button type="button" class="btn btn-sm btn-primary sup-register-btn" data-sup-name="${escapeHtml(s.name)}">补建档案</button>`
                      : '<span class="text-xs" style="color: var(--ink-muted);">只读</span>'}
                  </td>
                </tr>
              `).join("") : '<tr><td colspan="8" class="text-center py-6 text-xs" style="color: var(--ink-muted);">暂无供应商记录</td></tr>'}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  `;

  slot.querySelector("#sup-radar-refresh")?.addEventListener("click", () => renderSuppliersRadarSubView(slot));
  slot.querySelector("#sup-new-btn")?.addEventListener("click", () => openSupplierModal(null, () => renderSuppliersRadarSubView(slot)));

  slot.querySelectorAll(".sup-edit-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = suppliers.find((s) => String(s.id) === String(btn.dataset.supId));
      if (target) openSupplierModal(target, () => renderSuppliersRadarSubView(slot));
    });
  });

  slot.querySelectorAll(".sup-register-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      openSupplierModal({ name: btn.dataset.supName, settlement_cycle: "现结" }, () => renderSuppliersRadarSubView(slot));
    });
  });

  slot.querySelectorAll(".sup-del-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!window.confirm(`确认删除供应商档案「${btn.dataset.supName}」吗？（不会删除历史进货台账）`)) return;
      try {
        await apiRequest(`/api/suppliers/${btn.dataset.supId}`, { method: "DELETE" });
        toast("供应商档案已删除", "ok");
        await renderSuppliersRadarSubView(slot);
      } catch (err) {
        toast(err.message || "删除失败", "error");
      }
    });
  });
}

/* -------------------- Periodic Inventory Stocktake -------------------- */
let activeStocktakeId = null;

export async function renderStocktakeSubView(slot) {
  if (!slot) return;
  const canCreate = hasPerm("inventory:edit") || hasPerm("snacks:edit") || canManageOa();
  const canConfirm = canManageOa();
  const showFin = canViewFinance();

  slot.innerHTML = `<div class="skeleton h-28 mb-4"></div><div class="skeleton h-80"></div>`;
  let listData;
  try {
    listData = await apiRequest("/api/stocktake/sessions");
  } catch (err) {
    slot.innerHTML = `<div class="panel p-6 text-sm" style="color: var(--crimson-ink);">加载盘点列表失败：${escapeHtml(err.message)}</div>`;
    return;
  }

  const sessions = listData.sessions || [];
  if (!activeStocktakeId && sessions.length) {
    activeStocktakeId = sessions[0].id;
  } else if (activeStocktakeId && !sessions.some((s) => s.id === activeStocktakeId)) {
    activeStocktakeId = sessions.length ? sessions[0].id : null;
  }

  let detail = null;
  if (activeStocktakeId) {
    try {
      detail = await apiRequest(`/api/stocktake/sessions/${activeStocktakeId}`);
    } catch (_) {
      detail = null;
    }
  }

  const masked = !showFin || Boolean(detail?.financial_masked ?? listData.financial_masked);

  slot.innerHTML = `
    <div class="flex flex-col gap-5">
      <section class="panel p-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 class="text-base font-bold m-0">周期性库存盘点与差异分析</h3>
          <p class="text-xs m-0 mt-0.5" style="color: var(--ink-secondary);">
            一键拉取所有在库鲜果与零食批次，手机端可单手录实盘数量。店长确认后自动校准批次剩余库存。
          </p>
        </div>
        ${canCreate ? `
          <form id="st-create-form" class="flex flex-wrap items-center gap-2">
            <input id="st-new-title" type="text" class="field-input text-xs" style="width: 210px;" placeholder="盘点单标题（留空默认今日全店盘点）" />
            <button type="submit" class="btn btn-sm btn-primary">${icon("plus", 14)}<span>发起新盘点</span></button>
          </form>
        ` : ""}
      </section>

      <div class="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <aside class="panel p-4 xl:col-span-4 flex flex-col gap-2">
          <div class="text-xs font-bold mb-1" style="color: var(--ink-secondary);">历史盘点单（共 ${sessions.length} 张）</div>
          ${sessions.length ? sessions.map((s) => `
            <button type="button" class="text-left p-3 rounded-xl border st-pick-btn ${s.id === activeStocktakeId ? "active" : ""}"
              data-sid="${s.id}"
              style="border-color: ${s.id === activeStocktakeId ? "var(--brand-orange-border)" : "var(--border-subtle)"}; background: ${s.id === activeStocktakeId ? "var(--brand-orange-soft)" : "var(--bg-subtle)"}; cursor: pointer;">
              <div class="flex items-center justify-between gap-2">
                <span class="text-xs font-bold truncate">${escapeHtml(s.title)}</span>
                <span class="badge ${s.status === "CONFIRMED" ? "badge-emerald" : "badge-amber"}">${s.status === "CONFIRMED" ? "已校准" : "草稿"}</span>
              </div>
              <div class="text-[11px] num mt-1 flex items-center justify-between gap-2" style="color: var(--ink-muted);">
                <span>${escapeHtml(s.session_no)}</span>
                <span>${Number(s.total_items || 0)} 项 / 差异 ${Number(s.variance_items || 0)}</span>
              </div>
              ${!masked && s.total_variance_amount != null ? `
                <div class="text-[11px] num font-bold mt-1" style="color: ${s.total_variance_amount < 0 ? "var(--crimson-ink)" : "var(--emerald-ink)"};">
                  盘盈亏金额：${fmtMoney(s.total_variance_amount)}
                </div>
              ` : ""}
            </button>
          `).join("") : '<div class="text-xs py-6 text-center" style="color: var(--ink-muted);">暂无盘点记录，点击右上角发起首次盘点</div>'}
        </aside>

        <section class="panel p-5 xl:col-span-8 flex flex-col gap-3">
          ${detail ? `
            <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b" style="border-color: var(--border-subtle);">
              <div>
                <div class="flex items-center gap-2 flex-wrap">
                  <h4 class="text-base font-bold m-0">${escapeHtml(detail.title)}</h4>
                  <span class="badge ${detail.status === "CONFIRMED" ? "badge-emerald" : "badge-amber"}">${detail.status === "CONFIRMED" ? "已确认校准" : "待确认草稿"}</span>
                </div>
                <div class="text-xs num mt-1" style="color: var(--ink-muted);">
                  单号 ${escapeHtml(detail.session_no)} / 创建人 ${escapeHtml(detail.created_by_name)} / 共 ${Number(detail.total_items || 0)} 批次 / 差异项 ${Number(detail.variance_items || 0)} 条
                  ${!masked && detail.total_variance_amount != null ? ` / 差异金额 ${fmtMoney(detail.total_variance_amount)}` : ""}
                </div>
              </div>
              ${detail.status === "DRAFT" ? `
                <div class="flex flex-wrap gap-2">
                  ${canCreate ? `<button type="button" id="st-save-draft-btn" class="btn btn-sm btn-outline">${icon("save", 14)}<span>保存实盘草稿</span></button>` : ""}
                  ${canConfirm ? `<button type="button" id="st-confirm-btn" class="btn btn-sm btn-emerald">${icon("check", 14)}<span>确认并校准库存</span></button>` : ""}
                </div>
              ` : `<span class="text-xs num" style="color: var(--emerald-ink);">已于 ${escapeHtml(detail.confirmed_at)} 由 ${escapeHtml(detail.confirmed_by_name)} 校准</span>`}
            </div>

            <div class="table-scroll">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>类型</th>
                    <th>品名</th>
                    <th>到期日</th>
                    <th class="text-right">账面库存</th>
                    <th class="text-right">实盘数量</th>
                    <th class="text-right">差异数量</th>
                    <th class="text-right">差异金额</th>
                    <th>备注</th>
                  </tr>
                </thead>
                <tbody>
                  ${(detail.items || []).length ? detail.items.map((it) => `
                    <tr data-st-item-id="${it.id}">
                      <td><span class="badge ${it.batch_type === "fruit" ? "badge-emerald" : "badge-brand"}">${it.batch_type === "fruit" ? "鲜果" : "零食"}</span></td>
                      <td class="font-semibold">${escapeHtml(it.item_name)} <span class="text-[11px]" style="color: var(--ink-muted);">${escapeHtml(it.category || "")}</span></td>
                      <td class="num text-xs">${escapeHtml(it.expiry_date || "-")}</td>
                      <td class="text-right num">${fmtNum(it.system_qty, 2)} ${escapeHtml(it.unit)}</td>
                      <td class="text-right">
                        ${detail.status === "DRAFT" && canCreate
                          ? `<input type="number" step="0.01" min="0" class="field-input num st-actual-inp" data-item-id="${it.id}" style="max-width: 110px; display: inline-block; text-align: right; padding: 5px 8px;" value="${escapeHtml(it.actual_qty ?? it.system_qty)}" />`
                          : `<span class="num font-bold">${fmtNum(it.actual_qty ?? it.system_qty, 2)}</span>`}
                      </td>
                      <td class="text-right num font-bold" style="color: ${it.variance_qty < -0.0005 ? "var(--crimson-ink)" : (it.variance_qty > 0.0005 ? "var(--emerald-ink)" : "var(--ink-secondary)")};">
                        ${it.variance_qty > 0 ? "+" : ""}${fmtNum(it.variance_qty, 2)}
                      </td>
                      <td class="text-right num">${masked ? "已脱敏" : fmtMoney(it.variance_amount || 0)}</td>
                      <td>
                        ${detail.status === "DRAFT" && canCreate
                          ? `<input type="text" class="field-input text-xs st-note-inp" data-item-id="${it.id}" style="min-width: 100px; padding: 5px 8px;" value="${escapeHtml(it.note || "")}" placeholder="选填" />`
                          : `<span class="text-xs">${escapeHtml(it.note || "-")}</span>`}
                      </td>
                    </tr>
                  `).join("") : '<tr><td colspan="8" class="text-center py-6 text-xs" style="color: var(--ink-muted);">该盘点单暂无在库批次</td></tr>'}
                </tbody>
              </table>
            </div>
          ` : '<div class="text-xs py-10 text-center" style="color: var(--ink-muted);">请选择左侧盘点单或发起新盘点</div>'}
        </section>
      </div>
    </div>
  `;

  slot.querySelector("#st-create-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = slot.querySelector("#st-new-title")?.value.trim() || "";
    try {
      const res = await apiRequest("/api/stocktake/sessions", { method: "POST", body: { title } });
      activeStocktakeId = res.session?.id || null;
      toast("已生成新盘点单，请录入实盘数量", "ok");
      await renderStocktakeSubView(slot);
    } catch (err) {
      toast(err.message || "发起盘点失败", "error");
    }
  });

  slot.querySelectorAll(".st-pick-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeStocktakeId = Number(btn.dataset.sid);
      renderStocktakeSubView(slot);
    });
  });

  const collectDraftItems = () => {
    const out = [];
    slot.querySelectorAll("tr[data-st-item-id]").forEach((tr) => {
      const id = Number(tr.dataset.stItemId);
      const actualInp = tr.querySelector(".st-actual-inp");
      const noteInp = tr.querySelector(".st-note-inp");
      if (!actualInp) return;
      out.push({
        id,
        actual_qty: actualInp.value === "" ? null : Number(actualInp.value),
        note: noteInp ? noteInp.value.trim() : "",
      });
    });
    return out;
  };

  slot.querySelector("#st-save-draft-btn")?.addEventListener("click", async () => {
    if (!detail) return;
    try {
      await apiRequest(`/api/stocktake/sessions/${detail.id}/items`, {
        method: "PUT",
        body: { items: collectDraftItems() },
      });
      toast("盘点草稿已保存", "ok");
      await renderStocktakeSubView(slot);
    } catch (err) {
      toast(err.message || "保存失败", "error");
    }
  });

  slot.querySelector("#st-confirm-btn")?.addEventListener("click", async () => {
    if (!detail) return;
    if (!window.confirm("确认后将先保存当前录入并直接校准全部在库鲜果与零食批次的剩余库存，是否继续？")) return;
    try {
      const items = collectDraftItems();
      if (items.length) {
        await apiRequest(`/api/stocktake/sessions/${detail.id}/items`, {
          method: "PUT",
          body: { items },
        });
      }
      await apiRequest(`/api/stocktake/sessions/${detail.id}/confirm`, { method: "POST" });
      toast("库存校准完成", "ok");
      await renderStocktakeSubView(slot);
    } catch (err) {
      toast(err.message || "确认校准失败", "error");
    }
  });
}
