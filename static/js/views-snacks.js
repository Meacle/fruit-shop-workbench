import { apiRequest, escapeHtml, fmtMoney, fmtNum } from "/static/js/api.js?v=4.0.0";
import { icon } from "/static/js/icons.js?v=4.0.0";
import { canViewFinance, closeModal, hasPerm, openModal, refreshGlobalMeta, state, toast, todayIso } from "/static/js/state.js?v=4.0.0";

/* =========================================================================
 * MODULE: 零食管理 (Barcode Scan Stock-in + 45d/30d Expiry + Mini-program XLSX)
 * Three-in-one scanning:
 *  1. Live camera stream (requires HTTPS on LAN; see start_lan_https.sh/bat)
 *  2. Photo barcode decode (works over plain HTTP, zero cert needed)
 *  3. USB / Bluetooth barcode gun (Enter to lookup immediately)
 * ========================================================================= */

function addDaysIso(dateStr, days) {
  const parts = (dateStr || todayIso()).split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return "";
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  d.setDate(d.getDate() + Number(days || 0));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export async function renderSnacksView() {
  const root = document.getElementById("view-root");
  if (!root) return;

  let scannerInstance = null;
  let scannerRunning = false;

  const stopCamera = async () => {
    if (scannerInstance && scannerRunning) {
      try {
        await scannerInstance.stop();
      } catch (_) {
        // ignore stop errors
      }
      scannerRunning = false;
    }
    const box = document.getElementById("sn-camera-box");
    if (box) box.classList.add("hidden");
  };

  state.cleanupView = stopCamera;

  const q = new URLSearchParams({
    search: state.snackFilter.search || "",
    category: state.snackFilter.category || "",
  });
  const canEdit = hasPerm("snacks:edit");
  const canDelete = hasPerm("snacks:delete");
  const canExport = hasPerm("snacks:export");
  const showFin = canViewFinance();

  const data = await apiRequest(`/api/snacks/overview?${q.toString()}`);
  const masked = !showFin || Boolean(data.financial_masked);
  const s = data.summary;
  const th = data.thresholds;
  const defaultImgUrl = data.miniprogram_default_image_url || "";

  const expiryRows = data.expiring_batches.length
    ? data.expiring_batches
        .map((b) => {
          const badgeCls =
            b.severity === "expired"
              ? "badge-crimson"
              : b.severity === "red"
              ? "badge-crimson"
              : "badge-amber";
          return `
            <tr>
              <td class="font-bold">${escapeHtml(b.name)} <span class="text-xs font-normal" style="color: var(--ink-muted);">${escapeHtml(b.spec)}</span></td>
              <td class="num text-xs">${escapeHtml(b.barcode)}</td>
              <td><span class="badge ${badgeCls} num">${escapeHtml(b.status_label)}</span></td>
              <td class="num text-xs">${escapeHtml(b.prod_date)}</td>
              <td class="num text-xs">${escapeHtml(b.expiry_date)}</td>
              <td class="text-right num font-bold">${fmtNum(b.remaining_qty, 0)} ${escapeHtml(b.unit)}</td>
              <td class="text-right">
                ${canEdit ? `<button type="button" class="btn btn-sm btn-outline" data-sn-consume="${b.id}" data-sname="${escapeHtml(b.name)}" data-srem="${b.remaining_qty}">核减/出清</button>` : `<span class="text-xs" style="color: var(--ink-muted);">只读</span>`}
              </td>
            </tr>`;
        })
        .join("")
    : `<tr><td colspan="7" class="text-center py-6 text-xs" style="color: var(--ink-muted);">当前无临期或过期零食批次</td></tr>`;

  const prodRows = data.products.length
    ? data.products
        .map(
          (p) => `
        <tr>
          <td class="num text-xs">${escapeHtml(p.barcode)}</td>
          <td class="font-bold">${escapeHtml(p.name)}</td>
          <td class="text-xs">${escapeHtml(p.category)}</td>
          <td class="text-xs" style="color: var(--ink-secondary);">${escapeHtml(p.spec || p.summary || "-")}</td>
          ${masked ? "" : `<td class="text-right num">${fmtMoney(p.cost_price)}</td>`}
          <td class="text-right num font-bold" style="color: var(--emerald-ink);">${fmtMoney(p.retail_price)}</td>
          ${
            masked
              ? ""
              : `<td class="text-right num text-xs">
                  毛利 ${fmtNum(p.gross_margin_pct, 1)}%<br/>
                  <span style="color: var(--ink-muted);">加价 ${fmtNum(p.markup_pct, 1)}%</span>
                </td>`
          }
          <td class="text-right num font-bold">${fmtNum(p.total_stock, 0)} ${escapeHtml(p.unit)}</td>
          <td class="text-right whitespace-nowrap">
            <div class="inline-flex gap-1">
              ${canEdit ? `<button type="button" class="btn btn-sm btn-outline" data-sn-fill="${escapeHtml(p.barcode)}">复购入库</button>` : ""}
              ${canDelete ? `<button type="button" class="btn btn-sm btn-danger" data-sn-del="${p.id}" data-sname="${escapeHtml(p.name)}">删除</button>` : ""}
              ${!canEdit && !canDelete ? `<span class="text-xs" style="color: var(--ink-muted);">只读</span>` : ""}
            </div>
          </td>
        </tr>`
        )
        .join("")
    : `<tr><td colspan="${masked ? 7 : 9}" class="text-center py-8 text-xs" style="color: var(--ink-muted);">暂无零食档案，请在上方扫码或手动录入第一款零食</td></tr>`;

  root.innerHTML = `
    <section class="view-enter flex flex-col gap-5">
      <div class="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 class="text-2xl font-bold tracking-tight m-0">零食管理与扫码入库</h2>
          <p class="text-xs mt-1 m-0" style="color: var(--ink-secondary);">
            支持摄像头实时扫码、拍照识码（免 HTTPS）与扫码枪即插即用；预警线：${th.yellow_days} 天黄标 / ${th.red_days} 天红标。
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <button type="button" id="sn-import-btn" class="btn btn-outline ${canEdit ? "" : "hidden"}">
            ${icon("upload", 15)}
            <span>导入表格</span>
          </button>
          <button type="button" id="sn-export-mp-btn" class="btn btn-primary ${canExport ? "" : "hidden"}">
            ${icon("download", 15)}
            <span>导出小程序商品导入模板 (.xlsx)</span>
          </button>
        </div>
      </div>

      <!-- KPI Row -->
      <div class="grid grid-cols-2 xl:grid-cols-4 gap-4">
        <div class="panel p-4">
          <div class="text-xs font-semibold" style="color: var(--ink-secondary);">零食商品档案</div>
          <div class="text-2xl font-bold num mt-1">${s.total_skus} <span class="text-xs font-normal">款</span></div>
        </div>
        <div class="panel p-4">
          <div class="text-xs font-semibold" style="color: var(--ink-secondary);">在库总件数</div>
          <div class="text-2xl font-bold num mt-1">${fmtNum(s.total_stock_qty, 0)} <span class="text-xs font-normal">件</span></div>
        </div>
        <div class="${s.red_count + s.expired_count > 0 ? "panel-redline" : "panel"} p-4">
          <div class="text-xs font-bold" style="color: var(--crimson-ink);">红标紧急 / 已过期 (${th.red_days}天内)</div>
          <div class="text-2xl font-bold num mt-1" style="color: var(--crimson-ink);">${s.red_count + s.expired_count} <span class="text-xs font-normal">批</span></div>
        </div>
        <div class="${s.yellow_count > 0 ? "panel-amber" : "panel"} p-4">
          <div class="text-xs font-bold" style="color: var(--amber-ink);">黄标提前预警 (${th.yellow_days}天内)</div>
          <div class="text-2xl font-bold num mt-1" style="color: var(--amber-ink);">${s.yellow_count} <span class="text-xs font-normal">批</span></div>
        </div>
      </div>

      <!-- Three-in-One Barcode Scan & Stock-in Console -->
      <div class="panel p-5 flex flex-col gap-4 ${canEdit ? "" : "hidden"}">
        <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b" style="border-color: var(--border-subtle);">
          <div>
            <h3 class="text-base font-bold m-0">三合一扫码入库</h3>
            <p class="text-xs m-0 mt-0.5" style="color: var(--ink-muted);">首次扫新条码建档，复购同款自动带出档案，只填数量与生产日期即可入库</p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <button type="button" id="sn-cam-btn" class="btn btn-sm btn-primary">
              ${icon("camera", 14)}
              <span>摄像头实时扫码</span>
            </button>
            <button type="button" id="sn-photo-btn" class="btn btn-sm btn-outline">
              <span>拍照识码 (免 HTTPS)</span>
            </button>
            <input id="sn-photo-input" type="file" accept="image/*" capture="environment" class="hidden" />
          </div>
        </div>

        <div id="sn-camera-box" class="hidden rounded-xl overflow-hidden border p-3" style="border-color: var(--brand-orange-border); background: var(--bg-subtle);">
          <div class="flex items-center justify-between mb-2">
            <span class="text-xs font-semibold">将零食条形码对准取景框</span>
            <button type="button" id="sn-cam-stop" class="btn btn-sm btn-outline">关闭摄像头</button>
          </div>
          <div id="sn-qr-reader" style="max-width: 440px; margin: 0 auto;"></div>
        </div>

        <form id="sn-stockin-form" autocomplete="off" class="flex flex-col gap-4">
          <div class="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div class="field-group md:col-span-4">
              <label class="field-label" for="sn-barcode">商品条形码 (扫码枪扫入自动回车匹配)</label>
              <div class="flex gap-2">
                <input id="sn-barcode" type="text" required autocomplete="off" class="field-input num font-bold flex-1" placeholder="如 6901234567890" />
                <button type="button" id="sn-lookup-btn" class="btn btn-outline">查询</button>
              </div>
            </div>
            <div class="field-group md:col-span-2">
              <label class="field-label" for="sn-cat">小程序一级分类</label>
              <input id="sn-cat" type="text" class="field-input" value="零食" />
            </div>
            <div class="field-group md:col-span-4">
              <label class="field-label" for="sn-name">零食名称</label>
              <input id="sn-name" type="text" required class="field-input font-semibold" placeholder="如：冻干草莓脆" />
            </div>
            <div class="field-group md:col-span-2">
              <label class="field-label" for="sn-unit">单位</label>
              <input id="sn-unit" type="text" class="field-input" value="份" />
            </div>
          </div>

          <div class="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div class="field-group md:col-span-3">
              <label class="field-label" for="sn-spec">规格 / 口味</label>
              <input id="sn-spec" type="text" class="field-input" placeholder="如：50g 抹茶味" />
            </div>
            <div class="field-group md:col-span-2">
              <label class="field-label" for="sn-qty">入库数量</label>
              <input id="sn-qty" type="number" step="1" min="1" required class="field-input num font-bold" value="1" />
            </div>
            <div class="field-group md:col-span-2 ${masked ? "hidden" : ""}">
              <label class="field-label" for="sn-cost">进货单价 (元)</label>
              <input id="sn-cost" type="number" step="0.01" min="0" ${masked ? "" : "required"} class="field-input num font-bold" placeholder="0.00" value="${masked ? "0" : ""}" />
            </div>
            <div class="field-group md:col-span-2">
              <label class="field-label" for="sn-retail">零售价 (元)</label>
              <input id="sn-retail" type="number" step="0.01" min="0" required class="field-input num font-bold" placeholder="0.00" />
            </div>
            <div class="field-group md:col-span-3 ${masked ? "hidden" : ""}">
              <label class="field-label">实时毛利预览</label>
              <div id="sn-profit-preview" class="field-input num text-xs font-bold" style="background: var(--bg-subtle); color: var(--emerald-ink);">毛利 0.0% / 加价 0.0%</div>
            </div>
          </div>

          <div class="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div class="field-group md:col-span-3">
              <label class="field-label" for="sn-prod-date">生产日期</label>
              <input id="sn-prod-date" type="date" required class="field-input num" value="${todayIso()}" />
            </div>
            <div class="field-group md:col-span-3">
              <label class="field-label" for="sn-shelf">保质期 (天)</label>
              <input id="sn-shelf" type="number" min="1" required class="field-input num font-bold" value="180" />
              <div class="pl-chip-row">
                ${[90, 180, 270, 365].map((d) => `<button type="button" class="pl-chip" data-sn-shelf="${d}">${d}天</button>`).join("")}
              </div>
            </div>
            <div class="field-group md:col-span-2">
              <label class="field-label">自动到期日</label>
              <div id="sn-expiry-preview" class="field-input num font-semibold" style="background: var(--bg-subtle);">${addDaysIso(todayIso(), 180)}</div>
            </div>
            <div class="field-group md:col-span-4">
              <label class="field-label" for="sn-summary">商品简介 (导出至小程序)</label>
              <input id="sn-summary" type="text" class="field-input" placeholder="选填，默认取规格" />
            </div>
          </div>

          <div class="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div class="field-group md:col-span-6">
              <label class="field-label" for="sn-img">小程序主图链接 (选填，空则用默认占位图)</label>
              <input id="sn-img" type="text" class="field-input num text-xs" placeholder="${escapeHtml(defaultImgUrl)}" />
            </div>
            <div class="field-group md:col-span-2">
              <label class="field-label" for="sn-sort">排序 (越小越前)</label>
              <input id="sn-sort" type="number" class="field-input num" value="100" />
            </div>
            <div class="md:col-span-4 flex gap-2">
              <button type="submit" class="btn btn-primary flex-1 justify-center">${icon("plus", 15)}<span>确认入库并保存档案</span></button>
              <button type="button" id="sn-reset-form" class="btn btn-outline">清空</button>
            </div>
          </div>
        </form>
      </div>

      <!-- Expiry Warning Table -->
      <div class="panel overflow-hidden">
        <div class="px-5 py-3.5 border-b flex items-center justify-between" style="border-color: var(--border-subtle);">
          <h3 class="text-sm font-bold m-0">零食临期预警台账 (${th.yellow_days} 天黄标 / ${th.red_days} 天红标)</h3>
          <span class="badge badge-neutral num">${data.expiring_batches.length} 批预警</span>
        </div>
        <div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>零食名称</th>
                <th>条形码</th>
                <th>预警状态</th>
                <th>生产日期</th>
                <th>到期日</th>
                <th class="text-right">剩余库存</th>
                <th class="text-right">处置</th>
              </tr>
            </thead>
            <tbody>${expiryRows}</tbody>
          </table>
        </div>
      </div>

      <!-- Product Catalog -->
      <div class="panel overflow-hidden">
        <div class="px-5 py-3.5 border-b flex flex-wrap items-center justify-between gap-2" style="border-color: var(--border-subtle);">
          <h3 class="text-sm font-bold m-0">零食商品档案与库存</h3>
          <div class="flex items-center gap-2">
            <input id="sn-search-inp" type="text" class="field-input text-xs" style="width: 220px;" value="${escapeHtml(state.snackFilter.search)}" placeholder="搜条形码 / 品名 / 规格..." />
            <button type="button" id="sn-search-btn" class="btn btn-sm btn-outline">搜索</button>
          </div>
        </div>
        <div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>条形码</th>
                <th>名称</th>
                <th>分类</th>
                <th>规格/简介</th>
                ${masked ? "" : `<th class="text-right">进价</th>`}
                <th class="text-right">零售价</th>
                ${masked ? "" : `<th class="text-right">毛利/加价</th>`}
                <th class="text-right">在库库存</th>
                <th class="text-right">操作</th>
              </tr>
            </thead>
            <tbody>${prodRows}</tbody>
          </table>
        </div>
      </div>
    </section>
  `;

  const barcodeInp = root.querySelector("#sn-barcode");
  const costInp = root.querySelector("#sn-cost");
  const retailInp = root.querySelector("#sn-retail");
  const prodDateInp = root.querySelector("#sn-prod-date");
  const shelfInp = root.querySelector("#sn-shelf");

  const updateProfitPreview = () => {
    const c = Number(costInp.value || 0);
    const p = Number(retailInp.value || 0);
    const diff = p - c;
    const mg = p > 0 ? (diff / p) * 100 : 0;
    const mk = c > 0 ? (diff / c) * 100 : 0;
    const box = root.querySelector("#sn-profit-preview");
    box.textContent = `毛利 ${mg.toFixed(1)}% / 加价 ${mk.toFixed(1)}%`;
    box.style.color = diff < 0 ? "var(--crimson-ink)" : "var(--emerald-ink)";
  };

  const updateExpiryPreview = () => {
    root.querySelector("#sn-expiry-preview").textContent = addDaysIso(prodDateInp.value, shelfInp.value);
  };

  const lookupBarcode = async (codeOverride) => {
    const code = (codeOverride !== undefined ? codeOverride : barcodeInp.value).trim();
    if (!code) return;
    barcodeInp.value = code;
    try {
      const res = await apiRequest(`/api/snacks/lookup?barcode=${encodeURIComponent(code)}`);
      if (res.found && res.product) {
        const p = res.product;
        root.querySelector("#sn-cat").value = p.category || "零食";
        root.querySelector("#sn-name").value = p.name || "";
        root.querySelector("#sn-unit").value = p.unit || "份";
        root.querySelector("#sn-spec").value = p.spec || "";
        root.querySelector("#sn-summary").value = p.summary || "";
        root.querySelector("#sn-img").value = p.image_url || "";
        root.querySelector("#sn-sort").value = p.sort_order ?? 100;
        costInp.value = p.cost_price;
        retailInp.value = p.retail_price;
        shelfInp.value = p.default_shelf_life_days || 180;
        updateProfitPreview();
        updateExpiryPreview();
        toast(`已匹配已有档案【${p.name}】（当前库存 ${fmtNum(res.total_stock, 0)}）`, "ok");
        root.querySelector("#sn-qty").focus();
      } else {
        toast(`新条码 ${code}，请补充名称和价格后保存建档`, "warn");
        root.querySelector("#sn-name").focus();
      }
    } catch (err) {
      toast(err.message, "error");
    }
  };

  costInp.addEventListener("input", updateProfitPreview);
  retailInp.addEventListener("input", updateProfitPreview);
  prodDateInp.addEventListener("change", updateExpiryPreview);
  shelfInp.addEventListener("input", updateExpiryPreview);

  root.querySelectorAll("[data-sn-shelf]").forEach((btn) =>
    btn.addEventListener("click", () => {
      shelfInp.value = btn.dataset.snShelf;
      updateExpiryPreview();
    })
  );

  root.querySelector("#sn-lookup-btn").addEventListener("click", () => lookupBarcode());
  barcodeInp.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      lookupBarcode();
    }
  });

  // Live Camera Scan
  root.querySelector("#sn-cam-btn").addEventListener("click", async () => {
    if (!window.Html5Qrcode) {
      toast("离线扫码库未加载，请刷新页面", "error");
      return;
    }
    const isSecure = window.isSecureContext || ["localhost", "127.0.0.1"].includes(window.location.hostname);
    if (!isSecure) {
      toast("手机浏览器在普通 HTTP 局域网下禁止实时摄像头。请改用「拍照识码 (免 HTTPS)」或运行 start_lan_https 脚本。", "warn", 6500);
      return;
    }
    const box = root.querySelector("#sn-camera-box");
    box.classList.remove("hidden");
    try {
      if (!scannerInstance) {
        scannerInstance = new window.Html5Qrcode("sn-qr-reader");
      }
      await scannerInstance.start(
        { facingMode: "environment" },
        { fps: 10, qrbox: { width: 260, height: 140 } },
        async (decodedText) => {
          await stopCamera();
          await lookupBarcode(decodedText);
        },
        () => {}
      );
      scannerRunning = true;
    } catch (err) {
      box.classList.add("hidden");
      toast(`无法打开摄像头：${err?.message || err}。可改用「拍照识码」。`, "error", 5500);
    }
  });

  root.querySelector("#sn-cam-stop").addEventListener("click", stopCamera);

  // Photo Barcode Decode (works over HTTP)
  const photoInp = root.querySelector("#sn-photo-input");
  root.querySelector("#sn-photo-btn").addEventListener("click", () => photoInp.click());
  photoInp.addEventListener("change", async () => {
    const file = photoInp.files?.[0];
    if (!file) return;
    if (!window.Html5Qrcode) {
      toast("离线扫码库未加载", "error");
      return;
    }
    try {
      const helper = new window.Html5Qrcode("sn-qr-reader");
      const decoded = await helper.scanFile(file, false);
      await lookupBarcode(decoded);
    } catch (err) {
      toast("未能从照片识别出清晰条形码，请尽量正对条码重拍或手动输入", "warn", 5000);
    } finally {
      photoInp.value = "";
    }
  });

  // Submit stock-in
  root.querySelector("#sn-stockin-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await apiRequest("/api/snacks/stock-in", {
        method: "POST",
        body: {
          barcode: barcodeInp.value.trim(),
          category: root.querySelector("#sn-cat").value.trim() || "零食",
          name: root.querySelector("#sn-name").value.trim(),
          unit: root.querySelector("#sn-unit").value.trim() || "份",
          spec: root.querySelector("#sn-spec").value.trim(),
          summary: root.querySelector("#sn-summary").value.trim(),
          image_url: root.querySelector("#sn-img").value.trim(),
          sort_order: Number(root.querySelector("#sn-sort").value || 100),
          batch_qty: Number(root.querySelector("#sn-qty").value || 0),
          cost_price: Number(costInp.value || 0),
          retail_price: Number(retailInp.value || 0),
          prod_date: prodDateInp.value,
          shelf_life_days: Number(shelfInp.value || 180),
        },
      });
      toast(`已入库【${res.product.name}】，到期日 ${res.batch.expiry_date}`, "ok");
      await refreshGlobalMeta();
      await renderSnacksView();
    } catch (err) {
      toast(err.message, "error");
    }
  });

  root.querySelector("#sn-reset-form").addEventListener("click", () => {
    root.querySelector("#sn-stockin-form").reset();
    prodDateInp.value = todayIso();
    shelfInp.value = "180";
    updateExpiryPreview();
    updateProfitPreview();
    barcodeInp.focus();
  });

  root.querySelector("#sn-search-btn").addEventListener("click", () => {
    state.snackFilter.search = root.querySelector("#sn-search-inp").value.trim();
    renderSnacksView();
  });
  root.querySelector("#sn-search-inp").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      state.snackFilter.search = e.target.value.trim();
      renderSnacksView();
    }
  });

  root.querySelectorAll("[data-sn-fill]").forEach((btn) =>
    btn.addEventListener("click", () => {
      lookupBarcode(btn.dataset.snFill);
      window.scrollTo({ top: 0, behavior: "smooth" });
    })
  );

  root.querySelectorAll("[data-sn-del]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const pid = Number(btn.dataset.snDel);
      try {
        await apiRequest(`/api/snacks/products/${pid}`, { method: "DELETE" });
        toast(`已删除【${btn.dataset.sname}】`, "ok");
        await refreshGlobalMeta();
        await renderSnacksView();
      } catch (err) {
        toast(err.message, "error");
      }
    })
  );

  root.querySelectorAll("[data-sn-consume]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const bid = Number(btn.dataset.snConsume);
      const rem = Number(btn.dataset.srem);
      openModal(
        `零食批次核减 / 出清 - ${btn.dataset.sname}`,
        `
        <form id="sn-cons-form" class="flex flex-col gap-4">
          <div class="field-group">
            <label class="field-label" for="sn-cons-qty">核减数量 (当前剩余 ${rem})</label>
            <input id="sn-cons-qty" type="number" step="1" min="1" max="${rem}" value="${rem}" required class="field-input num font-bold" />
          </div>
          <div class="flex justify-end gap-2">
            <button type="button" id="sn-cons-cancel" class="btn btn-outline">取消</button>
            <button type="submit" class="btn btn-emerald">确认核减</button>
          </div>
        </form>
        `,
        "420px"
      );
      document.getElementById("sn-cons-cancel")?.addEventListener("click", closeModal);
      document.getElementById("sn-cons-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          await apiRequest(`/api/snacks/batches/${bid}/consume`, {
            method: "POST",
            body: { used_qty: Number(document.getElementById("sn-cons-qty").value), mark_cleared: true },
          });
          closeModal();
          toast("已更新零食批次库存", "ok");
          await refreshGlobalMeta();
          await renderSnacksView();
        } catch (err) {
          toast(err.message, "error");
        }
      });
    })
  );

  // Export official mini-program template
  root.querySelector("#sn-export-mp-btn").addEventListener("click", () => {
    openModal(
      "导出小程序官方商品导入模板 (.xlsx)",
      `
      <div class="flex flex-col gap-4">
        <p class="text-xs m-0 leading-relaxed" style="color: var(--ink-secondary);">
          严格按小程序后台 9 列模板格式生成（含前 5 行说明、第 6 行表头与体积小于 200KB 校验），下载后可直接在小程序后台上传。
        </p>
        <div class="field-group">
          <label class="field-label" for="mp-exp-scope">导出范围</label>
          <select id="mp-exp-scope" class="field-select">
            <option value="in_stock">仅导出当前在库零食</option>
            <option value="all">导出全部零食档案</option>
          </select>
        </div>
        <div class="field-group">
          <label class="field-label" for="mp-exp-img">默认商品主图链接（无主图的商品自动填充此网络链接）</label>
          <input id="mp-exp-img" type="text" class="field-input num text-xs" value="${escapeHtml(defaultImgUrl)}" />
        </div>
        <div class="flex justify-end gap-2">
          <button type="button" id="mp-exp-cancel" class="btn btn-outline">取消</button>
          <button type="button" id="mp-exp-go" class="btn btn-primary">下载导入模板</button>
        </div>
      </div>
      `,
      "500px"
    );
    document.getElementById("mp-exp-cancel")?.addEventListener("click", closeModal);
    document.getElementById("mp-exp-go")?.addEventListener("click", () => {
      const scope = document.getElementById("mp-exp-scope").value;
      const img = document.getElementById("mp-exp-img").value.trim();
      const url = `/api/snacks/export-miniprogram.xlsx?scope=${encodeURIComponent(scope)}&default_image_url=${encodeURIComponent(img)}`;
      window.location.href = url;
      closeModal();
      toast("正在下载小程序商品导入模板 (.xlsx)", "ok");
    });
  });

  // Batch import Excel/CSV
  root.querySelector("#sn-import-btn").addEventListener("click", () => {
    openModal(
      "批量导入零食表格 (.xls / .xlsx / .csv)",
      `
      <div class="flex flex-col gap-4">
        <p class="text-xs m-0" style="color: var(--ink-secondary);">支持导入小程序 9 列商品模板或自定义含「商品名称/条形码/进价/价格/库存」列的表格。</p>
        <input id="sn-imp-file" type="file" accept=".xls,.xlsx,.csv" class="field-input text-xs" />
        <div class="flex justify-end gap-2">
          <button type="button" id="sn-imp-cancel" class="btn btn-outline">取消</button>
          <button type="button" id="sn-imp-go" class="btn btn-primary">开始导入</button>
        </div>
      </div>
      `,
      "460px"
    );
    document.getElementById("sn-imp-cancel")?.addEventListener("click", closeModal);
    document.getElementById("sn-imp-go")?.addEventListener("click", async () => {
      const file = document.getElementById("sn-imp-file")?.files?.[0];
      if (!file) {
        toast("请先选择表格文件", "warn");
        return;
      }
      const fd = new FormData();
      fd.append("file", file);
      try {
        const res = await apiRequest("/api/snacks/import-excel", { method: "POST", body: fd });
        closeModal();
        toast(`成功导入 ${res.imported} 款零食商品`, "ok");
        await refreshGlobalMeta();
        await renderSnacksView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
}
