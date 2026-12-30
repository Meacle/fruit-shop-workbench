import { apiRequest, escapeHtml, fmtMoney } from "/static/js/api.js?v=4.1.0";
import { icon } from "/static/js/icons.js?v=4.1.0";
import { canViewFinance, closeModal, hasPerm, openModal, state, toast, todayIso } from "/static/js/state.js?v=4.1.0";
import { openRestockModal } from "/static/js/views-oa.js?v=4.1.0";
import { openCrmMatchModal } from "/static/js/views-growth.js?v=4.1.0";
import { renderSuppliersRadarSubView } from "/static/js/views-supply.js?v=4.1.0";

/* =========================================================================
 * MODULE: 食品进货台账 (Food Purchase Ledger)
 * - 13-column compliance ledger stored in fruit_shop.db (purchase_ledger)
 * - Pure text fast entry (no datalist dropdowns), bidirectional price/amount
 *   calculation with strict manual rounding precision protection
 * - Inline desktop editing + responsive mobile card editing
 * - Landscape A4 Excel (.xlsx) export & legacy JSON backup import
 * ========================================================================= */

const EDIT_FIELDS = [
  ["purchaseDate", "进货日期", "date"],
  ["supplier", "供货单位名称", "text"],
  ["foodName", "食品名称", "text"],
  ["variety", "品种 (选填)", "text"],
  ["spec", "规格", "text"],
  ["quantity", "数量", "number"],
  ["unitPrice", "单价", "number"],
  ["freight", "运费", "number"],
  ["amount", "金额", "number"],
  ["prodDate", "生产日期", "date"],
  ["shelfLife", "保质期限", "text"],
  ["receiptNo", "进货凭证编号", "text"],
  ["supplierContact", "供货商地址及联系方式", "text"],
];

function pad2(n) {
  return String(n).padStart(2, "0");
}

function offsetDateStr(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function fmtQty(v) {
  const n = Number(v || 0);
  return Number.isFinite(n) ? String(Math.round(n * 10000) / 10000) : "0";
}

function resolveDateRange(filter) {
  const now = new Date();
  if (filter.range === "month") {
    const first = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-01`;
    const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const last = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(lastDay)}`;
    return { start: first, end: last };
  }
  if (filter.range === "custom") {
    return { start: filter.startDate || "", end: filter.endDate || "" };
  }
  return { start: "", end: "" };
}

/**
 * 双向金额计算纯函数：trigger 为 'quantity' | 'unitPrice' | 'freight' | 'amount'
 * 铁律：反推单价时绝不修改用户输入的 amount，也绝不再次触发正向计算覆盖金额。
 */
export function bidirectionalCalc(values, trigger) {
  let unitPrice = values.unitPrice;
  let amount = values.amount;
  let manualMode = Boolean(values.manualMode);
  const qRaw = String(values.quantity ?? "").trim();
  const pRaw = String(unitPrice ?? "").trim();
  const fRaw = String(values.freight ?? "").trim();
  const aRaw = String(amount ?? "").trim();

  const q = parseFloat(qRaw);
  const p = parseFloat(pRaw);
  const f = fRaw === "" || Number.isNaN(parseFloat(fRaw)) ? 0 : parseFloat(fRaw);
  const a = parseFloat(aRaw);
  const hasPrice = pRaw !== "" && !Number.isNaN(p);
  const hasAmount = aRaw !== "" && !Number.isNaN(a);

  if (trigger === "amount") {
    if (aRaw === "") {
      manualMode = false;
      if (!Number.isNaN(q) && q > 0 && hasPrice) {
        amount = (q * p + f).toFixed(2);
      }
    } else {
      manualMode = true;
      if (!Number.isNaN(q) && q > 0 && hasAmount) {
        unitPrice = Math.max(0, (a - f) / q).toFixed(2);
      }
    }
    return { unitPrice, amount, manualMode };
  }

  if (!Number.isNaN(q) && q > 0) {
    // 先输金额再补数量：若单价为空或为 0，自动反推单价并保留原金额
    if (trigger === "quantity" && manualMode && hasAmount && (!hasPrice || p === 0)) {
      unitPrice = Math.max(0, (a - f) / q).toFixed(2);
      return { unitPrice, amount, manualMode: true };
    }
    if (hasPrice) {
      amount = (q * p + f).toFixed(2);
      return { unitPrice, amount, manualMode: false };
    }
  }

  if (!manualMode && !hasPrice) {
    amount = "";
  }
  return { unitPrice, amount, manualMode };
}

function applyBidirectional(els, manualMode, trigger) {
  const res = bidirectionalCalc(
    {
      quantity: els.quantity.value,
      unitPrice: els.unitPrice.value,
      freight: els.freight.value,
      amount: els.amount.value,
      manualMode,
    },
    trigger
  );
  if (res.unitPrice !== els.unitPrice.value) {
    els.unitPrice.value = res.unitPrice;
  }
  if (res.amount !== els.amount.value) {
    els.amount.value = res.amount;
  }
  return res.manualMode;
}

function parseFilenameFromDisposition(headerVal, fallback) {
  if (!headerVal) return fallback;
  const starMatch = headerVal.match(/filename\*=UTF-8''([^;]+)/i);
  if (starMatch && starMatch[1]) {
    try {
      return decodeURIComponent(starMatch[1].trim());
    } catch (_) {
      // fall through
    }
  }
  const plainMatch = headerVal.match(/filename="?([^";]+)"?/i);
  if (plainMatch && plainMatch[1]) {
    return plainMatch[1].trim();
  }
  return fallback;
}

function validateEditObj(obj) {
  if (!obj.purchaseDate) return "请填写进货日期";
  if (!obj.supplier) return "请填写供货单位名称";
  if (!obj.foodName) return "请填写食品名称";
  const q = parseFloat(obj.quantity);
  const p = obj.unitPrice === "" || obj.unitPrice == null ? 0 : parseFloat(obj.unitPrice);
  const f = obj.freight === "" || obj.freight == null ? 0 : parseFloat(obj.freight);
  const aRaw = String(obj.amount ?? "").trim();
  const a = aRaw === "" ? Math.round((q * p + f) * 100) / 100 : parseFloat(aRaw);

  if (Number.isNaN(q) || q <= 0) return "数量必须大于 0";
  if (Number.isNaN(p) || p < 0 || Number.isNaN(f) || f < 0 || Number.isNaN(a) || a < 0) {
    return "请检查单价、运费、金额是否为非负有效数字";
  }
  if (!(p > 0 || a > 0)) return "单价与金额至少填写一项（需大于 0）";

  obj.quantity = q;
  obj.unitPrice = p;
  obj.freight = Math.round(f * 100) / 100;
  obj.amount = Math.round(a * 100) / 100;
  if (!obj.spec) obj.spec = "斤";
  return null;
}

export async function renderPurchaseLedgerView() {
  const root = document.getElementById("view-root");
  if (!root) return;

  if (state.purchaseTab === "suppliers") {
    root.innerHTML = `
      <section class="view-enter flex flex-col gap-5">
        <div class="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 class="text-2xl font-bold tracking-tight m-0">食品进货台账与供应链</h2>
            <p class="text-xs mt-1 m-0" style="color: var(--ink-secondary);">
              管理供应商档案并与凌家塘最新行情比对，超过行情 15% 自动标红提醒。
            </p>
          </div>
          <div class="seg-bar" role="tablist">
            <button type="button" class="seg-tab" data-pl-tab="ledger">1. 13 列合规进货台账</button>
            <button type="button" class="seg-tab active" data-pl-tab="suppliers">2. 供应商档案与比价雷达</button>
          </div>
        </div>
        <div id="pl-suppliers-slot"></div>
      </section>
    `;
    root.querySelectorAll("[data-pl-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.purchaseTab = btn.dataset.plTab;
        renderPurchaseLedgerView();
      });
    });
    await renderSuppliersRadarSubView(document.getElementById("pl-suppliers-slot"));
    return;
  }

  let allRecords = [];
  let suppliers = [];
  let amountManual = false;
  let editingId = null;
  let expandedId = null;
  let entryCollapsed = false;
  let moreExpanded = false;

  const canEdit = hasPerm("purchase:edit");
  const canDelete = hasPerm("purchase:delete");
  const canExport = hasPerm("purchase:export");
  const showFin = canViewFinance();

  const sticky = state.purchaseSticky;
  const filters = state.purchaseFilter;
  if (!sticky.purchaseDate) sticky.purchaseDate = todayIso();
  if (!sticky.spec) sticky.spec = "斤";

  root.innerHTML = `
    <section class="view-enter flex flex-col gap-5">
      <div class="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 class="text-2xl font-bold tracking-tight m-0">食品进货台账</h2>
          <p class="text-xs mt-1 m-0" style="color: var(--ink-secondary);">
            13 列合规进货明细（单库 fruit_shop.db 存储），支持金额与单价双向自动计算及抹零实付精度保护。
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <div class="seg-bar" role="tablist">
            <button type="button" class="seg-tab active" data-pl-tab="ledger">1. 13 列合规进货台账</button>
            <button type="button" class="seg-tab" data-pl-tab="suppliers">2. 供应商档案与比价雷达</button>
          </div>
          <button type="button" id="pl-restock-btn" class="btn btn-primary">
            ${icon("plus", 15)}
            <span>提报缺货 / 耗材</span>
          </button>
          <button type="button" id="pl-import-json-btn" class="btn btn-outline ${canEdit ? "" : "hidden"}">
            ${icon("upload", 15)}
            <span>导入旧台账 JSON</span>
          </button>
          <button type="button" id="pl-refresh-btn" class="btn btn-outline">
            ${icon("refresh", 15)}
            <span>刷新台账</span>
          </button>
        </div>
      </div>

      <!-- 顶部 CRM 到货匹配提示条（非阻塞） -->
      <div id="pl-crm-banner" class="panel-emerald px-4 py-3 flex flex-wrap items-center justify-between gap-2 hidden">
        <span id="pl-crm-banner-text" class="text-xs font-semibold" style="color: var(--emerald-ink);"></span>
        <div class="flex gap-2">
          <button type="button" id="pl-crm-banner-view" class="btn btn-sm btn-emerald">查看匹配熟客名单</button>
          <button type="button" id="pl-crm-banner-close" class="btn btn-sm btn-outline">关闭</button>
        </div>
      </div>

      <!-- 顶部统计与导出栏 -->
      <div class="pl-stats-row">
        <div class="panel p-4 flex flex-col justify-between gap-1.5">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-semibold" style="color: var(--ink-secondary);">进货总笔数</span>
            <span id="pl-scope-badge" class="badge badge-neutral">本月</span>
          </div>
          <div class="text-3xl font-bold num"><span id="pl-stat-count">0</span> <span class="text-xs font-normal" style="color: var(--ink-muted);">笔</span></div>
        </div>
        <div class="panel p-4 flex flex-col justify-between gap-1.5 ${showFin ? "" : "hidden"}">
          <span class="text-xs font-semibold" style="color: var(--ink-secondary);">累计运费</span>
          <div id="pl-stat-freight" class="text-3xl font-bold num" style="color: var(--amber-ink);">¥0.00</div>
        </div>
        <div class="panel-brand p-4 flex flex-col justify-between gap-1.5 ${showFin ? "" : "hidden"}">
          <span class="text-xs font-bold" style="color: var(--brand-orange-hover);">累计进货总金额</span>
          <div id="pl-stat-amount" class="text-3xl font-bold num" style="color: var(--brand-orange-hover);">¥0.00</div>
        </div>
        <div class="panel p-4 flex flex-col justify-between gap-2 ${canExport ? "" : "hidden"}">
          <div class="pl-export-wrap">
            <button type="button" id="pl-export-btn" class="btn btn-primary w-full justify-center" aria-expanded="false">
              ${icon("download", 15)}
              <span>一键导出 Excel (.xlsx)</span>
            </button>
            <div id="pl-export-menu" class="pl-export-menu hidden">
              <button type="button" class="pl-export-item" data-pl-export="filtered">
                <strong>按当前筛选结果导出</strong>
                <span id="pl-exp-filtered-cnt" class="num">当前显示 0 笔</span>
              </button>
              <button type="button" class="pl-export-item" data-pl-export="all">
                <strong>导出全部台账</strong>
                <span id="pl-exp-all-cnt" class="num">共 0 笔记录</span>
              </button>
            </div>
          </div>
          <p class="text-xs m-0" style="color: var(--ink-muted);">横向 A4 标准 13 列排版，含合计行与边框</p>
        </div>
      </div>

      <!-- 极速进货登记表单 -->
      <div class="panel overflow-hidden ${canEdit ? "" : "hidden"}">
        <button type="button" id="pl-collapse-btn" class="pl-collapse-header" aria-expanded="true">
          <div class="flex items-center gap-2.5 text-left">
            <span class="badge badge-brand">录单</span>
            <div>
              <h3 class="text-sm font-bold m-0">极速进货登记</h3>
              <p class="text-xs m-0 mt-0.5" style="color: var(--ink-muted);">纯文本录入（无下拉联想），保存后保留进货日期与供货单位方便连续录单</p>
            </div>
          </div>
          <span id="pl-collapse-text" class="text-xs font-semibold" style="color: var(--ink-secondary);">收起</span>
        </button>

        <div id="pl-entry-body" class="p-5 pt-2 border-t" style="border-color: var(--border-subtle);">
          <form id="pl-entry-form" autocomplete="off" class="flex flex-col gap-4">
            <div class="pl-entry-grid">
              <div class="field-group">
                <div class="flex items-center justify-between gap-2">
                  <label class="field-label" for="pl-date">进货日期 <span style="color: var(--crimson-ink);">*</span></label>
                  <div class="flex items-center gap-2">
                    <button type="button" class="pl-mini-link" data-pl-set-date="today">今天</button>
                    <button type="button" class="pl-mini-link" data-pl-set-date="yesterday">昨天</button>
                  </div>
                </div>
                <input id="pl-date" type="date" autocomplete="off" required class="field-input num" value="${escapeHtml(sticky.purchaseDate)}" />
              </div>

              <div class="field-group pl-span-2">
                <label class="field-label" for="pl-supplier">供货单位名称 <span style="color: var(--crimson-ink);">*</span></label>
                <input id="pl-supplier" type="text" autocomplete="off" required maxlength="120" class="field-input" placeholder="手动输入供货单位名称" value="${escapeHtml(sticky.supplier)}" />
                <div id="pl-supplier-chips" class="pl-chip-row"></div>
              </div>

              <div class="field-group">
                <label class="field-label" for="pl-food">食品名称 <span style="color: var(--crimson-ink);">*</span></label>
                <input id="pl-food" type="text" autocomplete="off" required maxlength="120" class="field-input" placeholder="如：草莓、车厘子" />
              </div>

              <div class="field-group">
                <label class="field-label" for="pl-variety">品种 <span style="color: var(--ink-muted); font-weight: 500;">(选填)</span></label>
                <input id="pl-variety" type="text" autocomplete="off" maxlength="80" class="field-input" placeholder="如：红颜、3J、猫山王（选填）" />
              </div>

              <div class="field-group pl-span-2">
                <label class="field-label" for="pl-spec">规格</label>
                <input id="pl-spec" type="text" autocomplete="off" maxlength="30" class="field-input" placeholder="默认：斤" value="${escapeHtml(sticky.spec)}" />
                <div id="pl-spec-chips" class="pl-chip-row">
                  ${["斤", "箱", "盒", "包", "件", "KG"]
                    .map((s) => `<button type="button" class="pl-chip ${sticky.spec === s ? "active" : ""}" data-pl-spec="${s}">${s}</button>`)
                    .join("")}
                </div>
              </div>

              <div class="field-group">
                <label class="field-label" for="pl-qty">数量 <span style="color: var(--crimson-ink);">*</span></label>
                <input id="pl-qty" type="number" inputmode="decimal" step="any" min="0" autocomplete="off" required class="field-input num font-semibold" placeholder="0" />
              </div>

              <div class="field-group">
                <label class="field-label" for="pl-price">单价 <span style="color: var(--ink-muted); font-weight: 500;">(可由金额反推)</span></label>
                <input id="pl-price" type="number" inputmode="decimal" step="0.01" min="0" autocomplete="off" class="field-input num" placeholder="0.00" />
              </div>

              <div class="field-group">
                <label class="field-label" for="pl-freight">运费</label>
                <input id="pl-freight" type="number" inputmode="decimal" step="0.01" min="0" autocomplete="off" class="field-input num" value="0" placeholder="0" />
              </div>

              <div class="field-group">
                <div class="flex items-center justify-between gap-2">
                  <label class="field-label" for="pl-amount">金额</label>
                  <span id="pl-amount-tag" class="pl-amount-tag">自动计算</span>
                </div>
                <input id="pl-amount" type="number" inputmode="decimal" step="0.01" min="0" autocomplete="off" class="field-input pl-amount-input num font-bold" placeholder="0.00" />
                <button type="button" id="pl-reset-amount-btn" class="pl-mini-link self-start hidden">恢复自动计算</button>
              </div>
            </div>

            <div>
              <button type="button" id="pl-more-toggle" class="pl-mini-link" aria-expanded="false">
                + 展开更多合规信息（选填 4 项）
              </button>
              <div id="pl-more-fields" class="pl-more-grid hidden mt-3">
                <div class="field-group">
                  <label class="field-label" for="pl-prod-date">生产日期</label>
                  <input id="pl-prod-date" type="date" autocomplete="off" class="field-input num" />
                </div>
                <div class="field-group">
                  <label class="field-label" for="pl-shelf-life">保质期限</label>
                  <input id="pl-shelf-life" type="text" autocomplete="off" maxlength="80" class="field-input" placeholder="如：15天 / 冷藏7天" />
                </div>
                <div class="field-group">
                  <label class="field-label" for="pl-receipt-no">进货凭证编号</label>
                  <input id="pl-receipt-no" type="text" autocomplete="off" maxlength="120" class="field-input" placeholder="发票 / 收据 / 送货单编号" />
                </div>
                <div class="field-group">
                  <label class="field-label" for="pl-contact">供货商地址及联系方式</label>
                  <input id="pl-contact" type="text" autocomplete="off" maxlength="300" class="field-input" placeholder="档口地址、联系电话（选填）" />
                </div>
              </div>
            </div>

            <div class="flex flex-wrap items-center gap-3 pt-1">
              <button type="submit" id="pl-save-btn" class="btn btn-primary">
                ${icon("plus", 15)}
                <span>保存并继续下一笔</span>
              </button>
              <button type="button" id="pl-clear-btn" class="btn btn-outline">清空重填</button>
              <span class="text-xs" style="color: var(--ink-muted);">保存成功后保留进货日期与供货单位，运费归零并自动聚焦食品名称。</span>
            </div>
          </form>
        </div>
      </div>

      <!-- 筛选区 -->
      <div class="panel p-4 flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-2.5">
          <div class="seg-bar" id="pl-range-tabs" role="tablist">
            <button type="button" class="seg-tab ${filters.range === "month" ? "active" : ""}" data-pl-range="month">本月</button>
            <button type="button" class="seg-tab ${filters.range === "all" ? "active" : ""}" data-pl-range="all">全部</button>
            <button type="button" class="seg-tab ${filters.range === "custom" ? "active" : ""}" data-pl-range="custom">自定义</button>
          </div>
          <div id="pl-custom-range" class="flex items-center gap-2 ${filters.range === "custom" ? "" : "hidden"}">
            <input id="pl-filter-start" type="date" autocomplete="off" class="field-input num pl-compact-input" value="${escapeHtml(filters.startDate)}" aria-label="开始日期" />
            <span class="text-xs" style="color: var(--ink-muted);">至</span>
            <input id="pl-filter-end" type="date" autocomplete="off" class="field-input num pl-compact-input" value="${escapeHtml(filters.endDate)}" aria-label="结束日期" />
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <input id="pl-filter-supplier" type="text" autocomplete="off" class="field-input pl-search-input" placeholder="按供货单位筛选" value="${escapeHtml(filters.supplier)}" aria-label="按供货单位筛选" />
          <input id="pl-filter-food" type="text" autocomplete="off" class="field-input pl-search-input" placeholder="按食品名称搜索" value="${escapeHtml(filters.food)}" aria-label="按食品名称搜索" />
          <input id="pl-filter-variety" type="text" autocomplete="off" class="field-input pl-search-input" placeholder="按品种筛选" value="${escapeHtml(filters.variety)}" aria-label="按品种筛选" />
          <button type="button" id="pl-reset-filter-btn" class="btn btn-sm btn-outline">重置</button>
        </div>
      </div>

      <!-- 明细列表 -->
      <div class="panel overflow-hidden">
        <div class="px-5 py-3.5 border-b flex flex-wrap items-center justify-between gap-2" style="border-color: var(--border-subtle);">
          <div>
            <h3 class="text-sm font-bold m-0">台账明细</h3>
            <p id="pl-list-meta" class="text-xs m-0 mt-0.5 num" style="color: var(--ink-muted);">正在加载...</p>
          </div>
        </div>

        <div class="pl-desktop-only data-table-wrap">
          <table class="data-table pl-table">
            <thead>
              <tr>
                <th>进货日期</th>
                <th>供货单位名称</th>
                <th>食品名称</th>
                <th>品种</th>
                <th>规格</th>
                <th class="text-right">数量</th>
                ${showFin ? `<th class="text-right">单价</th><th class="text-right">运费</th><th class="text-right">金额</th>` : ""}
                <th>生产日期</th>
                <th>保质期限</th>
                <th>进货凭证编号</th>
                <th>供货商地址及联系方式</th>
                <th class="text-right">操作</th>
              </tr>
            </thead>
            <tbody id="pl-tbody"></tbody>
          </table>
        </div>

        <div id="pl-mobile-list" class="pl-mobile-only p-4 flex flex-col gap-3"></div>

        <div id="pl-empty" class="text-center py-10 px-4 hidden">
          <p class="text-sm font-semibold m-0" style="color: var(--ink-secondary);">当前筛选条件下暂无进货记录</p>
          <p class="text-xs mt-1 m-0" style="color: var(--ink-muted);">可在上方「极速进货登记」录入，或切换至「全部」时间范围查看。</p>
        </div>
      </div>
    </section>
  `;

  const q = (sel) => root.querySelector(sel);
  const fDate = q("#pl-date");
  const fSupplier = q("#pl-supplier");
  const fFood = q("#pl-food");
  const fVariety = q("#pl-variety");
  const fSpec = q("#pl-spec");
  const fQty = q("#pl-qty");
  const fPrice = q("#pl-price");
  const fFreight = q("#pl-freight");
  const fAmount = q("#pl-amount");
  const fProdDate = q("#pl-prod-date");
  const fShelfLife = q("#pl-shelf-life");
  const fReceiptNo = q("#pl-receipt-no");
  const fContact = q("#pl-contact");

  const getFilteredRecords = () => {
    const { start, end } = resolveDateRange(filters);
    const sup = filters.supplier.trim().toLowerCase();
    const food = filters.food.trim().toLowerCase();
    const variety = filters.variety.trim().toLowerCase();
    return allRecords.filter((r) => {
      if (start && r.purchaseDate < start) return false;
      if (end && r.purchaseDate > end) return false;
      if (sup && !String(r.supplier || "").toLowerCase().includes(sup)) return false;
      if (food && !String(r.foodName || "").toLowerCase().includes(food)) return false;
      if (variety && !String(r.variety || "").toLowerCase().includes(variety)) return false;
      return true;
    });
  };

  const syncSpecChips = () => {
    const val = fSpec.value.trim();
    root.querySelectorAll("#pl-spec-chips [data-pl-spec]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.plSpec === val);
    });
  };

  const updateAmountTag = () => {
    const tag = q("#pl-amount-tag");
    const resetBtn = q("#pl-reset-amount-btn");
    if (tag) {
      tag.textContent = amountManual ? "手动输入 · 已反推单价" : "自动计算";
      tag.classList.toggle("manual", amountManual);
    }
    if (resetBtn) {
      resetBtn.classList.toggle("hidden", !amountManual);
    }
  };

  const applyEntryCalc = (trigger) => {
    amountManual = applyBidirectional(
      { quantity: fQty, unitPrice: fPrice, freight: fFreight, amount: fAmount },
      amountManual,
      trigger
    );
    updateAmountTag();
  };

  const renderSupplierChips = () => {
    const box = q("#pl-supplier-chips");
    if (!box) return;
    if (!suppliers.length) {
      box.innerHTML = "";
      return;
    }
    box.innerHTML = suppliers
      .slice(0, 8)
      .map((s) => `<button type="button" class="pl-chip" data-pl-fill-supplier="${escapeHtml(s)}">${escapeHtml(s)}</button>`)
      .join("");
  };

  const renderStats = () => {
    const list = getFilteredRecords();
    const totalAmount = list.reduce((s, r) => s + Number(r.amount || 0), 0);
    const totalFreight = list.reduce((s, r) => s + Number(r.freight || 0), 0);
    const scopeText = filters.range === "month" ? "本月" : filters.range === "all" ? "全部" : "自定义";
    q("#pl-stat-count").textContent = String(list.length);
    q("#pl-stat-freight").textContent = showFin ? fmtMoney(totalFreight) : "已脱敏";
    q("#pl-stat-amount").textContent = showFin ? fmtMoney(totalAmount) : "已脱敏";
    q("#pl-scope-badge").textContent = scopeText;
    q("#pl-exp-filtered-cnt").textContent = `当前显示 ${list.length} 笔`;
    q("#pl-exp-all-cnt").textContent = `共 ${allRecords.length} 笔记录`;
    q("#pl-list-meta").textContent = showFin
      ? `显示 ${list.length} 笔 / 本地共 ${allRecords.length} 笔 · 运费 ${fmtMoney(totalFreight)} · 金额合计 ${fmtMoney(totalAmount)}`
      : `显示 ${list.length} 笔 / 本地共 ${allRecords.length} 笔 · 财务单价与金额已脱敏`;
  };

  const renderLists = () => {
    const list = getFilteredRecords();
    q("#pl-empty").classList.toggle("hidden", list.length > 0);

    const tbody = q("#pl-tbody");
    tbody.innerHTML = list
      .map((r) => {
        if (editingId === r.id) {
          const cols = [
            ["purchaseDate", "date", r.purchaseDate],
            ["supplier", "text", r.supplier],
            ["foodName", "text", r.foodName],
            ["variety", "text", r.variety],
            ["spec", "text", r.spec],
            ["quantity", "number", r.quantity],
            ["unitPrice", "number", r.unitPrice],
            ["freight", "number", r.freight || 0],
            ["amount", "number", r.amount],
            ["prodDate", "date", r.prodDate],
            ["shelfLife", "text", r.shelfLife],
            ["receiptNo", "text", r.receiptNo],
            ["supplierContact", "text", r.supplierContact],
          ];
          return `
            <tr data-pl-edit-row="${r.id}" data-amount-manual="0">
              ${cols
                .map(([field, type, val]) => {
                  const extra = type === "number" ? ' inputmode="decimal" step="any" min="0"' : "";
                  return `<td><input type="${type}" autocomplete="off" class="pl-inline-input ${type === "number" ? "num text-right" : ""}" data-pl-efield="${field}" value="${escapeHtml(val ?? "")}"${extra} /></td>`;
                })
                .join("")}
              <td class="text-right whitespace-nowrap">
                <div class="inline-flex gap-1">
                  <button type="button" class="btn btn-sm btn-primary" data-pl-save-row="${r.id}">保存</button>
                  <button type="button" class="btn btn-sm btn-outline" data-pl-cancel-row="1">取消</button>
                </div>
              </td>
            </tr>
          `;
        }
        return `
          <tr>
            <td class="whitespace-nowrap num text-xs">${escapeHtml(r.purchaseDate)}</td>
            <td class="max-w-[180px] truncate" title="${escapeHtml(r.supplier)}">${escapeHtml(r.supplier)}</td>
            <td class="font-semibold max-w-[150px] truncate" title="${escapeHtml(r.foodName)}">${escapeHtml(r.foodName)}</td>
            <td class="max-w-[140px] truncate text-xs" style="color: var(--ink-secondary);" title="${escapeHtml(r.variety)}">${escapeHtml(r.variety)}</td>
            <td class="whitespace-nowrap">${escapeHtml(r.spec)}</td>
            <td class="text-right num whitespace-nowrap">${escapeHtml(fmtQty(r.quantity))}</td>
            ${
              showFin
                ? `<td class="text-right num whitespace-nowrap">${Number(r.unitPrice || 0).toFixed(2)}</td>
                   <td class="text-right num whitespace-nowrap">${Number(r.freight || 0).toFixed(2)}</td>
                   <td class="text-right num font-bold whitespace-nowrap" style="color: var(--brand-orange-hover);">${Number(r.amount || 0).toFixed(2)}</td>`
                : ""
            }
            <td class="whitespace-nowrap num text-xs">${escapeHtml(r.prodDate)}</td>
            <td class="text-xs max-w-[120px] truncate" title="${escapeHtml(r.shelfLife)}">${escapeHtml(r.shelfLife)}</td>
            <td class="text-xs num max-w-[140px] truncate" title="${escapeHtml(r.receiptNo)}">${escapeHtml(r.receiptNo)}</td>
            <td class="text-xs max-w-[180px] truncate" title="${escapeHtml(r.supplierContact)}">${escapeHtml(r.supplierContact)}</td>
            <td class="text-right whitespace-nowrap">
              <div class="inline-flex gap-1">
                ${canEdit ? `<button type="button" class="btn btn-sm btn-outline" data-pl-edit="${r.id}">编辑</button>` : ""}
                ${canDelete ? `<button type="button" class="btn btn-sm btn-danger" data-pl-delete="${r.id}">删除</button>` : ""}
                ${!canEdit && !canDelete ? `<span class="text-xs" style="color: var(--ink-muted);">只读</span>` : ""}
              </div>
            </td>
          </tr>
        `;
      })
      .join("");

    const mobileList = q("#pl-mobile-list");
    mobileList.innerHTML = list
      .map((r) => {
        const isOpen = expandedId === r.id;
        let editHtml = "";
        if (isOpen) {
          editHtml = `
            <div class="pl-mcard-edit" data-pl-mform="${r.id}" data-amount-manual="0">
              <div class="grid grid-cols-2 gap-2.5">
                ${EDIT_FIELDS.map(([key, label, type]) => {
                  const full = key === "supplier" || key === "supplierContact" || key === "purchaseDate" ? "col-span-2" : "";
                  const extra = type === "number" ? ' inputmode="decimal" step="any" min="0"' : "";
                  return `
                    <div class="field-group ${full}">
                      <label class="field-label">${label}</label>
                      <input type="${type}" autocomplete="off" class="field-input ${type === "number" ? "num" : ""}" data-pl-mfield="${key}" value="${escapeHtml(r[key] ?? "")}"${extra} />
                    </div>
                  `;
                }).join("")}
              </div>
              <div class="flex flex-wrap gap-2 mt-3">
                ${canEdit ? `<button type="button" class="btn btn-sm btn-primary" data-pl-msave="${r.id}">保存修改</button>` : ""}
                <button type="button" class="btn btn-sm btn-outline" data-pl-mcancel="1">收起</button>
                ${canDelete ? `<button type="button" class="btn btn-sm btn-danger" data-pl-delete="${r.id}">删除此笔</button>` : ""}
              </div>
            </div>
          `;
        }
        return `
          <article class="pl-mcard ${isOpen ? "expanded" : ""}">
            <button type="button" class="pl-mcard-summary" data-pl-mtoggle="${r.id}">
              <div class="flex items-start justify-between gap-2 w-full">
                <div class="flex flex-wrap items-center gap-1.5 min-w-0">
                  <span class="text-sm font-bold">${escapeHtml(r.foodName)}</span>
                  ${r.variety ? `<span class="badge badge-neutral">${escapeHtml(r.variety)}</span>` : ""}
                </div>
                <span class="text-sm font-bold num" style="color: var(--brand-orange-hover);">${showFin ? fmtMoney(r.amount) : "已脱敏"}</span>
              </div>
              <div class="flex flex-wrap items-center gap-2 text-xs num mt-1.5" style="color: var(--ink-secondary);">
                <span class="badge badge-brand">${escapeHtml(r.spec || "-")} x ${escapeHtml(fmtQty(r.quantity))}</span>
                ${showFin ? `<span>单价 ${fmtMoney(r.unitPrice)}</span><span>运费 ${fmtMoney(r.freight || 0)}</span>` : ""}
              </div>
              <div class="flex items-center justify-between gap-2 text-xs mt-1.5 w-full" style="color: var(--ink-muted);">
                <span class="truncate">${escapeHtml(r.purchaseDate)} · ${escapeHtml(r.supplier)}</span>
                <span class="shrink-0 font-semibold">${isOpen ? "收起" : "编辑"}</span>
              </div>
            </button>
            ${editHtml}
          </article>
        `;
      })
      .join("");
  };

  const loadRecords = async (silent = false) => {
    try {
      const data = await apiRequest("/api/purchase-ledger/records");
      allRecords = data.records || [];
      suppliers = data.suppliers || [];
      renderSupplierChips();
      renderStats();
      renderLists();
    } catch (err) {
      if (!silent) toast(err.message || "加载进货台账失败", "error");
    }
  };

  const openDeleteConfirm = (id) => {
    const rec = allRecords.find((r) => r.id === id);
    if (!rec) return;
    openModal(
      "确认删除这条进货记录？",
      `
      <div class="flex flex-col gap-4">
        <div class="p-3.5 rounded-lg text-sm leading-relaxed" style="background: var(--bg-subtle);">
          ${escapeHtml(rec.purchaseDate)} · ${escapeHtml(rec.supplier)} · <strong>${escapeHtml(rec.foodName)}</strong>（${escapeHtml(rec.spec)} x ${escapeHtml(fmtQty(rec.quantity))}，金额 <span class="num font-bold">${fmtMoney(rec.amount)}</span>）
        </div>
        <p class="text-xs m-0 font-semibold" style="color: var(--crimson-ink);">删除后不可恢复，建议定期在门店设置页备份 fruit_shop.db。</p>
        <div class="flex justify-end gap-2">
          <button type="button" id="pl-del-cancel" class="btn btn-outline">取消</button>
          <button type="button" id="pl-del-confirm" class="btn btn-danger">确认删除</button>
        </div>
      </div>
      `,
      "460px"
    );
    document.getElementById("pl-del-cancel")?.addEventListener("click", closeModal);
    document.getElementById("pl-del-confirm")?.addEventListener("click", async () => {
      try {
        await apiRequest(`/api/purchase-ledger/records/${id}`, { method: "DELETE" });
        closeModal();
        if (editingId === id) editingId = null;
        if (expandedId === id) expandedId = null;
        toast("已删除该条进货记录", "ok");
        await loadRecords(true);
      } catch (err) {
        toast(err.message || "删除失败", "error");
      }
    });
  };

  const openImportJsonModal = () => {
    openModal(
      "导入旧台账 JSON 备份",
      `
      <div class="flex flex-col gap-4">
        <p class="text-xs m-0 leading-relaxed" style="color: var(--ink-secondary);">
          支持上传旧版线上台账导出的 <span class="num font-semibold">legacy_cloud_records_backup.json</span>。导入会严格保留每条记录的实付抹零金额，不会按单价重算。
        </p>
        <div class="field-group">
          <label class="field-label" for="pl-json-file">选择 JSON 备份文件</label>
          <input id="pl-json-file" type="file" accept=".json,application/json" class="field-input text-xs" />
        </div>
        <div class="field-group">
          <label class="field-label" for="pl-json-mode">导入策略</label>
          <select id="pl-json-mode" class="field-select">
            <option value="dedupe">智能去重追加（推荐，重复记录自动跳过）</option>
            <option value="replace">清空后覆盖导入（覆盖前自动备份数据库）</option>
          </select>
        </div>
        <div class="flex justify-end gap-2 pt-1">
          <button type="button" id="pl-imp-cancel" class="btn btn-outline">取消</button>
          <button type="button" id="pl-imp-confirm" class="btn btn-primary">开始导入</button>
        </div>
      </div>
      `,
      "480px"
    );
    document.getElementById("pl-imp-cancel")?.addEventListener("click", closeModal);
    document.getElementById("pl-imp-confirm")?.addEventListener("click", async () => {
      const file = document.getElementById("pl-json-file")?.files?.[0];
      const mode = document.getElementById("pl-json-mode")?.value || "dedupe";
      if (!file) {
        toast("请先选择要导入的 JSON 文件", "warn");
        return;
      }
      const btn = document.getElementById("pl-imp-confirm");
      btn.disabled = true;
      btn.textContent = "导入中...";
      const fd = new FormData();
      fd.append("file", file);
      try {
        const res = await apiRequest(`/api/purchase-ledger/import-backup?mode=${encodeURIComponent(mode)}`, {
          method: "POST",
          body: fd,
        });
        closeModal();
        toast(
          `导入完成：新增 ${res.imported} 笔，跳过 ${res.skipped} 笔；当前共 ${res.totalCount} 笔，合计 ${fmtMoney(res.totalAmount)}（运费 ${fmtMoney(res.totalFreight)}）`,
          "ok",
          5500
        );
        await loadRecords(true);
      } catch (err) {
        toast(err.message || "导入失败", "error");
        btn.disabled = false;
        btn.textContent = "开始导入";
      }
    });
  };

  const exportExcel = async (scope) => {
    const menu = q("#pl-export-menu");
    const btn = q("#pl-export-btn");
    menu.classList.add("hidden");
    btn.setAttribute("aria-expanded", "false");
    const oldHtml = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = "正在生成 Excel...";
    try {
      const params = new URLSearchParams();
      if (scope === "all") {
        params.set("scope", "all");
      } else {
        const { start, end } = resolveDateRange(filters);
        params.set("scope", "filtered");
        if (start) params.set("startDate", start);
        if (end) params.set("endDate", end);
        if (filters.supplier.trim()) params.set("supplier", filters.supplier.trim());
        if (filters.food.trim()) params.set("food", filters.food.trim());
        if (filters.variety.trim()) params.set("variety", filters.variety.trim());
      }
      const resp = await fetch(`/api/purchase-ledger/export.xlsx?${params.toString()}`);
      if (!resp.ok) {
        throw new Error(`导出失败 (HTTP ${resp.status})`);
      }
      const blob = await resp.blob();
      const filename = parseFilenameFromDisposition(
        resp.headers.get("content-disposition"),
        `TATA食品进货台账_${todayIso()}_${scope === "all" ? "全部" : "筛选"}.xlsx`
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast(`Excel 已生成：${filename}`, "ok");
    } catch (err) {
      toast(err.message || "导出失败，请稍后重试", "error");
    } finally {
      btn.innerHTML = oldHtml;
      btn.disabled = false;
    }
  };

  const saveExisting = async (id, obj, onDone) => {
    const err = validateEditObj(obj);
    if (err) {
      toast(err, "error");
      return;
    }
    try {
      await apiRequest(`/api/purchase-ledger/records/${id}`, {
        method: "PUT",
        body: obj,
      });
      toast("修改已保存", "ok");
      if (onDone) onDone();
      await loadRecords(true);
    } catch (e) {
      toast(e.message || "保存失败", "error");
    }
  };

  // ---------- View-scoped event bindings ----------
  fQty.addEventListener("input", () => applyEntryCalc("quantity"));
  fPrice.addEventListener("input", () => applyEntryCalc("unitPrice"));
  fFreight.addEventListener("input", () => applyEntryCalc("freight"));
  fAmount.addEventListener("input", () => applyEntryCalc("amount"));
  fSpec.addEventListener("input", () => {
    sticky.spec = fSpec.value;
    syncSpecChips();
  });
  fDate.addEventListener("change", () => {
    sticky.purchaseDate = fDate.value;
  });
  fSupplier.addEventListener("input", () => {
    sticky.supplier = fSupplier.value;
  });

  q("#pl-reset-amount-btn").addEventListener("click", () => {
    amountManual = false;
    applyEntryCalc("unitPrice");
    updateAmountTag();
  });

  q("#pl-collapse-btn").addEventListener("click", () => {
    entryCollapsed = !entryCollapsed;
    q("#pl-entry-body").classList.toggle("hidden", entryCollapsed);
    q("#pl-collapse-btn").setAttribute("aria-expanded", String(!entryCollapsed));
    q("#pl-collapse-text").textContent = entryCollapsed ? "展开" : "收起";
  });

  q("#pl-more-toggle").addEventListener("click", () => {
    moreExpanded = !moreExpanded;
    q("#pl-more-fields").classList.toggle("hidden", !moreExpanded);
    q("#pl-more-toggle").setAttribute("aria-expanded", String(moreExpanded));
    q("#pl-more-toggle").textContent = moreExpanded ? "- 收起更多合规信息" : "+ 展开更多合规信息（选填 4 项）";
  });

  q("#pl-clear-btn").addEventListener("click", () => {
    [fFood, fVariety, fQty, fPrice, fAmount, fProdDate, fShelfLife, fReceiptNo, fContact].forEach((el) => {
      el.value = "";
    });
    fFreight.value = "0";
    amountManual = false;
    updateAmountTag();
    fFood.focus();
  });

  q("#pl-entry-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const purchaseDate = fDate.value.trim();
    const supplier = fSupplier.value.trim();
    const foodName = fFood.value.trim();
    const variety = fVariety.value.trim();
    const spec = fSpec.value.trim() || "斤";
    const quantity = parseFloat(fQty.value);
    const unitPriceRaw = fPrice.value.trim();
    const unitPrice = unitPriceRaw === "" ? 0 : parseFloat(unitPriceRaw);
    const freightRaw = fFreight.value.trim();
    const freight = freightRaw === "" ? 0 : parseFloat(freightRaw);
    const amountRaw = fAmount.value.trim();

    if (!purchaseDate) { toast("请填写进货日期", "error"); fDate.focus(); return; }
    if (!supplier) { toast("请填写供货单位名称", "error"); fSupplier.focus(); return; }
    if (!foodName) { toast("请填写食品名称", "error"); fFood.focus(); return; }
    if (Number.isNaN(quantity) || quantity <= 0) { toast("数量必须大于 0", "error"); fQty.focus(); return; }
    if (Number.isNaN(unitPrice) || unitPrice < 0) { toast("单价不能为负数或无效数字", "error"); fPrice.focus(); return; }
    if (Number.isNaN(freight) || freight < 0) { toast("运费不能为负数或无效数字", "error"); fFreight.focus(); return; }

    // 严格保护手动反推金额：已输入 amount 时原样提交，不按 数量*单价+运费 重算
    const amount = amountRaw === "" ? Math.round((quantity * unitPrice + freight) * 100) / 100 : parseFloat(amountRaw);
    if (Number.isNaN(amount) || amount < 0) { toast("请检查金额是否有效", "error"); fAmount.focus(); return; }
    if (!(unitPrice > 0 || amount > 0)) { toast("单价与金额至少填写一项（需大于 0）", "error"); fPrice.focus(); return; }

    const payload = {
      purchaseDate,
      supplier,
      foodName,
      variety,
      spec,
      quantity,
      unitPrice,
      freight: Math.round(freight * 100) / 100,
      amount: Math.round(amount * 100) / 100,
      prodDate: fProdDate.value.trim(),
      shelfLife: fShelfLife.value.trim(),
      receiptNo: fReceiptNo.value.trim(),
      supplierContact: fContact.value.trim(),
    };

    const btn = q("#pl-save-btn");
    const oldHtml = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = "保存中...";
    try {
      const saveRes = await apiRequest("/api/purchase-ledger/records", { method: "POST", body: payload });
      const crmMatches = Array.isArray(saveRes?.crm_matches) ? saveRes.crm_matches : [];
      if (crmMatches.length > 0) {
        const b = q("#pl-crm-banner");
        const bt = q("#pl-crm-banner-text");
        const bv = q("#pl-crm-banner-view");
        if (b && bt && bv) {
          bt.textContent = `到货联动提醒：命中 ${crmMatches.length} 位偏好「${payload.foodName}」的熟客，可点击定向微信推新！`;
          b.classList.remove("hidden");
          bv.onclick = () => openCrmMatchModal(payload.foodName, crmMatches);
          q("#pl-crm-banner-close").onclick = () => b.classList.add("hidden");
        }
      }
      sticky.purchaseDate = purchaseDate;
      sticky.supplier = supplier;
      sticky.spec = spec;

      // 保留进货日期与供货单位，清空其余并归零运费
      fFood.value = "";
      fVariety.value = "";
      fQty.value = "";
      fPrice.value = "";
      fFreight.value = "0";
      fAmount.value = "";
      amountManual = false;
      updateAmountTag();

      toast(`已保存：${foodName}（${fmtMoney(payload.amount)}）`, "ok");
      await loadRecords(true);
      fFood.focus();
    } catch (err) {
      toast(err.message || "保存失败，请重试", "error");
    } finally {
      btn.innerHTML = oldHtml;
      btn.disabled = false;
    }
  });

  // 快捷点击（日期、规格、历史供货商、导出菜单）
  const section = root.querySelector("section");
  section.addEventListener("click", (e) => {
    const dateBtn = e.target.closest("[data-pl-set-date]");
    if (dateBtn) {
      const val = dateBtn.dataset.plSetDate === "yesterday" ? offsetDateStr(-1) : todayIso();
      fDate.value = val;
      sticky.purchaseDate = val;
      return;
    }
    const specBtn = e.target.closest("[data-pl-spec]");
    if (specBtn) {
      fSpec.value = specBtn.dataset.plSpec;
      sticky.spec = fSpec.value;
      syncSpecChips();
      return;
    }
    const supBtn = e.target.closest("[data-pl-fill-supplier]");
    if (supBtn) {
      fSupplier.value = supBtn.dataset.plFillSupplier;
      sticky.supplier = fSupplier.value;
      return;
    }
    const expScope = e.target.closest("[data-pl-export]");
    if (expScope) {
      exportExcel(expScope.dataset.plExport);
      return;
    }
    if (!e.target.closest(".pl-export-wrap")) {
      q("#pl-export-menu").classList.add("hidden");
      q("#pl-export-btn").setAttribute("aria-expanded", "false");
    }
  });

  q("#pl-export-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    const isHidden = q("#pl-export-menu").classList.toggle("hidden");
    q("#pl-export-btn").setAttribute("aria-expanded", String(!isHidden));
  });

  q("#pl-refresh-btn").addEventListener("click", () => loadRecords(false));
  q("#pl-import-json-btn").addEventListener("click", openImportJsonModal);

  // 筛选事件
  q("#pl-range-tabs").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-pl-range]");
    if (!btn) return;
    filters.range = btn.dataset.plRange;
    root.querySelectorAll("#pl-range-tabs .seg-tab").forEach((b) => b.classList.toggle("active", b === btn));
    q("#pl-custom-range").classList.toggle("hidden", filters.range !== "custom");
    renderStats();
    renderLists();
  });

  q("#pl-filter-start").addEventListener("change", (e) => {
    filters.startDate = e.target.value;
    renderStats();
    renderLists();
  });
  q("#pl-filter-end").addEventListener("change", (e) => {
    filters.endDate = e.target.value;
    renderStats();
    renderLists();
  });
  q("#pl-filter-supplier").addEventListener("input", (e) => {
    filters.supplier = e.target.value;
    renderStats();
    renderLists();
  });
  q("#pl-filter-food").addEventListener("input", (e) => {
    filters.food = e.target.value;
    renderStats();
    renderLists();
  });
  q("#pl-filter-variety").addEventListener("input", (e) => {
    filters.variety = e.target.value;
    renderStats();
    renderLists();
  });
  q("#pl-reset-filter-btn").addEventListener("click", () => {
    filters.range = "month";
    filters.startDate = "";
    filters.endDate = "";
    filters.supplier = "";
    filters.food = "";
    filters.variety = "";
    q("#pl-filter-start").value = "";
    q("#pl-filter-end").value = "";
    q("#pl-filter-supplier").value = "";
    q("#pl-filter-food").value = "";
    q("#pl-filter-variety").value = "";
    q("#pl-custom-range").classList.add("hidden");
    root.querySelectorAll("#pl-range-tabs .seg-tab").forEach((b) => {
      b.classList.toggle("active", b.dataset.plRange === "month");
    });
    renderStats();
    renderLists();
  });

  // 桌面端表格行内编辑（支持双向计算与防覆盖）
  q("#pl-tbody").addEventListener("input", (e) => {
    const tr = e.target.closest("tr[data-pl-edit-row]");
    if (!tr) return;
    const field = e.target.dataset.plEfield;
    if (!["quantity", "unitPrice", "freight", "amount"].includes(field)) return;
    const getInp = (name) => tr.querySelector(`[data-pl-efield="${name}"]`);
    tr.dataset.amountManual = applyBidirectional(
      { quantity: getInp("quantity"), unitPrice: getInp("unitPrice"), freight: getInp("freight"), amount: getInp("amount") },
      tr.dataset.amountManual === "1",
      field
    )
      ? "1"
      : "0";
  });

  q("#pl-tbody").addEventListener("click", (e) => {
    const editBtn = e.target.closest("[data-pl-edit]");
    if (editBtn) {
      expandedId = null;
      editingId = Number(editBtn.dataset.plEdit);
      renderLists();
      return;
    }
    if (e.target.closest("[data-pl-cancel-row]")) {
      editingId = null;
      renderLists();
      return;
    }
    const saveBtn = e.target.closest("[data-pl-save-row]");
    if (saveBtn) {
      const tr = saveBtn.closest("tr");
      const obj = {};
      tr.querySelectorAll("[data-pl-efield]").forEach((inp) => {
        obj[inp.dataset.plEfield] = inp.value.trim();
      });
      saveExisting(Number(saveBtn.dataset.plSaveRow), obj, () => {
        editingId = null;
      });
      return;
    }
    const delBtn = e.target.closest("[data-pl-delete]");
    if (delBtn) openDeleteConfirm(Number(delBtn.dataset.plDelete));
  });

  q("#pl-restock-btn")?.addEventListener("click", () => {
    openRestockModal();
  });

  // 移动端卡片流展开编辑（同样支持双向计算与防覆盖）
  q("#pl-mobile-list").addEventListener("input", (e) => {
    const form = e.target.closest("[data-pl-mform]");
    if (!form) return;
    const field = e.target.dataset.plMfield;
    if (!["quantity", "unitPrice", "freight", "amount"].includes(field)) return;
    const getInp = (name) => form.querySelector(`[data-pl-mfield="${name}"]`);
    form.dataset.amountManual = applyBidirectional(
      { quantity: getInp("quantity"), unitPrice: getInp("unitPrice"), freight: getInp("freight"), amount: getInp("amount") },
      form.dataset.amountManual === "1",
      field
    )
      ? "1"
      : "0";
  });

  q("#pl-mobile-list").addEventListener("click", (e) => {
    const toggle = e.target.closest("[data-pl-mtoggle]");
    if (toggle) {
      const id = Number(toggle.dataset.plMtoggle);
      editingId = null;
      expandedId = expandedId === id ? null : id;
      renderLists();
      return;
    }
    if (e.target.closest("[data-pl-mcancel]")) {
      expandedId = null;
      renderLists();
      return;
    }
    const saveBtn = e.target.closest("[data-pl-msave]");
    if (saveBtn) {
      const form = saveBtn.closest("[data-pl-mform]");
      const obj = {};
      form.querySelectorAll("[data-pl-mfield]").forEach((inp) => {
        obj[inp.dataset.plMfield] = inp.value.trim();
      });
      saveExisting(Number(saveBtn.dataset.plMsave), obj, () => {
        expandedId = null;
      });
      return;
    }
    const delBtn = e.target.closest("[data-pl-delete]");
    if (delBtn) openDeleteConfirm(Number(delBtn.dataset.plDelete));
  });

  root.querySelectorAll("[data-pl-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.purchaseTab = btn.dataset.plTab;
      renderPurchaseLedgerView();
    });
  });

  await loadRecords(false);
}
