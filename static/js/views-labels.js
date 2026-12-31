import { apiRequest, escapeHtml, fmtMoney } from "/static/js/api.js?v=4.2.0";
import { icon } from "/static/js/icons.js?v=4.2.0";
import { toast } from "/static/js/state.js?v=4.2.0";

let templateMode = "sticker_50x30"; // sticker_50x30 | sticker_58 | shelf_a4
let selectedQueue = [];
let catalogItems = [];
let shopName = "TATA果物商店";
let searchTerm = "";

function formatNowLocalInput() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function addDaysText(days) {
  const d = new Date(Date.now() + Number(days || 1) * 86400 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function renderPrintSheet() {
  if (!selectedQueue.length) {
    return `<div class="p-8 text-center text-xs rounded-xl border border-dashed" style="border-color: var(--border-subtle); color: var(--ink-muted);">请从上方商品清单勾选或手动添加要打印的贴纸 / 价签</div>`;
  }

  const expanded = [];
  selectedQueue.forEach((item) => {
    const copies = Math.max(1, Math.min(40, Number(item.copies || 1)));
    for (let i = 0; i < copies; i++) expanded.push(item);
  });

  if (templateMode === "shelf_a4") {
    return `
      <div id="label-print-sheet" class="print-sheet-a4">
        ${expanded.map((it) => `
          <div class="shelf-price-card">
            <div class="shelf-card-brand">${escapeHtml(shopName)} · 每日精选</div>
            <div class="shelf-card-name">${escapeHtml(it.name)}</div>
            <div class="shelf-card-meta">${escapeHtml(it.spec || "")}${it.origin_note ? " / " + escapeHtml(it.origin_note) : ""}</div>
            <div class="shelf-card-price-row">
              <span class="shelf-price-symbol">¥</span>
              <span class="shelf-price-num num">${Number(it.price || 0).toFixed(2)}</span>
              <span class="shelf-price-unit">/ ${escapeHtml(it.unit || "份")}</span>
            </div>
            ${Number(it.member_price || 0) > 0 ? `<div class="text-[10px] font-bold num mt-1" style="color: #b85d19;">会员价 ¥${Number(it.member_price).toFixed(2)} / ${escapeHtml(it.unit || "份")}</div>` : ""}
            ${it.barcode ? `<div class="shelf-card-barcode num">条码 ${escapeHtml(it.barcode)}</div>` : ""}
          </div>
        `).join("")}
      </div>
    `;
  }

  const sizeCls = templateMode === "sticker_58" ? "sticker-58" : "sticker-50x30";
  return `
    <div id="label-print-sheet" class="print-sheet-stickers">
      ${expanded.map((it) => `
        <div class="thermal-sticker ${sizeCls}">
          <div class="sticker-title">${escapeHtml(it.name)}</div>
          <div class="sticker-row">
            <span>净重：${it.net_weight_g ? `${escapeHtml(it.net_weight_g)}g` : escapeHtml(it.spec || "见包装")}</span>
            <span class="sticker-price num">¥${Number(it.price || 0).toFixed(2)}</span>
          </div>
          <div class="sticker-meta num">切配/包装：${escapeHtml(it.pack_time || formatNowLocalInput())}</div>
          <div class="sticker-meta num">保质期至：${escapeHtml(it.expiry_date || addDaysText(it.shelf_life_days || 1))}</div>
          <div class="sticker-foot">${escapeHtml(shopName)} · 新鲜现切 冷藏保存</div>
        </div>
      `).join("")}
    </div>
  `;
}

function addItemToQueue(item) {
  const exist = selectedQueue.find((q) => q.uid === item.uid);
  if (exist) {
    exist.copies = Math.min(40, (exist.copies || 1) + 1);
    return;
  }
  selectedQueue.push({
    ...item,
    member_price: Number(item.member_price || 0),
    copies: 1,
    pack_time: formatNowLocalInput(),
    expiry_date: addDaysText(item.shelf_life_days || 1),
  });
}

export async function renderLabelsView() {
  const root = document.getElementById("view-root");
  if (!root) return;

  if (!catalogItems.length) {
    root.innerHTML = `<div class="skeleton h-28 mb-4"></div><div class="skeleton h-96"></div>`;
    try {
      const data = await apiRequest("/api/labels/catalog");
      shopName = data.shop_name || "TATA果物商店";
      catalogItems = data.items || [];
      if (!selectedQueue.length && catalogItems.length) {
        addItemToQueue(catalogItems[0]);
      }
    } catch (err) {
      root.innerHTML = `<div class="panel p-6 text-sm" style="color: var(--crimson-ink);">读取打印目录失败：${escapeHtml(err.message)}</div>`;
      return;
    }
  }

  const filtered = catalogItems.filter((it) => {
    if (!searchTerm) return true;
    const kw = searchTerm.toLowerCase();
    return (
      String(it.name || "").toLowerCase().includes(kw) ||
      String(it.source_label || "").toLowerCase().includes(kw) ||
      String(it.barcode || "").toLowerCase().includes(kw)
    );
  });

  root.innerHTML = `
    <section class="flex flex-wrap items-end justify-between gap-3 mb-5 no-print">
      <div>
        <h1 class="text-2xl font-extrabold m-0">价签与果切贴纸打印中心</h1>
        <p class="text-xs mt-1 m-0" style="color: var(--ink-secondary);">
          纯前端 CSS @media print 精准排版，支持 50x30mm / 58mm 热敏标签与 A4 网格货架精品价签，零成本字段泄露。
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button type="button" id="lbl-reload-btn" class="btn btn-outline">${icon("refresh", 15)}<span>刷新商品库</span></button>
        <button type="button" id="lbl-print-btn" class="btn btn-primary">${icon("printer", 15)}<span>立即打印当前版面</span></button>
      </div>
    </section>

    <section class="panel p-4 mb-4 no-print">
      <div class="flex flex-wrap items-center justify-between gap-3 mb-3">
        <div class="flex flex-wrap gap-1.5">
          <button type="button" class="btn btn-sm ${templateMode === "sticker_50x30" ? "btn-primary" : "btn-outline"} lbl-mode-btn" data-mode="sticker_50x30">热敏贴纸 50x30mm</button>
          <button type="button" class="btn btn-sm ${templateMode === "sticker_58" ? "btn-primary" : "btn-outline"} lbl-mode-btn" data-mode="sticker_58">热敏贴纸 58mm 宽</button>
          <button type="button" class="btn btn-sm ${templateMode === "shelf_a4" ? "btn-primary" : "btn-outline"} lbl-mode-btn" data-mode="shelf_a4">货架精品价签 (A4 网格)</button>
        </div>
        <button type="button" id="lbl-clear-queue-btn" class="btn btn-sm btn-danger">清空队列</button>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div>
          <div class="flex items-center justify-between gap-2 mb-2">
            <div class="text-xs font-bold" style="color: var(--ink-secondary);">从门店商品快速加入（共 ${filtered.length} 项）</div>
            <input id="lbl-search-input" type="search" class="field-input text-xs" style="max-width: 190px; padding: 5px 9px;" placeholder="搜索品名或条码" value="${escapeHtml(searchTerm)}" />
          </div>
          <div class="max-h-60 overflow-y-auto flex flex-col gap-1.5 pr-1">
            ${filtered.map((it) => `
              <div class="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border" style="border-color: var(--border-subtle); background: var(--bg-subtle);">
                <div class="min-w-0">
                  <div class="text-xs font-bold truncate">${escapeHtml(it.name)}</div>
                  <div class="text-[11px] num" style="color: var(--ink-muted);">
                    ${escapeHtml(it.source_label)} / ${escapeHtml(it.spec || "")} / ${fmtMoney(it.price)}
                  </div>
                </div>
                <button type="button" class="btn btn-sm btn-outline shrink-0 lbl-add-btn" data-uid="${escapeHtml(it.uid)}">${icon("plus", 13)}<span>加入</span></button>
              </div>
            `).join("")}
          </div>

          <form id="lbl-custom-form" class="mt-3 pt-3 border-t grid grid-cols-2 sm:grid-cols-4 gap-2" style="border-color: var(--border-subtle);">
            <input id="lc-name" type="text" required class="field-input col-span-2 text-xs" placeholder="手动添加自定义品名" />
            <input id="lc-price" type="number" step="0.01" min="0" required class="field-input num text-xs" placeholder="售价" />
            <input id="lc-weight" type="number" min="0" class="field-input num text-xs" placeholder="净重(g)" value="350" />
            <input id="lc-unit" type="text" class="field-input text-xs" placeholder="单位" value="盒" />
            <input id="lc-note" type="text" class="field-input col-span-2 text-xs" placeholder="说明/产地" value="当日现切" />
            <button type="submit" class="btn btn-sm btn-primary justify-center">添加自定义</button>
          </form>
        </div>

        <div>
          <div class="text-xs font-bold mb-2" style="color: var(--ink-secondary);">待打印队列（可直接修改净重、零售价与张数）</div>
          <div class="max-h-72 overflow-y-auto flex flex-col gap-2 pr-1">
            ${selectedQueue.length ? selectedQueue.map((q, idx) => `
              <div class="p-2.5 rounded-lg border flex flex-col gap-1.5" style="border-color: var(--border-subtle); background: var(--bg-surface);">
                <div class="flex items-center justify-between gap-2">
                  <strong class="text-xs truncate">${escapeHtml(q.name)}</strong>
                  <button type="button" class="btn btn-sm btn-danger lbl-rm-btn" data-idx="${idx}">移除</button>
                </div>
                <div class="grid grid-cols-2 sm:grid-cols-5 gap-1.5 text-xs">
                  <label class="flex flex-col gap-0.5"><span style="color: var(--ink-muted);">零售价</span><input type="number" step="0.01" class="field-input num lbl-q-price" data-idx="${idx}" value="${escapeHtml(q.price)}" style="padding: 4px 6px;" /></label>
                  <label class="flex flex-col gap-0.5"><span style="color: var(--ink-muted);">会员价(选填)</span><input type="number" step="0.01" min="0" class="field-input num lbl-q-mprice" data-idx="${idx}" value="${escapeHtml(q.member_price || 0)}" style="padding: 4px 6px;" /></label>
                  <label class="flex flex-col gap-0.5"><span style="color: var(--ink-muted);">净重(g)</span><input type="number" min="0" class="field-input num lbl-q-weight" data-idx="${idx}" value="${escapeHtml(q.net_weight_g || 0)}" style="padding: 4px 6px;" /></label>
                  <label class="flex flex-col gap-0.5"><span style="color: var(--ink-muted);">保质期至</span><input type="date" class="field-input num lbl-q-exp" data-idx="${idx}" value="${escapeHtml(q.expiry_date || addDaysText(1))}" style="padding: 4px 6px;" /></label>
                  <label class="flex flex-col gap-0.5"><span style="color: var(--ink-muted);">张数</span><input type="number" min="1" max="40" class="field-input num lbl-q-copies" data-idx="${idx}" value="${escapeHtml(q.copies || 1)}" style="padding: 4px 6px;" /></label>
                </div>
              </div>
            `).join("") : '<div class="text-xs py-6 text-center" style="color: var(--ink-muted);">队列为空</div>'}
          </div>
        </div>
      </div>
    </section>

    <section class="panel p-4 print-preview-stage">
      <div class="text-xs font-bold mb-3 no-print" style="color: var(--ink-secondary);">打印预览区（点击右上角「立即打印当前版面」将仅输出下方标签内容）</div>
      ${renderPrintSheet()}
    </section>
  `;

  document.getElementById("lbl-reload-btn")?.addEventListener("click", async () => {
    catalogItems = [];
    await renderLabelsView();
    toast("已刷新打印商品库", "ok");
  });

  document.getElementById("lbl-print-btn")?.addEventListener("click", () => {
    if (!selectedQueue.length) {
      toast("请先加入至少 1 张标签", "warn");
      return;
    }
    window.print();
  });

  document.getElementById("lbl-clear-queue-btn")?.addEventListener("click", () => {
    selectedQueue = [];
    renderLabelsView();
  });

  document.querySelectorAll(".lbl-mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      templateMode = btn.dataset.mode;
      renderLabelsView();
    });
  });

  document.getElementById("lbl-search-input")?.addEventListener("input", (e) => {
    searchTerm = e.target.value.trim();
    renderLabelsView();
  });

  document.querySelectorAll(".lbl-add-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const it = catalogItems.find((c) => c.uid === btn.dataset.uid);
      if (!it) return;
      addItemToQueue(it);
      renderLabelsView();
    });
  });

  document.getElementById("lbl-custom-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = document.getElementById("lc-name").value.trim();
    const price = Number(document.getElementById("lc-price").value || 0);
    const weight = Number(document.getElementById("lc-weight").value || 0);
    const unit = document.getElementById("lc-unit").value.trim() || "盒";
    const note = document.getElementById("lc-note").value.trim();
    addItemToQueue({
      uid: `custom-${Date.now()}`,
      source_type: "custom",
      source_label: "自定义",
      name,
      spec: note,
      net_weight_g: weight,
      price,
      unit,
      shelf_life_days: 1,
      origin_note: note,
      barcode: "",
    });
    renderLabelsView();
  });

  document.querySelectorAll(".lbl-rm-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedQueue.splice(Number(btn.dataset.idx), 1);
      renderLabelsView();
    });
  });

  const refreshPreviewOnly = () => {
    const stage = document.querySelector(".print-preview-stage");
    if (!stage) return;
    stage.innerHTML = `<div class="text-xs font-bold mb-3 no-print" style="color: var(--ink-secondary);">打印预览区（点击右上角「立即打印当前版面」将仅输出下方标签内容）</div>${renderPrintSheet()}`;
  };

  document.querySelectorAll(".lbl-q-price").forEach((inp) => {
    inp.addEventListener("input", () => {
      selectedQueue[Number(inp.dataset.idx)].price = Number(inp.value || 0);
      refreshPreviewOnly();
    });
  });
  document.querySelectorAll(".lbl-q-mprice").forEach((inp) => {
    inp.addEventListener("input", () => {
      selectedQueue[Number(inp.dataset.idx)].member_price = Math.max(0, Number(inp.value || 0));
      refreshPreviewOnly();
    });
  });
  document.querySelectorAll(".lbl-q-weight").forEach((inp) => {
    inp.addEventListener("input", () => {
      selectedQueue[Number(inp.dataset.idx)].net_weight_g = Number(inp.value || 0);
      refreshPreviewOnly();
    });
  });
  document.querySelectorAll(".lbl-q-exp").forEach((inp) => {
    inp.addEventListener("change", () => {
      selectedQueue[Number(inp.dataset.idx)].expiry_date = inp.value;
      refreshPreviewOnly();
    });
  });
  document.querySelectorAll(".lbl-q-copies").forEach((inp) => {
    inp.addEventListener("change", () => {
      selectedQueue[Number(inp.dataset.idx)].copies = Math.max(1, Math.min(40, Number(inp.value || 1)));
      refreshPreviewOnly();
    });
  });
}
